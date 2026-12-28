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
    return await dispatchPurchaseCapi(env, {
      hostname,
      clientId,
      brandId,
      invoiceNo,
      value: purchaseValue(invoice),
      currency: invoice?.currency || '',
      customerEmail: invoice?.customer_email || '',
      customerPhone: invoice?.customer_phone || '',
      eventSourceUrl,
      ip: meta.ip || '',
      userAgent: meta.userAgent || '',
      fbp: meta.fbp || '',
      fbc: meta.fbc || '',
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
  sendPurchaseCapi,
  queuePurchaseCapi,
};
