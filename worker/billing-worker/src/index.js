// billingworker — billing.socialagent.site
//
// The ONLY place a client buys the 30-day service subscription:
//   GET  /api/pricing                     -> real prices from KV `platform:pricing`
//   GET  /api/services?client_id=         -> ON/OFF + per-service expires_at
//   GET  /api/invoices                    -> every invoice (30 days retained)
//   POST /api/invoices                    -> server-priced pending invoice + signed page
//   POST /api/invoices/:no/cancel         -> 15-minute Cancel button
//   POST /api/invoices/:no/pay            -> signed payment confirmation
//   GET  /invoice/:no?sig=&ts=            -> invoice page (Cancel + Pay + PDF)
//   POST /api/topup/invoices              -> EdTech video/live top-up (HMAC, Middle Worker)
//   POST /internal/services/expire        -> DO alarm -> ONLY that service OFF
//
// Prices are NEVER accepted from the browser. HMAC_SECRET signs the invoice page and
// the internal calls; JWT_Secret verifies the dashboard session. Neither secret is
// ever embedded in HTML or returned in JSON.

import {
  PRICING_KV_KEY,
  TOPUP_KV_KEY,
  SERVICE_PERIOD_DAYS,
  LIVE_TOPUP_MIN_MINUTES,
  LIVE_TOPUP_MAX_MINUTES,
  activeServiceIds,
  applyManualServiceAction,
  applyServiceStateToKvs,
  bdtToUsd,
  buildPendingInvoice,
  checkServiceRequirements,
  computeInvoiceTotals,
  computeLiveTopupPrice,
  findTopupPackage,
  normalizePricing,
  normalizeTopupPackages,
  publicServiceList,
  removeRevokedServicesFromKvs,
  resolveInvoiceAmounts,
  roundMoney,
  signBillingLink,
  signPricing,
  summarizeServiceStates,
  usdToBdt,
  verifyBillingLink,
} from './pricing-core.js';
import {
  EMAIL_METHODS,
  buildPaymentSession,
  buildQrPayload,
  emailSignatureText,
  isAllowedEmailSender,
  matchEmailToSession,
  matchSmsToSession,
  microOffsetCandidates,
  normalizePaymentMethod,
  normalizeTrxId,
  parseEmailAuthResults,
  paymentEmailSecurityStatus,
  paymentSessionView,
  signPaymentSessionRequest,
  signPaymentWebhook,
  smsSignatureText,
} from './payment-core.js';
import {
  findPaymentSessionByAmount,
  findPaymentSessionByPhone,
  getPaymentSession,
  isTrxUsed,
  markPaymentSessionPaid,
  markTrxUsed,
  matchBackupTrx,
  matchEmailPayment,
  matchSmsPayment,
  recordIncomingSms,
  releasePaymentSession,
  savePaymentSession,
  startPaymentSession,
} from './payment-store.js';
import { extractToken, verifyJwt, clientIdFromPayload } from './jwt.js';
import { invoicePage, errorPage } from './pages.js';
import { currentTimestamp, hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { withSecretCompat } from '../../shared/secretCompat.js';
import { normalizeAlertEmail, resolveAlertTarget, sendTelegramAlert } from '../../shared/alertTarget.js';
import { couponRedeemText, couponValidateText, signCouponRequest } from '../../shared/couponSignature.js';
import { PAY_METHODS_KV_KEY, normalizePayMethods, publicPayMethods } from '../../shared/payMethods.js';
import {
  applyBrandGrantDiscount,
  incrementAdminCouponUsage,
  readAdminCoupon,
  readBillingSettings,
  readCouponMirror,
  readFreeGrantFor,
  validateAdminCoupon,
  validateMirrorCoupon,
} from '../../shared/influencerCoupons.js';
import { signedAiHeaders } from '../../shared/aiSignature.js';
import { hasPriorPaidSubscriptionCycle } from '../../shared/subscriptionAnalytics.js';
// Platform billing activation receipt: ALWAYS ON, sent through `billing-notify-queue`
// (DLQ `notify-dlq`) so a slow mail API can never block or undo a verified payment.
import { enqueueBillingActivation } from './notify-queue.js';

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-robots-tag': 'noindex, nofollow',
};

function jsonResponse(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: HTML_HEADERS });
}

function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

async function readJsonBody(request) {
  try {
    const value = await request.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? { ok: true, value } : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function readPricing(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const value = await kv?.get(PRICING_KV_KEY);
    if (value) raw = JSON.parse(value);
  } catch {
    raw = null;
  }
  const pricing = normalizePricing(raw);
  return { pricing, raw: raw || null, source: raw ? 'kv' : 'fallback' };
}

async function readTopupPackages(env, liveRate = null) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const value = await kv?.get(TOPUP_KV_KEY);
    if (value) raw = JSON.parse(value);
  } catch {
    raw = null;
  }
  if (!raw) {
    try {
      const pricingRaw = await kv?.get(PRICING_KV_KEY);
      if (pricingRaw) {
        const parsed = JSON.parse(pricingRaw);
        if (parsed?.edtech_topup) raw = parsed.edtech_topup;
      }
    } catch {
      raw = null;
    }
  }
  return normalizeTopupPackages(raw, liveRate);
}

function billingStub(env, clientId) {
  const namespace = env?.CLIENT_BILLING_OBJECT;
  if (!namespace || typeof namespace.idFromName !== 'function') return null;
  return namespace.get(namespace.idFromName(clientId));
}

// ---------- platform:pay-methods (real QR image + address config) ----------

async function readPayMethods(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const value = await kv?.get(PAY_METHODS_KV_KEY);
    if (value) raw = JSON.parse(value);
  } catch {
    raw = null;
  }
  return normalizePayMethods(raw);
}

// ---------- accessmaintainworker (influencer coupons) ----------

async function postAccessWorker(env, path, payload) {
  const target = env?.ACCESS_WORKER;
  if (!target || typeof target.fetch !== 'function') {
    return { ok: false, error: 'access_worker_unavailable', status: 503, data: {} };
  }
  try {
    const response = await target.fetch(new Request(`https://accessmaintainworker${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }));
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, error: data?.error || '', status: response.status, data: data || {} };
  } catch {
    return { ok: false, error: 'access_worker_unavailable', status: 502, data: {} };
  }
}

async function validateCoupon(env, { code, clientId, amount, currency }) {
  const normalized = String(code || '').trim().toUpperCase();
  const { settings } = await readBillingSettings(env);

  // 1. Standalone Admin Custom Text Coupons (NO QR codes, up to 100% off).
  const adminCoupon = await readAdminCoupon(env, normalized);
  if (adminCoupon) {
    if (!settings.show_admin_coupons) {
      return { ok: false, valid: false, error: 'admin_coupons_disabled', source: 'settings', data: {} };
    }
    const local = validateAdminCoupon(adminCoupon, { amount });
    if (!local.valid) {
      return { ok: false, valid: false, error: local.error, source: 'kv_admin', data: { coupon: local.coupon } };
    }
    return {
      ok: true,
      valid: true,
      error: '',
      source: 'kv_admin',
      data: {
        ok: true,
        valid: true,
        kind: 'admin',
        code: local.coupon.code,
        discount_pct: local.coupon.discount_pct,
        commission_pct: 0,
        discount_amount: local.discount_amount,
        payable_amount: local.payable_amount,
        duration_type: local.coupon.duration_type,
        duration_months: local.coupon.duration_months,
        max_uses: local.coupon.max_uses,
        used_count: local.coupon.used_count,
        remaining_uses: local.remaining_uses,
      },
    };
  }

  // 2. Influencer Coupons (gated by show_influencer_coupons).
  if (!settings.show_influencer_coupons) {
    return { ok: false, valid: false, error: 'influencer_coupons_disabled', source: 'settings', data: {} };
  }
  // Hot path: ONE KV read of the `coupon:{CODE}` mirror (< 5 ms), no Neon round-trip.
  const mirror = await readCouponMirror(env, normalized);
  if (mirror) {
    const local = validateMirrorCoupon(mirror, { amount });
    if (!local.valid) {
      return { ok: false, valid: false, error: local.error, source: 'kv', data: { coupon: local.coupon } };
    }
    return {
      ok: true,
      valid: true,
      error: '',
      source: 'kv',
      data: {
        ok: true,
        valid: true,
        kind: 'influencer',
        code: local.coupon.code,
        discount_pct: local.coupon.discount_pct,
        commission_pct: local.coupon.commission_pct,
        discount_amount: local.discount_amount,
        payable_amount: local.payable_amount,
        duration_type: '1_month',
        duration_months: 1,
        max_uses: local.coupon.max_uses,
        used_count: local.coupon.used_count,
        remaining_uses: local.remaining_uses,
      },
    };
  }
  // Fallback for a coupon created before the mirror existed: the HMAC-signed route.
  const secret = env?.HMAC_SECRET;
  if (!secret) return { ok: false, valid: false, error: 'hmac_secret_not_configured', source: 'fallback', data: {} };
  const payload = {
    code: normalized,
    client_id: clientId,
    amount: roundMoney(amount),
    currency: String(currency || 'BDT').toUpperCase(),
    ts: currentTimestamp(),
  };
  payload.signature = await signCouponRequest(secret, couponValidateText(payload));
  const result = await postAccessWorker(env, '/internal/coupons/validate', payload);
  return {
    ok: result.ok,
    valid: result.ok && result.data?.valid === true,
    error: result.data?.error || result.error || 'coupon_invalid',
    source: 'fallback',
    data: { ...(result.data || {}), kind: 'influencer', duration_type: '1_month', duration_months: 1 },
  };
}

// Strict server-side 1st-month-only gate for influencer coupon codes.
// Returns `{ eligible: true, cycle_number: 1 }` on a brand's initial paid cycle,
// and `{ eligible: false, error: 'influencer_first_month_only', cycle_number: N }` on Month 2+.
async function checkInfluencerFirstMonthEligibility(stub, { clientId = '', brandCode = '', excludeInvoiceNo = '' } = {}) {
  if (!stub || typeof stub.listInvoices !== 'function') {
    return { eligible: true, cycle_number: 1, reason: '', message: '' };
  }
  const listed = await stub.listInvoices({ status: 'paid', limit: 200 }).catch(() => null);
  const invoices = Array.isArray(listed?.invoices) ? listed.invoices : [];
  return hasPriorPaidSubscriptionCycle(invoices, { brandCode, clientId, excludeInvoiceNo });
}

// Idempotent on both admin KV marker and accessmaintainworker (unique invoice_no).
async function redeemCoupon(env, invoice, buyerEmail = '') {
  const coupon = invoice?.meta?.coupon;
  if (!coupon?.code) return null;
  if (coupon.kind === 'admin') {
    return incrementAdminCouponUsage(env, coupon.code, invoice.invoice_no || '');
  }
  const secret = env?.HMAC_SECRET;
  if (!secret) return { ok: false, error: 'hmac_secret_not_configured' };
  const payload = {
    code: coupon.code,
    invoice_no: invoice.invoice_no,
    buyer_email: buyerEmail || '',
    gross_amount: roundMoney(coupon.gross_amount ?? invoice.amount),
    net_paid_amount: roundMoney(invoice.amount),
    discount_amount: roundMoney(coupon.discount_amount || 0),
    currency: invoice.currency || 'BDT',
    ts: currentTimestamp(),
  };
  payload.signature = await signCouponRequest(secret, couponRedeemText(payload));
  const result = await postAccessWorker(env, '/internal/coupons/redeem', payload);
  return { ...result.data, ok: result.ok && result.data?.ok === true };
}

async function requireDashboardSession(request, env) {
  const token = extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  const payload = await verifyJwt(token, env?.JWT_Secret);
  if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
  const clientId = clientIdFromPayload(payload);
  if (!clientId) return { error: jsonError(400, 'missing_client_id', 'This session has no client id.') };
  return { clientId, email: payload.sub, payload };
}


// ---------- GET /api/pricing ----------

async function readEdtechStreamFlag(env) {
  try {
    const raw = await env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV?.get('feature:edtech_stream_enabled');
    if (!raw) return false;
    const trimmed = String(raw).trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'on') return true;
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'off') return false;
    const parsed = JSON.parse(raw);
    return parsed === true || parsed?.enabled === true;
  } catch {
    return false;
  }
}

async function handlePricing(request, env) {
  const [{ pricing, raw, source }, billing, edtechStreamEnabled] = await Promise.all([
    readPricing(env),
    readBillingSettings(env),
    readEdtechStreamFlag(env),
  ]);
  const topup = await readTopupPackages(env, pricing.live_class_rate);
  const pricingSignature = await signPricing(pricing, env?.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    source,
    currency: pricing.currency,
    usd_to_bdt: pricing.usd_to_bdt,
    live_class_rate: pricing.live_class_rate,
    days: SERVICE_PERIOD_DAYS,
    // Hidden services (Frontend Show OFF) never reach the client catalogue.
    services: pricing.services.filter((service) => service.visible !== false),
    combos: Array.isArray(raw?.combos) ? raw.combos : [],
    topup,
    // Separate coupon toggles (`platform:billing-settings`), with legacy show_coupon_box fallback.
    show_influencer_coupons: billing.settings.show_influencer_coupons,
    show_admin_coupons: billing.settings.show_admin_coupons,
    show_coupon_box: billing.settings.show_influencer_coupons || billing.settings.show_admin_coupons,
    // Global Adaptive Streaming ON/OFF (`feature:edtech_stream_enabled`, default false).
    edtech_stream_enabled: edtechStreamEnabled,
    pricing_signature: pricingSignature,
    signed: Boolean(pricingSignature),
  });
}

// ---------- dashboard: services + invoices ----------

async function handleServices(request, env) {
  const session = await requireDashboardSession(request, env);
  if (session.error) return session.error;
  const url = new URL(request.url);
  const requested = String(url.searchParams.get('client_id') || '').trim();
  if (requested && requested !== session.clientId) {
    return jsonError(403, 'forbidden', 'This client id does not belong to your session.');
  }
  const { pricing } = await readPricing(env);
  const stub = billingStub(env, session.clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');
  const brandCode = String(url.searchParams.get('brand_code') || url.searchParams.get('brand_unique_code') || '').trim();
  const [state, grant] = await Promise.all([
    stub.getServices(),
    readFreeGrantFor(env, {
      clientId: session.clientId,
      brandCode,
      email: session.payload?.sub || session.payload?.email || '',
    }),
  ]);
  const services = publicServiceList(state, pricing);
  const grantSummary = grant && grant.active === true
    ? {
      active: true,
      discount_pct: Number.isFinite(Number(grant.discount_pct)) ? Number(grant.discount_pct) : 100,
      is_free: grant.is_free === true || Number(grant.discount_pct ?? 100) >= 100,
      duration_type: grant.duration_type || 'lifetime',
    }
    : null;
  return jsonResponse({
    ok: true,
    client_id: session.clientId,
    currency: pricing.currency,
    services,
    summary: summarizeServiceStates(services),
    brand_grant: grantSummary,
  });
}

async function handleListInvoices(request, env) {
  const session = await requireDashboardSession(request, env);
  if (session.error) return session.error;
  const stub = billingStub(env, session.clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');
  const url = new URL(request.url);
  const result = await stub.listInvoices({
    status: String(url.searchParams.get('status') || '').slice(0, 16),
    limit: Number(url.searchParams.get('limit') || 100),
  });
  const ts = currentTimestamp();
  const invoices = await Promise.all((result.invoices || []).map(async (invoice) => {
    const canCancel = invoice.status === 'pending'
      && Date.parse(invoice.cancel_deadline || invoice.expires_at || '') > Date.now();
    let payUrl = '';
    if (invoice.status === 'pending' && env?.HMAC_SECRET) {
      const sig = await signBillingLink({
        clientId: invoice.client_id || session.clientId,
        invoiceNo: invoice.invoice_no,
        amount: invoice.amount,
        ts,
      }, env.HMAC_SECRET);
      payUrl = `/invoice/${encodeURIComponent(invoice.invoice_no)}?sig=${sig}&ts=${ts}`;
    }
    const dual = resolveInvoiceAmounts(invoice);
    return {
      ...invoice,
      amount_bdt: dual.amount_bdt,
      amount_usd: dual.amount_usd,
      cancel_deadline: invoice.cancel_deadline || invoice.expires_at || '',
      can_cancel: canCancel,
      pay_url: payUrl,
    };
  }));
  return jsonResponse({ ok: true, client_id: session.clientId, invoices });
}

// ---------- POST /api/invoices ----------

async function handleCreateInvoice(request, env) {
  const session = await requireDashboardSession(request, env);
  if (session.error) return session.error;
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const stub = billingStub(env, session.clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');

  const { pricing } = await readPricing(env);
  const serviceIds = Array.isArray(body.value.service_ids)
    ? body.value.service_ids
    : (Array.isArray(body.value.services) ? body.value.services : []);
  const totals = computeInvoiceTotals({ serviceIds, pricing });
  if (!totals.ok) {
    if (totals.error === 'service_disabled') {
      return jsonError(
        403,
        'service_disabled',
        'This service is currently disabled globally by the administrator.',
        { service_id: totals.service_id || '' },
      );
    }
    return jsonError(400, totals.error, 'Select at least one available service.');
  }

  // PDF rule, server-side (the browser cannot bypass it): buying/enabling `site_capi`
  // requires `cname_edge_cache` — either on this invoice or already active for the
  // client. `social_capi` has NO CNAME requirement.
  const currentServices = await stub.getServices();
  const requirement = checkServiceRequirements(
    totals.items.map((item) => item.service_id),
    activeServiceIds(currentServices?.services),
  );
  if (!requirement.ok) {
    const isBase = requirement.error === 'base_plan_required';
    return jsonError(
      isBase ? 403 : 400,
      requirement.error,
      isBase
        ? 'An active Social Bot Base (or Digital & Course Social Bot Base) plan is required before adding this service.'
        : 'Site CAPI requires the CNAME Edge Cache service. Add it to the same invoice or activate it first.',
      { service_id: requirement.service_id, missing: requirement.missing },
    );
  }

  // Brand/account direct grant (100% Free lifetime OR custom % discount override).
  const brandCode = String(body.value.brand_unique_code || body.value.brand_code || body.value.brand || '').trim();
  const freeGrant = await readFreeGrantFor(env, {
    clientId: session.clientId,
    brandCode,
    email: session.payload?.sub || session.payload?.email || '',
  });
  const cycleCheck = await checkInfluencerFirstMonthEligibility(stub, {
    clientId: session.clientId,
    brandCode,
  });
  const couponCode = String(body.value.coupon_code || body.value.coupon || '').trim();
  let coupon = null;
  let amount = totals.total;
  const meta = {
    ...(brandCode ? { brand_unique_code: brandCode } : {}),
    cycle_number: cycleCheck.cycle_number || 1,
    is_renewal: cycleCheck.cycle_number >= 2,
  };
  if (freeGrant) {
    const appliedGrant = applyBrandGrantDiscount(freeGrant, totals.total);
    amount = appliedGrant.payable_amount;
    meta.free_grant = {
      ...freeGrant,
      discount_pct: appliedGrant.discount_pct,
      discount_amount: appliedGrant.discount_amount,
      is_free: appliedGrant.is_free,
      gross_amount: totals.total,
      payable_amount: appliedGrant.payable_amount,
    };
  } else if (couponCode) {
    const validation = await validateCoupon(env, {
      code: couponCode,
      clientId: session.clientId,
      amount: totals.total,
      currency: totals.currency,
    });
    if (!validation.valid) {
      return jsonError(400, validation.error || 'coupon_invalid', 'This coupon cannot be used for this invoice.');
    }
    if ((validation.data.kind || 'influencer') === 'influencer' && !cycleCheck.eligible) {
      return jsonError(
        400,
        'influencer_first_month_only',
        'Influencer discount applies to first month only. Renewal cycles are billed at full regular price.',
      );
    }
    coupon = {
      kind: validation.data.kind || 'influencer',
      code: validation.data.code,
      discount_pct: validation.data.discount_pct,
      commission_pct: validation.data.commission_pct || 0,
      discount_amount: roundMoney(validation.data.discount_amount),
      gross_amount: totals.total,
      net_paid_amount: roundMoney(validation.data.payable_amount),
      duration_type: validation.data.duration_type || '1_month',
      duration_months: validation.data.duration_months ?? 1,
      remaining_uses: validation.data.remaining_uses,
    };
    amount = roundMoney(validation.data.payable_amount);
    meta.coupon = coupon;
  }

  const ratio = totals.total > 0 ? (amount / totals.total) : 0;
  const amountBdt = amount === 0
    ? 0
    : (amount === totals.total
      ? totals.total_bdt
      : (totals.currency === 'BDT' ? roundMoney(amount) : roundMoney(totals.total_bdt * ratio)));
  const amountUsd = amount === 0
    ? 0
    : (amount === totals.total
      ? totals.total_usd
      : (totals.currency === 'USD' ? roundMoney(amount) : roundMoney(totals.total_usd * ratio)));

  const invoice = buildPendingInvoice({
    clientId: session.clientId,
    kind: 'services',
    items: totals.items,
    amount,
    amountBdt,
    amountUsd,
    currency: totals.currency,
    meta,
  });
  const created = await stub.createInvoice(invoice);
  if (!created.ok) return jsonError(503, created.error, 'The invoice could not be stored.');
  await rememberInvoice(env, created.invoice || invoice);
  const ts = currentTimestamp();
  const sig = await signBillingLink({
    clientId: session.clientId,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
  }, env.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    invoice: created.invoice,
    amount_bdt: invoice.amount_bdt,
    amount_usd: invoice.amount_usd,
    coupon,
    pay_url: `/invoice/${encodeURIComponent(invoice.invoice_no)}?sig=${sig}&ts=${ts}`,
    cancel_url: `/api/invoices/${encodeURIComponent(invoice.invoice_no)}/cancel?sig=${sig}&ts=${ts}`,
    sig,
    ts,
  }, 201);
}

// ---------- invoice lookup + signed page ----------

function invoiceIndexKey(invoiceNo) {
  return `billing_invoice:${String(invoiceNo || '').trim()}`;
}

async function rememberInvoice(env, invoice) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || !invoice?.invoice_no) return;
  const couponObj = invoice?.meta?.coupon || null;
  const grantObj = invoice?.meta?.free_grant?.active === true ? invoice.meta.free_grant : null;
  const grossAmount = roundMoney(
    couponObj?.gross_amount ?? grantObj?.gross_amount ?? invoice.amount ?? 0,
  );
  const serviceNames = Array.isArray(invoice?.items)
    ? invoice.items.map((item) => String(item?.name || item?.service_id || item?.id || '').trim().slice(0, 64)).filter(Boolean)
    : [];
  // Safe, non-secret snapshot (NO tokens, secrets, TrxIDs, sender numbers, or PINs)
  // retained for 90 days so SuperAdmin MoM subscription analytics always has both months.
  const dual = resolveInvoiceAmounts(invoice);
  await kv.put(invoiceIndexKey(invoice.invoice_no), JSON.stringify({
    invoice_no: invoice.invoice_no,
    client_id: invoice.client_id,
    brand_unique_code: String(invoice?.meta?.brand_unique_code || '').trim(),
    kind: invoice.kind || 'services',
    status: invoice.status || 'pending',
    currency: String(invoice.currency || 'BDT').toUpperCase(),
    amount: roundMoney(invoice.amount),
    amount_bdt: dual.amount_bdt,
    amount_usd: dual.amount_usd,
    gross_amount: grossAmount,
    discount_pct: Number(couponObj?.discount_pct ?? (grantObj ? (grantObj.discount_pct ?? 100) : 0)) || 0,
    coupon_code: couponObj?.code ? String(couponObj.code).trim().toUpperCase() : '',
    coupon_kind: couponObj?.kind ? String(couponObj.kind).trim().toLowerCase() : '',
    coupon_duration_type: couponObj?.duration_type || grantObj?.duration_type || '1_month',
    coupon_duration_months: couponObj?.duration_months ?? grantObj?.duration_months ?? null,
    free_grant: grantObj ? {
      active: true,
      discount_pct: Number(grantObj.discount_pct ?? 100) || 100,
      duration_type: grantObj.duration_type || 'lifetime',
      duration_months: grantObj.duration_months ?? null,
    } : null,
    paid_via: String(invoice.paid_via || '').trim().toLowerCase(),
    cycle_number: Number(invoice?.meta?.cycle_number) || 1,
    is_renewal: Boolean(invoice?.meta?.is_renewal),
    services: serviceNames,
    created_at: invoice.created_at || '',
    paid_at: invoice.paid_at || '',
    ...(invoice.revoked_at ? { revoked_at: String(invoice.revoked_at) } : {}),
  }), { expirationTtl: 90 * 24 * 60 * 60 }).catch(() => {});
}

async function resolveInvoice(env, invoiceNo) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let index = null;
  try {
    const raw = await kv?.get(invoiceIndexKey(invoiceNo));
    if (raw) index = JSON.parse(raw);
  } catch {
    index = null;
  }
  if (!index?.client_id) return { error: jsonError(404, 'invoice_not_found', 'This invoice does not exist.') };
  const stub = billingStub(env, index.client_id);
  if (!stub) return { error: jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.') };
  const found = await stub.getInvoice({ invoice_no: invoiceNo });
  if (!found.ok) return { error: jsonError(404, 'invoice_not_found', 'This invoice does not exist.') };
  return { invoice: found.invoice, clientId: index.client_id };
}

function signedQuery(request) {
  const url = new URL(request.url);
  return {
    sig: String(url.searchParams.get('sig') || '').toLowerCase(),
    ts: String(url.searchParams.get('ts') || ''),
  };
}

async function verifyInvoiceSignature(request, env, invoice) {
  if (!env?.HMAC_SECRET) return false;
  const { sig, ts } = signedQuery(request);
  return verifyBillingLink({
    clientId: invoice.client_id,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
    sig,
  }, env.HMAC_SECRET);
}

async function handleInvoicePage(request, env, invoiceNo) {
  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return htmlResponse(errorPage('Invoice not found', 'This invoice does not exist.'), 404);
  if (!(await verifyInvoiceSignature(request, env, resolved.invoice))) {
    return htmlResponse(errorPage('Invalid link', 'This invoice link signature is not valid.'), 403);
  }
  const { sig, ts } = signedQuery(request);
  const [payMethodsRaw, billingSettings] = await Promise.all([
    readPayMethods(env),
    readBillingSettings(env),
  ]);
  const payMethods = publicPayMethods(payMethodsRaw).filter((entry) => entry.enabled === true);
  const showCouponBox = Boolean(
    billingSettings.settings.show_influencer_coupons || billingSettings.settings.show_admin_coupons,
  );
  return htmlResponse(invoicePage({
    invoice: resolved.invoice,
    payMethods,
    showCouponBox,
    applyCouponUrl: `/api/invoices/${encodeURIComponent(invoiceNo)}/apply-coupon?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    payUrl: `/api/invoices/${encodeURIComponent(invoiceNo)}/pay?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    cancelUrl: `/api/invoices/${encodeURIComponent(invoiceNo)}/cancel?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    receiptUrl: `/api/invoices/${encodeURIComponent(invoiceNo)}/receipt?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    sig,
    ts,
  }));
}

function isInvoiceVerifiedPaid(invoice) {
  if (!invoice || typeof invoice !== 'object') return false;
  const status = String(invoice.status || '').trim().toLowerCase();
  if (status === 'paid' || status === 'verified' || status === 'free_grant') return true;
  if (invoice?.meta?.free_grant?.active === true && status === 'paid') return true;
  return false;
}

// GET /api/invoices/:no/receipt?sig=&ts=
// Strict server-side gate: returns HTTP 403 while invoice is unpaid/pending/awaiting_verification.
async function handleInvoiceReceipt(request, env, invoiceNo) {
  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return resolved.error;
  const { invoice, clientId } = resolved;
  const token = extractToken(request);
  let authorised = false;
  if (token) {
    const payload = await verifyJwt(token, env?.JWT_Secret);
    authorised = Boolean(payload) && clientIdFromPayload(payload) === clientId;
  }
  if (!authorised) authorised = await verifyInvoiceSignature(request, env, invoice);
  if (!authorised) return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');
  if (!isInvoiceVerifiedPaid(invoice)) {
    return jsonError(403, 'invoice_unpaid', 'A paid receipt is only available after real payment verification.');
  }
  const dual = resolveInvoiceAmounts(invoice);
  const rawPaidAmount = Number(invoice.paid_amount);
  const paidAmount = Number.isFinite(rawPaidAmount) && rawPaidAmount >= 0
    ? rawPaidAmount
    : roundMoney(invoice.amount);
  return jsonResponse({
    ok: true,
    receipt: {
      invoice_no: invoice.invoice_no,
      status: invoice.status,
      currency: invoice.currency,
      amount: roundMoney(invoice.amount),
      amount_bdt: dual.amount_bdt,
      amount_usd: dual.amount_usd,
      paid_currency: String(invoice.paid_currency || invoice.currency || 'BDT').toUpperCase(),
      paid_amount: paidAmount,
      paid_via: invoice.paid_via || '',
      trx_id: invoice.trx_id || '',
      sender_number: invoice.sender_number || '',
      items: Array.isArray(invoice.items) ? invoice.items : [],
      coupon: invoice?.meta?.coupon || null,
      free_grant: invoice?.meta?.free_grant?.active === true,
      created_at: invoice.created_at || '',
      paid_at: invoice.paid_at || '',
    },
  });
}

async function handleApplyInvoiceCoupon(request, env, invoiceNo) {
  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return resolved.error;
  const { invoice, clientId } = resolved;
  const token = extractToken(request);
  let authorised = false;
  if (token) {
    const payload = await verifyJwt(token, env?.JWT_Secret);
    authorised = Boolean(payload) && clientIdFromPayload(payload) === clientId;
  }
  if (!authorised) authorised = await verifyInvoiceSignature(request, env, invoice);
  if (!authorised) return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');
  if (invoice.status === 'paid') return jsonError(409, 'already_paid', 'A paid invoice cannot be changed.');
  if (invoice.status !== 'pending') return jsonError(409, 'invoice_closed', 'This invoice is closed.');
  const deadline = Date.parse(invoice.expires_at || '');
  if (Number.isFinite(deadline) && deadline <= Date.now()) {
    return jsonError(409, 'invoice_expired', 'This invoice has expired.');
  }
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const code = String(body.value.coupon_code || body.value.coupon || '').trim();
  if (!code) return jsonError(400, 'invalid_code', 'Enter a text coupon code.');

  const stub = billingStub(env, clientId);
  const cycleCheck = await checkInfluencerFirstMonthEligibility(stub, {
    clientId,
    brandCode: String(invoice?.meta?.brand_unique_code || '').trim(),
    excludeInvoiceNo: invoiceNo,
  });
  const grossAmount = roundMoney(invoice?.meta?.coupon?.gross_amount ?? invoice.amount);
  const validation = await validateCoupon(env, {
    code,
    clientId,
    amount: grossAmount,
    currency: invoice.currency,
  });
  if (!validation.valid) {
    return jsonError(400, validation.error || 'coupon_invalid', 'This coupon cannot be applied to this invoice.');
  }
  if ((validation.data.kind || 'influencer') === 'influencer' && !cycleCheck.eligible) {
    return jsonError(
      400,
      'influencer_first_month_only',
      'Influencer discount applies to first month only. Renewal cycles are billed at full regular price.',
    );
  }
  const coupon = {
    kind: validation.data.kind || 'influencer',
    code: validation.data.code,
    discount_pct: validation.data.discount_pct,
    commission_pct: validation.data.commission_pct || 0,
    discount_amount: roundMoney(validation.data.discount_amount),
    gross_amount: grossAmount,
    net_paid_amount: roundMoney(validation.data.payable_amount),
    duration_type: validation.data.duration_type || '1_month',
    duration_months: validation.data.duration_months ?? 1,
    remaining_uses: validation.data.remaining_uses,
  };
  const nextAmount = roundMoney(validation.data.payable_amount);
  const nextDual = resolveInvoiceAmounts({ currency: invoice.currency, amount: nextAmount });
  const updated = await stub.updateInvoice({
    invoice_no: invoiceNo,
    patch: {
      amount: nextAmount,
      amount_bdt: nextDual.amount_bdt,
      amount_usd: nextDual.amount_usd,
      meta: { coupon, cycle_number: cycleCheck.cycle_number || 1, is_renewal: cycleCheck.cycle_number >= 2 },
    },
  });
  if (!updated.ok) return jsonError(400, updated.error, 'Could not apply coupon to this invoice.');
  await rememberInvoice(env, updated.invoice);
  const ts = currentTimestamp();
  const sig = await signBillingLink({
    clientId,
    invoiceNo,
    amount: updated.invoice.amount,
    ts,
  }, env.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    invoice: updated.invoice,
    coupon,
    sig,
    ts,
    invoice_url: `/invoice/${encodeURIComponent(invoiceNo)}?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    pay_url: `/api/invoices/${encodeURIComponent(invoiceNo)}/pay?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
    cancel_url: `/api/invoices/${encodeURIComponent(invoiceNo)}/cancel?sig=${encodeURIComponent(sig)}&ts=${encodeURIComponent(ts)}`,
  });
}

// GET /api/pay-methods — public QR image + address configuration for the invoice page.
// Only `enabled: true` methods are returned; a switched-OFF method is invisible.
async function handlePayMethods(request, env) {
  const config = await readPayMethods(env);
  const methods = publicPayMethods(config).filter((entry) => entry.enabled === true);
  return jsonResponse({ ok: true, methods });
}

async function handleCancelInvoice(request, env, invoiceNo) {
  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return resolved.error;
  const { invoice, clientId } = resolved;
  // Dashboard cancel (JWT) or the signed invoice page (HMAC) are both accepted.
  const token = extractToken(request);
  let authorised = false;
  if (token) {
    const payload = await verifyJwt(token, env?.JWT_Secret);
    authorised = Boolean(payload) && clientIdFromPayload(payload) === clientId;
  }
  if (!authorised) authorised = await verifyInvoiceSignature(request, env, invoice);
  if (!authorised) return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');

  if (invoice.status === 'paid') return jsonError(409, 'already_paid', 'A paid invoice cannot be cancelled.');
  if (invoice.status !== 'pending') return jsonResponse({ ok: true, already: true, status: invoice.status });
  const deadline = Date.parse(invoice.cancel_deadline || invoice.expires_at || '');
  if (Number.isFinite(deadline) && deadline <= Date.now()) {
    return jsonError(409, 'cancel_window_closed', 'The 15-minute cancel window has closed.');
  }
  const stub = billingStub(env, clientId);
  const closed = await stub.cancelInvoice({ invoice_no: invoiceNo });
  if (!closed.ok) return jsonError(400, closed.error, 'The invoice could not be cancelled.');
  return jsonResponse({ ok: true, status: closed.invoice?.status || 'cancelled' });
}

async function handlePayInvoice(request, env, invoiceNo) {
  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return resolved.error;
  const { invoice, clientId } = resolved;
  if (!(await verifyInvoiceSignature(request, env, invoice))) {
    return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');
  }
  if (invoice.status === 'paid') return jsonResponse({ ok: true, already: true, invoice });
  if (invoice.status !== 'pending') return jsonError(409, 'invoice_closed', 'This invoice is closed.');
  const deadline = Date.parse(invoice.expires_at || '');
  if (Number.isFinite(deadline) && deadline <= Date.now()) {
    return jsonError(409, 'invoice_expired', 'This invoice has expired.');
  }
  const stub = billingStub(env, clientId);

  // Same PDF rule on the enable step: an invoice that turns `site_capi` ON can only be
  // paid while `cname_edge_cache` is active or part of that same invoice. `social_capi`
  // is never blocked. This also covers invoices created before the rule existed.
  const beforePay = await stub.getServices();
  const payRequirement = checkServiceRequirements(
    (Array.isArray(invoice.items) ? invoice.items : []).map((item) => item.service_id || item.id),
    activeServiceIds(beforePay?.services),
  );
  if (!payRequirement.ok) {
    const isBase = payRequirement.error === 'base_plan_required';
    return jsonError(
      isBase ? 403 : 400,
      payRequirement.error,
      isBase
        ? 'An active Social Bot Base (or Digital & Course Social Bot Base) plan is required before activating this service.'
        : 'Site CAPI requires the CNAME Edge Cache service. Activate CNAME Edge Cache, then pay this invoice.',
      { service_id: payRequirement.service_id, missing: payRequirement.missing },
    );
  }

  const existingGrant = invoice?.meta?.free_grant?.active === true ? invoice.meta.free_grant : null;
  const lookupGrant = !existingGrant && Number(invoice.amount) > 0
    ? await readFreeGrantFor(env, { clientId, brandCode: invoice?.meta?.brand_unique_code || '' })
    : null;
  const grantCalc = lookupGrant ? applyBrandGrantDiscount(lookupGrant, invoice.amount) : null;
  const freeGrant = lookupGrant && grantCalc?.is_free ? { ...lookupGrant, ...grantCalc } : null;
  const effectiveAmount = freeGrant ? 0 : (grantCalc ? grantCalc.payable_amount : roundMoney(invoice.amount));

  // CRITICAL: Never flip a non-zero pending invoice to PAID without real server-side
  // payment verification (signed SMS/email webhook) or explicit 100% free grant / 100% coupon.
  if (effectiveAmount > 0) {
    return jsonError(
      402,
      'payment_verification_required',
      'Payment has not been verified yet. Please complete payment with Rizon, RedotPay, or Bangla QR (Nagad Business).',
    );
  }

  const paidPatch = freeGrant
    ? { amount: 0, meta: { ...(invoice.meta || {}), free_grant: freeGrant }, paid_via: 'free_grant' }
    : { paid_via: invoice?.meta?.coupon ? 'coupon_100' : 'free_grant' };
  const paid = await stub.markPaid({ invoice_no: invoiceNo, patch: paidPatch });
  if (!paid.ok) return jsonError(400, paid.error, 'The payment could not be confirmed.');
  await rememberInvoice(env, paid.invoice);

  // EdTech video/live or Exam Wallet top-up invoices credit through the Middle Worker.
  let credit = null;
  if (isExamWalletTopupInvoice(paid.invoice) && paid.invoice?.meta?.brand_unique_code) {
    credit = await creditExamWalletTopup(env, paid.invoice);
  } else if (paid.invoice?.kind === 'edtech_topup' && paid.invoice?.meta?.brand_unique_code) {
    credit = await creditEdtechTopup(env, paid.invoice);
  }
  // Influencer coupon: idempotent conversion + 40% commission on PAID.
  const coupon = await redeemCoupon(env, paid.invoice, '');
  const receipt = await enqueueBillingActivation(env, paid.invoice, { enabled: paid.enabled });
  return jsonResponse({ ok: true, invoice: paid.invoice, enabled: paid.enabled, kv: paid.kv, credit, coupon, receipt });
}

async function creditEdtechTopup(env, invoice) {
  const meta = invoice?.meta || {};
  const brand = String(meta.brand_unique_code || '').trim();
  const secret = String(env?.HMAC_SECRET || '');
  if (!brand || !secret) return { ok: false, error: 'missing_credit_config' };
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    `topup-credit|${brand}|${meta.kind || ''}|${meta.minutes || 0}|${invoice.invoice_no}|${ts}`,
  );
  const body = JSON.stringify({
    brand_unique_code: brand,
    kind: meta.kind || '',
    minutes: Number(meta.minutes) || 0,
    invoice_no: invoice.invoice_no,
    ts,
    signature,
  });
  const target = env?.EDTECH_WORKER;
  try {
    const response = target && typeof target.fetch === 'function'
      ? await target.fetch(new Request('https://nocode-middle-worker/api/nc/v1/internal/edtech/topup/credit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }))
      : await fetch('https://nc-middle.socialagent.site/api/nc/v1/internal/edtech/topup/credit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const json = await response.json().catch(() => ({}));
    return { ok: response.ok && json.ok === true, status: response.status, result: json };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

function isExamWalletTopupInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object') return false;
  const kind = String(invoice.kind || invoice?.meta?.kind || '').trim().toLowerCase();
  if (kind === 'exam_wallet_topup' || invoice?.meta?.exam_wallet === true) return true;
  if (Array.isArray(invoice.items)) {
    return invoice.items.some((item) => {
      const id = String(item?.service_id || item?.id || '').toLowerCase();
      return id.includes('exam_wallet') || id.includes('exam-wallet');
    });
  }
  return false;
}

// HMAC-signed credit hook for Exam Wallet Top-Up invoices -> Middle Worker
// POST /api/nc/v1/internal/edtech/exam-wallet/credit (idempotent by invoice_no).
async function creditExamWalletTopup(env, invoice) {
  const meta = invoice?.meta || {};
  const brand = String(meta.brand_unique_code || '').trim();
  const secret = String(env?.HMAC_SECRET || '');
  const rawUsd = Number(meta.amount_usd ?? (String(invoice?.currency || '').toUpperCase() === 'USD' ? invoice.amount : bdtToUsd(invoice?.amount)));
  if (!brand || !secret || !Number.isFinite(rawUsd) || rawUsd <= 0) {
    return { ok: false, error: 'missing_exam_wallet_credit_config' };
  }
  const amountStr = rawUsd.toFixed(2);
  const reference = String(invoice.invoice_no || '').trim();
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    `exam-wallet-credit|${brand}|${amountStr}|${reference}|${ts}`,
  );
  const body = JSON.stringify({
    brand_unique_code: brand,
    amount_usd: Number(amountStr),
    reference,
    note: `Exam credit top-up (${reference})`,
    ts,
    signature,
  });
  const target = env?.EDTECH_WORKER;
  try {
    const response = target && typeof target.fetch === 'function'
      ? await target.fetch(new Request('https://nocode-middle-worker/api/nc/v1/internal/edtech/exam-wallet/credit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }))
      : await fetch('https://nc-middle.socialagent.site/api/nc/v1/internal/edtech/exam-wallet/credit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const json = await response.json().catch(() => ({}));
    return { ok: response.ok && json.ok === true, status: response.status, result: json };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

// ---------- POST /api/topup/invoices (EdTech page -> Middle Worker -> here) ----------

async function handleTopupInvoice(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const brand = String(body.value.brand_unique_code || '').trim();
  let clientId = String(body.value.client_id || brand).trim();
  // When the dashboard session is forwarded, the DO key is the JWT's client id so the
  // top-up invoice also appears in that client's "My Invoices".
  const sessionToken = extractToken(request);
  if (sessionToken) {
    const payload = await verifyJwt(sessionToken, env?.JWT_Secret);
    const jwtClient = clientIdFromPayload(payload);
    if (jwtClient) clientId = jwtClient;
  }
  const kind = body.value.kind === 'live' ? 'live' : 'video';
  const packageId = String(body.value.package_id || '').trim().toLowerCase();
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || '');
  if (!brand || !clientId || !packageId || !signature) {
    return jsonError(400, 'missing_fields', 'brand_unique_code, client_id, package_id and signature are required.');
  }
  const expected = await hmacSha256Hex(secret, `topup|${brand}|${clientId}|${kind}|${packageId}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The top-up request signature is not valid.');
  }
  const stampSec = Number(ts);
  if (!Number.isInteger(stampSec) || Math.abs(Math.floor(Date.now() / 1000) - stampSec) > 900) {
    return jsonError(401, 'expired_signature', 'The top-up request signature has expired.');
  }
  // The price comes from KV, never from the request body.
  const [packages, { pricing }] = await Promise.all([readTopupPackages(env), readPricing(env)]);
  const pack = findTopupPackage(packages, kind, packageId);
  if (!pack) return jsonError(400, 'unknown_package', 'This top-up package does not exist.');
  const stub = billingStub(env, clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');

  const topupDual = resolveInvoiceAmounts({
    currency: pricing.currency,
    amount: pack.price,
    amount_bdt: pack.price_bdt,
    amount_usd: pack.price_usd,
  });
  const invoice = buildPendingInvoice({
    clientId,
    kind: 'edtech_topup',
    items: [{ service_id: `edtech-${kind}-topup`, name: pack.name, price: pack.price, price_bdt: topupDual.amount_bdt, price_usd: topupDual.amount_usd, days: 0 }],
    amount: pack.price,
    amountBdt: topupDual.amount_bdt,
    amountUsd: topupDual.amount_usd,
    currency: pricing.currency,
    meta: {
      brand_unique_code: brand,
      kind,
      minutes: pack.minutes,
      package_id: pack.id,
      package_name: pack.name,
      price_bdt: topupDual.amount_bdt,
      amount_usd: topupDual.amount_usd,
    },
  });
  const created = await stub.createInvoice(invoice);
  if (!created.ok) return jsonError(503, created.error, 'The top-up invoice could not be stored.');
  await rememberInvoice(env, created.invoice || invoice);
  const stamp = currentTimestamp();
  const sig = await signBillingLink({
    clientId,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts: stamp,
  }, secret);
  return jsonResponse({
    ok: true,
    invoice_no: invoice.invoice_no,
    amount: invoice.amount,
    amount_bdt: invoice.amount_bdt,
    amount_usd: invoice.amount_usd,
    currency: invoice.currency,
    minutes: pack.minutes,
    pay_url: `/invoice/${encodeURIComponent(invoice.invoice_no)}?sig=${sig}&ts=${stamp}`,
    sig,
    ts: stamp,
  }, 201);
}

// ---------- POST /api/invoices/exam-wallet-topup (Dashboard JWT -> unpaid invoice) ----------

const EXAM_WALLET_MIN_USD = 1;
const EXAM_WALLET_MAX_USD = 500;

async function handleCreateExamWalletTopupInvoice(request, env) {
  const session = await requireDashboardSession(request, env);
  if (session.error) return session.error;
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  const brandCode = String(body.value.brand_unique_code || body.value.brand_code || body.value.brand || '').trim();
  if (!brandCode) {
    return jsonError(400, 'missing_brand_code', 'Select a brand before creating an Exam Credits top-up invoice.');
  }
  const rawUsd = Number(body.value.amount_usd ?? body.value.amount ?? 0);
  if (!Number.isFinite(rawUsd) || rawUsd < EXAM_WALLET_MIN_USD || rawUsd > EXAM_WALLET_MAX_USD) {
    return jsonError(
      400,
      'invalid_amount',
      `Exam credit top-up amount must be between $${EXAM_WALLET_MIN_USD} and $${EXAM_WALLET_MAX_USD}.`,
    );
  }
  const amountUsd = roundMoney(rawUsd);
  const stub = billingStub(env, session.clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');

  const amountBdt = usdToBdt(amountUsd);
  const invoice = buildPendingInvoice({
    clientId: session.clientId,
    kind: 'exam_wallet_topup',
    items: [{
      service_id: 'exam_wallet_topup',
      name: `Exam Credits Top-Up ($${amountUsd.toFixed(2)})`,
      price: amountUsd,
      price_usd: amountUsd,
      price_bdt: amountBdt,
      currency: 'USD',
      days: 0,
    }],
    amount: amountUsd,
    amountBdt,
    amountUsd,
    currency: 'USD',
    meta: {
      kind: 'exam_wallet_topup',
      exam_wallet: true,
      brand_unique_code: brandCode,
      amount_usd: amountUsd,
      price_bdt: amountBdt,
    },
  });
  const created = await stub.createInvoice(invoice);
  if (!created.ok) return jsonError(503, created.error, 'The Exam Credits top-up invoice could not be stored.');
  await rememberInvoice(env, created.invoice || invoice);
  const ts = currentTimestamp();
  const sig = await signBillingLink({
    clientId: session.clientId,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
  }, env.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    invoice: created.invoice || invoice,
    invoice_no: invoice.invoice_no,
    amount_usd: amountUsd,
    amount_bdt: amountBdt,
    amount: invoice.amount,
    currency: invoice.currency,
    pay_url: `/invoice/${encodeURIComponent(invoice.invoice_no)}?sig=${sig}&ts=${ts}`,
    cancel_url: `/api/invoices/${encodeURIComponent(invoice.invoice_no)}/cancel?sig=${sig}&ts=${ts}`,
    sig,
    ts,
  }, 201);
}

// ---------- POST /api/invoices/live-topup (Dashboard JWT -> unpaid Live Credits invoice) ----------

async function handleCreateLiveTopupInvoice(request, env) {
  const session = await requireDashboardSession(request, env);
  if (session.error) return session.error;
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  if (!env?.HMAC_SECRET) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  const brandCode = String(body.value.brand_unique_code || body.value.brand_code || body.value.brand || '').trim();
  if (!brandCode) {
    return jsonError(400, 'missing_brand_code', 'Select a brand before topping up Live Class credits.');
  }
  const { pricing } = await readPricing(env);
  const packages = await readTopupPackages(env, pricing.live_class_rate);
  const hasCustomMinutes = body.value.minutes !== undefined && body.value.minutes !== null && body.value.minutes !== '';

  let minutes = 0;
  let packageId = '';
  let packageName = '';

  if (hasCustomMinutes) {
    const rawMinutes = Number(body.value.minutes);
    if (!Number.isFinite(rawMinutes) || !Number.isInteger(rawMinutes) || rawMinutes < LIVE_TOPUP_MIN_MINUTES || rawMinutes > LIVE_TOPUP_MAX_MINUTES) {
      return jsonError(
        400,
        'invalid_minutes',
        `Live Class top-up must be a whole number between ${LIVE_TOPUP_MIN_MINUTES.toLocaleString('en-US')} and ${LIVE_TOPUP_MAX_MINUTES.toLocaleString('en-US')} participant-minutes.`,
      );
    }
    minutes = rawMinutes;
    packageId = `live-custom-${minutes}`;
    packageName = `Live class ${minutes.toLocaleString('en-US')} min`;
  } else {
    const requestedPackId = String(body.value.package_id || 'live-600').trim().toLowerCase();
    const pack = findTopupPackage(packages, 'live', requestedPackId);
    if (!pack) {
      return jsonError(400, 'unknown_package', 'Selected Live Class credit package does not exist.');
    }
    minutes = pack.minutes;
    packageId = pack.id;
    packageName = pack.name;
  }

  // Price is ALWAYS calculated authoritatively server-side from the canonical Live Class rate.
  const priced = computeLiveTopupPrice(minutes, pricing.live_class_rate);
  if (!Number.isFinite(priced.price_usd) || priced.price_usd <= 0) {
    return jsonError(400, 'invalid_live_rate', 'Live Class top-up rate is not configured properly.');
  }
  const stub = billingStub(env, session.clientId);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');

  const invoice = buildPendingInvoice({
    clientId: session.clientId,
    kind: 'edtech_topup',
    items: [{
      service_id: 'edtech-live-topup',
      name: packageName,
      price: priced.price_usd,
      price_usd: priced.price_usd,
      price_bdt: priced.price_bdt,
      currency: 'USD',
      days: 0,
    }],
    amount: priced.price_usd,
    amountBdt: priced.price_bdt,
    amountUsd: priced.price_usd,
    currency: 'USD',
    meta: {
      brand_unique_code: brandCode,
      kind: 'live',
      minutes,
      package_id: packageId,
      package_name: packageName,
      rate_usd_per_min: pricing.live_class_rate?.usd_per_participant_min,
      rate_bdt_per_min: pricing.live_class_rate?.bdt_per_participant_min,
      amount_usd: priced.price_usd,
      price_bdt: priced.price_bdt,
    },
  });
  const created = await stub.createInvoice(invoice);
  if (!created.ok) return jsonError(503, created.error, 'The Live Class top-up invoice could not be stored.');
  await rememberInvoice(env, created.invoice || invoice);
  const ts = currentTimestamp();
  const sig = await signBillingLink({
    clientId: session.clientId,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
  }, env.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    invoice: created.invoice || invoice,
    invoice_no: invoice.invoice_no,
    amount: invoice.amount,
    amount_usd: priced.price_usd,
    amount_bdt: priced.price_bdt,
    currency: invoice.currency,
    minutes,
    pay_url: `/invoice/${encodeURIComponent(invoice.invoice_no)}?sig=${sig}&ts=${ts}`,
    cancel_url: `/api/invoices/${encodeURIComponent(invoice.invoice_no)}/cancel?sig=${sig}&ts=${ts}`,
    sig,
    ts,
  }, 201);
}

// ---------- POST /internal/services/expire (DO alarm -> only that service OFF) ----------

async function handleInternalExpire(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const clientId = String(body.value.client_id || '').trim();
  const serviceId = String(body.value.service_id || '').trim().toLowerCase();
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || '');
  if (!clientId || !serviceId || !signature) {
    return jsonError(400, 'missing_fields', 'client_id, service_id and signature are required.');
  }
  const expected = await hmacSha256Hex(secret, `service-expire|${clientId}|${serviceId}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The expiry signature is not valid.');
  }
  const result = await applyServiceStateToKvs(env, clientId, [{
    service_id: serviceId,
    status: 'off',
  }]);
  return jsonResponse({ ok: result.ok === true, service_id: serviceId, kv: result.results || {} });
}

// ---------- safe read-only Payment Email Security Status ----------
// Returns booleans/modes ONLY — never exposes raw email addresses or secrets.
async function handlePaymentEmailSecurityStatus(request, env) {
  return jsonResponse({
    ok: true,
    ...paymentEmailSecurityStatus(env),
  });
}

// HMAC-signed internal service override (manual Renew/Extend/Expire/Lifetime from SuperAdmin).
async function handleInternalServiceOverride(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const clientId = String(body.value.client_id || '').trim();
  const serviceId = String(body.value.service_id || '').trim().toLowerCase();
  const action = String(body.value.action || 'extend').trim().toLowerCase();
  const days = Math.min(Math.max(Math.trunc(Number(body.value.days) || SERVICE_PERIOD_DAYS), 1), 3650);
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || '');
  if (!clientId || !serviceId || !signature) {
    return jsonError(400, 'missing_fields', 'client_id, service_id and signature are required.');
  }
  const expected = await hmacSha256Hex(secret, `service-override|${clientId}|${serviceId}|${action}|${days}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The override signature is not valid.');
  }
  const stub = billingStub(env, clientId);
  if (stub && typeof stub.overrideService === 'function') {
    const res = await stub.overrideService({ service_id: serviceId, action, days });
    if (!res?.ok) return jsonError(400, res?.error || 'override_failed', 'Could not update service state.');
    return jsonResponse({ ok: true, client_id: clientId, service_id: serviceId, action, entry: res.entry, kv: res.kv || {} });
  }
  const applied = applyManualServiceAction({}, { serviceId, action, days });
  if (!applied.ok) return jsonError(400, applied.error, 'Invalid service override.');
  const kvRes = await applyServiceStateToKvs(env, clientId, [applied.entry]);
  return jsonResponse({ ok: kvRes.ok === true, client_id: clientId, service_id: serviceId, action, entry: applied.entry, kv: kvRes.results || {} });
}

// HMAC-signed internal single-invoice revocation (SuperAdmin erroneous/test invoice reset).
// Strictly scoped by exact `brand_code` + `invoice_id`; NEVER deletes brands, posts, courses, or domains.
async function handleInternalRevokeInvoice(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');

  const brandCode = String(body.value.brand_code || '').trim();
  const invoiceId = String(body.value.invoice_id || '').trim();
  const confirm = body.value.confirm === true;
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || '');

  if (!confirm) {
    return jsonError(400, 'confirm_required', 'Explicit confirmation (confirm: true) is required.');
  }
  if (!/^[a-z0-9]+-[a-z0-9]+$/i.test(brandCode) || brandCode.length > 40) {
    return jsonError(400, 'invalid_brand_code', 'Provide an exact brand_code (e.g. 2-000002).');
  }
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(invoiceId)) {
    return jsonError(400, 'invalid_invoice_id', 'Provide an exact invoice_id.');
  }
  if (!signature || !ts) {
    return jsonError(400, 'missing_signature', 'ts and signature are required.');
  }
  const stampSec = Number(ts);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(stampSec) || Math.abs(nowSec - stampSec) > 300) {
    return jsonError(401, 'expired_signature', 'The revocation request signature has expired.');
  }
  const expected = await hmacSha256Hex(secret, `invoice-revoke|${brandCode}|${invoiceId}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The revocation signature is not valid.');
  }

  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return jsonError(503, 'kv_not_configured', 'Service KV is not configured.');

  let index = null;
  try {
    const raw = await kv.get(invoiceIndexKey(invoiceId));
    if (raw) index = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    index = null;
  }
  if (!index || !index.client_id) {
    return jsonError(404, 'invoice_not_found', 'Invoice not found.');
  }
  const indexBrand = String(index.brand_unique_code || index.meta?.brand_unique_code || '').trim();
  if (indexBrand && indexBrand.toLowerCase() !== brandCode.toLowerCase()) {
    return jsonError(403, 'brand_mismatch', 'This invoice does not belong to the specified brand_code.');
  }

  const clientId = String(index.client_id).trim();
  const stub = billingStub(env, clientId);
  let revokedServices = [];
  let already = false;
  let kvResult = { ok: true, removed: [] };

  if (stub && typeof stub.revokeInvoice === 'function') {
    const res = await stub.revokeInvoice({ invoice_no: invoiceId, brand_code: brandCode });
    if (!res?.ok) {
      const code = res?.error === 'brand_mismatch' ? 403 : (res?.error === 'invoice_not_found' ? 404 : 400);
      return jsonError(code, res?.error || 'revoke_failed', 'Could not revoke invoice.');
    }
    revokedServices = Array.isArray(res.revoked_services) ? res.revoked_services : [];
    already = res.already === true;
    kvResult = res.kv || kvResult;
    if (res.invoice) {
      await rememberInvoice(env, { ...res.invoice, status: 'revoked', paid_at: '' });
    }
  } else {
    if (!indexBrand || indexBrand.toLowerCase() !== brandCode.toLowerCase()) {
      return jsonError(403, 'brand_mismatch', 'This invoice does not match the specified brand_code.');
    }
    const serviceHints = Array.isArray(index.services)
      ? index.services.map((s) => String(typeof s === 'string' ? s : (s?.service_id || s?.id || '')).trim().toLowerCase()).filter(Boolean)
      : [];
    kvResult = await removeRevokedServicesFromKvs(env, clientId, serviceHints, invoiceId);
    revokedServices = kvResult.removed || [];
    already = String(index.status || '').toLowerCase() === 'revoked';
    const nowIso = new Date().toISOString();
    await kv.put(invoiceIndexKey(invoiceId), JSON.stringify({
      ...index,
      status: 'revoked',
      paid_at: '',
      revoked_at: already && index.revoked_at ? index.revoked_at : nowIso,
    }), { expirationTtl: 90 * 24 * 60 * 60 }).catch(() => {});
  }

  return jsonResponse({
    ok: true,
    already,
    brand_code: brandCode,
    invoice_id: invoiceId,
    client_id: clientId,
    status: 'revoked',
    revoked_services: revokedServices,
    kv: kvResult,
  });
}

// ---------- direct payment sessions (Nagad QR / Rizon / RedotPay) ----------

function paymentKv(env) {
  return env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
}

function qrImageUrl(env, payload) {
  if (!payload) return '';
  const base = String(env?.QR_IMAGE_BASE || 'https://api.qrserver.com/v1/create-qr-code/').replace(/\/?$/, '/');
  return `${base}?size=260x260&margin=10&data=${encodeURIComponent(payload)}`;
}

async function authorizeInvoiceAccess(request, env, invoice, body = {}) {
  const token = extractToken(request);
  if (token) {
    const payload = await verifyJwt(token, env?.JWT_Secret);
    if (payload && clientIdFromPayload(payload) === invoice.client_id) return true;
  }
  if (!env?.HMAC_SECRET) return false;
  const url = new URL(request.url);
  const sig = String(body?.sig || url.searchParams.get('sig') || '').toLowerCase();
  const ts = String(body?.ts || url.searchParams.get('ts') || '');
  return verifyBillingLink({
    clientId: invoice.client_id,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
    sig,
  }, env.HMAC_SECRET);
}

async function handleStartPaymentSession(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const invoiceNo = String(body.value.invoice_no || '').trim();
  if (!invoiceNo) return jsonError(400, 'missing_invoice', 'invoice_no is required.');
  const kv = paymentKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'The payment store is not configured.');

  const resolved = await resolveInvoice(env, invoiceNo);
  if (resolved.error) return resolved.error;
  const { invoice } = resolved;
  if (!(await authorizeInvoiceAccess(request, env, invoice, body.value))) {
    return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');
  }
  if (invoice.status === 'paid') return jsonResponse({ ok: true, already: true, paid: true });
  if (invoice.status !== 'pending') return jsonError(409, 'invoice_closed', 'This invoice is closed.');
  const deadline = Date.parse(invoice.expires_at || '');
  if (Number.isFinite(deadline) && deadline <= Date.now()) {
    return jsonError(409, 'invoice_expired', 'This invoice has expired.');
  }

  const method = normalizePaymentMethod(body.value.method);
  if (!method) return jsonError(400, 'invalid_method', 'Use nagad, rizon or redotpay.');

  const now = Date.now();
  let result = { ok: false, error: 'session_failed' };
  const candidates = EMAIL_METHODS.includes(method)
    ? microOffsetCandidates()
    : [{ offset: 0, decimals: 2 }];
  for (const candidate of candidates) {
    const built = buildPaymentSession({
      invoice,
      method,
      senderPhone: body.value.sender_phone || body.value.senderPhone || '',
      now,
      microOffset: candidate.offset,
      microDecimals: candidate.decimals,
    });
    if (!built.ok) {
      return jsonError(400, built.error, 'The payment session could not be created.');
    }
    result = await startPaymentSession(kv, built.session, now);
    if (result.ok || result.error !== 'amount_collision') break;
  }
  if (!result.ok) {
    const status = result.error === 'phone_locked' || result.error === 'invoice_locked' ? 409 : 400;
    return jsonResponse({
      ok: false,
      error: result.error,
      message: result.error === 'phone_locked'
        ? 'This Nagad number already has an active 10-minute session. Wait for it to finish or use another number.'
        : (result.error === 'invoice_locked'
          ? 'This invoice already has an active payment session.'
          : 'The payment session could not be created.'),
      existing: result.existing || null,
    }, status);
  }

  const config = await readPayMethods(env);
  const methodConfig = (method === 'nagad' ? (config.methods.nagad || config.methods.bangla_qr) : config.methods[method]) || {};
  const address = method === 'nagad' ? '' : (methodConfig.address || methodConfig.account_id || '');
  const view = paymentSessionView(result.session, now, { address });
  const qrImage = methodConfig.qr_image_url || (method === 'nagad' ? qrImageUrl(env, view.qr_payload) : '');
  return jsonResponse({
    ok: true,
    session: view,
    qr_image_url: qrImage,
    address: method === 'nagad' ? '' : (methodConfig.address || ''),
    account_id: method === 'nagad' ? '' : (methodConfig.account_id || ''),
    copy_address: method !== 'nagad' && Boolean(methodConfig.address || methodConfig.account_id),
    copy_amount: true,
    download_qr: method !== 'rizon',
    method_label: methodConfig.label || method,
  }, 201);
}

async function handlePaymentSessionStatus(request, env, sessionId) {
  const kv = paymentKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'The payment store is not configured.');
  const session = await getPaymentSession(kv, sessionId);
  if (!session) return jsonError(404, 'session_not_found', 'This payment session does not exist.');
  const config = await readPayMethods(env);
  const methodConfig = (session.method === 'nagad' ? (config.methods.nagad || config.methods.bangla_qr) : config.methods[session.method]) || {};
  const address = session.method === 'nagad' ? '' : (methodConfig.address || methodConfig.account_id || '');
  const view = paymentSessionView(session, Date.now(), { address });
  return jsonResponse({
    ok: true,
    session: view,
    qr_image_url: methodConfig.qr_image_url || (session.method === 'nagad' ? qrImageUrl(env, view.qr_payload) : ''),
    address: session.method === 'nagad' ? '' : (methodConfig.address || ''),
    account_id: session.method === 'nagad' ? '' : (methodConfig.account_id || ''),
    copy_address: session.method !== 'nagad' && Boolean(methodConfig.address || methodConfig.account_id),
    copy_amount: true,
    download_qr: session.method !== 'rizon',
    method_label: methodConfig.label || session.method,
  });
}

// POST /api/pay/sessions/:id/verify-trx — Fail-closed backup TrxID verification
// (only used after the 10-minute Bangla QR session expires or mismatches).
async function handleVerifySessionTrx(request, env, sessionId) {
  const kv = paymentKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'The payment store is not configured.');
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const trxId = normalizeTrxId(body.value.trx_id || body.value.trxId || '');
  if (!trxId) {
    return jsonError(400, 'invalid_trx_id', 'Enter a valid Transaction ID (6 to 40 letters or digits).');
  }
  const session = await getPaymentSession(kv, sessionId);
  if (!session) return jsonError(404, 'session_not_found', 'This payment session does not exist.');
  const resolved = await resolveInvoice(env, session.invoice_no);
  if (resolved.error) return resolved.error;
  if (!(await authorizeInvoiceAccess(request, env, resolved.invoice, body.value))) {
    return jsonError(403, 'invalid_signature', 'This invoice link signature is not valid.');
  }
  if (session.status === 'paid' || resolved.invoice.status === 'paid') {
    return jsonResponse({ ok: true, already: true, paid: true, status: 'paid', invoice_no: session.invoice_no });
  }
  if (session.method !== 'nagad') {
    return jsonError(400, 'trx_not_supported', 'Manual TrxID fallback is only available for Bangla QR (Nagad Business).');
  }
  const matched = await matchBackupTrx(kv, { session, trxId });
  if (!matched.matched) {
    const status = matched.reason === 'trx_already_used'
      ? 409
      : (matched.reason === 'amount_mismatch' ? 400 : 404);
    const messages = {
      trx_already_used: 'This Transaction ID has already been used.',
      amount_mismatch: 'The payment amount for this Transaction ID does not match the invoice total.',
      trx_expired: 'This Transaction ID has expired.',
      trx_not_found: 'No verified payment matched this Transaction ID yet. Please double-check or try again shortly.',
      invalid_trx_id: 'Enter a valid Transaction ID.',
    };
    return jsonResponse({
      ok: false,
      verified: false,
      paid: false,
      error: matched.reason || 'trx_not_found',
      message: messages[matched.reason] || 'Transaction ID could not be verified.',
    }, status);
  }
  const settled = await settleSessionPayment(env, session, {
    trxId: matched.sms.trx_id,
    amount: matched.sms.amount,
    method: 'nagad',
  });
  if (!settled.ok) return jsonError(502, settled.error, 'The payment could not be confirmed.');
  await markTrxUsed(kv, matched.sms.trx_id, { invoiceNo: session.invoice_no, method: 'nagad' });
  return jsonResponse({ ok: true, verified: true, matched: true, ...settled });
}

// Shared settlement for the SMS + email webhooks. The invoice amount stays the server
// price; the received unique-cent amount is recorded in `paid_amount`.
async function settleSessionPayment(env, session, { trxId = '', amount = 0, method = '', now = Date.now() } = {}) {
  const kv = paymentKv(env);
  const resolved = await resolveInvoice(env, session.invoice_no);
  if (resolved.error) return { ok: false, error: 'invoice_not_found' };
  const { invoice, clientId } = resolved;
  let paid = null;
  if (invoice.status === 'paid') {
    paid = { ok: true, already: true, invoice };
  } else {
    const stub = billingStub(env, clientId);
    if (!stub) return { ok: false, error: 'billing_object_unavailable' };
    paid = await stub.markPaid({
      invoice_no: invoice.invoice_no,
      patch: {
        paid_via: method || session.method,
        paid_via_mode: 'direct_session',
        paid_currency: session.currency,
        paid_amount: Number(amount) || session.amount,
        trx_id: String(trxId || '').slice(0, 80),
        sender_number: String(session.sender_phone || '').slice(0, 32),
      },
    });
    if (!paid?.ok) return { ok: false, error: paid?.error || 'payment_failed' };
    await rememberInvoice(env, paid.invoice);
  }
  let credit = null;
  if (isExamWalletTopupInvoice(paid.invoice) && paid.invoice?.meta?.brand_unique_code) {
    credit = await creditExamWalletTopup(env, paid.invoice);
  } else if (paid.invoice?.kind === 'edtech_topup' && paid.invoice?.meta?.brand_unique_code) {
    credit = await creditEdtechTopup(env, paid.invoice);
  }
  const coupon = await redeemCoupon(env, paid.invoice, paid.invoice?.meta?.buyer_email || '');
  const receipt = await enqueueBillingActivation(env, paid.invoice, { enabled: paid.enabled || [] });
  await markPaymentSessionPaid(kv, session, { trxId, amount, now });
  return {
    ok: true,
    paid: true,
    invoice_no: invoice.invoice_no,
    amount: Number(amount) || session.amount,
    enabled: paid.enabled || [],
    kv: paid.kv || null,
    credit,
    coupon,
    receipt,
  };
}

function freshWebhookTimestamp(ts, maxAgeSeconds = 900) {
  const stamp = Number(ts);
  if (!Number.isInteger(stamp) || stamp <= 0) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - stamp) <= maxAgeSeconds;
}

async function handleSmsWebhook(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.PAYMENT_WEBHOOK_SECRET || env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'webhook_secret_not_configured', 'PAYMENT_WEBHOOK_SECRET / HMAC_SECRET is not configured.');
  const kv = paymentKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'The payment store is not configured.');

  const provider = String(body.value.provider || 'nagad').trim().toLowerCase();
  const senderPhone = String(body.value.sender_phone || body.value.sender || '').trim();
  const amount = Number(body.value.amount);
  const trxId = String(body.value.trx_id || body.value.trxId || '').trim().slice(0, 80);
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || body.value.sig || '').trim().toLowerCase();
  if (provider !== 'nagad') return jsonError(400, 'unsupported_provider', 'Only Nagad SMS is accepted here.');
  if (!freshWebhookTimestamp(ts)) return jsonError(401, 'expired_signature', 'The SMS webhook signature has expired.');
  const expected = await signPaymentWebhook(secret, smsSignatureText({ provider, senderPhone, amount, trxId, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The SMS webhook signature is not valid.');
  }

  if (trxId && await isTrxUsed(kv, trxId)) {
    return jsonResponse({ ok: true, matched: false, reason: 'duplicate_trx', trx_id: trxId });
  }
  const match = await matchSmsPayment(kv, { senderPhone, amount });
  if (!match.matched) {
    if (trxId) {
      await recordIncomingSms(kv, { provider, senderPhone, amount, trxId });
    }
    return jsonResponse({ ok: true, matched: false, reason: match.reason, trx_id: trxId });
  }
  const settled = await settleSessionPayment(env, match.session, { trxId, amount, method: 'nagad' });
  if (!settled.ok) return jsonError(502, settled.error, 'The payment could not be confirmed.');
  if (trxId) {
    await markTrxUsed(kv, trxId, { invoiceNo: match.session.invoice_no, method: 'nagad' });
  }
  return jsonResponse({ ok: true, matched: true, ...settled });
}

async function handleEmailWebhook(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.PAYMENT_WEBHOOK_SECRET || env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'webhook_secret_not_configured', 'PAYMENT_WEBHOOK_SECRET / HMAC_SECRET is not configured.');
  const kv = paymentKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'The payment store is not configured.');

  const method = normalizePaymentMethod(body.value.method);
  const from = String(body.value.from || '').trim().toLowerCase().slice(0, 200);
  const amount = Number(body.value.amount);
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || body.value.sig || '').trim().toLowerCase();
  if (!EMAIL_METHODS.includes(method)) return jsonError(400, 'invalid_method', 'Use rizon or redotpay.');
  if (!isAllowedEmailSender(from, env)) {
    return jsonError(403, 'sender_domain_blocked', 'Only rizon.com / *.rizon.com and redotpay.com / *.redotpay.com senders are accepted.');
  }
  if (!freshWebhookTimestamp(ts)) return jsonError(401, 'expired_signature', 'The email webhook signature has expired.');
  const expected = await signPaymentWebhook(secret, emailSignatureText({ method, from, amount, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The email webhook signature is not valid.');
  }
  if (String(env?.REQUIRE_EMAIL_AUTH || '').toLowerCase() === 'true') {
    const auth = parseEmailAuthResults(body.value.authentication_results || body.value.auth_results || '');
    if (!auth.pass) {
      return jsonError(403, 'email_auth_failed', 'SPF and DKIM must both pass for Rizon / RedotPay emails.');
    }
  }

  const match = await matchEmailPayment(kv, { method, from, amount, env });
  if (!match.matched) {
    return jsonResponse({ ok: true, matched: false, reason: match.reason, from });
  }
  const settled = await settleSessionPayment(env, match.session, { trxId: `EMAIL-${Date.now()}`, amount, method });
  if (!settled.ok) return jsonError(502, settled.error, 'The payment could not be confirmed.');
  return jsonResponse({ ok: true, matched: true, ...settled });
}

// ---------- POST /internal/billing/sms-match (platform billing brand only) ----------
//
// checkoutworker verifies the Android forwarder HMAC first, then forwards here when
// `brand_id === platform_billing_brand_id`. A normal client never reaches this route
// and can never mark its own platform invoice paid.

const BILLING_SMS_PREFIX = 'billing-sms';

function billingSmsText({ brand, senderPhone, amount, trxId, ts }) {
  return `${BILLING_SMS_PREFIX}|${brand}|${senderPhone}|${amount}|${trxId}|${ts}`;
}

async function findPendingInvoiceByAmount(env, amount) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.list !== 'function') return null;
  const target = roundMoney(amount);
  const listed = await kv.list({ prefix: 'billing_invoice:', limit: 1000 }).catch(() => null);
  for (const entry of listed?.keys || []) {
    const invoiceNo = String(entry.name || '').slice('billing_invoice:'.length);
    if (!invoiceNo) continue;
    let index = null;
    try {
      const raw = await kv.get(entry.name);
      index = raw ? JSON.parse(raw) : null;
    } catch {
      index = null;
    }
    if (!index?.client_id) continue;
    const indexBdt = Number.isFinite(Number(index.amount_bdt))
      ? roundMoney(index.amount_bdt)
      : (String(index.currency || 'BDT').toUpperCase() === 'BDT' ? roundMoney(index.amount) : usdToBdt(index.amount));
    if (Math.abs(indexBdt - target) > 0.009) continue;
    const stub = billingStub(env, index.client_id);
    if (!stub) continue;
    const found = await stub.getInvoice({ invoice_no: invoiceNo }).catch(() => null);
    const invoice = found?.ok ? found.invoice : null;
    if (!invoice || invoice.status !== 'pending') continue;
    const deadline = Date.parse(invoice.expires_at || '');
    if (Number.isFinite(deadline) && deadline <= Date.now()) continue;
    return invoice;
  }
  return null;
}

const PLATFORM_CREDIT_PACKS = Object.freeze({
  extra_ai_credits_3k: Object.freeze({ pack_id: 'extra_ai_credits_3k', amount_bdt: 200, credits: 3000 }),
  extra_notify_credits_1k: Object.freeze({ pack_id: 'extra_notify_credits_1k', amount_bdt: 150, credits: 1000 }),
  extra_courier_credits_500: Object.freeze({ pack_id: 'extra_courier_credits_500', amount_bdt: 200, credits: 500 }),
});

function resolveInvoiceCreditPacks(invoice) {
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const packs = [];
  for (const item of items) {
    const id = String(item?.service_id || '').trim().toLowerCase();
    if (PLATFORM_CREDIT_PACKS[id]) packs.push(PLATFORM_CREDIT_PACKS[id]);
    else if (id.includes('ai-credit')) packs.push(PLATFORM_CREDIT_PACKS.extra_ai_credits_3k);
  }
  if (!packs.length && (invoice?.meta?.ai_credits === true || String(invoice?.meta?.kind || '') === 'ai_credits')) {
    packs.push(PLATFORM_CREDIT_PACKS.extra_ai_credits_3k);
  }
  return packs;
}

// Credit top-up packs (AI / Notification / Courier) through the AI worker's HMAC-signed route.
async function topupPlatformAiCredits(env, invoice, pack = PLATFORM_CREDIT_PACKS.extra_ai_credits_3k) {
  const brand = String(invoice?.meta?.brand_unique_code || invoice?.meta?.ai_brand || invoice?.client_id || '').trim();
  const secret = String(env?.HMAC_SECRET || '');
  if (!brand || !secret) return { ok: false, error: 'missing_credit_config' };
  const body = JSON.stringify({
    brand,
    pack_id: pack.pack_id,
    amount_bdt: pack.amount_bdt,
    credits: pack.credits,
  });
  const headers = await signedAiHeaders(secret, { action: 'credits_topup', brand, body });
  const target = env?.AI_WORKER;
  try {
    const response = target && typeof target.fetch === 'function'
      ? await target.fetch(new Request('https://socialagent-ai-worker/internal/ai/credits/topup', {
        method: 'POST', headers, body,
      }))
      : await fetch('https://socialagent.site/api/ai/internal/ai/credits/topup', {
        method: 'POST', headers, body,
      });
    const json = await response.json().catch(() => ({}));
    return { ok: response.ok && json.ok === true, status: response.status, pack_id: pack.pack_id, added_credits: pack.credits, result: json };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

async function notifyBillingPaid(env, invoice) {
  const clientId = String(invoice?.client_id || '').trim();
  const contact = clientId
    ? await readJsonBodySafe(env, `client:${clientId}:contact`)
    : {};
  const target = resolveAlertTarget(contact, env);
  const text = [
    `Social Agent billing paid ✅`,
    `Invoice: ${invoice?.invoice_no || ''}`,
    `Amount: ${invoice?.amount || 0} ${invoice?.currency || 'BDT'}`,
    `TrxID: ${invoice?.trx_id || ''}`,
    `Client: ${clientId || '—'}`,
  ].join('\n');
  if (target.channel === 'telegram') {
    const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text });
    if (sent.ok) return { ok: true, via: 'telegram', tier: target.tier };
  }
  const email = target.email || normalizeAlertEmail(contact.email);
  if (email && env?.EMAIL && typeof env.EMAIL.send === 'function') {
    try {
      await env.EMAIL.send({
        from: { email: String(env?.ALERT_EMAIL_FROM || 'billing@socialagent.site'), name: 'Social Agent Billing' },
        to: email,
        subject: `Payment received: ${invoice?.invoice_no || ''}`,
        text,
      });
      return { ok: true, via: 'email', tier: 'email' };
    } catch (error) {
      return { ok: false, via: 'email', tier: 'email', error: String(error?.message || error) };
    }
  }
  return { ok: false, via: 'dashboard', tier: target.tier };
}

// The activation receipt itself now lives in ./notify-queue.js (sent through
// `billing-notify-queue`, DLQ `notify-dlq`). Only the inline payment alert stays here.

async function readJsonBodySafe(env, key) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.get !== 'function') return {};
  try {
    const raw = await kv.get(key);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function handleBillingSmsMatch(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const brand = String(body.value.brand_unique_code || '').trim();
  const clientId = String(body.value.client_id || '').trim();
  const senderPhone = String(body.value.sender_phone || '').trim();
  const amount = roundMoney(body.value.amount);
  const trxId = String(body.value.trx_id || '').trim().slice(0, 80);
  const ts = String(body.value.ts || '');
  const signature = String(body.value.signature || '').trim().toLowerCase();
  if (!brand || !senderPhone || !amount || !trxId || !signature) {
    return jsonError(400, 'missing_fields', 'brand_unique_code, sender_phone, amount, trx_id and signature are required.');
  }
  if (!freshWebhookTimestamp(ts)) return jsonError(401, 'expired_signature', 'The billing SMS signature has expired.');
  const expected = await hmacSha256Hex(secret, billingSmsText({ brand, senderPhone, amount, trxId, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return jsonError(401, 'invalid_signature', 'The billing SMS signature is not valid.');
  }

  // Only the platform billing brand may settle a platform invoice.
  const payMethods = await readPayMethods(env);
  const billingBrand = String(payMethods?.platform_billing_brand_id || '').trim();
  if (!billingBrand || billingBrand !== brand) {
    return jsonError(403, 'not_platform_billing_brand', 'This brand is not the platform billing brand.');
  }

  const kv = paymentKv(env);
  if (kv && await isTrxUsed(kv, trxId)) {
    return jsonResponse({ ok: true, matched: false, reason: 'duplicate_trx', trx_id: trxId });
  }
  const invoice = await findPendingInvoiceByAmount(env, amount);
  if (!invoice) {
    if (kv) {
      await recordIncomingSms(kv, { provider: 'nagad', senderPhone, amount, trxId });
    }
    return jsonResponse({ ok: true, matched: false, reason: 'no_pending_invoice', trx_id: trxId });
  }
  const stub = billingStub(env, invoice.client_id);
  if (!stub) return jsonError(503, 'billing_object_unavailable', 'The billing store is not configured.');
  const paid = await stub.markPaid({
    invoice_no: invoice.invoice_no,
    patch: {
      trx_id: trxId,
      paid_via: 'platform_bangla_qr',
      sender_number: senderPhone,
      paid_amount: amount,
    },
  });
  if (!paid?.ok) return jsonError(400, paid?.error || 'pay_failed', 'The invoice could not be marked paid.');
  await rememberInvoice(env, paid.invoice);
  if (kv) {
    await markTrxUsed(kv, trxId, { invoiceNo: invoice.invoice_no, method: 'nagad' });
  }

  // A plan invoice enables its services for +30 days (existing markPaid). An Exam Wallet
  // top-up credits USD balance; credit pack invoices (AI / Notification / Courier) add
  // their exact pack credits; an EdTech video/live top-up credits minutes.
  const isExamWallet = isExamWalletTopupInvoice(paid.invoice || invoice);
  const isEdtechTopup = !isExamWallet && (paid.invoice?.kind === 'edtech_topup' || invoice?.kind === 'edtech_topup');
  const creditPacks = (!isExamWallet && !isEdtechTopup) ? resolveInvoiceCreditPacks(invoice) : [];
  const isCredits = creditPacks.length > 0;
  let credit = null;
  let creditsAdded = 0;
  if (isExamWallet && (paid.invoice?.meta?.brand_unique_code || invoice?.meta?.brand_unique_code)) {
    credit = await creditExamWalletTopup(env, paid.invoice || invoice);
  } else if (isCredits) {
    const results = [];
    for (const pack of creditPacks) {
      const res = await topupPlatformAiCredits(env, invoice, pack);
      results.push(res);
      if (res?.ok) creditsAdded += pack.credits;
    }
    credit = results.length === 1 ? results[0] : { ok: results.every((r) => r?.ok), results, added_credits: creditsAdded };
  } else if (isEdtechTopup && (paid.invoice?.meta?.brand_unique_code || invoice?.meta?.brand_unique_code)) {
    credit = await creditEdtechTopup(env, paid.invoice || invoice);
  }
  const hasMonthlyPlans = Array.isArray(invoice?.items)
    ? invoice.items.some((item) => {
      const id = String(item?.service_id || '').trim().toLowerCase();
      return id && !PLATFORM_CREDIT_PACKS[id] && !id.includes('ai-credit');
    })
    : !isCredits;
  const alert = await notifyBillingPaid(env, { ...invoice, ...paid.invoice, trx_id: trxId });
  const receipt = ((isCredits && !hasMonthlyPlans) || isExamWallet || isEdtechTopup)
    ? null
    : await enqueueBillingActivation(env, { ...invoice, ...paid.invoice }, { enabled: paid.enabled });
  return jsonResponse({
    ok: true,
    matched: true,
    invoice_no: invoice.invoice_no,
    status: 'paid',
    plan_days: ((isCredits && !hasMonthlyPlans) || isExamWallet || isEdtechTopup) ? 0 : 30,
    credits_added: creditsAdded,
    minutes_added: isEdtechTopup && credit?.ok ? (Number(paid.invoice?.meta?.minutes ?? invoice?.meta?.minutes) || 0) : 0,
    credit,
    alert,
    receipt,
  });
}

// ---------- Router ----------

export async function handleRequest(request, env = {}) {
  // Secret-name compatibility: the shared signing key is documented as `HMAC_SECRET`,
  // but a deployment may have stored it as `hmac_secret` (lowercase). Worker secret
  // names are case-sensitive, so both spellings are accepted (same shim as
  // checkoutworker / apiworker).
  env = withSecretCompat(env);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  let response;
  if (method === 'GET' && path === '/health') {
    response = jsonResponse({ ok: true, service: 'billingworker', host: String(env.BILLING_HOST || 'billing.socialagent.site') });
  } else if (method === 'GET' && path === '/api/pricing') {
    response = await handlePricing(request, env);
  } else if (method === 'GET' && path === '/api/pay-methods') {
    response = await handlePayMethods(request, env);
  } else if (method === 'GET' && path === '/api/services') {
    response = await handleServices(request, env);
  } else if (method === 'GET' && path === '/api/invoices') {
    response = await handleListInvoices(request, env);
  } else if (method === 'POST' && path === '/api/invoices') {
    response = await handleCreateInvoice(request, env);
  } else if (method === 'POST' && path === '/api/invoices/exam-wallet-topup') {
    response = await handleCreateExamWalletTopupInvoice(request, env);
  } else if (method === 'POST' && path === '/api/invoices/live-topup') {
    response = await handleCreateLiveTopupInvoice(request, env);
  } else if (method === 'POST' && path === '/api/topup/invoices') {
    response = await handleTopupInvoice(request, env);
  } else if (method === 'POST' && path === '/api/pay/sessions') {
    response = await handleStartPaymentSession(request, env);
  } else if (method === 'POST' && path.match(/^\/api\/pay\/sessions\/([^/]+)\/verify-trx$/)) {
    const match = path.match(/^\/api\/pay\/sessions\/([^/]+)\/verify-trx$/);
    response = await handleVerifySessionTrx(request, env, decodeURIComponent(match[1]));
  } else if (method === 'GET' && path.startsWith('/api/pay/sessions/')) {
    response = await handlePaymentSessionStatus(request, env, decodeURIComponent(path.slice('/api/pay/sessions/'.length)));
  } else if (method === 'POST' && path === '/internal/pay/sms') {
    response = await handleSmsWebhook(request, env);
  } else if (method === 'POST' && path === '/internal/billing/sms-match') {
    response = await handleBillingSmsMatch(request, env);
  } else if (method === 'POST' && path === '/internal/pay/email') {
    response = await handleEmailWebhook(request, env);
  } else if (method === 'POST' && path === '/internal/services/expire') {
    response = await handleInternalExpire(request, env);
  } else if (method === 'POST' && path === '/internal/services/override') {
    response = await handleInternalServiceOverride(request, env);
  } else if (method === 'POST' && path === '/internal/services/revoke-invoice') {
    response = await handleInternalRevokeInvoice(request, env);
  } else if (method === 'GET' && path === '/internal/payment-email-status') {
    response = await handlePaymentEmailSecurityStatus(request, env);
  } else {
    const receiptMatch = path.match(/^\/api\/invoices\/([^/]+)\/receipt$/);
    const invoiceMatch = path.match(/^\/api\/invoices\/([^/]+)\/(cancel|pay|apply-coupon)$/);
    if (receiptMatch && method === 'GET') {
      response = await handleInvoiceReceipt(request, env, decodeURIComponent(receiptMatch[1]));
    } else if (invoiceMatch && method === 'POST') {
      const invoiceNo = decodeURIComponent(invoiceMatch[1]);
      if (invoiceMatch[2] === 'cancel') {
        response = await handleCancelInvoice(request, env, invoiceNo);
      } else if (invoiceMatch[2] === 'apply-coupon') {
        response = await handleApplyInvoiceCoupon(request, env, invoiceNo);
      } else {
        response = await handlePayInvoice(request, env, invoiceNo);
      }
    } else if (path.startsWith('/invoice/') && method === 'GET') {
      response = await handleInvoicePage(request, env, decodeURIComponent(path.slice('/invoice/'.length)));
    } else {
      response = jsonError(404, 'not_found', 'This endpoint does not exist.');
    }
  }
  return path.startsWith('/api/') || path.startsWith('/internal/') ? withCors(response, request, env) : response;
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};




