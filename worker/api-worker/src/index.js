// apiworker — api.socialagent.site
//
// JSON API only. There is no HTML page on this hostname:
//
//   GET  /health              -> { ok: true, service: "apiworker", ... }
//   POST /v1/create-checkout  -> create an invoice + signed checkout URL
//   POST /api/checkout        -> alias of /v1/create-checkout
//   GET  /webhooks/meta       -> Meta (FB / IG / WhatsApp) hub.challenge handshake
//   POST /webhooks/meta       -> Meta events, X-Hub-Signature-256 verified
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
import { computeOrderBreakdown } from '../../shared/orderPricing.js';
import { readAndValidateCoupon } from '../../shared/coupons.js';
import {
  currentTimestamp,
  signCheckoutSignature,
  verifyCheckoutSignature,
} from '../../shared/checkoutSignature.js';

const INVOICE_PREFIX = 'invoice:';
const ORDER_PREFIX = 'order:';

export function invoiceKey(brandCode, invoiceNo) {
  return `${INVOICE_PREFIX}${brandCode}:${invoiceNo}`;
}

export function orderKey(brandCode, orderId) {
  return `${ORDER_PREFIX}${brandCode}:${orderId}`;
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

  const validated = validateCheckoutPayload(body.value, brand, env);
  if (!validated.ok) return apiError(validated.error.status, validated.error.code, validated.error.message);

  // Coupons are validated server-side for BOTH ecommerce and edtech orders. The
  // discount is recomputed here; the browser never supplies a final amount.
  let invoiceInput = validated.invoice;
  if (invoiceInput.coupon_code && invoiceInput.coupon_enabled !== false) {
    const coupon = await readAndValidateCoupon(env.BRAND_KV, brand.brandUniqueCode, invoiceInput.coupon_code, {
      subtotal: roundMoney(Number(invoiceInput.product_price) + Number(invoiceInput.delivery_fee || 0)),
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
  } else if (['/v1/create-checkout', '/api/checkout', '/health'].includes(url.pathname)) {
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
