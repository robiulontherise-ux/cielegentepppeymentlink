// checkoutworker — checkout.socialagent.site
//
// The FIRST URL segment decides the flow (never the hostname):
//   GET  /pay/:brand_unique_code/:link_id       -> Step 1 info form (paylink)
//   GET  /web/:brand_unique_code/:invoice_no    -> Step 2 summary (no login)
//   GET  /social/:brand_unique_code/:order_id   -> Step 2 summary (no login)
//   POST /api/paylinks/create                   -> JWT_Secret verified paylink create
//   POST /api/invoices                          -> Step 1 -> Step 2 (invoice + HMAC)
//   GET  /api/invoice/:brand/:invoice_no        -> signed status JSON
//   GET  /api/session                           -> customer JWT probe
//   GET  /api/mfs/status?brand=                 -> Personal MFS online/offline
//   GET  /api/mfs/ws?brand=&token=              -> BrandMfsObject WebSocket (hibernation)
//   POST /api/mfs/token                         -> rotate the Android forwarder token
//   POST /api/sms-forwarder                     -> signed HTTP SMS backup
//
// Iframe embedding: X-Frame-Options is NEVER set and
// `Content-Security-Policy: frame-ancestors *` allows any merchant site to embed it.

import { parseCheckoutPath, parseQueryParams, readSignatureParams } from './routes.js';
import { guardCheckoutRequest, isAllowedRedirect } from './domain-guard.js';
import { maybeAutoBookCourier, extractCustomerAddress, resolveCourierAutoConfig } from './courier-auto.js';
// `order-notify-queue` consumer (customer order email + Telegram; DLQ `notify-dlq`).
import { enqueueOrderNotification, handleOrderNotifyQueue } from './order-notify-queue.js';
import { jsonError, jsonResponse, readBearer, readJsonBody, sanitizeText, timingSafeEqualText } from './http.js';
import { readBrandRecord, publicBrand, normalizeBrandCode } from '../../shared/brandStore.js';
import { verifyJwt, extractToken } from './jwt.js';
import { isSectionBridgePath, handleSectionBridge } from './section-bridge.js';
import {
  buildPayUrl,
  buildSocialUrl,
  buildWebUrl,
  currentTimestamp,
  verifyCheckoutSignature,
  verifySignedLink,
} from './signature.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import {
  MFS_DEVICE_ACTIONS,
  MFS_DEVICE_SIGNATURE_TTL_SECONDS,
  mfsDeviceSignatureText,
} from '../../shared/mfsDevice.js';
import { normalizeMfsTimestamp, smsSigningText, verifyMfsSignature } from './mfs-signature.js';
import { normalizeMethodGroup } from './client-mfs-core.js';
import {
  DEFAULT_FIELDS,
  publicPaylink,
  readPaylink,
  savePaylink,
  validatePaylinkPayload,
} from './paylink.js';
import {
  normalizeBanglaQrConfig,
  methodGroupForQrType,
  normalizeQrType,
  normalizeSenderNumber,
  publicBanglaQrConfig,
} from '../../shared/banglaQr.js';
import { publicMfsProviders, readMfsProviders } from '../../shared/mfsProviders.js';
import { PAYMENT_PAUSED_MESSAGE, readBrandPause } from '../../shared/brandPause.js';
import { normalizePayMethods, PAY_METHODS_KV_KEY } from '../../shared/payMethods.js';
import { decryptSecret } from '../../shared/socialAgent.js';
import { buildPaymentGuides } from '../../shared/supportGuides.js';
import {
  createInvoiceNo,
  publicInvoice,
  readInvoice,
  readInvoiceByOrder,
  readMfsStatus,
  registerPendingInvoice,
  saveInvoice,
  applyBreakdown,
  cancelDeadline,
  closeInvoice,
} from './invoice.js';
import { facebookCookiesFromRequest } from './purchase-capi.js';
import { clientMfsStub, readBrandInvoices, syncBrandInvoice } from './brand-invoices.js';
import {
  broadcastLive,
  liveStub,
  readShardRecords,
  shardStub,
  writeShardRecord,
} from './shard-registry.js';
import { normalizeKind } from './shard-store-core.js';
import {
  invoiceLiveRecord,
  pushInvoiceLive,
  pushLive,
  pushStoreRecord,
  storeSignatureText,
} from './live-sync.js';
import { quotePaylink, normalizeDeliveryZone, roundMoney, computeOrderBreakdown, isDigitalOrder, isDigitalOrCourseItem, normalizePaymentModes } from './product.js';
import { validateOrderItems } from '../../shared/productVariants.js';
import {
  normalizeHostedPgwId,
  normalizeInternationalPgwId,
  normalizeLocalPgwId,
  resolveCheckoutOrigin,
} from '../../shared/localGateways.js';
import { initiateLocalGatewayPayment, verifyLocalGatewayCallback } from './local-gateways.js';
import {
  initiateInternationalGatewayPayment,
  verifyPayPalCapture,
  verifyPayPalWebhookEvent,
  verifyStripeWebhookEvent,
} from './international-gateways.js';
import { readAndValidateCoupon } from '../../shared/coupons.js';
import {
  renderClosedPage,
  renderErrorPage,
  renderLoginRequiredPage,
  renderPaidPage,
  renderStep1Page,
  renderStep2Page,
} from './pages.js';
import { renderReportPage } from '../../shared/reportPage.js';

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': 'frame-ancestors *',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-robots-tag': 'noindex, nofollow',
};

export function htmlResponse(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { ...HTML_HEADERS, ...headers } });
}

function assetsBase(env) {
  return String(env?.ASSETS_BASE_URL || 'https://socialagent.site').replace(/\/+$/, '');
}

// Public base of the support-report-worker / support-call-worker API
// (`socialagent.site/api/support*`). The checkout page embeds these absolute URLs
// because it is served from `checkout.socialagent.site`.
function supportBase(env, path) {
  const base = String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, '');
  return `${base}${path}`;
}

// `platform:pay-methods` (Super Admin QR/address config + the editable Bangla QR guide).
async function readPayMethodConfig(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.get !== 'function') return normalizePayMethods(null);
  try {
    const raw = await kv.get(PAY_METHODS_KV_KEY);
    if (!raw) return normalizePayMethods(null);
    return normalizePayMethods(JSON.parse(raw));
  } catch {
    return normalizePayMethods(null);
  }
}

async function resolveCustomer(request, env, brandCode, ctParam = '') {
  const token = String(ctParam || '').trim() || extractToken(request);
  if (!token || !env?.JWT_Secret) return { verified: false, email: '', token: '' };
  const payload = await verifyJwt(token, env.JWT_Secret);
  if (!payload) return { verified: false, email: '', token: '' };
  const tokenBrand = String(payload.brand_unique_code || '').trim();
  if (tokenBrand && tokenBrand !== brandCode) return { verified: false, email: '', token: '' };
  return { verified: true, email: payload.sub, token };
}

// Login round-trip: authworker login page -> brand host /auth/callback -> back to the
// checkout page with `#ct=<token>` (the Client Worker adds the fragment).
export function buildLoginUrl(env, { brand, payUrl }) {
  const base = String(env?.AUTH_LOGIN_URL || 'https://socialagent.site/api/auth/nc/login').trim();
  const host = String(brand?.hostname || '').trim();
  if (!base || !host) return '';
  try {
    const url = new URL(base);
    url.searchParams.set('brand', brand.brandUniqueCode);
    url.searchParams.set('return_to', `https://${host}/auth/callback?next=${encodeURIComponent(payUrl)}`);
    return url.toString();
  } catch {
    return '';
  }
}

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function validateCustomerFields(paylink, rawFields) {
  const definitions = Array.isArray(paylink.fields) && paylink.fields.length ? paylink.fields : DEFAULT_FIELDS;
  const source = rawFields && typeof rawFields === 'object' ? rawFields : {};
  const values = {};
  for (const field of definitions) {
    const value = sanitizeText(String(firstValue(source[field.name]) ?? ''), 500);
    if (field.required && !value) {
      return { ok: false, error: { status: 400, code: 'missing_field', message: `${field.label} is required.` } };
    }
    if (value) values[field.name] = value;
  }
  const email = sanitizeText(values.customer_email || '', 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: { status: 400, code: 'invalid_customer_email', message: 'customer_email is not valid.' } };
  }
  return { ok: true, values };
}

function couponErrorMessage(code) {
  switch (String(code || '')) {
    case 'coupon_not_found':
    case 'invalid_coupon_code':
      return 'This coupon code does not exist.';
    case 'coupon_inactive':
      return 'This coupon is not active.';
    case 'coupon_expired':
      return 'This coupon has expired.';
    case 'coupon_exhausted':
      return 'This coupon has reached its usage limit.';
    case 'coupon_wrong_product':
      return 'This coupon is only valid for a specific product or course.';
    case 'min_total_not_met':
      return 'This coupon needs a higher order total.';
    default:
      return 'This coupon cannot be applied to this order.';
  }
}

// ---------- POST /api/paylinks/create ----------

async function handlePaylinkCreate(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');

  const token = readBearer(request) || extractToken(request);
  const payload = await verifyJwt(token, env?.JWT_Secret);
  if (!payload) return jsonError(401, 'unauthorized', 'Sign in first.');

  const tokenBrand = normalizeBrandCode(payload.brand_unique_code || '');
  const bodyBrand = normalizeBrandCode(body.value.brand_unique_code || '');
  const brandCode = tokenBrand || bodyBrand;
  if (!brandCode) return jsonError(400, 'missing_brand_unique_code', 'brand_unique_code is required.');
  if (bodyBrand && tokenBrand && bodyBrand !== tokenBrand) {
    return jsonError(403, 'brand_mismatch', 'The JWT does not belong to this brand.');
  }

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand_unique_code is not registered.');
  if (brand.status === 'off') return jsonError(403, 'service_suspended', 'This brand is not accepting payments right now.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  const validated = validatePaylinkPayload(body.value, brand, env);
  if (!validated.ok) return jsonError(validated.error.status, validated.error.code, validated.error.message);

  const saved = await savePaylink(env, validated.paylink);
  if (!saved.ok) return jsonError(503, saved.error, 'Paylink storage is not configured.');

  const signed = await buildPayUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: brandCode,
    linkId: validated.paylink.link_id,
    payableAmount: validated.paylink.payable_amount,
    ts: currentTimestamp(),
  });

  return jsonResponse({
    ok: true,
    link_id: validated.paylink.link_id,
    pay_url: signed.url,
    sig: signed.sig,
    ts: signed.ts,
    require_login: validated.paylink.require_login,
    product_type: validated.paylink.product_type,
    payable_amount: validated.paylink.payable_amount,
    currency: validated.paylink.currency,
  }, 201);
}


// ---------- POST /api/invoices (Step 1 -> Step 2) ----------

// The AI `?s=1` social link carries an AES-GCM `sctx` blob. It is decrypted HERE (server
// side) so the customer's chat id never appears in the public URL, and it is only trusted
// when the embedded brand code matches the invoice's brand. The merchant's
// `telegram_chat_id` stays a completely separate field.
export async function readSocialContext(env, sctx, brandCode) {
  const raw = sanitizeText(sctx, 2048);
  if (!raw) return null;
  try {
    const plain = await decryptSecret(env, raw);
    if (!plain) return null;
    const parsed = JSON.parse(plain);
    if (!parsed || typeof parsed !== 'object') return null;
    if (String(parsed.source || '') !== 'social') return null;
    if (String(parsed.brand_code || '') !== String(brandCode || '')) return null;
    const channel = String(parsed.channel || '').trim().toLowerCase();
    const chatId = String(parsed.chat_id || '').trim();
    if (!['messenger', 'instagram', 'telegram'].includes(channel) || !chatId) return null;
    return { source: 'social', channel, chat_id: chatId.slice(0, 120) };
  } catch {
    return null;
  }
}

function invoiceCorsHeaders(request, brand = null) {
  const origin = String(request.headers.get('origin') || '').trim();
  if (!origin) return {};
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return {};
    }
    const host = parsed.hostname.toLowerCase();
    const brandHost = String(brand?.hostname || '').trim().toLowerCase();
    const allowed = host === 'socialagent.site'
      || host.endsWith('.socialagent.site')
      || (brandHost && host === brandHost)
      || (Array.isArray(brand?.allowedDomains) && brand.allowedDomains.some((d) => String(d || '').toLowerCase() === host));
    if (!allowed) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, authorization',
      vary: 'Origin',
    };
  } catch {
    return {};
  }
}

async function handleInvoiceCreate(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');

  const brandCode = normalizeBrandCode(body.value.brand_unique_code || '');
  const linkId = sanitizeText(body.value.link_id, 64);
  if (!brandCode || !linkId) return jsonError(400, 'missing_fields', 'brand_unique_code and link_id are required.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  // Social context from the AI `?s=1` link (server-decrypted, brand-checked).
  const socialContext = await readSocialContext(env, body.value.sctx, brandCode);

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand_unique_code is not registered.');
  if (brand.status === 'off') return jsonError(403, 'service_suspended', 'This brand is not accepting payments right now.');
  // 3 distinct customer reports -> support-report-worker paused the brand. New payments
  // are blocked with a clean Bangla message until an admin Unpauses it.
  const pause = await readBrandPause(env, brandCode);
  if (pause.payment_paused) {
    return jsonError(403, 'payment_paused', PAYMENT_PAUSED_MESSAGE, { payment_paused: true, paused_at: pause.paused_at });
  }
  const guard = await guardCheckoutRequest(request, env, { brand, source: body.value });
  if (!guard.ok) {
    return jsonError(403, guard.error, 'This domain is not allowed for this brand.', { param: guard.param || '' });
  }

  const paylink = await readPaylink(env, brandCode, linkId);
  if (!paylink) return jsonError(404, 'paylink_not_found', 'This payment link is not active.');

  const sig = sanitizeText(body.value.sig, 128).toLowerCase();
  const ts = sanitizeText(body.value.ts, 20);
  const valid = await verifySignedLink(env.HMAC_SECRET, {
    channel: 'pay',
    brandUniqueCode: brandCode,
    recordId: linkId,
    payableAmount: paylink.payable_amount,
    sig,
    ts,
    maxAgeSeconds: 0,
  });
  if (!valid) return jsonError(403, 'invalid_signature', 'This payment link signature is not valid.');

  const fields = validateCustomerFields(paylink, body.value.fields);
  if (!fields.ok) return jsonError(fields.error.status, fields.error.code, fields.error.message);

  const customer = await resolveCustomer(request, env, brandCode, body.value.customer_token || '');
  if (paylink.require_login === true && !customer.verified) {
    return jsonError(401, 'login_required', 'Please sign in to continue with this payment link.');
  }

  const invoiceNo = createInvoiceNo();
  const stamp = currentTimestamp();
  const couponCode = sanitizeText(body.value.coupon_code, 32).toUpperCase();
  const deliveryZone = normalizeDeliveryZone(body.value.delivery_zone, paylink.delivery_fees?.custom_zones || paylink.delivery_zones?.custom_zones);
  const rawOrderItems = Array.isArray(body.value.order_items)
    ? body.value.order_items
    : (Array.isArray(body.value.items) ? body.value.items : null);

  let validatedOrderItems = [];
  let itemsTotal = 0;
  if (rawOrderItems && rawOrderItems.length > 0) {
    const checkItems = validateOrderItems(rawOrderItems, paylink.variants, paylink.payable_amount);
    if (!checkItems.ok) {
      return jsonError(400, checkItems.error, checkItems.message);
    }
    validatedOrderItems = checkItems.items;
    itemsTotal = checkItems.items_total;
  }

  // Server-side quote: browser totals/delivery fees are never trusted. A coupon is
  // re-read from KV and validated against the freshly computed subtotal.
  const requestedModeRaw = sanitizeText(body.value.payment_mode, 32).toLowerCase();
  const requestedMode = requestedModeRaw === 'full_advance' ? 'full_payment'
    : requestedModeRaw === 'partial_advance' ? 'advance_cod'
      : requestedModeRaw;
  const isPaylinkDigital = isDigitalOrCourseItem({
    productType: paylink.product_type,
    productCategory: paylink.product_category,
    courseId: paylink.course_id || '',
    itemType: paylink.item_type || '',
  });
  if (isPaylinkDigital && (requestedMode === 'advance_cod' || requestedMode === 'full_cod')) {
    return jsonError(400, 'cod_not_allowed_for_digital', 'Cash on Delivery and Advance COD are not allowed for digital or course products.');
  }
  const allowedModes = normalizePaymentModes(paylink.payment_modes, {
    productType: paylink.product_type,
    productCategory: paylink.product_category,
    courseId: paylink.course_id || '',
    itemType: paylink.item_type || '',
  });
  if (requestedMode && !allowedModes.includes(requestedMode)) {
    return jsonError(400, 'payment_mode_not_enabled', 'The selected payment mode is not enabled for this product.');
  }
  const selectedPaymentMode = isPaylinkDigital ? 'full_payment' : (requestedMode || '');
  const hasCartItems = validatedOrderItems.length > 0;
  const effectiveProductPrice = hasCartItems ? itemsTotal : paylink.payable_amount;
  const effectiveAdvanceAmount = paylink.product_type === 'physical_advance' || selectedPaymentMode === 'advance_cod'
    ? (Number(paylink.advance_amount) > 0 ? Number(paylink.advance_amount) : paylink.payable_amount)
    : 0;
  const baseQuote = hasCartItems
    ? computeOrderBreakdown({
        productCategory: paylink.product_category,
        productType: paylink.product_type,
        productPrice: effectiveProductPrice,
        directAmount: effectiveProductPrice,
        advanceAmount: effectiveAdvanceAmount,
        advanceType: paylink.advance_type || 'fixed',
        advanceValue: Number(paylink.advance_value || 0),
        paymentModes: allowedModes,
        selectedPaymentMode,
        courseId: paylink.course_id || '',
        itemType: paylink.item_type || '',
        deliveryZone: deliveryZone || paylink.delivery_zone || '',
        deliveryFees: paylink.delivery_fees || brand?.deliveryFees,
        coupon: null,
      })
    : quotePaylink({ paylink, deliveryZone, selectedPaymentMode, brand });
  let couponResult = { ok: false, coupon: null, error: '' };
  if (couponCode && paylink.coupon_enabled !== false) {
    couponResult = await readAndValidateCoupon(env.BRAND_KV, brandCode, couponCode, {
      subtotal: roundMoney(baseQuote.product_price + baseQuote.delivery_fee),
      linkId: paylink.link_id || '',
    });
    if (!couponResult.ok) {
      return jsonError(400, couponResult.error || 'invalid_coupon', couponErrorMessage(couponResult.error));
    }
  }
  const pricing = hasCartItems
    ? computeOrderBreakdown({
        productCategory: paylink.product_category,
        productType: paylink.product_type,
        productPrice: effectiveProductPrice,
        directAmount: effectiveProductPrice,
        advanceAmount: effectiveAdvanceAmount,
        advanceType: paylink.advance_type || 'fixed',
        advanceValue: Number(paylink.advance_value || 0),
        paymentModes: allowedModes,
        selectedPaymentMode,
        courseId: paylink.course_id || '',
        itemType: paylink.item_type || '',
        deliveryZone: deliveryZone || paylink.delivery_zone || '',
        deliveryFees: paylink.delivery_fees || brand?.deliveryFees,
        coupon: couponResult.ok ? couponResult.coupon : null,
      })
    : quotePaylink({
        paylink,
        deliveryZone,
        selectedPaymentMode,
        coupon: couponResult.ok ? couponResult.coupon : null,
        brand,
      });
  const now = new Date().toISOString();

  const web = await buildWebUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: brandCode,
    invoiceNo,
    payableAmount: pricing.payable_amount,
    ts: stamp,
  });
  const social = await buildSocialUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: brandCode,
    orderId: invoiceNo,
    payableAmount: pricing.payable_amount,
    ts: stamp,
  });

  const invoice = applyBreakdown({
    invoice_no: invoiceNo,
    order_id: invoiceNo,
    brand_unique_code: brandCode,
    // A social `?s=1` link carries `{ source:'social', channel, chat_id }` (decrypted
    // server-side above). A plain web checkout stays `channel: 'web'` with no chat id; the
    // merchant's `telegram_chat_id` is a completely separate field and is never reused.
    channel: socialContext ? socialContext.channel : 'web',
    ...(socialContext ? { source: 'social', chat_id: socialContext.chat_id } : {}),
    link_id: linkId,
    status: pricing.requires_payment ? 'pending' : 'confirmed',
    product_type: pricing.product_type,
    product_name: paylink.title,
    description: paylink.description || '',
    currency: paylink.currency,
    delivery_fees: paylink.delivery_fees,
    delivery_charge: pricing.delivery_fee,
    order_items: validatedOrderItems,
    advance_amount: pricing.product_type === 'physical_advance' ? pricing.payable_amount : 0,
    coupon_enabled: paylink.coupon_enabled !== false,
    customer_name: fields.values.customer_name || '',
    customer_phone: fields.values.customer_phone || '',
    customer_email: fields.values.customer_email || customer.email || '',
    customer_address: extractCustomerAddress({ ...body.value, fields: fields.values }),
    delivery_zone: deliveryZone || '',
    parcel_weight: (() => {
      const w = Number(body.value.parcel_weight ?? body.value.weight ?? paylink.parcel_weight ?? paylink.weight);
      return Number.isFinite(w) && w > 0 ? w : 0;
    })(),
    recipient_city: body.value.recipient_city ?? fields.values.recipient_city ?? paylink.recipient_city ?? '',
    recipient_zone: body.value.recipient_zone ?? fields.values.recipient_zone ?? paylink.recipient_zone ?? '',
    recipient_area: body.value.recipient_area ?? fields.values.recipient_area ?? paylink.recipient_area ?? '',
    courier_auto: resolveCourierAutoConfig({
      payload: body.value.courier_auto,
      paylink,
      brand,
    }),
    // First-party Meta cookies captured now so the server-side Purchase fired on
    // `markInvoicePaid` (often from an SMS/DO path with no browser cookies) can
    // still attach `_fbp`/`_fbc`. Empty strings when the browser sent none.
    ...(() => { const c = facebookCookiesFromRequest(request); return { _fbp: c.fbp, _fbc: c.fbc }; })(),
    fields: fields.values,
    ref: sanitizeText(body.value.ref, 200),
    require_login: paylink.require_login === true,
    // Personal MFS verification modes: the paylink wins, then the brand defaults.
    verify_phone: paylink.verify_phone === true || brand.verifyPhone === true,
    verify_trx_id: paylink.verify_trx_id === true || brand.verifyTrxId === true,
    // Which yearly bucket this invoice belongs to:
    //   'personal'    -> 7 MFS + Personal Bangla QR (counts in yearly_personal_mfs_total)
    //   'business_qr' -> Business Bangla QR only (Unlimited, never counted)
    // An explicit `method_group` / `qr_type` on the paylink wins; otherwise an invoice
    // that needs phone/TrxID verification is a personal-MFS invoice.
    method_group: normalizeMethodGroup(body.value.method_group || body.value.qr_method_group || '')
      || methodGroupForQrType(body.value.qr_type || paylink.qr_type || '')
      || normalizeMethodGroup(paylink.method_group || '')
      || ((paylink.verify_phone === true || paylink.verify_trx_id === true || brand.verifyPhone === true || brand.verifyTrxId === true)
        ? 'personal'
        : ''),
    provider: paylink.provider || (Array.isArray(brand.mfs?.providers) ? brand.mfs.providers[0] : '') || '',
    sender_phone: paylink.sender_phone || '',
    item_type: paylink.item_type || '',
    item_id: paylink.item_id || '',
    course_id: paylink.course_id || '',
    customer_token: paylink.require_login === true ? customer.token : '',
    webhook_url: paylink.webhook_url || '',
    success_url: paylink.success_url || '',
    ...(paylink.success_page && typeof paylink.success_page === 'object'
      ? { success_page: paylink.success_page }
      : {}),
    report_origin: String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, ''),
    ...(isDigitalOrder({ product_type: pricing.product_type, product_category: paylink.product_category, course_id: paylink.course_id })
      ? {
          telegram_chat_id: paylink.telegram_chat_id || '',
          drive_url: paylink.drive_url || '',
          links: { telegram_link: '', facebook_group_link: '', google_drive_link: paylink.drive_url || '' },
        }
      : {
          telegram_chat_id: '',
          drive_url: '',
          links: { telegram_link: '', facebook_group_link: '', google_drive_link: '' },
        }),
    web_ts: web.ts,
    social_ts: social.ts,
    created_at: now,
    updated_at: now,
  }, pricing);

  const saved = await saveInvoice(env, invoice);
  if (!saved.ok) return jsonError(503, saved.error, 'Invoice storage is not configured.');
  await registerPendingInvoice(env, invoice);
  // Live sync: the client's invoice_store_<n> + every open dashboard/checkout screen.
  try {
    await pushInvoiceLive(env, {
      clientId: brand.clientId || brand.brandUniqueCode,
      invoice,
      type: invoice.status === 'confirmed' ? 'cod_confirmed' : 'created',
    });
  } catch {
    // A store hiccup must never fail invoice creation.
  }

  // Full COD orders are created already confirmed: the courier is booked right now when
  // the per-product-type switch is ON, otherwise the order stays `pending_courier` and the
  // dashboard shows the 1-click "Send to Courier" button. Never blocks the order.
  let courier = null;
  if (invoice.status === 'confirmed') {
    courier = await maybeAutoBookCourier(env, invoice);
    const updatedInvoice = {
      ...invoice,
      courier,
      courier_status: courier?.status || 'pending_courier',
      updated_at: new Date().toISOString(),
    };
    try {
      await saveInvoice(env, updatedInvoice);
    } catch {
      // KV hiccup: the order itself is already stored.
    }
    try {
      await enqueueOrderNotification(env, {
        invoice: updatedInvoice,
        brand,
        courier,
        digitalAccessUrl: '',
      });
    } catch {
      // Notification errors must never block Full COD order creation.
    }
  }

  return jsonResponse({
    ok: true,
    invoice_no: invoiceNo,
    order_id: invoiceNo,
    status: invoice.status,
    requires_payment: invoice.requires_payment,
    courier_status: courier?.status || '',
    courier_tracking_code: courier?.tracking_code || '',
    product_category: invoice.product_category,
    product_type: invoice.product_type,
    delivery_zone: invoice.delivery_zone,
    delivery_fee: invoice.delivery_fee,
    delivery_charge: invoice.delivery_charge ?? invoice.delivery_fee,
    order_items: invoice.order_items || [],
    coupon_code: invoice.coupon_code,
    coupon_discount: invoice.coupon_discount,
    product_price: invoice.product_price,
    total_amount: invoice.total_amount,
    payable_amount: invoice.payable_amount,
    cod_due: invoice.cod_due,
    web_url: web.url,
    social_url: social.url,
  }, 201, invoiceCorsHeaders(request, brand));
}

// ---------- POST /api/invoices/:brand/:invoice_no/quote | /cancel ----------
// Both endpoints are protected by the same HMAC signature that opens the checkout
// page, so a customer can only edit/cancel the invoice they already hold.

async function loadSignedInvoice(request, env, segments) {
  const brandCode = normalizeBrandCode(decodeURIComponent(segments[2] || ''));
  const invoiceNo = sanitizeText(decodeURIComponent(segments[3] || ''), 128);
  if (!brandCode || !invoiceNo) {
    return { error: jsonError(400, 'missing_fields', 'brand_unique_code and invoice_no are required.') };
  }
  if (!env?.HMAC_SECRET) {
    return { error: jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.') };
  }
  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return { error: jsonError(404, 'invoice_not_found', 'This invoice does not exist.') };

  const body = await readJsonBody(request);
  if (!body.ok) return { error: jsonError(400, body.error, 'Send a valid JSON object body.') };
  const channel = body.value.channel === 'social' ? 'social' : 'web';
  const recordId = channel === 'web' ? invoice.invoice_no : (invoice.order_id || invoice.invoice_no);
  const valid = await verifySignedLink(env.HMAC_SECRET, {
    channel,
    brandUniqueCode: brandCode,
    recordId,
    payableAmount: invoice.payable_amount,
    sig: sanitizeText(body.value.sig, 128).toLowerCase(),
    ts: sanitizeText(body.value.ts, 20),
    maxAgeSeconds: 0,
  });
  if (!valid) return { error: jsonError(403, 'invalid_signature', 'This checkout link signature is not valid.') };
  return { invoice, brandCode, value: body.value };
}

async function handleInvoiceQuote(request, env) {
  const segments = new URL(request.url).pathname.replace(/^\/+/, '').split('/');
  const loaded = await loadSignedInvoice(request, env, segments);
  if (loaded.error) return loaded.error;
  const { invoice, brandCode, value } = loaded;
  if (invoice.status === 'paid') return jsonError(409, 'already_paid', 'This invoice is already paid.');
  if (invoice.status !== 'pending' && invoice.status !== 'confirmed') {
    return jsonError(409, 'invoice_closed', 'This invoice is closed.');
  }
  if (Date.now() > cancelDeadline(invoice)) {
    return jsonError(409, 'invoice_expired', 'This invoice is no longer editable.');
  }

  const deliveryZone = normalizeDeliveryZone(value.delivery_zone, invoice.delivery_fees?.custom_zones);
  const couponCode = sanitizeText(value.coupon_code, 32).toUpperCase();
  const baseQuote = computeOrderBreakdown({
    productCategory: invoice.product_category,
    productType: invoice.product_type,
    productPrice: invoice.product_price,
    deliveryZone,
    deliveryFees: invoice.delivery_fees,
    advanceAmount: invoice.advance_amount,
    directAmount: invoice.product_price,
    coupon: null,
  });
  let couponResult = { ok: false, coupon: null, error: '' };
  if (couponCode && invoice.coupon_enabled !== false) {
    couponResult = await readAndValidateCoupon(env.BRAND_KV, brandCode, couponCode, {
      subtotal: roundMoney(baseQuote.product_price + baseQuote.delivery_fee),
      linkId: invoice.link_id || '',
    });
    if (!couponResult.ok) {
      return jsonError(400, couponResult.error || 'invalid_coupon', couponErrorMessage(couponResult.error));
    }
  }
  const pricing = computeOrderBreakdown({
    productCategory: invoice.product_category,
    productType: invoice.product_type,
    productPrice: invoice.product_price,
    deliveryZone,
    deliveryFees: invoice.delivery_fees,
    advanceAmount: invoice.advance_amount,
    directAmount: invoice.product_price,
    coupon: couponResult.ok ? couponResult.coupon : null,
  });

  const stamp = currentTimestamp();
  const web = await buildWebUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: brandCode,
    invoiceNo: invoice.invoice_no,
    payableAmount: pricing.payable_amount,
    ts: stamp,
  });
  const social = await buildSocialUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: brandCode,
    orderId: invoice.order_id || invoice.invoice_no,
    payableAmount: pricing.payable_amount,
    ts: stamp,
  });
  const updated = applyBreakdown({
    ...invoice,
    web_ts: web.ts,
    social_ts: social.ts,
    coupon_enabled: invoice.coupon_enabled !== false,
  }, pricing);
  await saveInvoice(env, updated);

  return jsonResponse({
    ok: true,
    invoice_no: invoice.invoice_no,
    status: updated.status,
    breakdown: {
      product_category: pricing.product_category,
      product_type: pricing.product_type,
      product_price: pricing.product_price,
      delivery_zone: pricing.delivery_zone,
      delivery_zone_label: pricing.delivery_zone_label,
      delivery_hidden: pricing.delivery_hidden,
      delivery_fee: pricing.delivery_fee,
      coupon_code: pricing.coupon_code,
      coupon_discount: pricing.coupon_discount,
      total_amount: pricing.total_amount,
      payable_amount: pricing.payable_amount,
      cod_due: pricing.cod_due,
      requires_payment: pricing.requires_payment,
      lines: pricing.lines,
    },
    web_url: web.url,
    social_url: social.url,
    sig: web.sig,
    ts: web.ts,
  });
}

async function handleInvoiceCancel(request, env) {
  const segments = new URL(request.url).pathname.replace(/^\/+/, '').split('/');
  const loaded = await loadSignedInvoice(request, env, segments);
  if (loaded.error) return loaded.error;
  const { invoice, brandCode } = loaded;
  if (invoice.status === 'paid') return jsonError(409, 'already_paid', 'A paid invoice cannot be cancelled.');
  if (invoice.status !== 'pending') {
    return jsonResponse({ ok: true, already: true, status: invoice.status });
  }
  if (Date.now() > cancelDeadline(invoice)) {
    return jsonError(409, 'cancel_window_closed', 'The 15-minute cancel window has closed.');
  }
  const closed = await closeInvoice(env, brandCode, invoice.invoice_no, 'cancelled');
  try {
    const brand = await readBrandRecord(env, brandCode);
    await pushInvoiceLive(env, {
      clientId: brand.clientId || brand.brandUniqueCode,
      invoice: closed.invoice || { ...invoice, status: 'cancelled' },
      type: 'cancelled',
    });
  } catch {
    // A store hiccup must never fail the cancellation.
  }
  return jsonResponse({ ok: closed.ok, status: closed.invoice?.status || 'cancelled' });
}

function normalizePhoneDigits(raw) {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('01')) return digits;
  if (digits.length === 13 && digits.startsWith('8801')) return digits.slice(2);
  return '';
}

function normalizeCustomerTrxId(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').trim();
  if (cleaned.length < 6 || cleaned.length > 40) return '';
  return cleaned;
}

async function handleInvoiceStartPhoneSession(request, env) {
  const segments = new URL(request.url).pathname.replace(/^\/+/, '').split('/');
  const loaded = await loadSignedInvoice(request, env, segments);
  if (loaded.error) return loaded.error;
  const { invoice, brandCode, body } = loaded;
  if (invoice.status === 'paid') {
    return jsonResponse({ ok: true, already: true, status: 'paid', verified: true });
  }
  if (invoice.status !== 'pending') {
    return jsonError(409, 'invoice_closed', 'This invoice is no longer open for payment.');
  }
  const senderPhone = normalizePhoneDigits(body?.sender_phone || body?.sender_number || body?.phone || '');
  if (!senderPhone) {
    return jsonError(400, 'invalid_phone', 'Enter a valid 11-digit mobile number starting with 01.');
  }
  const provider = sanitizeText(String(body?.provider || 'nagad').toLowerCase(), 24) || 'nagad';
  const methodGroup = normalizeMethodGroup(body?.method_group || invoice.method_group || 'personal');
  const brand = await readBrandRecord(env, brandCode);
  const clientId = brand.clientId || brandCode;
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.startPhoneSession !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'Live payment verification is temporarily unavailable.');
  }
  const result = await stub.startPhoneSession({
    clientId,
    brandId: brandCode,
    invoiceNo: invoice.invoice_no,
    provider,
    senderPhone,
    payableAmount: Number(invoice.payable_amount || 0),
    methodGroup,
    now: Date.now(),
  });
  if (!result?.ok) {
    const status = result?.error === 'phone_verify_collision' ? 409 : 400;
    const message = result?.error === 'phone_verify_collision'
      ? 'This sender number already has an active 10-minute session for the same amount.'
      : 'Could not start the 10-minute live verification session.';
    return jsonError(status, result?.error || 'session_start_failed', message);
  }
  return jsonResponse({
    ok: true,
    matched: result.matched === true,
    verified: result.matched === true,
    status: result.matched === true ? 'paid' : 'pending',
    expires_at: result.expires_at,
    window_seconds: result.window_seconds || 600,
    payable_amount: Number(invoice.payable_amount || 0),
    sender_phone: senderPhone,
    provider,
    method_group: methodGroup,
  });
}

async function handleInvoiceVerifyTrx(request, env) {
  const segments = new URL(request.url).pathname.replace(/^\/+/, '').split('/');
  const loaded = await loadSignedInvoice(request, env, segments);
  if (loaded.error) return loaded.error;
  const { invoice, brandCode, body } = loaded;
  if (invoice.status === 'paid') {
    return jsonResponse({ ok: true, already: true, verified: true, status: 'paid' });
  }
  if (invoice.status !== 'pending') {
    return jsonError(409, 'invoice_closed', 'This invoice is no longer open for payment.');
  }
  const trxId = normalizeCustomerTrxId(body?.trx_id || body?.trxId || '');
  if (!trxId) {
    return jsonError(400, 'invalid_trx_id', 'Enter a valid Transaction ID (6–40 letters or numbers).');
  }
  const methodGroup = normalizeMethodGroup(body?.method_group || invoice.method_group || 'personal');
  const brand = await readBrandRecord(env, brandCode);
  const clientId = brand.clientId || brandCode;
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.submitTrxId !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'Payment verification is temporarily unavailable.');
  }
  const result = await stub.submitTrxId({
    clientId,
    brandId: brandCode,
    invoiceNo: invoice.invoice_no,
    trxId,
    payableAmount: Number(invoice.payable_amount || 0),
    methodGroup,
    now: Date.now(),
  });
  if (!result?.ok || !result?.verified) {
    const code = result?.error || 'trx_not_found';
    const status = code === 'duplicate_trx' ? 409 : code === 'amount_mismatch' ? 400 : 404;
    const message = code === 'duplicate_trx'
      ? 'This Transaction ID has already been used.'
      : code === 'amount_mismatch'
        ? 'The received amount is less than the amount due.'
        : 'Transaction ID not found yet. Payment remains unpaid until verified.';
    return jsonResponse({ ok: false, verified: false, status: 'pending', error: code, message }, status);
  }
  return jsonResponse({
    ok: true,
    verified: true,
    matched: true,
    status: 'paid',
    trx_id: result.trx_id || trxId,
    amount: result.amount,
  });
}

// ---------- GET /pay, /web, /social ----------

async function handleCheckoutPage(request, env, parsed) {
  const url = new URL(request.url);
  const { params } = parseQueryParams(url.search);
  const signature = readSignatureParams(params);

  const brand = await readBrandRecord(env, parsed.brandUniqueCode);
  const brandStatus = brand.registered ? brand.status : 'unregistered';
  if (brand.status === 'off') {
    return htmlResponse(
      renderErrorPage(403, 'Service Suspended', 'This brand is not accepting payments right now.'),
      403,
      { 'x-brand-status': 'off' },
    );
  }
  // Auto-paused after 3 distinct customer reports (support-report-worker). The page
  // shows the Bangla message instead of a payment form; an admin Unpause restores it.
  const brandPause = await readBrandPause(env, brand.brandUniqueCode);
  if (brandPause.payment_paused) {
    return htmlResponse(
      renderErrorPage(403, 'Payments Paused', PAYMENT_PAUSED_MESSAGE),
      403,
      { 'x-brand-status': brandStatus, 'x-payment-paused': '1' },
    );
  }
  if (!env?.HMAC_SECRET) {
    return htmlResponse(
      renderErrorPage(503, 'Checkout Unavailable', 'Signing is not configured on this checkout host.'),
      503,
      { 'x-brand-status': brandStatus },
    );
  }

  // Browser hostname allowlist: the page itself + every return/success/cancel URL must
  // belong to this brand (or a *.socialagent.site page), otherwise 403 domain_not_allowed.
  const guard = await guardCheckoutRequest(request, env, { brand, source: params });
  if (!guard.ok) {
    return htmlResponse(
      renderErrorPage(403, 'Domain Not Allowed', 'This domain is not registered for this brand.'),
      403,
      { 'x-checkout-mode': parsed.channel, 'x-brand-status': brandStatus, 'x-checkout-error': 'domain_not_allowed' },
    );
  }

  const brandCtx = {
    ...brand,
    public: publicBrand(brand, { assetsBaseUrl: assetsBase(env) }),
  };

  if (parsed.channel === 'pay') {
    const paylink = await readPaylink(env, brand.brandUniqueCode, parsed.recordId);
    if (!paylink) {
      return htmlResponse(
        renderErrorPage(404, 'Payment Link Not Found', 'This payment link does not exist or was removed.'),
        404,
        { 'x-checkout-mode': 'pay', 'x-brand-status': brandStatus },
      );
    }

    const valid = await verifySignedLink(env.HMAC_SECRET, {
      channel: 'pay',
      brandUniqueCode: brand.brandUniqueCode,
      recordId: parsed.recordId,
      payableAmount: paylink.payable_amount,
      sig: signature.sig,
      ts: signature.ts,
      maxAgeSeconds: 0,
    });
    if (!valid) {
      return htmlResponse(
        renderErrorPage(403, 'Invalid Signature', 'This payment link signature is not valid.'),
        403,
        { 'x-checkout-mode': 'pay', 'x-brand-status': brandStatus, 'x-checkout-error': 'invalid_signature' },
      );
    }

    const customer = await resolveCustomer(request, env, brand.brandUniqueCode, signature.ct);
    const loginUrl = paylink.require_login === true
      ? buildLoginUrl(env, { brand, payUrl: url.toString() })
      : '';

    if (paylink.require_login === true && !customer.verified) {
      if (!loginUrl) {
        return htmlResponse(
          renderErrorPage(400, 'Login Not Configured', 'This payment link requires login, but the brand has no registered No-Code hostname.'),
          400,
          { 'x-checkout-mode': 'pay', 'x-brand-status': brandStatus },
        );
      }
      return htmlResponse(
        renderLoginRequiredPage({ paylink: publicPaylink(paylink), brand: brandCtx, loginUrl }),
        200,
        { 'x-checkout-mode': 'pay', 'x-brand-status': brandStatus, 'x-login-required': '1' },
      );
    }

    let prefillItems = [];
    const rawCart = params.cart ? String(params.cart) : '';
    if (rawCart && Array.isArray(paylink.variants) && paylink.variants.length > 0) {
      try {
        const parsedCart = JSON.parse(rawCart);
        const checked = validateOrderItems(parsedCart, paylink.variants, paylink.payable_amount);
        if (checked.ok) prefillItems = checked.items;
      } catch {
        prefillItems = [];
      }
    }
    const prefillZone = normalizeDeliveryZone(params.zone || params.delivery_zone || paylink.delivery_zone || '', paylink.delivery_fees?.custom_zones || paylink.delivery_zones?.custom_zones);

    const body = renderStep1Page({
      paylink: publicPaylink(paylink),
      brand: brandCtx,
      signature: { sig: signature.sig, ts: signature.ts },
      ref: signature.ref,
      login: { required: paylink.require_login === true, url: loginUrl },
      customer: { email: customer.email },
      prefillItems,
      prefillZone,
      reportOrigin: String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, ''),
    });
    return htmlResponse(request.method === 'HEAD' ? '' : body, 200, {
      'x-checkout-mode': 'pay',
      'x-brand-status': brandStatus,
    });
  }

  const invoice = parsed.channel === 'web'
    ? await readInvoice(env, brand.brandUniqueCode, parsed.recordId)
    : await readInvoiceByOrder(env, brand.brandUniqueCode, parsed.recordId);
  if (!invoice) {
    return htmlResponse(
      renderErrorPage(404, 'Checkout Not Found', 'This invoice does not exist or has expired.'),
      404,
      { 'x-checkout-mode': parsed.channel, 'x-brand-status': brandStatus },
    );
  }

  const socialRecordId = invoice.order_id || invoice.invoice_no;
  const recordId = parsed.channel === 'web' ? invoice.invoice_no : socialRecordId;
  const valid = await verifySignedLink(env.HMAC_SECRET, {
    channel: parsed.channel,
    brandUniqueCode: brand.brandUniqueCode,
    recordId,
    payableAmount: invoice.payable_amount,
    sig: signature.sig,
    ts: signature.ts,
    maxAgeSeconds: 0,
  });
  if (!valid) {
    return htmlResponse(
      renderErrorPage(403, 'Invalid Signature', 'This checkout link signature is not valid.'),
      403,
      { 'x-checkout-mode': parsed.channel, 'x-brand-status': brandStatus, 'x-checkout-error': 'invalid_signature' },
    );
  }

  if (invoice.status === 'paid') {
    const digitalOrder = isDigitalOrder(invoice);
    const hostname = String(brand.hostname || '').trim();
    const isEdTechCategory = String(invoice.product_category || '').trim().toLowerCase() === 'edtech';
    const courseUrl = digitalOrder && hostname
      ? (invoice.course_id
        ? `https://${hostname}/account/course/${encodeURIComponent(invoice.course_id)}`
        : (isEdTechCategory ? `https://${hostname}/account/courses` : ''))
      : '';
    const rawDelivery = digitalOrder && invoice.delivery && typeof invoice.delivery === 'object' ? invoice.delivery : {};
    const delivery = digitalOrder
      ? {
          telegram_invite_link: String(rawDelivery.telegram_invite_link || '').trim(),
          drive_url: String(rawDelivery.drive_url || invoice.drive_url || '').trim(),
        }
      : { telegram_invite_link: '', drive_url: '' };
    const externalUrl = digitalOrder
      ? String(
          delivery.telegram_invite_link
          || delivery.drive_url
          || invoice.success_url
          || '',
        ).trim()
      : String(invoice.success_url || '').trim();
    // No-Code EdTech -> straight into /account/course/:id (or /account/courses); external
    // digital delivery -> client's link / one-time Telegram invite. Physical orders NEVER
    // expose or redirect to Telegram/Drive digital delivery links. A stored URL that is not
    // on the brand's registered domain is NEVER followed (open-redirect guard).
    const externalAllowed = externalUrl ? await isAllowedRedirect(env, brand, externalUrl) : false;
    const redirectUrl = courseUrl || (externalAllowed ? externalUrl : '');
    const body = renderPaidPage({
      invoice: {
        ...invoice,
        delivery,
        public: publicInvoice(invoice),
        course_url: courseUrl,
        redirect_url: redirectUrl,
      },
      brand: brandCtx,
      reportOrigin: String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, ''),
    });
    return htmlResponse(request.method === 'HEAD' ? '' : body, 200, {
      'x-checkout-mode': parsed.channel,
      'x-brand-status': brandStatus,
      'x-invoice-status': 'paid',
    });
  }

  if (invoice.status === 'cancelled' || invoice.status === 'expired') {
    const body = renderClosedPage({
      invoice: { ...invoice, public: publicInvoice(invoice) },
      brand: brandCtx,
      reportOrigin: String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, ''),
    });
    return htmlResponse(request.method === 'HEAD' ? '' : body, 200, {
      'x-checkout-mode': parsed.channel,
      'x-brand-status': brandStatus,
      'x-invoice-status': invoice.status,
    });
  }

  const [mfs, web, social, payMethodDoc, banglaQrRaw] = await Promise.all([
    readMfsStatus(env, brand.brandUniqueCode, Date.now(), brand.clientId),
    buildWebUrl(env, env.HMAC_SECRET, {
      brandUniqueCode: brand.brandUniqueCode,
      invoiceNo: invoice.invoice_no,
      payableAmount: invoice.payable_amount,
      ts: invoice.web_ts || currentTimestamp(),
    }),
    buildSocialUrl(env, env.HMAC_SECRET, {
      brandUniqueCode: brand.brandUniqueCode,
      orderId: socialRecordId,
      payableAmount: invoice.payable_amount,
      ts: invoice.social_ts || currentTimestamp(),
    }),
    readPayMethodConfig(env),
    readBrandKvJson(env, `${BANGLA_QR_KV_PREFIX}${brand.brandUniqueCode}`),
  ]);
  const banglaQr = publicBanglaQrConfig(banglaQrRaw, {
    mfsProviders: publicMfsProviders(mfs?.providers),
  });

  const body = renderStep2Page({
    invoice: { ...invoice, public: publicInvoice(invoice) },
    brand: brandCtx,
    mfs,
    banglaQr,
    webUrl: web.url,
    socialUrl: social.url,
    initialStep: signature.step,
    assetsBase: assetsBase(env),
    action: { channel: parsed.channel, sig: signature.sig, ts: signature.ts },
    guides: buildPaymentGuides(payMethodDoc),
    support: {
      report_origin: String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, ''),
      report_url: supportBase(env, '/api/support/report'),
      call_page_url: supportBase(env, `/api/support-call/page?invoice_id=${encodeURIComponent(invoice.invoice_no)}`),
    },
  });
  return htmlResponse(request.method === 'HEAD' ? '' : body, 200, {
    'x-checkout-mode': parsed.channel,
    'x-brand-status': brandStatus,
    'x-invoice-status': invoice.status,
    'x-step': signature.step === 'gateways' ? 'gateways' : 'summary',
  });
}



// ---------- JSON endpoints ----------

async function handleSession(request, env) {
  const token = readBearer(request) || extractToken(request);
  const payload = await verifyJwt(token, env?.JWT_Secret);
  if (!payload) return jsonError(401, 'unauthorized', 'No active customer session.');
  return jsonResponse({
    ok: true,
    email: payload.sub,
    brand_unique_code: payload.brand_unique_code || '',
  });
}

async function handleInvoiceStatus(request, env) {
  const url = new URL(request.url);
  const segments = url.pathname.replace(/^\/+/, '').split('/');
  const brandCode = normalizeBrandCode(decodeURIComponent(segments[2] || ''));
  const invoiceNo = sanitizeText(decodeURIComponent(segments[3] || ''), 128);
  if (!brandCode || !invoiceNo) return jsonError(400, 'missing_fields', 'brand_unique_code and invoice_no are required.');

  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return jsonError(404, 'invoice_not_found', 'This invoice does not exist.');

  const channel = url.searchParams.get('channel') === 'social' ? 'social' : 'web';
  const recordId = channel === 'web' ? invoice.invoice_no : (invoice.order_id || invoice.invoice_no);
  const valid = await verifySignedLink(env?.HMAC_SECRET, {
    channel,
    brandUniqueCode: brandCode,
    recordId,
    payableAmount: invoice.payable_amount,
    sig: sanitizeText(url.searchParams.get('sig') || '', 128),
    ts: sanitizeText(url.searchParams.get('ts') || '', 20),
    maxAgeSeconds: 0,
  });
  if (!valid) return jsonError(403, 'invalid_signature', 'This status link signature is not valid.');

  return jsonResponse({
    ok: true,
    invoice_no: invoice.invoice_no,
    status: invoice.status,
    requires_payment: invoice.requires_payment !== false,
    payable_amount: invoice.payable_amount,
    paid_at: invoice.paid_at || '',
  });
}

// POST /api/internal/brand-invoices/sync — called by apiworker through the
// CHECKOUT_WORKER service binding. Authenticated with the brand's own api_key, so the
// dashboard list + 15-minute expiry also cover invoices created by the JSON API.
async function handleInternalInvoiceSync(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');
  const invoice = body.value?.invoice && typeof body.value.invoice === 'object' ? body.value.invoice : null;
  const brandCode = normalizeBrandCode(invoice?.brand_unique_code || '');
  const invoiceNo = sanitizeText(invoice?.invoice_no || '', 128);
  if (!brandCode || !invoiceNo) {
    return jsonError(400, 'missing_fields', 'invoice.brand_unique_code and invoice.invoice_no are required.');
  }

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand_unique_code is not registered.');
  const token = readBearer(request);
  if (!brand.apiKey || !token || !timingSafeEqualText(token, brand.apiKey)) {
    return jsonError(401, 'unauthorized', 'A valid brand api key is required.');
  }

  const normalized = { ...invoice, brand_unique_code: brandCode, invoice_no: invoiceNo };
  const [summary, pending] = await Promise.all([
    syncBrandInvoice(env, normalized),
    registerPendingInvoice(env, normalized),
  ]);
  try {
    await pushInvoiceLive(env, {
      clientId: brand.clientId || brand.brandUniqueCode,
      invoice: normalized,
      type: 'updated',
    });
  } catch {
    // Live sync is best-effort; the JSON API response stays authoritative.
  }
  return jsonResponse({ ok: summary.ok !== false, synced: summary, pending }, summary.ok === false ? 503 : 200);
}

// GET /api/mfs/status?client_id=...&brand_id=...   (or ?brand=<code>)
// One call per Step 3 "Personal MFS" selection — never polled.
async function handleMfsStatus(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand_id') || url.searchParams.get('brand') || '');
  const clientParam = sanitizeText(url.searchParams.get('client_id') || '', 80);
  if (!brandCode) return jsonError(400, 'missing_brand_unique_code', 'brand_id is required.');
  let clientId = clientParam;
  if (!clientId) {
    const brand = await readBrandRecord(env, brandCode);
    clientId = brand.clientId || brandCode;
  }
  const status = await readMfsStatus(env, brandCode, Date.now(), clientId);
  return jsonResponse({
    ok: true,
    client_id: clientId,
    brand_id: brandCode,
    brand_unique_code: brandCode,
    ...status,
  });
}

// The old per-brand forwarder token is gone: the Android app now authenticates the
// WebSocket with its dashboard JWT and signs every frame with its own `hmac_secret`.
async function handleMfsToken() {
  return jsonError(
    410,
    'mfs_token_retired',
    'Forwarder tokens were replaced by the signed /ws/mfs connection. Connect with your dashboard JWT and sign every frame with your hmac_secret.',
  );
}

// ---------- platform billing SMS routing (Super Admin ON/OFF) ----------
//
// `platform_billing_brand_id` is stored in `platform:pay-methods` by the Super Admin
// panel. An SMS for THAT brand is never matched against a normal client's Personal MFS
// invoices: after the HMAC check it goes straight to billingworker's
// `/internal/billing/sms-match`, which only a service binding/HMAC caller can reach.

const PLATFORM_PAY_METHODS_KEY = 'platform:pay-methods';

async function readPlatformBillingBrand(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.get !== 'function') return '';
  try {
    const raw = await kv.get(PLATFORM_PAY_METHODS_KEY);
    const doc = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return String(doc?.platform_billing_brand_id || '').trim();
  } catch {
    return '';
  }
}

async function readClientHmacSecret(env, clientId) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const id = String(clientId || '').trim();
  if (!kv || !id) return '';
  try {
    const raw = await kv.get(`client:${id}:secret`);
    const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return typeof parsed?.hmac_secret === 'string' ? parsed.hmac_secret.trim() : '';
  } catch {
    return '';
  }
}

async function verifyPlatformBillingSms(env, { brandCode, clientId, deviceId, sms, signature, timestamp }) {
  if (!signature || !timestamp) return false;
  const ts = normalizeMfsTimestamp(timestamp);
  if (!ts || Math.abs(Date.now() - ts) > 5 * 60 * 1000) return false;
  const secret = await readClientHmacSecret(env, clientId);
  if (secret) {
    const text = smsSigningText({
      clientId,
      brandId: brandCode,
      deviceId,
      timestamp,
      provider: sms.provider,
      senderPhone: sms.sender_phone,
      amount: sms.amount,
      trxId: sms.trx_id,
    });
    if (await verifyMfsSignature(secret, text, signature)) return true;
  }
  if (env?.HMAC_SECRET) {
    const legacy = await verifyCheckoutSignature(
      { channel: 'sms', brandUniqueCode: brandCode, recordId: sms.trx_id, payableAmount: sms.amount, ts: timestamp },
      signature,
      env.HMAC_SECRET,
      { maxAgeSeconds: 300 },
    );
    if (legacy) return true;
  }
  return false;
}

async function forwardPlatformBillingSms(env, { brandCode, clientId, sms }) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    `billing-sms|${brandCode}|${sms.sender_phone}|${sms.amount}|${sms.trx_id}|${ts}`,
  );
  const body = JSON.stringify({
    brand_unique_code: brandCode,
    client_id: clientId,
    sender_phone: sms.sender_phone,
    amount: sms.amount,
    trx_id: sms.trx_id,
    provider: sms.provider,
    ts,
    signature,
  });
  const target = env?.BILLING_WORKER;
  try {
    const response = target && typeof target.fetch === 'function'
      ? await target.fetch(new Request('https://billingworker/internal/billing/sms-match', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }))
      : await fetch('https://billing.socialagent.site/internal/billing/sms-match', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const json = await response.json().catch(() => ({}));
    return jsonResponse({ ...json, forwarded: 'platform_billing' }, response.status);
  } catch (error) {
    return jsonError(502, 'billing_forward_failed', 'The platform billing worker could not be reached.', {
      reason: String(error?.message || error).slice(0, 120),
    });
  }
}

// Backup path for the Android forwarder: signed HMAC POST.
//   1. Preferred: per-client HMAC over the canonical sms signing text (`hmac_secret`).
//   2. Legacy:    global HMAC_SECRET channel "sms" (brand scoped), verified in the Worker.
// Matching happens in ClientMfsObject, exactly like the WebSocket path.
async function handleSmsForwarder(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');
  const value = body.value;

  const brandCode = normalizeBrandCode(value.brand_unique_code || value.brand_id || value.brand || '');
  const trxId = sanitizeText(value.trx_id || value.trxId, 64);
  if (!brandCode || !trxId) return jsonError(400, 'missing_fields', 'brand_unique_code and trx_id are required.');

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand_unique_code is not registered.');

  const clientId = sanitizeText(value.client_id, 80) || brand.clientId || brandCode;
  const deviceId = sanitizeText(value.device_id, 80);
  const sms = {
    provider: sanitizeText(value.provider, 32),
    sender_phone: sanitizeText(value.sender_phone || value.senderNumber || value.sender_number, 32),
    amount: value.amount,
    trx_id: trxId,
  };
  const signature = sanitizeText(request.headers.get('x-sa-signature') || value.signature || '', 128);
  const timestamp = value.timestamp || request.headers.get('x-sa-timestamp') || '';
  const token = readBearer(request) || sanitizeText(value.token || request.headers.get('x-forwarder-token') || '', 2048);

  // Super Admin platform billing brand: verify the same HMAC, then route the SMS to
  // billingworker. A normal client can never mark its own platform invoice paid.
  const platformBillingBrand = await readPlatformBillingBrand(env);
  if (platformBillingBrand && platformBillingBrand === brandCode) {
    const verified = await verifyPlatformBillingSms(env, {
      brandCode, clientId, deviceId, sms, signature, timestamp,
    });
    if (!verified) return jsonError(401, 'unauthorized', 'Sign the SMS payload with the client hmac_secret.');
    return forwardPlatformBillingSms(env, { brandCode, clientId, sms });
  }

  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.handleSms !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }

  if (signature && timestamp) {
    const result = await stub.handleSms({ clientId, brandId: brandCode, deviceId, sms, signature, timestamp, token });
    if (result?.ok || (result?.error && result.error !== 'invalid_signature')) {
      return jsonResponse({ ok: Boolean(result?.ok), ...result });
    }
  }

  // Legacy global HMAC_SECRET signature (brand scoped, channel "sms").
  if (signature && timestamp && env?.HMAC_SECRET) {
    const legacy = await verifyCheckoutSignature(
      { channel: 'sms', brandUniqueCode: brandCode, recordId: trxId, payableAmount: value.amount, ts: timestamp },
      signature,
      env.HMAC_SECRET,
      { maxAgeSeconds: 300 },
    );
    if (legacy && typeof stub.handleSmsTrusted === 'function') {
      const result = await stub.handleSmsTrusted({ clientId, brandId: brandCode, deviceId, sms });
      return jsonResponse({ ok: Boolean(result?.ok), ...result });
    }
  }

  return jsonError(401, 'unauthorized', 'Sign the SMS payload with the client hmac_secret.');
}

// GET /ws/mfs?client_id=...&brand_id=...&device_id=...&token=<dashboard JWT>
async function handleMfsWebSocket(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand_id') || url.searchParams.get('brand') || '');
  const clientParam = sanitizeText(url.searchParams.get('client_id') || '', 80);
  if (!brandCode && !clientParam) {
    return jsonError(400, 'missing_client_id', 'client_id and brand_id are required.');
  }
  let clientId = clientParam;
  if (!clientId) {
    const brand = await readBrandRecord(env, brandCode);
    clientId = brand.clientId || brandCode;
  }
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.fetch !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  return stub.fetch(request);
}

// GET /ws/checkout/:invoice_no — the customer's page listens for `{ message: "Paid!" }`.
async function handleCheckoutWebSocket(request, env) {
  const url = new URL(request.url);
  const invoiceNo = sanitizeText(decodeURIComponent(url.pathname.slice('/ws/checkout/'.length)), 128);
  if (!invoiceNo) return jsonError(400, 'missing_invoice_no', 'invoice_no is required.');
  const brandCode = normalizeBrandCode(url.searchParams.get('brand_id') || url.searchParams.get('brand') || '');
  let clientId = sanitizeText(url.searchParams.get('client_id') || '', 80);
  if (!clientId && brandCode) {
    const brand = await readBrandRecord(env, brandCode);
    clientId = brand.clientId || brandCode;
  }
  if (!clientId) return jsonError(400, 'missing_client_id', 'client_id or brand_id is required.');
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.fetch !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  return stub.fetch(request);
}

// GET /api/brand-invoices?brand=<code> — JWT_Secret verified, owner scoped.
async function handleBrandInvoices(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_id') || '');
  if (!brandCode) return jsonError(400, 'missing_brand_unique_code', 'brand is required.');

  const token = readBearer(request) || extractToken(request);
  const payload = await verifyJwt(token, env?.JWT_Secret);
  if (!payload) return jsonError(401, 'unauthorized', 'Sign in first.');

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand_unique_code is not registered.');

  const tokenBrand = normalizeBrandCode(payload.brand_unique_code || '');
  const tokenClient = sanitizeText(payload.client_id || '', 80);
  const ownsBrand = Boolean(tokenBrand && tokenBrand === brandCode);
  const ownsClient = Boolean(tokenClient && brand.clientId && tokenClient === brand.clientId);
  if (!ownsBrand && !ownsClient) {
    return jsonError(403, 'forbidden', 'This brand does not belong to this session.');
  }

  const result = await readBrandInvoices(env, brandCode, {
    status: sanitizeText(url.searchParams.get('status') || '', 16).toLowerCase(),
    limit: Number(url.searchParams.get('limit') || 100),
  });
  if (!result.ok) return jsonError(503, result.error, 'The brand invoice store is unavailable.');
  return jsonResponse({ ok: true, brand_unique_code: brandCode, invoices: result.invoices });
}


// POST/GET /internal/telesales/call-logs — HMAC-signed accessmaintainworker proxy.
// Call history stays inside ClientMfsObject (the client's permanent DO); this
// Worker never reads Neon and never exposes the DO to the browser.
async function handleInternalTelesalesCallLogs(request, env) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  let body = null;
  if (method === 'POST') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return jsonError(400, parsed.error || 'invalid_json', 'Send a valid JSON object body.');
    body = parsed.value;
  }
  const clientId = sanitizeText(body?.client_id || url.searchParams.get('client_id') || '', 120);
  const brandId = sanitizeText(body?.brand_id || url.searchParams.get('brand_id') || '', 64);
  const invoiceNo = sanitizeText(body?.invoice_no || url.searchParams.get('invoice_no') || '', 128);
  const ts = sanitizeText(request.headers.get('x-access-ts') || body?.ts || '', 20);
  const signature = sanitizeText(request.headers.get('x-access-signature') || body?.signature || '', 128).toLowerCase();
  if (!clientId || !brandId || !invoiceNo) {
    return jsonError(400, 'missing_fields', 'client_id, brand_id and invoice_no are required.');
  }
  const expected = await hmacSha256Hex(secret, `telesales-calls|${method}|${clientId}|${brandId}|${invoiceNo}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The call-log signature is not valid.');
  }
  const stamp = Number(ts);
  if (!Number.isInteger(stamp) || Math.abs(Math.floor(Date.now() / 1000) - stamp) > 900) {
    return jsonError(401, 'expired_signature', 'The call-log signature has expired.');
  }
  const namespace = env?.CLIENT_MFS_OBJECT;
  if (!namespace || typeof namespace.idFromName !== 'function') {
    return jsonError(503, 'object_unavailable', 'The client call-log store is not configured.');
  }
  const stub = namespace.get(namespace.idFromName(clientId));
  if (method === 'GET') {
    const result = await stub.listCallLogs({ invoiceNo, brandId });
    if (!result?.ok) return jsonError(400, result?.error || 'call_log_failed', 'The call history could not be loaded.');
    return jsonResponse({ ok: true, logs: result.logs });
  }
  const result = await stub.addCallLog({
    brandId,
    invoiceNo,
    memberEmail: body.member_email,
    memberName: body.member_name,
    callStatus: body.call_status,
    calledPhone: body.called_phone,
    callNote: body.call_note,
    followUpAt: body.follow_up_at,
    calledAt: body.called_at,
  });
  if (!result?.ok) return jsonError(400, result?.error || 'call_log_failed', 'The call history could not be saved.');
  // Live sync: every open TeleSales panel sees the new call log immediately.
  try {
    await pushLive(env, {
      clientId,
      kind: 'invoice',
      event: {
        type: 'invoice.call_log',
        invoice_no: invoiceNo,
        brand_id: brandId,
        call_log: result.log,
      },
    });
  } catch {
    // A live-push failure must never fail the saved call log.
  }
  return jsonResponse({ ok: true, log: result.log }, 201);
}

// GET  /internal/mfs/status   ?client_id=&brand_id=&device_id=
// POST /internal/mfs/device   { action: "register"|"deactivate", client_id, brand_id,
//                               device_id, numbers? }
//
// authworker -> ClientMfsObject bridge (HMAC-SHA256 with the shared HMAC_SECRET). The
// dashboard / Android app never reaches this route: authworker verifies the caller's JWT
// first, so `MAX_DEVICES_PER_BRAND` and the live heartbeat state are read from the same
// Durable Object that receives the forwarder heartbeats.
async function handleInternalMfsDevice(request, env) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  let body = null;
  if (method === 'POST') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return jsonError(400, parsed.error || 'invalid_json', 'Send a valid JSON object body.');
    body = parsed.value;
  }
  const action = method === 'GET'
    ? 'status'
    : sanitizeText(body?.action || 'register', 16).toLowerCase();
  if (!MFS_DEVICE_ACTIONS.includes(action)) {
    return jsonError(400, 'invalid_action', 'action must be register or deactivate.');
  }
  const clientId = sanitizeText(body?.client_id || url.searchParams.get('client_id') || '', 120);
  const brandId = sanitizeText(body?.brand_id || url.searchParams.get('brand_id') || '', 128);
  const deviceId = sanitizeText(body?.device_id || url.searchParams.get('device_id') || '', 64);
  if (!clientId || !brandId) {
    return jsonError(400, 'missing_fields', 'client_id and brand_id are required.');
  }
  if (action !== 'status' && !deviceId) {
    return jsonError(400, 'missing_device_id', 'device_id is required.');
  }
  const ts = sanitizeText(request.headers.get('x-access-ts') || body?.ts || '', 20);
  const signature = sanitizeText(request.headers.get('x-access-signature') || body?.signature || '', 128).toLowerCase();
  const expected = await hmacSha256Hex(
    secret,
    mfsDeviceSignatureText(action, clientId, brandId, deviceId, ts),
  );
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The device request signature is not valid.');
  }
  const stamp = Number(ts);
  if (!Number.isInteger(stamp) || Math.abs(Math.floor(Date.now() / 1000) - stamp) > MFS_DEVICE_SIGNATURE_TTL_SECONDS) {
    return jsonError(401, 'expired_signature', 'The device request signature has expired.');
  }

  const namespace = env?.CLIENT_MFS_OBJECT;
  if (!namespace || typeof namespace.idFromName !== 'function') {
    return jsonError(503, 'object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  const stub = namespace.get(namespace.idFromName(clientId));

  if (action === 'status') {
    if (typeof stub?.status !== 'function') {
      return jsonError(503, 'object_unavailable', 'The Personal MFS Durable Object is not configured.');
    }
    const status = await stub.status({ brandId });
    return jsonResponse({ ok: true, client_id: clientId, brand_id: brandId, ...status });
  }

  if (action === 'register') {
    if (typeof stub?.registerDeviceTrusted !== 'function') {
      return jsonError(503, 'object_unavailable', 'The Personal MFS Durable Object is not configured.');
    }
    const result = await stub.registerDeviceTrusted({
      clientId,
      brandId,
      deviceId,
      numbers: Array.isArray(body?.numbers) ? body.numbers : [],
    });
    return jsonResponse({ ok: Boolean(result?.ok), ...result }, result?.ok ? 200 : 409);
  }

  if (typeof stub?.deactivateDevice !== 'function') {
    return jsonError(503, 'object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  const result = await stub.deactivateDevice({ clientId, brandId, deviceId });
  return jsonResponse({ ok: Boolean(result?.ok), ...result }, result?.ok ? 200 : 409);
}


// ---------- auto-sharded invoice / inventory stores + live WebSocket ----------

// POST/GET /internal/store/:kind — HMAC-signed accessmaintainworker bridge.
// The TeleSales panel reads invoices from the client's Durable Objects here
// instead of Neon; the HMAC text is `store|<METHOD>|<client_id>|<kind>|<ts>`.
async function handleInternalStore(request, env) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const kind = normalizeKind(url.pathname.split('/').pop());
  if (!kind) return jsonError(400, 'invalid_kind', 'kind must be invoice or inventory.');
  let body = null;
  if (method === 'POST') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return jsonError(400, parsed.error || 'invalid_json', 'Send a valid JSON object body.');
    body = parsed.value;
  }
  const clientId = sanitizeText(body?.client_id || url.searchParams.get('client_id') || '', 120);
  if (!clientId) return jsonError(400, 'missing_client_id', 'client_id is required.');
  const ts = sanitizeText(request.headers.get('x-access-ts') || body?.ts || '', 20);
  const signature = sanitizeText(request.headers.get('x-access-signature') || body?.signature || '', 128).toLowerCase();
  const expected = await hmacSha256Hex(secret, storeSignatureText(method, clientId, kind, ts));
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The store signature is not valid.');
  }
  const stamp = Number(ts);
  if (!Number.isInteger(stamp) || Math.abs(Math.floor(Date.now() / 1000) - stamp) > 900) {
    return jsonError(401, 'expired_signature', 'The store signature has expired.');
  }

  if (method === 'GET') {
    const result = await readShardRecords(env, {
      kind,
      clientId,
      brandId: sanitizeText(url.searchParams.get('brand_id') || '', 120),
      limit: Number(url.searchParams.get('limit') || 100),
    });
    if (!result.ok) return jsonError(503, result.error || 'store_unavailable', 'The store is unavailable.');
    return jsonResponse({ ok: true, kind, records: result.rows, manifest: result.manifest });
  }

  const record = body?.record && typeof body.record === 'object' ? body.record : null;
  if (!record) return jsonError(400, 'missing_record', 'record is required.');
  const result = await writeShardRecord(env, { kind, clientId, record });
  if (!result.ok) return jsonError(503, result.error || 'store_write_failed', 'The record could not be stored.');
  await pushLive(env, { clientId, kind, event: { type: `${kind}.updated`, record } });
  return jsonResponse({ ok: true, kind, ...result }, 201);
}

// GET /ws/live?client_id=&token=&scope=invoice|inventory — Hibernatable WebSocket.
// The socket is opened on `<kind>_store_1`, which is never deleted, so a shard
// rollover never disconnects an open dashboard or checkout page.
async function handleLiveWebSocket(request, env) {
  const url = new URL(request.url);
  const kind = normalizeKind(url.searchParams.get('scope') || url.searchParams.get('kind')) || 'invoice';
  const clientId = sanitizeText(url.searchParams.get('client_id') || '', 120);
  if (!clientId) return jsonError(400, 'missing_client_id', 'client_id is required.');
  const token = readBearer(request)
    || sanitizeText(url.searchParams.get('token') || '', 4096)
    || extractToken(request);
  const payload = await verifyJwt(token, env?.JWT_Secret);
  if (!payload) return jsonError(401, 'unauthorized', 'Sign in first.');
  const tokenClient = sanitizeText(payload.client_id || payload.profile_id || '', 120);
  if (!tokenClient || tokenClient !== clientId) {
    return jsonError(403, 'client_mismatch', 'This live channel belongs to another client.');
  }
  const stub = liveStub(env, kind, clientId);
  if (!stub || typeof stub.fetch !== 'function') {
    return jsonError(503, 'live_store_unavailable', 'The live store is not configured.');
  }
  return stub.fetch(request);
}

// ---------- Bangla QR: Personal / Business + before-scan 10-minute lock ----------

const BANGLA_QR_KV_PREFIX = 'bangla_qr:';

async function readBrandKvJson(env, key) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function') return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

// GET /api/bangla-qr/config?brand=<brand_unique_code>
// Public: only enabled QR types with a real uploaded image, plus the client's
// `enabled: true` MFS logos. Never a secret and never a Copy Address field.
async function handleBanglaQrConfig(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_id') || '');
  if (!brandCode) return jsonError(400, 'missing_brand', 'brand is required.');
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand is not registered.');
  const raw = await readBrandKvJson(env, `${BANGLA_QR_KV_PREFIX}${brandCode}`);
  const { providers } = await readMfsProviders(env);
  // `publicMfsProviders()` is the public ARRAY shape `publicBanglaQrConfig` expects
  // (`{ providers: [{ provider, label, enabled }], enabled_ids }`). Passing the internal
  // keyed object here used to silently drop every logo (`mfs_providers: []`).
  return jsonResponse({
    ok: true,
    brand_unique_code: brandCode,
    ...publicBanglaQrConfig(raw, { mfsProviders: publicMfsProviders(providers) }),
  });
}

// POST /api/bangla-qr/lock
// The customer submits their own sender number BEFORE scanning/downloading. The
// `(brand_id, qr_type, sender_number)` triple is locked for 10 minutes; a duplicate
// request is `409 number_locked` until the lock expires or is cancelled.
async function handleBanglaQrLock(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');
  const value = body.value;
  const brandCode = normalizeBrandCode(value.brand_unique_code || value.brand_id || value.brand || '');
  const qrType = normalizeQrType(value.qr_type || value.type || '');
  const senderNumber = normalizeSenderNumber(value.sender_number || value.senderNumber || '');
  if (!brandCode || !qrType || !senderNumber) {
    return jsonError(400, 'missing_fields', 'brand_unique_code, qr_type and sender_number are required.');
  }
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand is not registered.');

  const raw = await readBrandKvJson(env, `${BANGLA_QR_KV_PREFIX}${brandCode}`);
  const config = normalizeBanglaQrConfig(raw);
  const entry = config[qrType];
  if (!entry?.enabled || !entry?.qr_image_url) {
    return jsonError(404, 'qr_type_disabled', 'This Bangla QR type is not enabled for this brand.');
  }
  const clientId = sanitizeText(value.client_id, 80) || brand.clientId || brandCode;
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.lockQrNumber !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  const result = await stub.lockQrNumber({
    clientId,
    brandId: brandCode,
    qrType,
    senderNumber,
    amount: value.amount,
  });
  if (!result?.ok) {
    return jsonResponse({
      ok: false,
      error: result?.error || 'number_locked',
      message: 'This sender number is locked for another QR payment. Try again after the 10-minute lock or cancel it.',
      lock: result?.lock || null,
    }, result?.error === 'number_locked' ? 409 : 400);
  }
  const { providers } = await readMfsProviders(env);
  return jsonResponse({
    ok: true,
    brand_unique_code: brandCode,
    qr_type: qrType,
    qr_image_url: entry.qr_image_url,
    limits: entry.limits,
    lock: result.lock,
    lock_minutes: 10,
    mfs_providers: publicBanglaQrConfig(raw, { mfsProviders: publicMfsProviders(providers) }).mfs_providers,
  }, 201);
}

async function handleBanglaQrRelease(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');
  const value = body.value;
  const brandCode = normalizeBrandCode(value.brand_unique_code || value.brand_id || value.brand || '');
  const qrType = normalizeQrType(value.qr_type || value.type || '');
  const senderNumber = normalizeSenderNumber(value.sender_number || value.senderNumber || '');
  if (!brandCode || !qrType || !senderNumber) {
    return jsonError(400, 'missing_fields', 'brand_unique_code, qr_type and sender_number are required.');
  }
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand is not registered.');
  const clientId = sanitizeText(value.client_id, 80) || brand.clientId || brandCode;
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.releaseQrNumber !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  const result = await stub.releaseQrNumber({ clientId, brandId: brandCode, qrType, senderNumber });
  return jsonResponse({ ok: Boolean(result?.ok), error: result?.error || '' }, result?.ok ? 200 : 409);
}

async function handleBanglaQrLockStatus(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_id') || '');
  const qrType = normalizeQrType(url.searchParams.get('qr_type') || '');
  const senderNumber = normalizeSenderNumber(url.searchParams.get('sender_number') || '');
  if (!brandCode || !qrType || !senderNumber) {
    return jsonError(400, 'missing_fields', 'brand, qr_type and sender_number are required.');
  }
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return jsonError(404, 'unknown_brand', 'This brand is not registered.');
  const clientId = sanitizeText(url.searchParams.get('client_id') || '', 80) || brand.clientId || brandCode;
  const stub = clientMfsStub(env, clientId);
  if (!stub || typeof stub.qrLockStatus !== 'function') {
    return jsonError(503, 'mfs_object_unavailable', 'The Personal MFS Durable Object is not configured.');
  }
  const result = await stub.qrLockStatus({ brandId: brandCode, qrType, senderNumber });
  return jsonResponse({ ok: true, locked: result?.locked === true, lock: result?.lock || null });
}

async function readGatewayPayload(request) {
  const url = new URL(request.url);
  const out = {};
  for (const [k, v] of url.searchParams.entries()) out[k] = v;
  if (request.method.toUpperCase() !== 'POST') return out;
  const ct = String(request.headers.get('content-type') || '').toLowerCase();
  try {
    if (ct.includes('application/json')) {
      const json = await request.json();
      if (json && typeof json === 'object') Object.assign(out, json);
    } else if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
      const form = await request.formData();
      for (const [k, v] of form.entries()) out[k] = String(v);
    } else {
      const text = await request.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object') Object.assign(out, parsed);
        } catch {
          const sp = new URLSearchParams(text);
          for (const [k, v] of sp.entries()) out[k] = v;
        }
      }
    }
  } catch {
    // Keep query params only.
  }
  return out;
}

function redirect303(location) {
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store' },
  });
}

// POST /api/gateway/:provider/init — initiates local BD or international gateway session.
async function handleGatewayInit(request, env, providerRaw) {
  const provider = normalizeHostedPgwId(providerRaw);
  if (!provider) return jsonError(400, 'invalid_gateway', 'Unsupported payment gateway.');
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON object body.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  const brandCode = normalizeBrandCode(body.value.brand_unique_code || '');
  const invoiceNo = sanitizeText(body.value.invoice_no || '', 128);
  const channel = body.value.channel === 'social' ? 'social' : 'web';
  const sig = sanitizeText(body.value.sig || '', 128).toLowerCase();
  const ts = sanitizeText(body.value.ts || '', 20);
  if (!brandCode || !invoiceNo || !sig || !ts) {
    return jsonError(400, 'missing_fields', 'Signed invoice parameters are required.');
  }

  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return jsonError(404, 'invoice_not_found', 'This invoice does not exist.');

  const recordId = channel === 'web' ? invoice.invoice_no : (invoice.order_id || invoice.invoice_no);
  const valid = await verifySignedLink(env.HMAC_SECRET, {
    channel,
    brandUniqueCode: brandCode,
    recordId,
    payableAmount: invoice.payable_amount,
    sig,
    ts,
    maxAgeSeconds: 0,
  });
  if (!valid) return jsonError(403, 'invalid_signature', 'This checkout link signature is not valid.');

  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered || brand.status === 'off') {
    return jsonError(403, 'service_suspended', 'This brand is not accepting payments right now.');
  }

  const checkoutOrigin = resolveCheckoutOrigin(request, env);
  const clientIp = sanitizeText(request.headers.get('cf-connecting-ip') || '127.0.0.1', 64);
  const result = normalizeInternationalPgwId(provider)
    ? await initiateInternationalGatewayPayment(env, {
      provider,
      invoice,
      brand,
      checkoutOrigin,
      channel,
      sig,
      ts,
    })
    : await initiateLocalGatewayPayment(env, {
      provider,
      invoice,
      brand,
      checkoutOrigin,
      channel,
      sig,
      ts,
      clientIp,
    });
  if (!result.ok) {
    return jsonError(result.status || 502, result.error || 'gateway_init_failed', result.message || 'Could not initiate payment.');
  }
  return jsonResponse({
    ok: true,
    provider: result.provider,
    sandbox: result.sandbox === true,
    ...(result.mode ? { mode: result.mode } : {}),
    redirect_url: result.redirect_url,
  });
}

// GET/POST /api/gateway/:provider/callback — ALWAYS confirms server-side before marking paid.
async function handleGatewayCallback(request, env, ctx, providerRaw) {
  const provider = normalizeHostedPgwId(providerRaw);
  if (!provider) return htmlResponse(renderErrorPage(400, 'Invalid Gateway', 'Unsupported payment gateway.'), 400);

  const payload = await readGatewayPayload(request);
  const brandCode = normalizeBrandCode(payload.brand || payload.brand_unique_code || '');
  const invoiceNo = sanitizeText(payload.invoice_no || payload.tran_id || payload.mer_txnid || '', 128);
  const channel = payload.channel === 'social' ? 'social' : 'web';
  const outcome = String(payload.outcome || '').trim().toLowerCase();

  if (!brandCode || !invoiceNo) {
    return htmlResponse(renderErrorPage(400, 'Invalid Callback', 'Missing brand or invoice information.'), 400);
  }

  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) {
    return htmlResponse(renderErrorPage(404, 'Invoice Not Found', 'This invoice does not exist.'), 404);
  }

  const checkoutOrigin = resolveCheckoutOrigin(request, env);
  const signedTarget = env?.HMAC_SECRET
    ? (channel === 'social'
      ? await buildSocialUrl(env, env.HMAC_SECRET, {
          brandUniqueCode: brandCode,
          orderId: invoice.order_id || invoice.invoice_no,
          payableAmount: invoice.payable_amount,
          ts: invoice.social_ts || currentTimestamp(),
        })
      : await buildWebUrl(env, env.HMAC_SECRET, {
          brandUniqueCode: brandCode,
          invoiceNo: invoice.invoice_no,
          payableAmount: invoice.payable_amount,
          ts: invoice.web_ts || currentTimestamp(),
        }))
    : null;
  const fallbackBase = signedTarget?.url || `${checkoutOrigin}/${channel}/${encodeURIComponent(brandCode)}/${encodeURIComponent(invoice.invoice_no)}`;

  const withError = (code) => {
    const target = new URL(fallbackBase);
    target.searchParams.set('step', 'gateways');
    target.searchParams.set('gw_error', code);
    return redirect303(target.toString());
  };

  if (outcome === 'cancel') return withError('payment_cancelled');
  if (outcome === 'fail') return withError('payment_failed');

  // Stripe MUST be verified strictly via signed webhook — never trust redirect query params!
  if (provider === 'stripe') {
    const target = new URL(fallbackBase);
    if (invoice.status !== 'paid') {
      target.searchParams.set('gw_status', 'awaiting_webhook');
    }
    return redirect303(target.toString());
  }

  // PayPal MUST capture/verify server-side via Orders v2 API before marking paid.
  if (provider === 'paypal') {
    const captured = await verifyPayPalCapture(env, {
      brandCode,
      invoiceNo: invoice.invoice_no,
      payload,
      ctx,
    });
    if (!captured.ok) {
      return withError(captured.error || 'verification_failed');
    }
    return redirect303(fallbackBase);
  }

  const verified = await verifyLocalGatewayCallback(env, {
    provider,
    brandCode,
    invoiceNo: invoice.invoice_no,
    payload,
    ctx,
  });
  if (!verified.ok) {
    return withError(verified.error || 'verification_failed');
  }
  return redirect303(fallbackBase);
}

// POST /api/gateway/:provider/ipn — server-to-server notification (idempotent).
async function handleGatewayIpn(request, env, ctx, providerRaw) {
  const provider = normalizeLocalPgwId(providerRaw);
  if (!provider) return jsonError(400, 'invalid_gateway', 'Unsupported payment gateway.');
  const payload = await readGatewayPayload(request);
  const brandCode = normalizeBrandCode(payload.brand || payload.brand_unique_code || '');
  const invoiceNo = sanitizeText(payload.invoice_no || payload.tran_id || payload.mer_txnid || '', 128);
  if (!brandCode || !invoiceNo) {
    return jsonError(400, 'missing_fields', 'brand and invoice_no are required.');
  }
  const verified = await verifyLocalGatewayCallback(env, {
    provider,
    brandCode,
    invoiceNo,
    payload,
    ctx,
  });
  if (!verified.ok) {
    return jsonError(verified.status || 400, verified.error || 'verification_failed', verified.message || 'Payment could not be verified.');
  }
  return jsonResponse({
    ok: true,
    already: verified.already === true,
    provider,
    invoice_no: invoiceNo,
    status: 'paid',
  });
}

// POST /api/gateway/:provider/webhook — raw-body verified Stripe / PayPal webhooks.
async function handleInternationalWebhook(request, env, ctx, providerRaw) {
  const provider = normalizeInternationalPgwId(providerRaw);
  if (!provider) return jsonError(400, 'invalid_gateway', 'Unsupported payment gateway.');
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_unique_code') || '');
  const rawBody = await request.text();

  if (provider === 'stripe') {
    const signatureHeader = request.headers.get('stripe-signature') || '';
    const result = await verifyStripeWebhookEvent(env, {
      rawBody,
      signatureHeader,
      brandCode,
      ctx,
    });
    if (!result.ok) {
      return jsonError(result.status || 400, result.error || 'webhook_verification_failed', result.message || 'Stripe webhook rejected.');
    }
    return jsonResponse({
      ok: true,
      provider: 'stripe',
      ...(result.ignored ? { ignored: true, event_type: result.event_type } : { already: result.already === true, status: 'paid' }),
    });
  }

  const headers = {
    'paypal-auth-algo': request.headers.get('paypal-auth-algo') || '',
    'paypal-cert-url': request.headers.get('paypal-cert-url') || '',
    'paypal-transmission-id': request.headers.get('paypal-transmission-id') || '',
    'paypal-transmission-sig': request.headers.get('paypal-transmission-sig') || '',
    'paypal-transmission-time': request.headers.get('paypal-transmission-time') || '',
  };
  const result = await verifyPayPalWebhookEvent(env, {
    rawBody,
    headers,
    brandCode,
    ctx,
  });
  if (!result.ok) {
    return jsonError(result.status || 400, result.error || 'webhook_verification_failed', result.message || 'PayPal webhook rejected.');
  }
  return jsonResponse({
    ok: true,
    provider: 'paypal',
    ...(result.ignored ? { ignored: true, event_type: result.event_type } : { already: result.already === true, status: 'paid' }),
  });
}

// ---------- Router ----------

export async function handleRequest(request, env = {}, ctx = null) {
  // Secret-name compatibility: the shared signing key is documented as `HMAC_SECRET`, but a
  // deployment may have stored it as `hmac_secret` (lowercase). Worker secret names are
  // case-sensitive, so both spellings are accepted — a case difference must never turn into
  // a 503 `hmac_secret_not_configured` on live checkout traffic.
  if (!env.HMAC_SECRET && env.hmac_secret) env = { ...env, HMAC_SECRET: env.hmac_secret };
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  // accessmaintainworker -> ClientMfsObject call history (HMAC-signed, no Neon).
  if ((method === 'GET' || method === 'POST') && path === '/internal/telesales/call-logs') {
    return handleInternalTelesalesCallLogs(request, env);
  }

  // accessmaintainworker -> sharded invoice / inventory store (HMAC-signed, no Neon).
  if ((method === 'GET' || method === 'POST') && (path === '/internal/store/invoice' || path === '/internal/store/inventory')) {
    return handleInternalStore(request, env);
  }

  // authworker -> ClientMfsObject device register / deactivate / status (HMAC-signed).
  if ((method === 'GET' || method === 'POST') && (path === '/internal/mfs/device' || path === '/internal/mfs/status')) {
    return handleInternalMfsDevice(request, env);
  }

  // The eight Mother-Dashboard / Customer-Portal section Workers reuse the EXISTING
  // Durable Objects through this bridge (service binding + the caller's own JWT).
  if (isSectionBridgePath(path)) {
    return handleSectionBridge(request, env);
  }

  if (method === 'GET' || method === 'HEAD') {
    if (path === '/health') {
      return jsonResponse({ ok: true, service: 'checkoutworker', host: String(env.CHECKOUT_HOST || 'checkout.socialagent.site') });
    }
    if (path === '/report') {
      const supportOrigin = String(env?.SUPPORT_BASE_URL || 'https://socialagent.site').replace(/\/+$/, '');
      return htmlResponse(
        renderReportPage({
          prefillInvoice: url.searchParams.get('invoice') || url.searchParams.get('invoice_id') || '',
          supportBaseUrl: supportOrigin,
          lookupUrl: `${supportOrigin}/api/support/lookup`,
          reportUrl: `${supportOrigin}/api/support/report`,
        }),
        200,
      );
    }
    if (path === '/api/session') return handleSession(request, env);
    if (path.startsWith('/api/invoice/')) return handleInvoiceStatus(request, env);
    if (path === '/api/brand-invoices') return handleBrandInvoices(request, env);
    if (path === '/api/mfs/status') return handleMfsStatus(request, env);
    if (path === '/api/bangla-qr/config') return handleBanglaQrConfig(request, env);
    if (path === '/api/bangla-qr/lock/status') return handleBanglaQrLockStatus(request, env);
    if (path === '/ws/mfs' || path === '/api/mfs/ws') return handleMfsWebSocket(request, env);
    if (path.startsWith('/ws/checkout/')) return handleCheckoutWebSocket(request, env);
    if (path === '/ws/live') return handleLiveWebSocket(request, env);
    const gwGetMatch = path.match(/^\/api\/gateway\/(sslcommerz|shurjopay|aamarpay|stripe|paypal)\/callback$/);
    if (gwGetMatch) return handleGatewayCallback(request, env, ctx, gwGetMatch[1]);

    const parsed = parseCheckoutPath(path);
    if (!parsed.ok) {
      if (path.startsWith('/api/')) return jsonError(404, 'not_found', 'This API endpoint does not exist.');
      return htmlResponse(
        renderErrorPage(
          parsed.status,
          parsed.status === 404 ? 'Checkout Not Found' : 'Invalid Checkout Link',
          parsed.message,
        ),
        parsed.status,
        { 'x-checkout-error': parsed.error },
      );
    }
    return handleCheckoutPage(request, env, parsed);
  }

  if (method === 'OPTIONS' && path === '/api/invoices') {
    const cors = invoiceCorsHeaders(request, null);
    return new Response(null, { status: 204, headers: cors });
  }

  if (method === 'POST') {
    const gwPostMatch = path.match(/^\/api\/gateway\/(sslcommerz|shurjopay|aamarpay|stripe|paypal)\/(init|callback|ipn|webhook)$/);
    if (gwPostMatch) {
      const [, provider, action] = gwPostMatch;
      if (action === 'init') return handleGatewayInit(request, env, provider);
      if (action === 'callback') return handleGatewayCallback(request, env, ctx, provider);
      if (action === 'webhook') return handleInternationalWebhook(request, env, ctx, provider);
      return handleGatewayIpn(request, env, ctx, provider);
    }
    if (path === '/api/paylinks/create') return handlePaylinkCreate(request, env);
    if (path === '/api/invoices') return handleInvoiceCreate(request, env);
    if (path.startsWith('/api/invoices/') && path.endsWith('/quote')) return handleInvoiceQuote(request, env);
    if (path.startsWith('/api/invoices/') && path.endsWith('/cancel')) return handleInvoiceCancel(request, env);
    if (path.startsWith('/api/invoices/') && path.endsWith('/start-phone-session')) return handleInvoiceStartPhoneSession(request, env);
    if (path.startsWith('/api/invoices/') && path.endsWith('/verify-trx')) return handleInvoiceVerifyTrx(request, env);
    if (path === '/api/internal/brand-invoices/sync') return handleInternalInvoiceSync(request, env);
    if (path === '/api/mfs/token') return handleMfsToken();
    if (path === '/api/sms-forwarder') return handleSmsForwarder(request, env);
    if (path === '/api/bangla-qr/lock') return handleBanglaQrLock(request, env);
    if (path === '/api/bangla-qr/release') return handleBanglaQrRelease(request, env);
    if (path.startsWith('/api/')) return jsonError(404, 'not_found', 'This API endpoint does not exist.');
    return htmlResponse(
      renderErrorPage(405, 'Method Not Allowed', 'Checkout pages only accept GET requests.'),
      405,
      { allow: 'GET, HEAD' },
    );
  }

  if (path.startsWith('/api/')) return jsonError(405, 'method_not_allowed', 'Unsupported HTTP method.');
  return htmlResponse(
    renderErrorPage(405, 'Method Not Allowed', 'Checkout pages only accept GET requests.'),
    405,
    { allow: 'GET, HEAD' },
  );
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  // `order-notify-queue` consumer — customer order notification (email + Telegram).
  // Failed jobs land in `notify-dlq`.
  queue(batch, env) {
    return handleOrderNotifyQueue(batch, env);
  },
};
