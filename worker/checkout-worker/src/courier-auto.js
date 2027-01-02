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
import { consumeCourierCredit, isStrictPhysicalOrder, shouldAutoBook, signCourierAuto } from '../../shared/courierAuto.js';
import { formatOrderItemsNote, sanitizeStoredOrderItems } from '../../shared/productVariants.js';
import { extractCanonicalOrderFields } from '../../shared/canonicalSchema.js';
import { checkServiceActive } from '../../shared/serviceAccess.js';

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

const ADDRESS_FIELD_KEYS = Object.freeze([
  'customer_address',
  'delivery_address',
  'customer_address_line',
  'shipping_address',
  'address',
]);

export function extractCustomerAddress(invoice) {
  for (const key of ADDRESS_FIELD_KEYS) {
    const val = String(invoice?.[key] ?? '').trim();
    if (val) return val;
  }
  const fields = invoice?.fields && typeof invoice.fields === 'object' ? invoice.fields : null;
  if (fields) {
    for (const key of ADDRESS_FIELD_KEYS) {
      const val = String(fields[key] ?? '').trim();
      if (val) return val;
    }
  }
  return '';
}

function isFlagOn(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

export function resolveCourierAutoConfig({ payload = null, paylink = null, brand = null } = {}) {
  const fromPayload = payload && typeof payload === 'object' ? payload : {};
  const fromPaylink = paylink?.courier_auto && typeof paylink.courier_auto === 'object' ? paylink.courier_auto : {};
  const rawBrand = brand?.raw && typeof brand.raw === 'object' ? brand.raw : (brand && typeof brand === 'object' ? brand : {});
  const fromBrand = rawBrand?.courier_auto && typeof rawBrand.courier_auto === 'object' ? rawBrand.courier_auto : {};

  const pick = (key, brandFlatKey) => {
    if (fromPayload[key] !== undefined) return isFlagOn(fromPayload[key]);
    if (fromPaylink[key] !== undefined) return isFlagOn(fromPaylink[key]);
    if (fromBrand[key] !== undefined) return isFlagOn(fromBrand[key]);
    if (brandFlatKey && rawBrand[brandFlatKey] !== undefined) return isFlagOn(rawBrand[brandFlatKey]);
    return false;
  };

  return {
    full_cod: pick('full_cod', 'auto_courier_on_full_cod'),
    partial_cod: pick('partial_cod', 'auto_courier_on_advance'),
    prepaid: pick('prepaid', 'auto_courier_on_prepaid'),
  };
}

export function buildCourierParcel(invoice) {
  const rawCodDue = invoice?.remaining_cod !== undefined && invoice?.remaining_cod !== null && invoice?.remaining_cod !== ''
    ? invoice.remaining_cod
    : invoice?.cod_due;
  const hasExplicitCodDue = rawCodDue !== undefined && rawCodDue !== null && rawCodDue !== '';
  const codDue = Number(rawCodDue);
  const rawTotal = Number(invoice?.total_amount ?? invoice?.payable_amount ?? 0);
  const total = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : 0;
  // Never fall back to total_amount when remaining_cod / cod_due is explicitly 0 (prepaid / fully paid).
  const codAmount = hasExplicitCodDue && Number.isFinite(codDue)
    ? Math.max(0, codDue)
    : total;
  const declaredRaw = Number(invoice?.declared_value ?? invoice?.total_amount ?? invoice?.product_price ?? invoice?.payable_amount ?? codAmount);
  const declaredValue = Number.isFinite(declaredRaw) && declaredRaw > 0 ? declaredRaw : codAmount;
  const fields = invoice?.fields && typeof invoice.fields === 'object' ? invoice.fields : {};
  const orderItems = sanitizeStoredOrderItems(invoice?.order_items);
  const itemsSummary = formatOrderItemsNote(orderItems, 160);
  const baseNote = String(invoice?.product_name || '').trim();
  const note = itemsSummary
    ? (baseNote ? `${baseNote}: ${itemsSummary}` : itemsSummary).slice(0, 200)
    : baseNote.slice(0, 200);
  const { canonical, extra_fields } = extractCanonicalOrderFields(invoice, { isDigital: false });
  const deliveryZone = String(canonical.delivery_area || invoice?.delivery_zone || fields?.delivery_zone || '');
  const deliveryCharge = Number(invoice?.delivery_charge ?? invoice?.delivery_fee ?? 0);

  const customerEmail = String(invoice?.customer_email || fields?.customer_email || '').trim();
  const recipientPostal = String(canonical.postal_code || '').trim();
  const recipientCountry = String(canonical.country || '').trim().toUpperCase();
  const currency = String(canonical.currency || invoice?.currency || '').trim().toUpperCase();
  const itemSummary = itemsSummary || baseNote;
  const weightGrams = Number(canonical.weight_grams || 0);
  const weightKg = weightGrams > 0 ? Math.round((weightGrams / 1000) * 1000) / 1000 : 0.5;
  const extraEntries = Object.entries(extra_fields).map(([k, v]) => `${k}: ${v}`).join('; ');
  const combinedNote = [canonical.note || note, extraEntries].filter(Boolean).join(' | ').slice(0, 200);

  return {
    order_id: String(invoice?.order_id || invoice?.invoice_no || ''),
    recipient_name: String(canonical.recipient_name || invoice?.customer_name || ''),
    recipient_phone: String(canonical.recipient_phone || invoice?.customer_phone || ''),
    ...(customerEmail ? { customer_email: customerEmail } : {}),
    recipient_address: canonical.recipient_address || extractCustomerAddress(invoice),
    ...(recipientPostal ? { recipient_postal_code: recipientPostal, postal_code: recipientPostal } : {}),
    ...(recipientCountry ? { recipient_country: recipientCountry, country: recipientCountry } : {}),
    delivery_area: deliveryZone,
    delivery_zone: deliveryZone,
    ...(canonical.delivery_area_id ? { delivery_area_id: canonical.delivery_area_id } : {}),
    ...(canonical.pickup_store_id ? { pickup_store_id: canonical.pickup_store_id } : {}),
    delivery_charge: Number.isFinite(deliveryCharge) && deliveryCharge >= 0 ? deliveryCharge : 0,
    recipient_city: canonical.city || invoice?.recipient_city || fields?.recipient_city || fields?.city || '',
    city: canonical.city || invoice?.recipient_city || fields?.recipient_city || fields?.city || '',
    recipient_zone: invoice?.recipient_zone ?? fields?.recipient_zone ?? '',
    recipient_area: invoice?.recipient_area ?? fields?.recipient_area ?? '',
    cod_amount: codAmount,
    total_amount: total,
    declared_value: canonical.declared_value || declaredValue,
    ...(currency ? { currency } : {}),
    weight: weightKg,
    weight_grams: weightGrams > 0 ? Math.round(weightGrams) : 500,
    ...(canonical.length_cm ? { length: canonical.length_cm, length_cm: canonical.length_cm } : {}),
    ...(canonical.width_cm ? { width: canonical.width_cm, width_cm: canonical.width_cm } : {}),
    ...(canonical.height_cm ? { height: canonical.height_cm, height_cm: canonical.height_cm } : {}),
    note: combinedNote,
    ...(itemSummary ? { item_summary: itemSummary.slice(0, 240) } : {}),
    ...(orderItems.length > 0 ? { order_items: orderItems } : {}),
    ...(Object.keys(extra_fields).length > 0 ? { extra_fields } : {}),
  };
}

// Returns `{ status, ... }`. Never throws: a courier problem must not fail a payment.
export async function maybeAutoBookCourier(env, invoice) {
  if (!invoice?.invoice_no) return { status: PENDING_COURIER, reason: 'missing_invoice' };
  if (!isStrictPhysicalOrder(invoice)) {
    return { status: 'skipped', skipped: true, reason: 'product_type_not_shippable', switch: '' };
  }

  const decision = shouldAutoBook(invoice.product_type, invoice.courier_auto);
  if (!decision.auto) {
    return { status: PENDING_COURIER, reason: decision.reason, switch: decision.switch };
  }

  const access = await checkServiceActive(env, {
    serviceId: 'courier',
    clientId: String(invoice.client_id || '').trim(),
  });
  if (!access.allowed) {
    return {
      status: PENDING_COURIER,
      reason: access.reason,
      error: access.reason,
      http_status: access.http_status,
      state: access.state,
      switch: decision.switch,
    };
  }

  const worker = env?.NC_MIDDLE_WORKER;
  if (!worker || typeof worker.fetch !== 'function') {
    return { status: PENDING_COURIER, error: 'courier_worker_binding_missing', switch: decision.switch };
  }
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) {
    return { status: PENDING_COURIER, error: 'hmac_secret_not_configured', switch: decision.switch };
  }

  const credit = await consumeCourierCredit(env, invoice.brand_unique_code, { requireCredits: true });
  if (!credit.ok) {
    return {
      status: PENDING_COURIER,
      reason: credit.error,
      error: credit.error,
      credits: credit.credits,
      switch: decision.switch,
    };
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
    client_id: String(invoice.client_id || '').trim(),
    order_id: fields.orderId,
    invoice_no: invoice.invoice_no,
    product_type: invoice.product_type,
    courier_auto: invoice.courier_auto || {},
    courier_credit_charged: credit.charged === true,
    items: item ? [item] : [],
    order_items: sanitizeStoredOrderItems(invoice.order_items),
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
        ...(credit.charged ? { credit_charged: true, credits_remaining: credit.credits } : {}),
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
      ...(credit.charged ? { credit_charged: true, credits_remaining: credit.credits } : {}),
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
