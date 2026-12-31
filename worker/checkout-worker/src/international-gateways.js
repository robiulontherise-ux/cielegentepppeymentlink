// Official server-side adapters for International Payment Gateways:
//   - Stripe (Checkout Sessions API + HMAC-SHA256 Stripe-Signature webhook)
//   - PayPal (Orders v2 API: OAuth2 token + create order + capture + webhook verify)
//
// Security guarantees:
//   1. Browser redirect query parameters are NEVER trusted to mark an order paid.
//   2. Stripe webhooks verify `Stripe-Signature` HMAC-SHA256 using timing-safe
//      comparison and enforce a <= 300s timestamp replay window, then check
//      `payment_status === 'paid'`, exact amount, and currency.
//   3. PayPal verifies via official server-side Orders v2 capture/lookup API
//      checking `status === 'COMPLETED'`, exact amount, and currency.
//   4. Redirect URLs are strictly allowlisted to official HTTPS hosts.
//   5. Fulfillment runs exactly once via idempotent `markInvoicePaid()` + `runFulfillment()`.

import {
  amountsMatch,
  fromMinorUnits,
  getLocalGatewayEndpoints,
  isAllowedCallbackUrl,
  isAllowedGatewayRedirectUrl,
  isInternationalGatewayConfigured,
  normalizeCurrencyCode,
  normalizeInternationalPgwId,
  roundMoney2,
  toMinorUnits,
} from '../../shared/localGateways.js';
import { timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { readBrandRecord } from '../../shared/brandStore.js';
import { markInvoicePaid, readInvoice, saveInvoice } from './invoice.js';
import { runFulfillment } from './fulfillment.js';

const GATEWAY_FETCH_TIMEOUT_MS = 12000;
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

function trimStr(value, max = 300) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

async function fetchJsonWithTimeout(fetchImpl, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: response.ok, status: response.status, json, text };
  } catch (error) {
    return { ok: false, status: 0, json: null, error: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

function readInternationalConfig(brand, provider) {
  const rawCfg = brand?.raw?.merchant_config;
  const entry = rawCfg && typeof rawCfg === 'object' ? rawCfg[provider] : null;
  if (!isInternationalGatewayConfigured(provider, entry)) return null;
  return entry;
}

function isStripeTestMode(cfg) {
  const mode = trimStr(cfg?.mode || '', 16).toLowerCase();
  if (mode === 'test' || mode === 'sandbox') return true;
  if (mode === 'live') return false;
  return cfg?.sandbox === true;
}

function buildInternationalCallbacks(checkoutOrigin, { provider, brandCode, invoiceNo, channel, sig, ts }, env) {
  const base = String(checkoutOrigin || '').replace(/\/+$/, '');
  const common = new URLSearchParams({
    brand: brandCode,
    invoice_no: invoiceNo,
    channel: channel === 'social' ? 'social' : 'web',
    sig: sig || '',
    ts: ts || '',
  });
  const make = (outcome, extra = {}) => {
    const qs = new URLSearchParams(common);
    qs.set('outcome', outcome);
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    return `${base}/api/gateway/${provider}/callback?${qs.toString()}`;
  };
  const urls = {
    success_url: make('success'),
    cancel_url: make('cancel'),
    webhook_url: `${base}/api/gateway/${provider}/webhook?brand=${encodeURIComponent(brandCode)}`,
  };
  for (const url of Object.values(urls)) {
    if (!isAllowedCallbackUrl(url, env)) return null;
  }
  return urls;
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Stripe HMAC-SHA256 webhook signature verification
// ---------------------------------------------------------------------------

export function parseStripeSignatureHeader(headerValue) {
  const raw = trimStr(headerValue, 1024);
  if (!raw) return { timestamp: 0, signatures: [] };
  let timestamp = 0;
  const signatures = [];
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === 't' && /^\d+$/.test(val)) {
      timestamp = Number(val);
    } else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }
  return { timestamp, signatures };
}

async function computeHmacSha256Hex(secret, message) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(String(message)));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyStripeWebhookSignature(
  rawBody,
  signatureHeader,
  webhookSecret,
  { nowSec = Math.floor(Date.now() / 1000), toleranceSec = STRIPE_SIGNATURE_TOLERANCE_SECONDS } = {},
) {
  const secret = trimStr(webhookSecret, 300);
  if (!secret) return { ok: false, error: 'missing_webhook_secret' };
  if (typeof rawBody !== 'string' || !rawBody.length) {
    return { ok: false, error: 'missing_payload' };
  }
  const { timestamp, signatures } = parseStripeSignatureHeader(signatureHeader);
  if (!timestamp || !signatures.length) {
    return { ok: false, error: 'invalid_signature_header' };
  }
  if (!Number.isFinite(nowSec) || Math.abs(nowSec - timestamp) > toleranceSec) {
    return { ok: false, error: 'signature_timestamp_expired' };
  }
  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = await computeHmacSha256Hex(secret, signedPayload);
  const matched = signatures.some((candidate) => timingSafeEqualHex(expected, candidate));
  if (!matched) {
    return { ok: false, error: 'invalid_signature' };
  }
  return { ok: true, timestamp };
}

// ---------------------------------------------------------------------------
// Idempotent mark-paid + fulfillment shared helper
// ---------------------------------------------------------------------------

async function finalizeVerifiedPayment(
  env,
  {
    provider,
    brandCode,
    invoice,
    sandbox,
    verifiedTrxId,
    verifiedAmount,
    ctx = null,
  },
) {
  const isAdvance = invoice.product_type === 'physical_advance';
  const preservedCodDue = isAdvance ? roundMoney2(invoice.cod_due ?? 0) : 0;

  const paidResult = await markInvoicePaid(
    env,
    brandCode,
    invoice.invoice_no,
    {
      paid_amount: verifiedAmount,
      cod_due: preservedCodDue,
      payment_gateway: provider,
      gateway_provider: provider,
      gateway_mode: sandbox ? 'sandbox' : 'live',
      gateway_trx_id: verifiedTrxId,
    },
    { ctx },
  );

  if (!paidResult.ok) {
    return { ok: false, status: 500, error: paidResult.error || 'mark_paid_failed', message: 'Could not mark invoice as paid.' };
  }
  if (paidResult.already) {
    return { ok: true, already: true, provider, invoice: paidResult.invoice };
  }

  let fulfillment = null;
  try {
    fulfillment = await runFulfillment(env, paidResult.invoice);
  } catch {
    // Fulfillment failures never roll back a confirmed payment.
  }

  return {
    ok: true,
    already: false,
    provider,
    sandbox,
    trx_id: verifiedTrxId,
    paid_amount: verifiedAmount,
    invoice: paidResult.invoice,
    fulfillment,
  };
}

// ---------------------------------------------------------------------------
// Stripe Checkout Sessions initiation & webhook verification
// ---------------------------------------------------------------------------

async function initiateStripeCheckout(
  env,
  { invoice, brand, cfg, checkoutOrigin, channel, sig, ts, fetchImpl },
) {
  const sandbox = isStripeTestMode(cfg);
  const endpoints = getLocalGatewayEndpoints('stripe', sandbox);
  const callbacks = buildInternationalCallbacks(checkoutOrigin, {
    provider: 'stripe',
    brandCode: invoice.brand_unique_code,
    invoiceNo: invoice.invoice_no,
    channel,
    sig,
    ts,
  }, env);
  if (!callbacks) {
    return { ok: false, status: 400, error: 'invalid_callback_url', message: 'Callback URL host is not allowed.' };
  }

  const currency = normalizeCurrencyCode(invoice.currency || 'USD', 'USD');
  const amount = roundMoney2(invoice.payable_amount);
  const unitAmount = toMinorUnits(amount, currency);
  if (!(unitAmount > 0)) {
    return { ok: false, status: 400, error: 'invalid_amount', message: 'Payable amount must be greater than zero.' };
  }

  const form = new URLSearchParams({
    mode: 'payment',
    success_url: `${callbacks.success_url}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: callbacks.cancel_url,
    client_reference_id: invoice.invoice_no,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(unitAmount),
    'line_items[0][price_data][product_data][name]': trimStr(invoice.product_name || `Order ${invoice.invoice_no}`, 160),
    'metadata[invoice_no]': invoice.invoice_no,
    'metadata[brand_unique_code]': invoice.brand_unique_code,
  });
  const rawEmail = trimStr(invoice.customer_email || '', 160);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    form.set('customer_email', rawEmail);
  }

  const res = await fetchJsonWithTimeout(fetchImpl, endpoints.sessions, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${trimStr(cfg.secret_key, 300)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  const sessionUrl = trimStr(res.json?.url || '', 2048);
  const sessionId = trimStr(res.json?.id || '', 160);
  if (!res.ok || !sessionUrl || !sessionId) {
    return {
      ok: false,
      status: 502,
      error: 'stripe_init_failed',
      message: trimStr(res.json?.error?.message || 'Could not create Stripe Checkout session.', 200),
    };
  }
  if (!isAllowedGatewayRedirectUrl(sessionUrl, 'stripe', sandbox)) {
    return { ok: false, status: 502, error: 'untrusted_redirect_url', message: 'Stripe returned an unexpected checkout host.' };
  }

  const nowIso = new Date().toISOString();
  await saveInvoice(env, {
    ...invoice,
    gateway_sessions: {
      ...(invoice.gateway_sessions || {}),
      stripe: {
        provider: 'stripe',
        sandbox,
        mode: sandbox ? 'test' : 'live',
        session_id: sessionId,
        currency,
        amount_minor: unitAmount,
        initiated_at: nowIso,
      },
    },
    updated_at: nowIso,
  }, { sync: false });

  return {
    ok: true,
    provider: 'stripe',
    sandbox,
    mode: sandbox ? 'test' : 'live',
    endpoint: endpoints.sessions,
    session_id: sessionId,
    redirect_url: sessionUrl,
  };
}

export async function verifyStripeWebhookEvent(
  env,
  {
    rawBody,
    signatureHeader,
    brandCode,
    ctx = null,
    nowSec = Math.floor(Date.now() / 1000),
    toleranceSec = STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  },
) {
  if (!brandCode) {
    return { ok: false, status: 400, error: 'missing_brand', message: 'Missing brand code.' };
  }
  const brand = await readBrandRecord(env, brandCode);
  const cfg = readInternationalConfig(brand, 'stripe');
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: 'Stripe is not configured for this brand.' };
  }

  const sigCheck = await verifyStripeWebhookSignature(rawBody, signatureHeader, cfg.webhook_secret, {
    nowSec,
    toleranceSec,
  });
  if (!sigCheck.ok) {
    return { ok: false, status: 400, error: sigCheck.error, message: 'Stripe webhook signature verification failed.' };
  }

  let event = null;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', message: 'Invalid Stripe webhook JSON.' };
  }

  const eventType = trimStr(event?.type || '', 100);
  if (eventType !== 'checkout.session.completed' && eventType !== 'checkout.session.async_payment_succeeded') {
    return { ok: true, ignored: true, event_type: eventType };
  }

  const session = event?.data?.object;
  if (!session || typeof session !== 'object') {
    return { ok: false, status: 400, error: 'missing_session', message: 'Missing Stripe session object.' };
  }
  if (trimStr(session.payment_status || '', 32).toLowerCase() !== 'paid') {
    return { ok: false, status: 400, error: 'stripe_not_paid', message: 'Stripe Checkout session is not paid.' };
  }

  const metaBrand = trimStr(session.metadata?.brand_unique_code || '', 80);
  if (metaBrand && metaBrand !== brandCode) {
    return { ok: false, status: 400, error: 'brand_mismatch', message: 'Stripe session does not belong to this brand.' };
  }
  const invoiceNo = trimStr(session.metadata?.invoice_no || session.client_reference_id || '', 128);
  if (!invoiceNo) {
    return { ok: false, status: 400, error: 'missing_invoice', message: 'Stripe session missing invoice reference.' };
  }

  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) {
    return { ok: false, status: 404, error: 'invoice_not_found', message: 'Invoice not found.' };
  }
  if (invoice.status === 'paid') {
    return { ok: true, already: true, provider: 'stripe', invoice };
  }
  if (invoice.status !== 'pending') {
    return { ok: false, status: 409, error: 'invoice_closed', message: 'Invoice is no longer pending.' };
  }

  const expectedCurrency = normalizeCurrencyCode(invoice.currency || 'USD', 'USD');
  const actualCurrency = normalizeCurrencyCode(session.currency || '', '');
  if (!actualCurrency || actualCurrency !== expectedCurrency) {
    return { ok: false, status: 400, error: 'currency_mismatch', message: `Expected ${expectedCurrency} payment currency.` };
  }

  const expectedMinor = toMinorUnits(roundMoney2(invoice.payable_amount), expectedCurrency);
  const actualMinor = Number(session.amount_total);
  if (!Number.isInteger(actualMinor) || actualMinor !== expectedMinor) {
    return { ok: false, status: 400, error: 'amount_mismatch', message: 'Stripe paid amount does not match invoice total.' };
  }

  const verifiedTrxId = trimStr(session.payment_intent || session.id || '', 160);
  if (!verifiedTrxId) {
    return { ok: false, status: 400, error: 'missing_trx_id', message: 'Missing Stripe transaction reference.' };
  }

  return finalizeVerifiedPayment(env, {
    provider: 'stripe',
    brandCode,
    invoice,
    sandbox: isStripeTestMode(cfg),
    verifiedTrxId,
    verifiedAmount: fromMinorUnits(actualMinor, actualCurrency),
    ctx,
  });
}

// ---------------------------------------------------------------------------
// PayPal Orders v2 initiation, capture verification & webhook verification
// ---------------------------------------------------------------------------

async function fetchPayPalAccessToken(fetchImpl, endpoints, cfg) {
  const basic = toBase64(`${trimStr(cfg.client_id, 240)}:${trimStr(cfg.client_secret, 300)}`);
  const tokenRes = await fetchJsonWithTimeout(fetchImpl, endpoints.token, {
    method: 'POST',
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const token = trimStr(tokenRes.json?.access_token || '', 4000);
  if (!tokenRes.ok || !token) {
    return {
      ok: false,
      error: 'paypal_auth_failed',
      message: trimStr(tokenRes.json?.error_description || tokenRes.json?.error || 'Could not authenticate with PayPal.', 200),
    };
  }
  return { ok: true, token };
}

async function initiatePayPalOrder(
  env,
  { invoice, brand, cfg, checkoutOrigin, channel, sig, ts, fetchImpl },
) {
  const sandbox = cfg.sandbox === true;
  const endpoints = getLocalGatewayEndpoints('paypal', sandbox);
  const callbacks = buildInternationalCallbacks(checkoutOrigin, {
    provider: 'paypal',
    brandCode: invoice.brand_unique_code,
    invoiceNo: invoice.invoice_no,
    channel,
    sig,
    ts,
  }, env);
  if (!callbacks) {
    return { ok: false, status: 400, error: 'invalid_callback_url', message: 'Callback URL host is not allowed.' };
  }

  const currency = normalizeCurrencyCode(invoice.currency || 'USD', 'USD');
  const amount = roundMoney2(invoice.payable_amount);
  if (!(amount > 0)) {
    return { ok: false, status: 400, error: 'invalid_amount', message: 'Payable amount must be greater than zero.' };
  }

  const auth = await fetchPayPalAccessToken(fetchImpl, endpoints, cfg);
  if (!auth.ok) {
    return { ok: false, status: 502, error: auth.error, message: auth.message };
  }

  const orderRes = await fetchJsonWithTimeout(fetchImpl, endpoints.orders, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${auth.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: invoice.invoice_no,
          custom_id: invoice.invoice_no,
          description: trimStr(invoice.product_name || `Order ${invoice.invoice_no}`, 127),
          amount: {
            currency_code: currency,
            value: amount.toFixed(2),
          },
        },
      ],
      application_context: {
        brand_name: trimStr(brand?.name || 'Social Agent', 120),
        user_action: 'PAY_NOW',
        return_url: callbacks.success_url,
        cancel_url: callbacks.cancel_url,
      },
    }),
  });

  const orderId = trimStr(orderRes.json?.id || '', 120);
  const links = Array.isArray(orderRes.json?.links) ? orderRes.json.links : [];
  const approveLink = links.find((l) => l?.rel === 'approve' || l?.rel === 'payer-action');
  const approveUrl = trimStr(approveLink?.href || '', 2048);

  if (!orderRes.ok || !orderId || !approveUrl) {
    return {
      ok: false,
      status: 502,
      error: 'paypal_init_failed',
      message: trimStr(orderRes.json?.message || 'Could not create PayPal order.', 200),
    };
  }
  if (!isAllowedGatewayRedirectUrl(approveUrl, 'paypal', sandbox)) {
    return { ok: false, status: 502, error: 'untrusted_redirect_url', message: 'PayPal returned an unexpected approval host.' };
  }

  const nowIso = new Date().toISOString();
  await saveInvoice(env, {
    ...invoice,
    gateway_sessions: {
      ...(invoice.gateway_sessions || {}),
      paypal: {
        provider: 'paypal',
        sandbox,
        order_id: orderId,
        currency,
        amount: amount.toFixed(2),
        initiated_at: nowIso,
      },
    },
    updated_at: nowIso,
  }, { sync: false });

  return {
    ok: true,
    provider: 'paypal',
    sandbox,
    endpoint: endpoints.orders,
    order_id: orderId,
    redirect_url: approveUrl,
  };
}

function readPayPalCaptureDetails(orderData) {
  const orderStatus = trimStr(orderData?.status || '', 32).toUpperCase();
  const unit = Array.isArray(orderData?.purchase_units) ? orderData.purchase_units[0] : null;
  const capture = Array.isArray(unit?.payments?.captures) ? unit.payments.captures[0] : null;
  const captureStatus = trimStr(capture?.status || '', 32).toUpperCase();
  const amountObj = capture?.amount || unit?.amount || null;
  const actualCurrency = normalizeCurrencyCode(amountObj?.currency_code || '', '');
  const actualAmount = Number(amountObj?.value);
  const customId = trimStr(unit?.custom_id || unit?.reference_id || '', 128);
  const captureId = trimStr(capture?.id || orderData?.id || '', 160);
  return { orderStatus, captureStatus, actualCurrency, actualAmount, customId, captureId };
}

export async function verifyPayPalCapture(
  env,
  {
    brandCode,
    invoiceNo,
    payload = {},
    ctx = null,
    fetchImpl = fetch,
  },
) {
  if (!brandCode || !invoiceNo) {
    return { ok: false, status: 400, error: 'missing_invoice', message: 'Missing brand or invoice reference.' };
  }
  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return { ok: false, status: 404, error: 'invoice_not_found', message: 'Invoice not found.' };
  if (invoice.status === 'paid') {
    return { ok: true, already: true, provider: 'paypal', invoice };
  }
  if (invoice.status !== 'pending') {
    return { ok: false, status: 409, error: 'invoice_closed', message: 'Invoice is no longer pending.' };
  }

  const brand = await readBrandRecord(env, brandCode);
  const cfg = readInternationalConfig(brand, 'paypal');
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: 'PayPal is not configured for this brand.' };
  }

  const storedOrderId = trimStr(invoice?.gateway_sessions?.paypal?.order_id || '', 120);
  const incomingOrderId = trimStr(payload?.token || payload?.order_id || payload?.resource?.id || '', 120);
  const orderId = storedOrderId || incomingOrderId;
  if (!orderId) {
    return { ok: false, status: 400, error: 'missing_order_id', message: 'Missing PayPal order ID.' };
  }
  if (storedOrderId && incomingOrderId && storedOrderId !== incomingOrderId) {
    return { ok: false, status: 400, error: 'order_id_mismatch', message: 'PayPal order ID does not match this invoice.' };
  }

  const sandbox = cfg.sandbox === true;
  const endpoints = getLocalGatewayEndpoints('paypal', sandbox);
  const auth = await fetchPayPalAccessToken(fetchImpl, endpoints, cfg);
  if (!auth.ok) {
    return { ok: false, status: 502, error: auth.error, message: auth.message };
  }

  // Capture via official Orders v2 API; if already completed, inspect the order directly.
  let orderRes = await fetchJsonWithTimeout(
    fetchImpl,
    `${endpoints.orders}/${encodeURIComponent(orderId)}/capture`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${auth.token}`,
        'content-type': 'application/json',
      },
    },
  );
  if (!orderRes.ok && (orderRes.status === 422 || orderRes.json?.details?.some?.((d) => d?.issue === 'ORDER_ALREADY_CAPTURED'))) {
    orderRes = await fetchJsonWithTimeout(
      fetchImpl,
      `${endpoints.orders}/${encodeURIComponent(orderId)}`,
      {
        method: 'GET',
        headers: { authorization: `Bearer ${auth.token}` },
      },
    );
  }

  if (!orderRes.ok || !orderRes.json || typeof orderRes.json !== 'object') {
    return {
      ok: false,
      status: 400,
      error: 'paypal_capture_failed',
      message: trimStr(orderRes.json?.message || 'PayPal order capture failed.', 200),
    };
  }

  const details = readPayPalCaptureDetails(orderRes.json);
  if (details.orderStatus !== 'COMPLETED' || (details.captureStatus && details.captureStatus !== 'COMPLETED')) {
    return { ok: false, status: 400, error: 'paypal_not_completed', message: 'PayPal order is not completed.' };
  }
  if (details.customId && details.customId !== invoice.invoice_no) {
    return { ok: false, status: 400, error: 'order_id_mismatch', message: 'PayPal order does not match this invoice.' };
  }

  const expectedCurrency = normalizeCurrencyCode(invoice.currency || 'USD', 'USD');
  if (!details.actualCurrency || details.actualCurrency !== expectedCurrency) {
    return { ok: false, status: 400, error: 'currency_mismatch', message: `Expected ${expectedCurrency} payment currency.` };
  }
  if (!amountsMatch(invoice.payable_amount, details.actualAmount)) {
    return { ok: false, status: 400, error: 'amount_mismatch', message: 'PayPal paid amount does not match invoice total.' };
  }

  return finalizeVerifiedPayment(env, {
    provider: 'paypal',
    brandCode,
    invoice,
    sandbox,
    verifiedTrxId: details.captureId || orderId,
    verifiedAmount: roundMoney2(details.actualAmount),
    ctx,
  });
}

export async function verifyPayPalWebhookEvent(
  env,
  {
    rawBody,
    headers = {},
    brandCode,
    ctx = null,
    fetchImpl = fetch,
  },
) {
  if (!brandCode) return { ok: false, status: 400, error: 'missing_brand', message: 'Missing brand code.' };
  const brand = await readBrandRecord(env, brandCode);
  const cfg = readInternationalConfig(brand, 'paypal');
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: 'PayPal is not configured for this brand.' };
  }

  let event = null;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', message: 'Invalid PayPal webhook JSON.' };
  }

  const sandbox = cfg.sandbox === true;
  const endpoints = getLocalGatewayEndpoints('paypal', sandbox);
  const webhookId = trimStr(cfg.webhook_id || '', 160);
  if (webhookId) {
    const auth = await fetchPayPalAccessToken(fetchImpl, endpoints, cfg);
    if (!auth.ok) {
      return { ok: false, status: 502, error: auth.error, message: auth.message };
    }
    const verifyRes = await fetchJsonWithTimeout(fetchImpl, endpoints.verifyWebhook, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${auth.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        auth_algo: headers['paypal-auth-algo'] || '',
        cert_url: headers['paypal-cert-url'] || '',
        transmission_id: headers['paypal-transmission-id'] || '',
        transmission_sig: headers['paypal-transmission-sig'] || '',
        transmission_time: headers['paypal-transmission-time'] || '',
        webhook_id: webhookId,
        webhook_event: event,
      }),
    });
    if (!verifyRes.ok || trimStr(verifyRes.json?.verification_status || '', 32).toUpperCase() !== 'SUCCESS') {
      return { ok: false, status: 400, error: 'invalid_webhook_signature', message: 'PayPal webhook signature verification failed.' };
    }
  }

  const eventType = trimStr(event?.event_type || '', 100).toUpperCase();
  if (eventType !== 'PAYMENT.CAPTURE.COMPLETED' && eventType !== 'CHECKOUT.ORDER.APPROVED' && eventType !== 'CHECKOUT.ORDER.COMPLETED') {
    return { ok: true, ignored: true, event_type: eventType };
  }

  const resource = event?.resource || {};
  const invoiceNo = trimStr(
    resource.custom_id
    || resource.purchase_units?.[0]?.custom_id
    || resource.supplementary_data?.related_ids?.order_id
    || '',
    128,
  );
  const orderId = trimStr(
    resource.supplementary_data?.related_ids?.order_id
    || (eventType.startsWith('CHECKOUT.ORDER.') ? resource.id : ''),
    120,
  );
  if (!invoiceNo) {
    return { ok: false, status: 400, error: 'missing_invoice', message: 'PayPal webhook missing invoice reference.' };
  }

  return verifyPayPalCapture(env, {
    brandCode,
    invoiceNo,
    payload: { order_id: orderId },
    ctx,
    fetchImpl,
  });
}

// ---------------------------------------------------------------------------
// Unified entry point for international checkout initiation
// ---------------------------------------------------------------------------

export async function initiateInternationalGatewayPayment(
  env,
  {
    provider: rawProvider,
    invoice,
    brand,
    checkoutOrigin,
    channel = 'web',
    sig = '',
    ts = '',
    fetchImpl = fetch,
  },
) {
  const provider = normalizeInternationalPgwId(rawProvider);
  if (!provider) {
    return { ok: false, status: 400, error: 'invalid_gateway', message: 'Unsupported international payment gateway.' };
  }
  if (!invoice || !invoice.invoice_no) {
    return { ok: false, status: 404, error: 'invoice_not_found', message: 'Invoice not found.' };
  }
  if (invoice.status === 'paid') {
    return { ok: false, status: 409, error: 'already_paid', message: 'This invoice is already paid.' };
  }
  if (invoice.status !== 'pending' || invoice.requires_payment === false) {
    return { ok: false, status: 409, error: 'invoice_not_payable', message: 'This invoice is not open for payment.' };
  }

  const cfg = readInternationalConfig(brand, provider);
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: `${provider} is not configured or enabled for this brand.` };
  }

  if (provider === 'stripe') {
    return initiateStripeCheckout(env, { invoice, brand, cfg, checkoutOrigin, channel, sig, ts, fetchImpl });
  }
  return initiatePayPalOrder(env, { invoice, brand, cfg, checkoutOrigin, channel, sig, ts, fetchImpl });
}
