// Auto courier hand-off (checkoutworker -> nocode-middle-worker).
//
// Inventory and courier are separate concerns: this module only decides whether a parcel
// should be booked, and never touches stock.
//
//   full_cod order creation (invoice confirmed without payment) -> auto-book when ON
//   partial_cod / prepaid markPaid                              -> auto-book when ON
//   switch OFF or no credentials                                -> `pending_courier`
//                                                                 (1-click "Send to Courier")
//
// The Middle Worker owns the provider credentials (BRAND_KV `courier:{brand}`), so this
// Worker only forwards a HMAC-signed request. Nothing is ever fabricated: a missing
// binding/credential surfaces as a clear error, never as an SF-/PTH-/RED- id.

import { currentTimestamp } from '../../shared/checkoutSignature.js';
import { shouldAutoBook, signCourierAuto } from '../../shared/courierAuto.js';

export const PENDING_COURIER = 'pending_courier';
export const COURIER_BOOKED = 'courier_booked';

function firstItem(invoice) {
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const first = items[0];
  if (!first) return null;
  return {
    slug: String(first.slug || first.post_slug || '').trim().toLowerCase(),
    category: String(first.category || '').trim().toLowerCase(),
  };
}

export function buildCourierParcel(invoice) {
  const codDue = Number(invoice?.cod_due);
  const total = Number(invoice?.total_amount ?? invoice?.payable_amount ?? 0);
  const codAmount = Number.isFinite(codDue) && codDue > 0 ? codDue : (Number.isFinite(total) ? total : 0);
  return {
    order_id: String(invoice?.order_id || invoice?.invoice_no || ''),
    recipient_name: String(invoice?.customer_name || ''),
    recipient_phone: String(invoice?.customer_phone || ''),
    recipient_address: String(invoice?.customer_address || invoice?.delivery_address || invoice?.customer_address_line || ''),
    delivery_area: String(invoice?.delivery_zone || ''),
    cod_amount: codAmount,
    weight: Number(invoice?.parcel_weight) > 0 ? Number(invoice.parcel_weight) : 0.5,
    note: String(invoice?.product_name || '').slice(0, 200),
  };
}

// Returns `{ status, ... }`. Never throws: a courier problem must not fail a payment.
export async function maybeAutoBookCourier(env, invoice) {
  if (!invoice?.invoice_no) return { status: PENDING_COURIER, reason: 'missing_invoice' };

  const decision = shouldAutoBook(invoice.product_type, invoice.courier_auto);
  if (!decision.auto) {
    return { status: PENDING_COURIER, reason: decision.reason, switch: decision.switch };
  }

  const worker = env?.NC_MIDDLE_WORKER;
  if (!worker || typeof worker.fetch !== 'function') {
    return { status: PENDING_COURIER, error: 'courier_worker_binding_missing', switch: decision.switch };
  }
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) {
    return { status: PENDING_COURIER, error: 'hmac_secret_not_configured', switch: decision.switch };
  }

  const ts = currentTimestamp();
  const fields = {
    brand: invoice.brand_unique_code,
    orderId: invoice.order_id || invoice.invoice_no,
    productType: invoice.product_type,
    ts,
  };
  const signature = await signCourierAuto(secret, fields);
  const item = firstItem(invoice);
  const body = {
    brand_unique_code: invoice.brand_unique_code,
    order_id: fields.orderId,
    invoice_no: invoice.invoice_no,
    product_type: invoice.product_type,
    courier_auto: invoice.courier_auto || {},
    items: item ? [item] : [],
    parcel: buildCourierParcel(invoice),
    ts,
    signature,
  };

  try {
    const response = await worker.fetch(new Request('https://nocode-middle-worker/api/nc/v1/internal/courier/auto-book', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        status: PENDING_COURIER,
        error: 'courier_request_failed',
        http_status: response.status,
        message: String(data?.message || '').slice(0, 200),
        switch: decision.switch,
      };
    }
    return {
      status: data?.status === COURIER_BOOKED ? COURIER_BOOKED : PENDING_COURIER,
      provider: data?.provider || '',
      tracking_code: data?.tracking_code || '',
      tracking_url: data?.tracking_url || '',
      error: data?.error || '',
      missing: Array.isArray(data?.missing) ? data.missing : [],
      switch: decision.switch,
      booked_at: data?.status === COURIER_BOOKED ? new Date().toISOString() : '',
    };
  } catch (error) {
    return {
      status: PENDING_COURIER,
      error: 'courier_request_failed',
      message: String(error?.message || error),
      switch: decision.switch,
    };
  }
}
