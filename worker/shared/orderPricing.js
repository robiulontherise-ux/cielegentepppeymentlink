// Shared product-category / delivery-zone / coupon aware pricing policy.
//
// Used by BOTH checkoutworker (paylinks + invoice pages) and apiworker
// (/v1/create-checkout) so a server-side quote is always identical, and the
// front-end price is never trusted:
//
//   product_category : "ecommerce" | "edtech"   (an EdTech site may still sell
//                       ecommerce products such as books or merchandise)
//   product_type     : "digital" | "physical_advance" |
//                      "physical_full_payment" | "physical_cod"
//   delivery_zone    : "inside_dhaka" | "sub_dhaka" | "outside_dhaka" | "free"
//                      (hidden for digital products)
//   coupon           : a validated coupon record (see coupons.js)
//
// The output is a complete, display-ready breakdown:
//   product price, delivery fee, coupon discount, Payable Now, Due on Delivery.

export const PRODUCT_CATEGORIES = Object.freeze(['ecommerce', 'edtech']);

export const PRODUCT_TYPES = Object.freeze([
  'digital',
  'physical_advance',
  'physical_full_payment',
  'physical_cod',
]);

export const PRODUCT_TYPE_LABELS = Object.freeze({
  digital: 'Digital product',
  physical_advance: 'Physical · advance + COD',
  physical_full_payment: 'Physical · full payment',
  physical_cod: 'Physical · 100% COD',
});

export const PRODUCT_CATEGORY_LABELS = Object.freeze({
  ecommerce: 'E-commerce',
  edtech: 'EdTech',
});

export const DELIVERY_ZONES = Object.freeze(['inside_dhaka', 'sub_dhaka', 'outside_dhaka', 'free']);

export const DELIVERY_ZONE_LABELS = Object.freeze({
  inside_dhaka: 'Inside Dhaka',
  sub_dhaka: 'Sub-Dhaka',
  outside_dhaka: 'Outside Dhaka',
  free: 'Free delivery',
});

export const DEFAULT_DELIVERY_FEES = Object.freeze({
  inside_dhaka: 60,
  sub_dhaka: 100,
  outside_dhaka: 150,
  free: 0,
});

export function roundMoney(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 0;
}

export function normalizeProductCategory(value, fallback = 'ecommerce') {
  const category = String(value ?? '').trim().toLowerCase();
  if (PRODUCT_CATEGORIES.includes(category)) return category;
  const fb = String(fallback ?? '').trim().toLowerCase();
  return PRODUCT_CATEGORIES.includes(fb) ? fb : 'ecommerce';
}

export function normalizeProductType(value, fallback = 'digital') {
  const type = String(value ?? '').trim().toLowerCase();
  if (PRODUCT_TYPES.includes(type)) return type;
  return PRODUCT_TYPES.includes(fallback) ? fallback : 'digital';
}

// Validates optional merchant-defined delivery zones (e.g. international/region).
// Client-submitted fees are never trusted — fees always come from the stored zone list.
export function normalizeCustomZones(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of input.slice(0, 20)) {
    if (!entry || typeof entry !== 'object') continue;
    const label = String(entry.label ?? entry.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!label) continue;
    const key = String(entry.key ?? label)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    if (!key || DELIVERY_ZONES.includes(key) || seen.has(key)) continue;
    seen.add(key);
    const feeRaw = Number(entry.fee ?? entry.charge ?? entry.amount ?? 0);
    out.push({
      key,
      label,
      fee: Number.isFinite(feeRaw) && feeRaw >= 0 ? roundMoney(feeRaw) : 0,
    });
  }
  return out;
}

// An empty value is allowed (the customer has not picked a zone yet) so the
// checkout can render the selector before a fee is applied.
export function normalizeDeliveryZone(value, customZones = []) {
  const zone = String(value ?? '').trim().toLowerCase();
  if (DELIVERY_ZONES.includes(zone)) return zone;
  const list = Array.isArray(customZones) ? customZones : [];
  if (zone && list.some((z) => String(z?.key || '').trim().toLowerCase() === zone)) {
    return zone;
  }
  return '';
}

export function resolveDeliveryZoneLabel(zone, customZones = []) {
  if (!zone) return '';
  if (DELIVERY_ZONE_LABELS[zone]) return DELIVERY_ZONE_LABELS[zone];
  const matched = (Array.isArray(customZones) ? customZones : []).find(
    (z) => String(z?.key || '').trim().toLowerCase() === zone,
  );
  return matched ? String(matched.label || zone) : zone;
}

export function normalizeDeliveryFees(input) {
  const source = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const zone of DELIVERY_ZONES) {
    const raw = source[zone];
    const numeric = Number(raw);
    out[zone] = Number.isFinite(numeric) && numeric >= 0
      ? roundMoney(numeric)
      : DEFAULT_DELIVERY_FEES[zone];
  }
  const customZones = normalizeCustomZones(source.custom_zones);
  if (customZones.length > 0) out.custom_zones = customZones;
  return out;
}

// Delivery is only ever charged for a physical product with a chosen zone.
export function deliveryFeeFor({ productType, deliveryZone, deliveryFees, customZones = null, courierCharge = 0 }) {
  if (normalizeProductType(productType) === 'digital') return 0;
  const zones = normalizeCustomZones(customZones !== null ? customZones : deliveryFees?.custom_zones);
  const zone = normalizeDeliveryZone(deliveryZone, zones);
  if (zone) {
    if (DELIVERY_ZONES.includes(zone)) return normalizeDeliveryFees(deliveryFees)[zone];
    const matched = zones.find((z) => z.key === zone);
    if (matched) return matched.fee;
  }
  return roundMoney(courierCharge || 0);
}

// A validated coupon record -> discount for this subtotal.
// Returns { ok, discount, reason } and never throws.
export function couponDiscountFor(coupon, subtotal) {
  const base = roundMoney(subtotal);
  if (!coupon || typeof coupon !== 'object' || coupon.ok === false) {
    return { ok: false, discount: 0, reason: 'invalid_coupon' };
  }
  if (base <= 0) return { ok: false, discount: 0, reason: 'empty_subtotal' };
  const minTotal = roundMoney(coupon.min_total || 0);
  if (minTotal > 0 && base < minTotal) return { ok: false, discount: 0, reason: 'min_total_not_met' };
  const type = String(coupon.type || '').toLowerCase();
  let discount = 0;
  if (type === 'percent') {
    const percent = Math.min(Math.max(Number(coupon.value) || 0, 0), 100);
    discount = (base * percent) / 100;
    const cap = roundMoney(coupon.max_discount || 0);
    if (cap > 0 && discount > cap) discount = cap;
  } else if (type === 'fixed') {
    discount = Math.max(Number(coupon.value) || 0, 0);
  } else {
    return { ok: false, discount: 0, reason: 'invalid_coupon_type' };
  }
  discount = roundMoney(Math.min(discount, base));
  if (discount <= 0) return { ok: false, discount: 0, reason: 'zero_discount' };
  return { ok: true, discount, reason: '' };
}


export const ECOMMERCE_PAYMENT_MODES = Object.freeze([
  'full_payment',
  'advance_cod',
  'full_cod',
]);

export function isDigitalOrCourseItem({ productType = '', productCategory = '', courseId = '', itemType = '' } = {}) {
  const type = String(productType || '').trim().toLowerCase();
  const cat = String(productCategory || '').trim().toLowerCase();
  const item = String(itemType || '').trim().toLowerCase();
  if (type === 'digital' || type.startsWith('digital_') || type === 'course' || type.startsWith('course_')) return true;
  if (item === 'course' || item === 'digital') return true;
  if (String(courseId || '').trim()) return true;
  if (cat === 'edtech' && !type.startsWith('physical_')) return true;
  return false;
}

export function legacyTypeToPaymentMode(productType = '') {
  const type = String(productType || '').trim().toLowerCase();
  if (type === 'physical_cod') return 'full_cod';
  if (type === 'physical_advance') return 'advance_cod';
  return 'full_payment';
}

export function paymentModeToProductType(mode = '', isDigital = false) {
  if (isDigital) return 'digital';
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'full_cod') return 'physical_cod';
  if (m === 'advance_cod') return 'physical_advance';
  return 'physical_full_payment';
}

export function normalizePaymentModes(rawModes, { productType = 'digital', productCategory = 'ecommerce', courseId = '', itemType = '' } = {}) {
  if (isDigitalOrCourseItem({ productType, productCategory, courseId, itemType })) {
    return ['full_payment'];
  }
  if (Array.isArray(rawModes) && rawModes.length > 0) {
    const out = [];
    for (const entry of rawModes) {
      const m = String(entry || '').trim().toLowerCase();
      const mapped = m === 'full_advance' ? 'full_payment'
        : m === 'partial_advance' ? 'advance_cod'
          : m;
      if (ECOMMERCE_PAYMENT_MODES.includes(mapped) && !out.includes(mapped)) out.push(mapped);
    }
    if (out.length > 0) return out;
  }
  return [legacyTypeToPaymentMode(productType)];
}

export function resolveAdvanceAmount({ total = 0, advanceType = 'fixed', advanceValue = 0, advanceAmount = 0 } = {}) {
  const net = roundMoney(total);
  const mode = String(advanceType || 'fixed').trim().toLowerCase() === 'percent' ? 'percent' : 'fixed';
  const rawVal = Number(advanceValue) > 0 ? Number(advanceValue) : Number(advanceAmount || 0);
  if (!Number.isFinite(rawVal) || rawVal <= 0) {
    return { ok: false, amount: 0, error: 'advance_must_be_positive', advance_type: mode };
  }
  if (mode === 'percent') {
    if (rawVal >= 100) {
      return { ok: false, amount: 0, error: 'advance_percent_must_be_less_than_100', advance_type: mode };
    }
    const calc = roundMoney((net * rawVal) / 100);
    if (net > 0 && (calc <= 0 || calc >= net)) {
      return { ok: false, amount: calc, error: 'advance_must_be_between_0_and_total', advance_type: mode };
    }
    return { ok: true, amount: calc, error: '', advance_type: mode };
  }
  const fixed = roundMoney(rawVal);
  if (net > 0 && fixed >= net) {
    return { ok: false, amount: fixed, error: 'advance_must_be_less_than_total', advance_type: mode };
  }
  return { ok: true, amount: fixed, error: '', advance_type: mode };
}

// The single source of truth for every amount shown to a customer or signed
// into a checkout URL. `directAmount` keeps the paylink behaviour (the merchant
// already chose the amount the customer pays now).
export function computeOrderBreakdown({
  productCategory = 'ecommerce',
  productType = 'digital',
  productPrice = 0,
  courierCharge = 0,
  deliveryZone = '',
  deliveryFees = DEFAULT_DELIVERY_FEES,
  customZones = null,
  advanceAmount = 0,
  advanceType = 'fixed',
  advanceValue = 0,
  paymentModes = null,
  selectedPaymentMode = '',
  courseId = '',
  itemType = '',
  directAmount = null,
  coupon = null,
} = {}) {
  const category = normalizeProductCategory(productCategory);
  const rawType = normalizeProductType(productType);
  const isDigital = isDigitalOrCourseItem({ productType: rawType, productCategory: category, courseId, itemType });
  const allowedModes = normalizePaymentModes(paymentModes, {
    productType: rawType,
    productCategory: category,
    courseId,
    itemType,
  });
  const requestedModeRaw = String(selectedPaymentMode || '').trim().toLowerCase();
  const normalizedRequested = requestedModeRaw === 'full_advance' ? 'full_payment'
    : requestedModeRaw === 'partial_advance' ? 'advance_cod'
      : requestedModeRaw;
  const activeMode = isDigital
    ? 'full_payment'
    : (normalizedRequested && allowedModes.includes(normalizedRequested)
        ? normalizedRequested
        : (allowedModes.length > 0 ? allowedModes[0] : legacyTypeToPaymentMode(rawType)));
  const type = isDigital
    ? 'digital'
    : (normalizedRequested && allowedModes.includes(normalizedRequested)
        ? paymentModeToProductType(activeMode, false)
        : rawType);
  const price = roundMoney(productPrice || 0);
  const resolvedCustomZones = normalizeCustomZones(customZones !== null ? customZones : deliveryFees?.custom_zones);
  const zone = isDigital ? '' : normalizeDeliveryZone(deliveryZone, resolvedCustomZones);
  const fee = deliveryFeeFor({ productType: type, deliveryZone: zone, deliveryFees, customZones: resolvedCustomZones, courierCharge });
  const subtotal = roundMoney(price + fee);
  const couponResult = couponDiscountFor(coupon, subtotal);
  const discount = couponResult.ok ? couponResult.discount : 0;
  const net = roundMoney(Math.max(subtotal - discount, 0));

  let payable = 0;
  let codDue = 0;
  let total = net;
  if (isDigital) {
    const base = directAmount === null || directAmount === undefined
      ? price
      : roundMoney(directAmount);
    payable = roundMoney(Math.max(base - discount, 0));
    total = payable;
    codDue = 0;
  } else if (type === 'physical_advance') {
    const hasTypedAdv = Number(advanceValue) > 0;
    const advResolved = hasTypedAdv
      ? resolveAdvanceAmount({ total: net, advanceType, advanceValue, advanceAmount })
      : null;
    const advance = advResolved && advResolved.ok
      ? advResolved.amount
      : roundMoney(advanceAmount ?? directAmount ?? 0);
    payable = roundMoney(Math.min(Math.max(advance, 0), net));
    codDue = roundMoney(net - payable);
  } else if (type === 'physical_full_payment') {
    payable = net;
    codDue = 0;
  } else {
    // physical_cod — nothing is paid online, everything is due on delivery.
    payable = 0;
    codDue = net;
  }

  const zoneLabel = zone ? resolveDeliveryZoneLabel(zone, resolvedCustomZones) : '';
  const couponCode = couponResult.ok ? String(coupon.code || '').trim().toUpperCase() : '';
  const lines = [{ key: 'product_price', label: 'Product price', amount: price }];
  if (!isDigital) {
    lines.push({
      key: 'delivery_fee',
      label: zoneLabel ? `Delivery fee (${zoneLabel})` : 'Delivery fee',
      amount: fee,
    });
  }
  if (discount > 0) {
    lines.push({ key: 'coupon_discount', label: `Coupon ${couponCode}`, amount: -discount });
  }
  lines.push({ key: 'payable_now', label: 'Payable now', amount: payable });
  if (codDue > 0) {
    lines.push({ key: 'due_on_delivery', label: 'Due on delivery (COD)', amount: codDue });
  }

  return {
    product_category: category,
    product_type: type,
    payment_mode: activeMode,
    payment_modes: allowedModes,
    product_price: price,
    delivery_zone: zone,
    delivery_zone_label: zoneLabel,
    delivery_hidden: isDigital,
    delivery_fee: fee,
    coupon_code: couponCode,
    coupon_discount: discount,
    coupon_applied: couponResult.ok,
    coupon_error: couponResult.reason,
    total_amount: total,
    payable_amount: payable,
    cod_due: codDue,
    remaining_cod: codDue,
    requires_payment: payable > 0,
    lines,
  };
}
