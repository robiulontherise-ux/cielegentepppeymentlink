// Auto-courier decision + signature shared by the No-Code Middle Worker (booking) and
// checkoutworker (hand-off after an order is created / paid).
//
// Courier switches are OFF unless the merchant explicitly turns them ON, so an existing
// product never starts booking real parcels just because a field is missing.

export const COURIER_SWITCH_BY_TYPE = Object.freeze({
  physical: 'full_cod',
  physical_cod: 'full_cod',
  just_form: 'full_cod',
  physical_advance: 'partial_cod',
  physical_full_payment: 'prepaid',
  prepaid: 'prepaid',
});

export function courierSwitchOn(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

// `product_type` decides which per-type switch applies.
export function shouldAutoBook(productType, courierAuto) {
  const normalized = String(productType || '').trim().toLowerCase();
  const switches = courierAuto && typeof courierAuto === 'object' ? courierAuto : {};
  if (normalized === 'physical') {
    if (courierSwitchOn(switches.full_cod)) return { auto: true, switch: 'full_cod', reason: 'auto_on' };
    if (courierSwitchOn(switches.partial_cod)) return { auto: true, switch: 'partial_cod', reason: 'auto_on' };
    if (courierSwitchOn(switches.prepaid)) return { auto: true, switch: 'prepaid', reason: 'auto_on' };
    return { auto: false, switch: 'full_cod', reason: 'auto_off' };
  }
  const key = COURIER_SWITCH_BY_TYPE[normalized];
  if (!key) return { auto: false, switch: '', reason: 'product_type_not_shippable' };
  const on = courierSwitchOn(switches[key]);
  return { auto: on, switch: key, reason: on ? 'auto_on' : 'auto_off' };
}

export function courierAutoSignatureText({ brand = '', orderId = '', productType = '', ts = '' } = {}) {
  return `courier-auto|${String(brand || '').trim()}|${String(orderId || '').trim().slice(0, 128)}|${String(productType || '').trim().slice(0, 40)}|${String(ts || '').trim().slice(0, 20)}`;
}

export async function signCourierAuto(secret, fields) {
  const { hmacSha256Hex } = await import('./checkoutSignature.js');
  return hmacSha256Hex(secret, courierAutoSignatureText(fields));
}

export async function verifyCourierAuto(secret, fields, signature) {
  if (!secret || !signature) return false;
  const { hmacSha256Hex, timingSafeEqualHex } = await import('./checkoutSignature.js');
  const expected = await hmacSha256Hex(secret, courierAutoSignatureText(fields));
  return timingSafeEqualHex(expected, signature);
}

export const BULK_PRINT_MAX_ORDERS = 100;

const PHYSICAL_FULFILLMENT_TYPES = new Set([
  'physical',
  'physical_cod',
  'physical_advance',
  'physical_full_payment',
  'full_cod',
  'partial_cod',
  'just_form',
  'advance',
  'cod',
  'prepaid',
]);

const NON_SHIPPABLE_TYPES = new Set([
  'digital',
  'course',
  'edtech',
  'subscription',
  'service',
  'saas',
  'ebook',
  'pdf',
]);

// Strict fail-closed check for automated courier booking & credit deduction:
// requires an explicit physical product_type (missing/empty/unknown/digital/course -> false).
export function isStrictPhysicalOrder(order) {
  if (!order || typeof order !== 'object') return false;
  const type = String(order.product_type || order.order_type || '').trim().toLowerCase();
  const category = String(order.product_category || '').trim().toLowerCase();
  if (!type) return false;
  if (NON_SHIPPABLE_TYPES.has(type) || type.startsWith('digital_') || type.startsWith('course_') || type.startsWith('edtech_')) {
    return false;
  }
  if (category === 'digital' || category === 'edtech' || category === 'course') return false;
  if (String(order.course_id || '').trim()) return false;
  if (String(order.drive_url || order?.links?.google_drive_link || order?.delivery?.drive_url || '').trim()) return false;
  if (String(order.telegram_invite_link || order?.delivery?.telegram_invite_link || '').trim()) return false;
  if (String(order.digital_access_url || '').trim()) return false;
  return PHYSICAL_FULFILLMENT_TYPES.has(type) || type.startsWith('physical_');
}

// Atomically deducts 1 courier credit from the brand wallet (AI_CREDITS_DO).
// Fails closed at 0 credits or when the wallet binding is unavailable.
export async function consumeCourierCredit(env, brandCode, { requireCredits = true, reason = 'courier:auto_book' } = {}) {
  const code = String(brandCode || '').trim();
  const namespace = env?.AI_CREDITS_DO;
  if (!namespace || typeof namespace.idFromName !== 'function' || !code) {
    if (requireCredits) {
      return { ok: false, charged: false, error: 'credits_unavailable' };
    }
    return { ok: true, charged: false, skipped: true, reason: 'credits_binding_absent' };
  }
  try {
    const stub = namespace.get(namespace.idFromName(`credits:${code}`));
    const response = await stub.fetch(new Request(`https://ai-credits/consume?brand=${encodeURIComponent(code)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brand_unique_code: code, reason }),
    }));
    const data = await response.json().catch(() => null);
    if (!data || data.ok !== true) {
      return {
        ok: false,
        charged: false,
        error: data?.error || 'insufficient_credits',
        credits: Number(data?.view?.credits ?? data?.record?.credits ?? 0),
      };
    }
    return {
      ok: true,
      charged: true,
      credits: Number(data?.view?.credits ?? data?.record?.credits ?? 0),
    };
  } catch {
    return { ok: false, charged: false, error: 'credits_unavailable' };
  }
}

// Strictly includes E-Commerce physical orders (full paid, advance, COD) and excludes
// digital products, courses, EdTech, Telegram invite links, or Google Drive links.
export function isPhysicalFulfillmentOrder(order) {
  if (!order || typeof order !== 'object') return false;
  const type = String(order.product_type || order.order_type || '').trim().toLowerCase();
  const category = String(order.product_category || '').trim().toLowerCase();

  // Explicit digital/course indicators always disqualify an order from the courier queue.
  if (NON_SHIPPABLE_TYPES.has(type) || type.startsWith('digital_') || type.startsWith('course_') || type.startsWith('edtech_')) {
    return false;
  }
  if (category === 'digital' || category === 'edtech' || category === 'course') return false;
  if (String(order.course_id || '').trim()) return false;
  if (String(order.drive_url || order?.links?.google_drive_link || order?.delivery?.drive_url || '').trim()) return false;
  if (String(order.telegram_invite_link || order?.delivery?.telegram_invite_link || '').trim()) return false;
  if (String(order.digital_access_url || '').trim()) return false;

  if (PHYSICAL_FULFILLMENT_TYPES.has(type) || type.startsWith('physical_')) return true;
  if (category === 'physical' || category === 'ecommerce' || category === 'e-commerce') return true;

  // For legacy manual courier_bookings saved before product_type existed: allow ONLY
  // if they carry a consignment/booking record and no digital indicator above.
  if (order.is_manual_booking === true || order.manual_booking === true) return true;
  if (!type && !category && String(order.consignment_id || '').trim()) return true;

  return false;
}

// Single source of truth for auto-filled request payload keys across all 8 couriers.
export const COURIER_FIELD_MAPPING_PREVIEWS = Object.freeze({
  steadfast: Object.freeze([
    { api_key: 'invoice', source: 'order_id / invoice_no', sample: 'INV-2026-1001' },
    { api_key: 'recipient_name', source: 'customer_name', sample: 'Rahim Ahmed' },
    { api_key: 'recipient_phone', source: 'customer_phone (normalized BD)', sample: '01711223344' },
    { api_key: 'recipient_address', source: 'delivery_address', sample: 'House 12, Road 4, Dhanmondi, Dhaka' },
    { api_key: 'cod_amount', source: 'cod_due (0 for prepaid)', sample: 1250 },
    { api_key: 'note', source: 'product_name + order_items', sample: 'Cotton Panjabi (L) x1' },
  ]),
  pathao: Object.freeze([
    { api_key: 'store_id', source: 'merchant pathao_store_id', sample: 12345 },
    { api_key: 'merchant_order_id', source: 'order_id / invoice_no', sample: 'INV-2026-1001' },
    { api_key: 'recipient_name', source: 'customer_name', sample: 'Rahim Ahmed' },
    { api_key: 'recipient_phone', source: 'customer_phone', sample: '01711223344' },
    { api_key: 'recipient_address', source: 'delivery_address', sample: 'House 12, Road 4, Dhanmondi, Dhaka' },
    { api_key: 'delivery_type', source: 'fixed normal delivery', sample: 48 },
    { api_key: 'item_type', source: 'fixed parcel type', sample: 2 },
    { api_key: 'item_quantity', source: 'sum(order_items.quantity) or 1', sample: 2 },
    { api_key: 'item_weight', source: 'weight (KG)', sample: 0.5 },
    { api_key: 'amount_to_collect', source: 'cod_due (0 for prepaid)', sample: 1250 },
    { api_key: 'special_instruction', source: 'note', sample: 'Call before delivery' },
  ]),
  redx: Object.freeze([
    { api_key: 'customer_name', source: 'customer_name', sample: 'Rahim Ahmed' },
    { api_key: 'customer_phone', source: 'customer_phone', sample: '01711223344' },
    { api_key: 'customer_address', source: 'delivery_address', sample: 'House 12, Road 4, Dhanmondi, Dhaka' },
    { api_key: 'delivery_area', source: 'delivery_zone label', sample: 'Dhaka' },
    { api_key: 'delivery_area_id', source: 'merchant delivery_area_id', sample: 1 },
    { api_key: 'cash_collection_amount', source: 'cod_due (0 for prepaid)', sample: 1250 },
    { api_key: 'parcel_weight', source: 'weight × 1000 (GRAMS)', sample: 500 },
    { api_key: 'merchant_invoice_id', source: 'order_id / invoice_no', sample: 'INV-2026-1001' },
    { api_key: 'value', source: 'declared_value / total_amount', sample: 1250 },
    { api_key: 'pickup_store_id', source: 'merchant pickup_store_id (when set)', sample: 8821 },
    { api_key: 'instruction', source: 'note (when set)', sample: 'Handle with care' },
  ]),
  dhl: Object.freeze([
    { api_key: 'productCode', source: 'N (domestic) / P (international)', sample: 'P' },
    { api_key: 'customerDetails.shipperDetails', source: 'merchant shipper name/phone/address', sample: 'Dhaka, BD 1212' },
    { api_key: 'customerDetails.receiverDetails', source: 'customer name/phone/address/postal/country', sample: 'London, GB SW1A 1AA' },
    { api_key: 'content.packages[0].weight', source: 'weight (KG)', sample: 1.2 },
    { api_key: 'content.packages[0].dimensions', source: 'length × width × height (CM, default 10×10×10)', sample: '10 × 10 × 10' },
    { api_key: 'content.declaredValue', source: 'declared_value + currency', sample: '45.00 USD' },
  ]),
  fedex: Object.freeze([
    { api_key: 'requestedShipment.serviceType', source: 'STANDARD_OVERNIGHT / INTERNATIONAL_PRIORITY', sample: 'INTERNATIONAL_PRIORITY' },
    { api_key: 'requestedShipment.shipper', source: 'merchant shipper contact + address', sample: 'Dhaka, BD 1212' },
    { api_key: 'requestedShipment.recipients[0]', source: 'customer contact + address', sample: 'New York, US 10001' },
    { api_key: 'requestedPackageLineItems[0].weight', source: 'weight (KG)', sample: 1.2 },
    { api_key: 'requestedPackageLineItems[0].dimensions', source: 'length × width × height (CM, default 10×10×10)', sample: '10 × 10 × 10' },
    { api_key: 'requestedPackageLineItems[0].declaredValue', source: 'declared_value + currency', sample: '45.00 USD' },
  ]),
  ups: Object.freeze([
    { api_key: 'Shipment.Service.Code', source: '03 (Ground) / 11 (Standard Intl)', sample: '11' },
    { api_key: 'Shipment.Shipper', source: 'merchant shipper + account_number', sample: 'Dhaka, BD 1212' },
    { api_key: 'Shipment.ShipTo', source: 'customer name/phone/address', sample: 'Toronto, CA M5V 2T6' },
    { api_key: 'Shipment.Package[0].PackageWeight', source: 'weight (KGS)', sample: '1.2' },
    { api_key: 'Shipment.Package[0].Dimensions', source: 'length × width × height (CM, default 10×10×10)', sample: '10 × 10 × 10' },
    { api_key: 'PackageServiceOptions.DeclaredValue', source: 'declared_value + currency', sample: '45.00 USD' },
  ]),
  aramex: Object.freeze([
    { api_key: 'Details.ProductGroup / ProductType', source: 'DOM/ONP or EXP/PPX', sample: 'EXP / PPX' },
    { api_key: 'Shipments[0].Shipper', source: 'merchant shipper address + contact', sample: 'Dhaka, BD 1212' },
    { api_key: 'Shipments[0].Consignee', source: 'customer address + contact', sample: 'Dubai, AE 00000' },
    { api_key: 'Details.ActualWeight', source: 'weight (KG)', sample: 1.2 },
    { api_key: 'Details.Dimensions', source: 'length × width × height (CM, default 10×10×10)', sample: '10 × 10 × 10' },
    { api_key: 'Details.CustomsValueAmount', source: 'declared_value + currency', sample: '45.00 USD' },
  ]),
  custom: Object.freeze([
    { api_key: '<mapped target key>', source: 'invoice_id, customer_name, customer_phone, delivery_address, cod_due, weight_grams, etc.', sample: 'Live JSON preview below' },
  ]),
});
