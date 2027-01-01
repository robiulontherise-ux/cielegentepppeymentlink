// Server-side `Purchase` for checkoutworker (no extra hop to gatewayworker).
//
// Reads the brand's own per-brand tracking config from SOCIAL_AGENT_WEBSITE_SERVICE_KV
// (`hostname -> record.capi`, then `section:site:{client_id}:{brand_id}:tracking_settings`)
// and fans the event out to all six channels through shared/capi.js.
//
// `event_id` and `transaction_id` are BOTH the invoice number, so Meta / GA4 / TikTok
// deduplicate a Purchase that the browser pixel may also have fired.
//
// Never throws and never blocks a payment verification.

import { readBrandRecord } from '../../shared/brandStore.js';
import { dispatchPurchaseCapi } from '../../shared/capi.js';

export function purchaseValue(invoice = {}) {
  return Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount) || 0;
}

// Reads the first-party Meta cookies `_fbp` / `_fbc` from a request Cookie header.
// Values are short opaque ids; anything unexpected is dropped, never echoed.
export function facebookCookiesFromRequest(request) {
  const header = String(request?.headers?.get?.('cookie') || request?.headers?.get?.('Cookie') || '');
  const out = { fbp: '', fbc: '' };
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const name = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    if (name === '_fbp' && !out.fbp && /^[A-Za-z0-9._-]{1,512}$/.test(value)) out.fbp = value;
    if (name === '_fbc' && !out.fbc && /^[A-Za-z0-9._-]{1,512}$/.test(value)) out.fbc = value;
  }
  return out;
}

export async function sendPurchaseCapi(env, invoice, meta = {}) {
  const invoiceNo = String(invoice?.invoice_no || '').trim();
  if (!invoiceNo) return { ok: false, skipped: true, error: 'missing_invoice_no' };
  try {
    const brand = await readBrandRecord(env, invoice.brand_unique_code);
    const hostname = String(brand?.hostname || invoice?.brand_hostname || '').trim();
    const clientId = String(brand?.clientId || invoice?.client_id || '').trim();
    const brandId = String(brand?.raw?.brand_id || brand?.raw?.id || invoice?.brand_id || '').trim();
    const eventSourceUrl = String(invoice?.success_url || '').trim()
      || (hostname ? `https://${hostname}/` : '');
    const brandCode = String(brand?.brandUniqueCode || invoice?.brand_unique_code || '').trim();
    return await dispatchPurchaseCapi(env, {
      hostname,
      clientId,
      brandId,
      brandCode,
      invoiceNo,
      value: purchaseValue(invoice),
      currency: invoice?.currency || '',
      customerEmail: invoice?.customer_email || '',
      customerPhone: invoice?.customer_phone || '',
      eventSourceUrl,
      ip: meta.ip || '',
      userAgent: meta.userAgent || '',
      // Explicit meta (e.g. cookies read from the verify request) wins; otherwise fall
      // back to the values captured on the invoice at creation time.
      fbp: meta.fbp || invoice._fbp || invoice.fbp || '',
      fbc: meta.fbc || invoice._fbc || invoice.fbc || '',
    });
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

// Fire-and-forget helper: use the request/DO `waitUntil` when it exists so the payment
// response is never delayed, and swallow every error.
export function queuePurchaseCapi(env, ctx, invoice, meta = {}) {
  const task = sendPurchaseCapi(env, invoice, meta).catch(() => null);
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(task);
    return { queued: true };
  }
  return { queued: false };
}

export default {
  purchaseValue,
  facebookCookiesFromRequest,
  sendPurchaseCapi,
  queuePurchaseCapi,
};
