// apiworker — api.socialagent.site
//
// JSON API only. There is no HTML page on this hostname:
//
//   GET  /health              -> { ok: true, service: "apiworker", ... }
//   POST /v1/create-checkout  -> create an invoice + signed checkout URL
//   POST /api/checkout        -> alias of /v1/create-checkout
//
// Brand resolution uses BRAND_KV + SOCIAL_AGENT_WEBSITE_SERVICE_KV (shared
// brandStore.js). Invoices are stored in BRAND_KV as
//   invoice:{brand_unique_code}:{invoice_no}   (with TTL)
//   order:{brand_unique_code}:{order_id}       -> invoice_no (with TTL)
// The optional legacy database hook is intentionally NOT wired here.

import {
  apiError,
  corsHeaders,
  jsonResponse,
  readBearer,
  readJsonBody,
  timingSafeEqualText,
  withCors,
} from './http.js';
import { validateCheckoutPayload, roundMoney } from './checkout.js';
import {
  META_WEBHOOK_PREFIX,
  TELEGRAM_WEBHOOK_PREFIX,
  handleMetaWebhook,
  handleTelegramWebhook,
  webhookCodeFromPath,
} from './meta-webhook.js';
import { handleSocialApi } from './social.js';
import { readBrandRecord, normalizeBrandCode } from '../../shared/brandStore.js';
import { normalizeExternalCatalogProduct, validateSafeCatalogUrl } from '../../shared/canonicalSchema.js';
import { computeOrderBreakdown } from '../../shared/orderPricing.js';
import { readAndValidateCoupon } from '../../shared/coupons.js';
import {
  currentTimestamp,
  signCheckoutSignature,
  verifyCheckoutSignature,
} from '../../shared/checkoutSignature.js';
import {
  classifyServiceExpiry,
  isServiceGloballyEnabled,
  serviceStateKey,
} from '../../shared/serviceAccess.js';

const EXTERNAL_CATALOG_PREFIX = 'external_catalog:';
const MAX_CATALOG_SYNC_BATCH = 200;
const MAX_EXTERNAL_CATALOG_ITEMS = 500;
const CATALOG_FEED_TIMEOUT_MS = 5000;
const MAX_CATALOG_FEED_BYTES = 1024 * 1024;

const INVOICE_PREFIX = 'invoice:';
const ORDER_PREFIX = 'order:';
const INVOICE_LOOKUP_PREFIX = 'invoice_lookup:';
const INVOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function invoiceKey(brandCode, invoiceNo) {
  return `${INVOICE_PREFIX}${brandCode}:${invoiceNo}`;
}

export function orderKey(brandCode, orderId) {
  return `${ORDER_PREFIX}${brandCode}:${orderId}`;
}

export function invoiceLookupKey(invoiceNo) {
  return `${INVOICE_LOOKUP_PREFIX}${invoiceNo}`;
}

export function invoiceTtlSeconds(env) {
  const value = Number(env?.INVOICE_TTL_SECONDS);
  return Number.isFinite(value) && value >= 60 ? Math.trunc(value) : 30 * 24 * 60 * 60;
}

function randomCode(length = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)));
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out.slice(0, length).toUpperCase();
}

export function createInvoiceNo(now = Date.now()) {
  const date = new Date(now);
  const stamp = `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
  return `INV-${stamp}-${randomCode(8)}`;
}

function checkoutHost(env) {
  return String(env?.CHECKOUT_HOST || 'checkout.socialagent.site')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

async function handleHealth(request, env) {
  return jsonResponse({
    ok: true,
    service: 'apiworker',
    host: String(env?.API_HOST || 'api.socialagent.site'),
    checkout_host: checkoutHost(env),
    time: new Date().toISOString(),
    endpoints: [
      'GET /health',
      'POST /v1/create-checkout',
      'POST /api/checkout',
      'POST /v1/catalog/sync',
      'GET /v1/invoices/{invoice_no}',
      'GET /v1/orders/{invoice_no}',
      'GET /webhooks/meta/{webhook_code}',
      'POST /webhooks/meta/{webhook_code}',
      'POST /webhooks/telegram/{webhook_code}',
      'GET /api/social/config',
      'POST /api/social/config',
      'POST /api/social/webhook/regenerate',
      'POST /api/social/disconnect',
    ],
  });
}

async function saveInvoice(env, invoice, ttlSeconds) {
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'brand_kv_not_configured' };
  const payload = JSON.stringify(invoice);
  await kv.put(invoiceKey(invoice.brand_unique_code, invoice.invoice_no), payload, { expirationTtl: ttlSeconds });
  await kv.put(invoiceLookupKey(invoice.invoice_no), invoice.brand_unique_code, { expirationTtl: ttlSeconds });
  await kv.put(orderKey(invoice.brand_unique_code, invoice.order_id), invoice.invoice_no, { expirationTtl: ttlSeconds });
  return { ok: true };
}

// Mirrors the invoice summary into checkoutworker's BrandInvoiceObject (dashboard list +
// 15-minute / 24-hour expiry). Authenticated with the brand's own api_key, so no new
// shared secret is introduced. A sync failure never fails invoice creation.
async function syncBrandInvoice(env, invoice, apiKey) {
  if (!invoice?.invoice_no || !apiKey) return { ok: false, error: 'missing_invoice_or_api_key' };
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
  const body = JSON.stringify({ invoice });
  const path = '/api/internal/brand-invoices/sync';
  try {
    if (env?.CHECKOUT_WORKER && typeof env.CHECKOUT_WORKER.fetch === 'function') {
      const response = await env.CHECKOUT_WORKER.fetch(new Request(`https://checkoutworker${path}`, {
        method: 'POST',
        headers,
        body,
      }));
      return { ok: response.ok, status: response.status };
    }
    const base = String(env?.BRAND_INVOICE_SYNC_URL || '').trim().replace(/\/+$/, '');
    if (!base) return { skipped: true, reason: 'no_checkout_worker_binding' };
    const response = await fetch(`${base}${path}`, { method: 'POST', headers, body });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

async function checkPaymentLinkEntitlement(env, brand, now = Date.now()) {
  if (brand?.status === 'off') {
    return { ok: false, status: 403, code: 'brand_disabled', message: 'This brand is currently disabled.' };
  }
  if (brand?.raw?.payment_link_enabled === false) {
    return { ok: false, status: 403, code: 'payment_link_disabled', message: 'Payment Link is disabled for this brand.' };
  }
  const [linkGlobal, sitePayGlobal] = await Promise.all([
    isServiceGloballyEnabled(env, 'order_mode_payment_link'),
    isServiceGloballyEnabled(env, 'site_payment'),
  ]);
  if (!linkGlobal && !sitePayGlobal) {
    return { ok: false, status: 403, code: 'service_disabled', message: 'Payment Link API checkout is currently disabled.' };
  }
  const clientId = String(brand?.clientId || '').trim();
  if (!clientId) return { ok: true };

  const key = serviceStateKey(clientId);
  const readDoc = async (kv) => {
    if (!kv || typeof kv.get !== 'function') return null;
    try {
      const raw = await kv.get(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };
  const [brandDoc, serviceDoc] = await Promise.all([
    readDoc(env?.BRAND_KV),
    env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV && env.SOCIAL_AGENT_WEBSITE_SERVICE_KV !== env.BRAND_KV
      ? readDoc(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV)
      : Promise.resolve(null),
  ]);
  if (!brandDoc && !serviceDoc) return { ok: true };

  const servicesMap = {
    ...(serviceDoc?.services && typeof serviceDoc.services === 'object' ? serviceDoc.services : {}),
    ...(brandDoc?.services && typeof brandDoc.services === 'object' ? brandDoc.services : {}),
  };
  const linkEntry = servicesMap.order_mode_payment_link ?? null;
  const sitePayEntry = servicesMap.site_payment ?? null;
  const linkActive = linkGlobal && linkEntry && classifyServiceExpiry(linkEntry, { globalEnabled: true, now }).active;
  const sitePayActive = sitePayGlobal && sitePayEntry && classifyServiceExpiry(sitePayEntry, { globalEnabled: true, now }).active;
  if (!linkActive && !sitePayActive) {
    return {
      ok: false,
      status: 403,
      code: 'payment_link_inactive',
      message: 'Payment Link or Site Payment subscription is inactive or expired for this brand.',
    };
  }
  return { ok: true };
}

async function handleCreateCheckout(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return apiError(body.error === 'invalid_json' ? 400 : 413, body.error, 'Send a valid JSON object body.');
  }

  const requestedCode = normalizeBrandCode(
    body.value.brand_unique_code || body.value.brand || request.headers.get('x-brand-code') || '',
  );
  if (!requestedCode) return apiError(400, 'missing_brand_unique_code', 'brand_unique_code is required.');

  const brand = await readBrandRecord(env, requestedCode);
  if (!brand.registered) return apiError(404, 'unknown_brand', 'This brand_unique_code is not registered.');

  const apiKey = readBearer(request);
  if (!apiKey) return apiError(401, 'missing_api_key', 'Send Authorization: Bearer <brand api key>.');
  if (!brand.apiKey) {
    return apiError(503, 'brand_api_key_not_configured', 'This brand has no api_key in BRAND_KV yet.');
  }
  if (!timingSafeEqualText(apiKey, brand.apiKey)) {
    return apiError(401, 'invalid_api_key', 'The brand api key is not valid.');
  }

  const entitlement = await checkPaymentLinkEntitlement(env, brand);
  if (!entitlement.ok) {
    return apiError(entitlement.status, entitlement.code, entitlement.message);
  }

  const validated = validateCheckoutPayload(body.value, brand, env);
  if (!validated.ok) return apiError(validated.error.status, validated.error.code, validated.error.message);

  // Coupons are validated server-side for BOTH ecommerce and edtech orders. The
  // discount is recomputed here; the browser never supplies a final amount.
  let invoiceInput = validated.invoice;
  if (invoiceInput.coupon_code && invoiceInput.coupon_enabled !== false) {
    const coupon = await readAndValidateCoupon(env.BRAND_KV, brand.brandUniqueCode, invoiceInput.coupon_code, {
      subtotal: roundMoney(Number(invoiceInput.product_price) + Number(invoiceInput.delivery_fee || 0)),
      linkId: invoiceInput.link_id || '',
    });
    if (!coupon.ok) {
      return apiError(400, coupon.error || 'invalid_coupon', 'This coupon cannot be applied to this order.');
    }
    const breakdown = computeOrderBreakdown({
      productCategory: invoiceInput.product_category,
      productType: invoiceInput.product_type,
      productPrice: invoiceInput.product_price,
      courierCharge: invoiceInput.delivery_fee,
      deliveryZone: invoiceInput.delivery_zone,
      deliveryFees: invoiceInput.delivery_fees,
      advanceAmount: invoiceInput.advance_amount,
      directAmount: invoiceInput.direct_amount,
      coupon: coupon.coupon,
    });
    invoiceInput = {
      ...invoiceInput,
      coupon_code: breakdown.coupon_code,
      coupon_discount: breakdown.coupon_discount,
      courier_charge: breakdown.delivery_fee,
      total_amount: breakdown.total_amount,
      payable_amount: breakdown.payable_amount,
      cod_due: breakdown.cod_due,
      requires_payment: breakdown.requires_payment,
      breakdown_lines: breakdown.lines,
    };
  }

  const invoiceNo = createInvoiceNo();
  const now = new Date().toISOString();
  const invoice = {
    ...invoiceInput,
    invoice_no: invoiceNo,
    brand_unique_code: brand.brandUniqueCode,
    channel: 'web',
    status: invoiceInput.requires_payment ? 'pending' : 'confirmed',
    // Brand defaults decide the Personal MFS verification mode / expiry window.
    verify_phone: invoiceInput.verify_phone === true || brand.verifyPhone === true,
    verify_trx_id: invoiceInput.verify_trx_id === true || brand.verifyTrxId === true,
    provider: invoiceInput.provider || (Array.isArray(brand.mfs?.providers) ? brand.mfs.providers[0] : '') || '',
    created_at: now,
    updated_at: now,
  };

  let checkoutUrl = null;
  let signature = null;
  let ts = null;

  if (invoice.requires_payment) {
    if (!env?.HMAC_SECRET) {
      return apiError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured on apiworker.');
    }
    ts = currentTimestamp();
    signature = await signCheckoutSignature(
      {
        channel: 'web',
        brandUniqueCode: invoice.brand_unique_code,
        recordId: invoiceNo,
        payableAmount: invoice.payable_amount,
        ts,
      },
      env.HMAC_SECRET,
    );
    invoice.web_ts = ts;
    invoice.web_sig = signature;
    checkoutUrl = `https://${checkoutHost(env)}/web/${encodeURIComponent(invoice.brand_unique_code)}/${encodeURIComponent(invoiceNo)}?sig=${signature}&ts=${ts}`;
  }

  const saved = await saveInvoice(env, invoice, invoiceTtlSeconds(env));
  if (!saved.ok) return apiError(503, saved.error, 'Invoice storage is not configured.');

  // Dashboard sync + 15-minute expiry in checkoutworker. Never fails the API response.
  const brandInvoiceSync = await syncBrandInvoice(env, invoice, brand.apiKey);

  return jsonResponse({
    ok: true,
    success: true,
    invoice_no: invoiceNo,
    order_id: invoice.order_id,
    brand_unique_code: invoice.brand_unique_code,
    status: invoice.status,
    product_category: invoice.product_category,
    product_type: invoice.product_type,
    product_name: invoice.product_name,
    currency: invoice.currency,
    product_price: invoice.product_price,
    courier_charge: invoice.courier_charge,
    delivery_zone: invoice.delivery_zone,
    delivery_zone_label: invoice.delivery_zone_label,
    delivery_fee: invoice.delivery_fee,
    coupon_code: invoice.coupon_code,
    coupon_discount: invoice.coupon_discount,
    advance_amount: invoice.advance_amount,
    total_amount: invoice.total_amount,
    payable_amount: invoice.payable_amount,
    cod_due: invoice.cod_due,
    requires_payment: invoice.requires_payment,
    checkout_url: checkoutUrl,
    checkout_signature: signature,
    checkout_ts: ts,
    brand_invoice_synced: brandInvoiceSync.ok === true,
  }, 201);
}



function extractInvoiceNoFromPath(pathname) {
  const match = /^\/v1\/(?:invoices|orders)\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return '';
  }
}

function normalizeVerificationItems(invoice) {
  if (Array.isArray(invoice?.order_items) && invoice.order_items.length > 0) {
    return invoice.order_items;
  }
  if (Array.isArray(invoice?.cart_items) && invoice.cart_items.length > 0) {
    return invoice.cart_items.map((item) => {
      const qty = Math.max(1, Math.trunc(Number(item?.qty ?? 1) || 1));
      const unitPrice = Number(item?.unit_price ?? item?.price) || 0;
      return {
        name: String(item?.variant_label || item?.label || item?.name || item?.variant_id || 'Item'),
        qty,
        unit_price: unitPrice,
        line_total: Number(item?.line_total ?? unitPrice * qty) || 0,
      };
    });
  }
  return [];
}

async function findBrandByApiKey(env, apiKey) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.list !== 'function' || !apiKey) return null;
  try {
    const listed = await kv.list({ prefix: 'brand:', limit: 1000 });
    const names = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
    for (let i = 0; i < names.length; i += 25) {
      const batch = names.slice(i, i + 25);
      const values = await Promise.all(batch.map((name) => kv.get(name).catch(() => null)));
      for (const raw of values) {
        if (typeof raw !== 'string' || !raw) continue;
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (!parsed || typeof parsed !== 'object') continue;
        const candidateKey = String(parsed.api_key || parsed.apiKey || '').trim();
        const code = normalizeBrandCode(parsed.brand_unique_code || parsed.brand_code || '');
        if (code && candidateKey && timingSafeEqualText(apiKey, candidateKey)) {
          return readBrandRecord(env, code);
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function readBrandScopedInvoice(env, brandCode, invoiceNo) {
  const kv = env?.BRAND_KV;
  if (!kv || !brandCode || !invoiceNo) return null;
  const raw = await kv.get(invoiceKey(brandCode, invoiceNo)).catch(() => null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return null;
    }
  }
  const mappedInvoiceNo = await kv.get(orderKey(brandCode, invoiceNo)).catch(() => null);
  if (!mappedInvoiceNo) return null;
  const mappedRaw = await kv.get(invoiceKey(brandCode, String(mappedInvoiceNo).trim())).catch(() => null);
  if (!mappedRaw) return null;
  try {
    const parsed = JSON.parse(mappedRaw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function handleGetInvoice(request, env, url, invoiceNo) {
  if (!invoiceNo || !INVOICE_ID_RE.test(invoiceNo)) {
    return apiError(400, 'invalid_invoice_no', 'Provide a valid invoice_no or order_id.');
  }
  const apiKey = readBearer(request);
  if (!apiKey) return apiError(401, 'missing_api_key', 'Send Authorization: Bearer <brand api key>.');

  const requestedCode = normalizeBrandCode(
    url.searchParams.get('brand_unique_code')
    || url.searchParams.get('brand')
    || request.headers.get('x-brand-code')
    || '',
  );

  let brand = null;
  if (requestedCode) {
    const candidate = await readBrandRecord(env, requestedCode);
    if (!candidate.registered || !candidate.apiKey || !timingSafeEqualText(apiKey, candidate.apiKey)) {
      return apiError(401, 'invalid_api_key', 'The brand api key is not valid.');
    }
    brand = candidate;
  } else {
    brand = await findBrandByApiKey(env, apiKey);
    if (!brand || !brand.registered) {
      return apiError(401, 'invalid_api_key', 'The brand api key is not valid.');
    }
  }
  if (brand.status === 'off') {
    return apiError(403, 'brand_disabled', 'This brand is currently disabled.');
  }

  const invoice = await readBrandScopedInvoice(env, brand.brandUniqueCode, invoiceNo);
  if (!invoice || String(invoice.brand_unique_code || '').trim() !== brand.brandUniqueCode) {
    return apiError(404, 'invoice_not_found', 'Invoice not found.');
  }

  const isPaid = invoice.status === 'paid';
  const amount = Number(
    isPaid
      ? (invoice.paid_amount ?? invoice.payable_amount ?? invoice.total_amount ?? 0)
      : (invoice.payable_amount ?? invoice.total_amount ?? 0),
  );

  return jsonResponse({
    ok: true,
    invoice_no: String(invoice.invoice_no || ''),
    order_id: String(invoice.order_id || invoice.invoice_no || ''),
    brand_unique_code: brand.brandUniqueCode,
    status: String(invoice.status || 'pending'),
    paid: isPaid,
    amount: Number.isFinite(amount) ? amount : 0,
    currency: String(invoice.currency || ''),
    order_items: normalizeVerificationItems(invoice),
    customer_name: String(invoice.customer_name || ''),
    customer_email: String(invoice.customer_email || ''),
    paid_at: isPaid ? String(invoice.paid_at || '') : '',
  });
}

async function handleCatalogSync(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return apiError(body.error === 'invalid_json' ? 400 : 413, body.error, 'Send a valid JSON object body.');
  }

  const requestedCode = normalizeBrandCode(
    body.value.brand_unique_code || body.value.brand || request.headers.get('x-brand-code') || '',
  );
  if (!requestedCode) return apiError(400, 'missing_brand_unique_code', 'brand_unique_code is required.');

  const brand = await readBrandRecord(env, requestedCode);
  if (!brand.registered) return apiError(404, 'unknown_brand', 'This brand_unique_code is not registered.');

  const apiKey = readBearer(request);
  if (!apiKey) return apiError(401, 'missing_api_key', 'Send Authorization: Bearer <brand api key>.');
  if (!brand.apiKey) {
    return apiError(503, 'brand_api_key_not_configured', 'This brand has no api_key in BRAND_KV yet.');
  }
  if (!timingSafeEqualText(apiKey, brand.apiKey)) {
    return apiError(401, 'invalid_api_key', 'The brand api key is not valid.');
  }
  if (brand.status === 'off') {
    return apiError(403, 'brand_disabled', 'This brand is currently disabled.');
  }

  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return apiError(503, 'brand_kv_not_configured', 'Catalog storage is not configured.');
  }

  const rawSource = String(body.value.source || 'custom').trim().toLowerCase();
  const source = rawSource === 'woocommerce' ? 'woocommerce' : 'custom';
  const replace = body.value.replace === true;
  let incoming = Array.isArray(body.value.products) ? body.value.products : null;

  if (!incoming && body.value.feed_url) {
    const safeFeedUrl = validateSafeCatalogUrl(body.value.feed_url);
    if (!safeFeedUrl) {
      return apiError(400, 'invalid_feed_url', 'feed_url must be a valid public HTTPS URL.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CATALOG_FEED_TIMEOUT_MS);
    try {
      const feedHeaders = { accept: 'application/json' };
      const feedToken = String(body.value.feed_bearer_token || '').trim();
      if (feedToken) feedHeaders.authorization = `Bearer ${feedToken}`;
      const feedRes = await fetch(safeFeedUrl, {
        method: 'GET',
        headers: feedHeaders,
        redirect: 'error',
        signal: controller.signal,
      });
      if (!feedRes.ok) {
        return apiError(502, 'feed_fetch_failed', `Catalog feed returned HTTP ${feedRes.status}.`);
      }
      const text = await feedRes.text();
      if (text.length > MAX_CATALOG_FEED_BYTES) {
        return apiError(413, 'feed_too_large', 'Catalog feed response exceeds 1 MB.');
      }
      const parsed = JSON.parse(text);
      incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.products) ? parsed.products : null);
    } catch {
      return apiError(502, 'feed_fetch_failed', 'Unable to fetch or parse the catalog feed.');
    } finally {
      clearTimeout(timer);
    }
  }

  if (!Array.isArray(incoming)) {
    return apiError(400, 'missing_products', 'Provide a products array or a public HTTPS feed_url.');
  }

  const batch = incoming.slice(0, MAX_CATALOG_SYNC_BATCH);
  const normalized = [];
  let rejectedCount = 0;
  for (const raw of batch) {
    const item = normalizeExternalCatalogProduct(raw, {
      source,
      defaultCurrency: brand.currency || 'BDT',
    });
    if (item) normalized.push(item);
    else rejectedCount += 1;
  }

  const storageKey = `${EXTERNAL_CATALOG_PREFIX}${brand.brandUniqueCode}`;
  let existing = [];
  if (!replace) {
    try {
      const rawExisting = await kv.get(storageKey);
      if (rawExisting) {
        const parsedExisting = JSON.parse(rawExisting);
        existing = Array.isArray(parsedExisting?.products) ? parsedExisting.products : [];
      }
    } catch {
      existing = [];
    }
  }

  const mergedById = new Map();
  for (const item of existing) {
    if (item && item.id) mergedById.set(String(item.id), item);
  }
  for (const item of normalized) {
    mergedById.set(String(item.id), item);
  }
  const products = [...mergedById.values()].slice(0, MAX_EXTERNAL_CATALOG_ITEMS);
  const syncedAt = new Date().toISOString();

  await kv.put(storageKey, JSON.stringify({
    brand_unique_code: brand.brandUniqueCode,
    source,
    count: products.length,
    synced_at: syncedAt,
    products,
  }));

  return jsonResponse({
    ok: true,
    brand_unique_code: brand.brandUniqueCode,
    source,
    synced_count: normalized.length,
    rejected_count: rejectedCount,
    total_catalog_count: products.length,
    synced_at: syncedAt,
  });
}

export async function handleRequest(request, env = {}, ctx = null) {
  // Secret-name compatibility: the shared signing key is documented as `HMAC_SECRET`, but a
  // deployment may have stored it as `hmac_secret` (lowercase). Worker secret names are
  // case-sensitive, so both spellings are accepted.
  if (!env.HMAC_SECRET && env.hmac_secret) env = { ...env, HMAC_SECRET: env.hmac_secret };
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  const invoiceNoFromPath = extractInvoiceNoFromPath(url.pathname);
  let response;
  if (method === 'GET' && url.pathname === '/health') {
    response = await handleHealth(request, env);
  } else if (url.pathname.startsWith(META_WEBHOOK_PREFIX)) {
    // Meta webhook: brand-scoped verify token / app secret, so CORS is irrelevant.
    const code = webhookCodeFromPath(url.pathname, META_WEBHOOK_PREFIX);
    if (!code) return jsonResponse({ ok: false, error: 'unknown_webhook_code' }, 404);
    return handleMetaWebhook(request, env, ctx, code);
  } else if (url.pathname.startsWith(TELEGRAM_WEBHOOK_PREFIX)) {
    // Telegram bot webhook (brand-scoped secret_token). Verified updates reach the AI worker.
    const code = webhookCodeFromPath(url.pathname, TELEGRAM_WEBHOOK_PREFIX);
    if (!code) return jsonResponse({ ok: false, error: 'unknown_webhook_code' }, 404);
    return handleTelegramWebhook(request, env, ctx, code);
  } else if (url.pathname === '/webhooks/meta' || url.pathname === '/webhooks/telegram' || url.pathname === '/webhooks/tiktok') {
    // A webhook URL without an opaque code is never served (no brand id, no global secret).
    return jsonResponse({ ok: false, error: 'unknown_webhook_code' }, 404);
  } else if (url.pathname.startsWith('/api/social/')) {
    response = await handleSocialApi(request, env);
  } else if (method === 'POST' && (url.pathname === '/v1/create-checkout' || url.pathname === '/api/checkout')) {
    response = await handleCreateCheckout(request, env);
  } else if (method === 'POST' && url.pathname === '/v1/catalog/sync') {
    response = await handleCatalogSync(request, env);
  } else if (method === 'GET' && invoiceNoFromPath !== null) {
    response = await handleGetInvoice(request, env, url, invoiceNoFromPath);
  } else if (invoiceNoFromPath !== null) {
    response = apiError(405, 'method_not_allowed', 'Use the documented HTTP method for this endpoint.', { allow: 'GET' });
  } else if (['/v1/create-checkout', '/api/checkout', '/v1/catalog/sync', '/health'].includes(url.pathname)) {
    response = apiError(405, 'method_not_allowed', 'Use the documented HTTP method for this endpoint.', {
      allow: url.pathname === '/health' ? 'GET' : 'POST',
    });
  } else {
    response = apiError(404, 'not_found', 'This JSON API endpoint does not exist.');
  }

  return withCors(response, request, env);
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};

// Re-exported for tests.
export { verifyCheckoutSignature };
