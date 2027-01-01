// Invoice storage (BRAND_KV) for checkoutworker.
//
//   invoice:{brand_unique_code}:{invoice_no}  -> invoice JSON (TTL)
//   order:{brand_unique_code}:{order_id}      -> invoice_no    (TTL)
//
// Every write is mirrored into `BrandInvoiceObject` (one DO per brand_unique_code) so
// the merchant dashboard sees every invoice and the 15-minute / 24-hour expiry alarm
// runs. A paid transition also calls `BrandInvoiceObject.markPaid()`, which pushes the
// order to the customer's NoCodeAuthObject through AUTH_WORKER.
//
// `publicInvoice()` is the only projection that may be embedded in HTML/JSON: it never
// contains customer tokens, webhook URLs or secrets.

import { readBrandRecord } from '../../shared/brandStore.js';
import { incrementCouponUsage } from '../../shared/coupons.js';
import { INVOICE_PREFIX, ORDER_PREFIX, invoiceKey, invoiceLookupKey, orderKey } from './invoice-keys.js';
import { markBrandInvoicePaid, clientMfsStub, syncBrandInvoice } from './brand-invoices.js';
import { queuePurchaseCapi } from './purchase-capi.js';
import { buildReportUrl, normalizeSuccessPage } from '../../shared/successPage.js';
import { isDigitalOrder } from './product.js';

export { INVOICE_PREFIX, ORDER_PREFIX, invoiceKey, invoiceLookupKey, orderKey };

const DEFAULT_INVOICE_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_PAYLINK_TTL_SECONDS = 365 * 24 * 60 * 60;

export function invoiceTtlSeconds(env) {
  const value = Number(env?.INVOICE_TTL_SECONDS);
  return Number.isFinite(value) && value >= 60 ? Math.trunc(value) : DEFAULT_INVOICE_TTL_SECONDS;
}

export function paylinkTtlSeconds(env) {
  const value = Number(env?.PAYLINK_TTL_SECONDS);
  return Number.isFinite(value) && value >= 60 ? Math.trunc(value) : DEFAULT_PAYLINK_TTL_SECONDS;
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
  return `PL-${stamp}-${randomCode(8)}`;
}

export async function saveInvoice(env, invoice, { sync = true } = {}) {
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'brand_kv_not_configured' };
  const ttl = invoiceTtlSeconds(env);
  await kv.put(invoiceKey(invoice.brand_unique_code, invoice.invoice_no), JSON.stringify(invoice), {
    expirationTtl: ttl,
  });
  // `invoice_lookup:{invoice_no} -> brand_unique_code` lets support-report-worker
  // validate a customer-typed invoice id (the Report page never asks for a brand).
  await kv.put(invoiceLookupKey(invoice.invoice_no), invoice.brand_unique_code, {
    expirationTtl: ttl,
  });
  if (invoice.order_id) {
    await kv.put(orderKey(invoice.brand_unique_code, invoice.order_id), invoice.invoice_no, {
      expirationTtl: ttl,
    });
  }
  // Never let a Durable Object hiccup fail an invoice write.
  if (sync) await syncBrandInvoice(env, invoice).catch(() => ({ ok: false }));
  return { ok: true };
}

export async function readInvoice(env, brandCode, invoiceNo) {
  const kv = env?.BRAND_KV;
  if (!kv || !brandCode || !invoiceNo) return null;
  try {
    const raw = await kv.get(invoiceKey(brandCode, invoiceNo));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function readInvoiceByOrder(env, brandCode, orderId) {
  const kv = env?.BRAND_KV;
  if (!kv || !brandCode || !orderId) return null;
  try {
    const invoiceNo = await kv.get(orderKey(brandCode, orderId));
    if (!invoiceNo) return null;
    return readInvoice(env, brandCode, String(invoiceNo).trim());
  } catch {
    return null;
  }
}

// Idempotent paid transition: only a pending invoice can be marked paid, so a repeated
// SMS/webhook can never double-fulfil an order. The BrandInvoiceObject is updated (and
// the customer's orders_list / access_list pushed) the moment the payment is verified.
export async function markInvoicePaid(env, brandCode, invoiceNo, patch = {}, { ctx = null, meta = {} } = {}) {
  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return { ok: false, error: 'invoice_not_found', invoice: null };
  if (invoice.status === 'paid') return { ok: true, already: true, invoice };

  const updated = {
    ...invoice,
    ...patch,
    status: 'paid',
    paid_at: patch.paid_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await saveInvoice(env, updated, { sync: false });
  await markBrandInvoicePaid(env, updated).catch(() => ({ ok: false }));
  // Coupon usage is counted exactly once, on the pending -> paid transition.
  if (updated.coupon_code) {
    await incrementCouponUsage(env?.BRAND_KV, updated.brand_unique_code, updated.coupon_code).catch(() => null);
  }
  // Server-side `Purchase` (event_id = transaction_id = invoice_no for dedup). Runs in
  // `ctx.waitUntil` when available and NEVER blocks or fails the payment verification.
  // Direct dispatch inside checkoutworker via shared/capi.js (no gateway hop). The
  // `_fbp`/`_fbc` cookies captured at invoice creation are used when the verify
  // request (SMS/DO path) carries no browser cookies of its own.
  queuePurchaseCapi(env, ctx, updated, meta);
  return { ok: true, already: false, invoice: updated };
}

// Copies a server-computed breakdown onto an invoice (used by invoice creation and
// by the signed Step 2 quote endpoint when the customer changes zone / coupon).
export function applyBreakdown(invoice, breakdown) {
  return {
    ...invoice,
    product_category: breakdown.product_category,
    delivery_zone: breakdown.delivery_zone,
    delivery_zone_label: breakdown.delivery_zone_label,
    delivery_hidden: breakdown.delivery_hidden,
    delivery_fee: breakdown.delivery_fee,
    delivery_charge: breakdown.delivery_fee,
    courier_charge: breakdown.delivery_fee,
    coupon_code: breakdown.coupon_code,
    coupon_discount: breakdown.coupon_discount,
    product_price: breakdown.product_price,
    total_amount: breakdown.total_amount,
    payable_amount: breakdown.payable_amount,
    cod_due: breakdown.cod_due,
    remaining_cod: breakdown.remaining_cod ?? breakdown.cod_due,
    ...(breakdown.payment_mode ? { payment_mode: breakdown.payment_mode } : {}),
    requires_payment: breakdown.requires_payment,
    breakdown_lines: breakdown.lines,
    updated_at: new Date().toISOString(),
  };
}

export const CANCEL_WINDOW_MS = 15 * 60 * 1000;

export function cancelDeadline(invoice) {
  const created = Date.parse(String(invoice?.created_at || ''));
  return (Number.isFinite(created) ? created : Date.now()) + CANCEL_WINDOW_MS;
}

// Customer-initiated cancel (15-minute window) and the DO alarm use this helper so
// the KV record and the BrandInvoiceObject summary never disagree.
export async function closeInvoice(env, brandCode, invoiceNo, status = 'cancelled') {
  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return { ok: false, error: 'invoice_not_found', invoice: null };
  if (invoice.status === 'paid') return { ok: false, error: 'already_paid', invoice };
  if (invoice.status !== 'pending') return { ok: true, already: true, invoice };
  const updated = {
    ...invoice,
    status: status === 'expired' ? 'expired' : 'cancelled',
    cancelled_at: status === 'expired' ? '' : new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await saveInvoice(env, updated);
  return { ok: true, already: false, invoice: updated };
}

export function publicInvoice(invoice) {
  if (!invoice) return null;
  const isPaid = invoice.status === 'paid';
  const links = invoice.links && typeof invoice.links === 'object' ? invoice.links : {};
  const delivery = invoice.delivery && typeof invoice.delivery === 'object' ? invoice.delivery : {};
  const deliveryHidden = invoice.delivery_hidden === true || invoice.product_type === 'digital';
  const rawOrderItems = Array.isArray(invoice.order_items) && invoice.order_items.length > 0
    ? invoice.order_items
    : (Array.isArray(invoice.cart_items)
      ? invoice.cart_items.map((item) => {
          const qty = Math.max(1, Math.trunc(Number(item?.qty ?? 1) || 1));
          const unitPrice = Number(item?.unit_price ?? item?.price) || 0;
          return {
            ...item,
            variant_label: String(item?.variant_label || item?.label || item?.name || item?.variant_id || 'Item'),
            unit_price: unitPrice,
            qty,
            line_total: Number(item?.line_total ?? unitPrice * qty) || 0,
          };
        })
      : []);
  return {
    invoice_no: invoice.invoice_no,
    order_id: invoice.order_id,
    brand_unique_code: invoice.brand_unique_code,
    status: invoice.status,
    product_category: invoice.product_category || 'ecommerce',
    product_type: invoice.product_type,
    product_name: invoice.product_name,
    description: invoice.description || '',
    currency: invoice.currency,
    product_price: invoice.product_price,
    courier_charge: invoice.courier_charge,
    delivery_zone: invoice.delivery_zone || '',
    delivery_zone_label: invoice.delivery_zone_label || '',
    delivery_hidden: deliveryHidden,
    delivery_fee: deliveryHidden ? 0 : Number(invoice.delivery_fee ?? invoice.delivery_charge ?? invoice.courier_charge ?? 0),
    delivery_charge: deliveryHidden ? 0 : Number(invoice.delivery_charge ?? invoice.delivery_fee ?? invoice.courier_charge ?? 0),
    order_items: rawOrderItems,
    coupon_code: invoice.coupon_code || '',
    coupon_discount: Number(invoice.coupon_discount || 0),
    breakdown_lines: Array.isArray(invoice.breakdown_lines) ? invoice.breakdown_lines : [],
    advance_amount: Number(invoice.advance_amount || 0),
    paid_amount: isPaid ? Number(invoice.paid_amount ?? invoice.payable_amount ?? 0) : 0,
    total_amount: invoice.total_amount,
    payable_amount: invoice.payable_amount,
    cod_due: Number(invoice.cod_due ?? 0),
    requires_payment: invoice.requires_payment !== false,
    success_url: invoice.success_url || '',
    ...(invoice.success_page && typeof invoice.success_page === 'object'
      ? { success_page: normalizeSuccessPage(invoice.success_page) }
      : {}),
    report_url: buildReportUrl(invoice.invoice_no, invoice.report_origin || 'https://socialagent.site'),
    course_id: invoice.course_id || '',
    cancel_deadline: new Date(cancelDeadline(invoice)).toISOString(),
    customer_name: invoice.customer_name || invoice.recipient_name || '',
    customer_email: invoice.customer_email || '',
    customer_phone: invoice.customer_phone || invoice.recipient_phone || '',
    customer_address: isDigitalOrder(invoice) ? '' : (invoice.customer_address || invoice.recipient_address || ''),
    ...(isDigitalOrder(invoice) ? {} : {
      ...(invoice.recipient_name ? { recipient_name: invoice.recipient_name } : {}),
      ...(invoice.recipient_phone ? { recipient_phone: invoice.recipient_phone } : {}),
      ...(invoice.recipient_address ? { recipient_address: invoice.recipient_address } : {}),
      ...(invoice.city ? { city: invoice.city } : {}),
      ...(invoice.postal_code ? { postal_code: invoice.postal_code } : {}),
      ...(invoice.country ? { country: invoice.country } : {}),
      ...(invoice.weight_grams ? { weight_grams: invoice.weight_grams } : {}),
      ...(invoice.note ? { note: invoice.note } : {}),
      ...(invoice.delivery_area ? { delivery_area: invoice.delivery_area } : {}),
      ...(invoice.delivery_area_id ? { delivery_area_id: invoice.delivery_area_id } : {}),
      ...(invoice.pickup_store_id ? { pickup_store_id: invoice.pickup_store_id } : {}),
    }),
    ...(invoice.extra_fields && typeof invoice.extra_fields === 'object' && Object.keys(invoice.extra_fields).length > 0
      ? { extra_fields: invoice.extra_fields }
      : {}),
    ref: invoice.ref || '',
    method_group: invoice.method_group || '',
    payment_gateway: invoice.payment_gateway || invoice.gateway_provider || '',
    gateway_mode: invoice.gateway_mode || '',
    gateway_trx_id: invoice.gateway_trx_id || '',
    created_at: invoice.created_at || '',
    paid_at: invoice.paid_at || '',
    links: isPaid && isDigitalOrder(invoice)
      ? {
          telegram_link: links.telegram_link || '',
          facebook_group_link: links.facebook_group_link || '',
          google_drive_link: links.google_drive_link || delivery.drive_url || '',
        }
      : {
          telegram_link: '',
          facebook_group_link: '',
          google_drive_link: '',
        },
  };
}

// ---------- Personal MFS (ClientMfsObject, keyed by client_id) ----------

const MFS_OFFLINE = Object.freeze({
  online: false,
  last_heartbeat_at: 0,
  pending_invoices: 0,
  devices: [],
  available: false,
});

// `clientId` is the mother-client Neon profile id. Brands created before the
// client_id rollout fall back to their brand_unique_code as the object name so
// Personal MFS keeps working.
export function mfsStub(env, clientIdOrBrand) {
  return clientMfsStub(env, clientIdOrBrand);
}

export async function registerPendingInvoice(env, invoice) {
  const brand = await readBrandRecord(env, invoice?.brand_unique_code);
  const stub = clientMfsStub(env, brand.clientId || invoice?.brand_unique_code);
  if (!stub || typeof stub.addPendingInvoice !== 'function') {
    return { ok: false, error: 'mfs_object_unavailable' };
  }
  const created = Date.parse(String(invoice?.created_at || ''));
  try {
    const result = await stub.addPendingInvoice({
      brand_id: invoice.brand_unique_code,
      invoice_no: invoice.invoice_no,
      payable_amount: invoice.payable_amount,
      created_at: Number.isFinite(created) ? created : Date.now(),
      verify_phone: invoice.verify_phone === true || brand.verifyPhone === true,
      verify_trx_id: invoice.verify_trx_id === true || brand.verifyTrxId === true,
      provider: invoice.provider || (Array.isArray(brand.mfs?.providers) ? brand.mfs.providers[0] : '') || '',
      sender_phone: invoice.sender_phone || '',
      method_group: invoice.method_group || '',
    });
    return { ok: true, ...result };
  } catch {
    return { ok: false, error: 'mfs_object_failed' };
  }
}

export async function readMfsStatus(env, brandCode, now = Date.now(), clientId = '') {
  const client = String(clientId || '').trim();
  const stub = clientMfsStub(env, client || brandCode);
  if (!stub || typeof stub.status !== 'function') return { ...MFS_OFFLINE };
  try {
    const status = await stub.status({ brandId: brandCode, now });
    return { ...MFS_OFFLINE, ...status, available: true };
  } catch {
    return { ...MFS_OFFLINE };
  }
}
