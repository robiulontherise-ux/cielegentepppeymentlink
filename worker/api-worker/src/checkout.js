// Checkout payload validation, cart policy and multi-currency normalisation for
// apiworker. Pure functions only (no KV / no crypto) so they are easy to unit test.

import { sanitizeText, safeUrl } from './http.js';
import {
  PRODUCT_TYPES as SHARED_PRODUCT_TYPES,
  computeOrderBreakdown,
  normalizeDeliveryFees,
  normalizeDeliveryZone,
  normalizeProductCategory,
} from '../../shared/orderPricing.js';
import {
  extractCanonicalOrderFields,
  isNonShippableOrder,
} from '../../shared/canonicalSchema.js';

export const PRODUCT_TYPES = SHARED_PRODUCT_TYPES;

const ORDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3,5}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+]?[0-9][0-9\s-]{4,19}$/;
const MAX_CART_ITEMS = 50;

export function normalizeCurrency(value, fallback = '') {
  const code = sanitizeText(value, 8).toUpperCase();
  if (CURRENCY_RE.test(code)) return code;
  const fb = sanitizeText(fallback, 8).toUpperCase();
  return CURRENCY_RE.test(fb) ? fb : 'BDT';
}

export function toMoney(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.round(numeric * 100) / 100;
}

export function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function fail(status, error, message) {
  return { ok: false, error: { status, code: error, message } };
}

// Cart policy: `cart: [{ name, price, qty, type }]` is aggregated into product_price
// only when the merchant did not send an explicit product_price. Items are stored in
// display form (name/qty/price) — never trusted for money after this point.
export function normalizeCart(rawCart) {
  if (!Array.isArray(rawCart)) return { items: [], total: 0 };
  const items = [];
  let total = 0;
  for (const entry of rawCart.slice(0, MAX_CART_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const name = sanitizeText(entry.name ?? entry.title ?? entry.product_name, 120);
    const price = toMoney(entry.price ?? entry.amount);
    const qty = Math.min(Math.max(Math.trunc(Number(entry.qty ?? entry.quantity ?? 1)) || 1, 1), 999);
    if (!name || price === null) continue;
    items.push({ name, qty, price, type: sanitizeText(entry.type ?? entry.product_type, 32) });
    total += price * qty;
  }
  return { items, total: roundMoney(total) };
}

// Product-type policy:
//   digital                -> full price payable now, nothing due on delivery
//   physical_advance       -> advance_amount payable now, rest due as COD
//   physical_full_payment  -> product + courier payable now, nothing due as COD
//   physical_cod           -> 0 payable now, everything due on delivery
// Delegates to the shared breakdown so checkoutworker shows identical numbers.
export function computePricing({ productType, productPrice, courierCharge, advanceAmount, directAmount }) {
  const breakdown = computeOrderBreakdown({
    productType,
    productPrice,
    courierCharge,
    advanceAmount,
    directAmount,
  });
  return {
    total_amount: breakdown.total_amount,
    payable_amount: breakdown.payable_amount,
    cod_due: breakdown.cod_due,
    requires_payment: breakdown.requires_payment,
  };
}

export function validateCheckoutPayload(body, brand = {}, env = {}) {
  const orderId = sanitizeText(body.order_id ?? body.orderId ?? body.record_id, 128);
  if (!orderId) return fail(400, 'missing_order_id', 'order_id is required.');
  if (!ORDER_ID_RE.test(orderId)) {
    return fail(400, 'invalid_order_id', 'order_id may only contain letters, numbers, _ . : -');
  }

  const productType = sanitizeText(body.product_type ?? body.productType, 32).toLowerCase() || 'digital';
  if (!PRODUCT_TYPES.includes(productType)) {
    return fail(400, 'invalid_product_type', `product_type must be one of ${PRODUCT_TYPES.join(', ')}.`);
  }

  const currency = normalizeCurrency(body.currency, brand.currency || env.DEFAULT_CURRENCY || 'BDT');
  const cart = normalizeCart(body.cart);

  const productPriceInput = toMoney(
    body.product_price ?? body.productPrice ?? (productType === 'digital' ? body.amount : null),
  );
  const productPrice = productPriceInput === null ? cart.total : productPriceInput;
  const courierCharge = toMoney(body.courier_charge ?? body.courierCharge ?? body.shipping_charge) ?? 0;
  const advanceAmount = toMoney(body.advance_amount ?? body.advanceAmount) ?? 0;
  const directAmount = toMoney(body.amount ?? body.payable_amount);

  if (productType === 'digital' && (directAmount ?? productPrice) <= 0) {
    return fail(400, 'invalid_amount', 'amount (or product_price) must be greater than zero for digital products.');
  }
  if (productType !== 'digital' && productPrice <= 0 && cart.total <= 0) {
    return fail(400, 'invalid_amount', 'product_price must be greater than zero.');
  }

  const brandSiteType = String(brand?.raw?.site_type || brand?.siteType || '').trim().toLowerCase();
  const productCategory = normalizeProductCategory(
    body.product_category ?? body.productCategory ?? body.category,
    brandSiteType === 'edtech' ? 'edtech' : 'ecommerce',
  );
  const deliveryZone = normalizeDeliveryZone(body.delivery_zone ?? body.deliveryZone);
  const deliveryFees = normalizeDeliveryFees(body.delivery_fees ?? body.deliveryFees ?? brand?.raw?.delivery_fees);
  const couponCode = sanitizeText(body.coupon_code ?? body.couponCode, 32).toUpperCase();
  const couponEnabled = body.coupon_enabled === false ? false : true;
  const breakdown = computeOrderBreakdown({
    productCategory,
    productType,
    productPrice,
    courierCharge,
    deliveryZone,
    deliveryFees,
    advanceAmount,
    directAmount,
  });

  const productName = sanitizeText(body.product_name ?? body.productName ?? cart.items[0]?.name ?? 'Order', 120);
  const description = sanitizeText(body.description, 1000);
  const isDigital = isNonShippableOrder({
    product_type: productType,
    product_category: productCategory,
    course_id: body.course_id,
  });
  const extracted = extractCanonicalOrderFields({
    ...body,
    currency,
    product_type: productType,
    product_category: productCategory,
  }, { isDigital });
  const c = extracted.canonical;

  const customerEmail = sanitizeText(body.customer_email ?? body.customerEmail, 160);
  if (customerEmail && !EMAIL_RE.test(customerEmail)) {
    return fail(400, 'invalid_customer_email', 'customer_email is not a valid email address.');
  }
  const customerPhone = sanitizeText(c.recipient_phone ?? body.customer_phone ?? body.customerPhone, 32);
  if (customerPhone && !PHONE_RE.test(customerPhone)) {
    return fail(400, 'invalid_customer_phone', 'customer_phone is not a valid phone number.');
  }

  return {
    ok: true,
    invoice: {
      order_id: orderId,
      product_category: productCategory,
      product_type: productType,
      product_name: productName,
      description,
      currency,
      product_price: roundMoney(productPrice),
      courier_charge: breakdown.delivery_fee,
      delivery_zone: deliveryZone,
      delivery_zone_label: breakdown.delivery_zone_label,
      delivery_hidden: breakdown.delivery_hidden,
      delivery_fee: breakdown.delivery_fee,
      delivery_fees: deliveryFees,
      coupon_enabled: couponEnabled,
      coupon_code: couponCode,
      coupon_discount: 0,
      advance_amount: roundMoney(advanceAmount),
      direct_amount: directAmount === null ? null : roundMoney(directAmount),
      total_amount: breakdown.total_amount,
      payable_amount: breakdown.payable_amount,
      cod_due: breakdown.cod_due,
      requires_payment: breakdown.requires_payment,
      breakdown_lines: breakdown.lines,
      cart_items: cart.items,
      customer_name: sanitizeText(c.recipient_name ?? body.customer_name ?? body.customerName, 120),
      customer_email: customerEmail,
      customer_phone: customerPhone,
      // Digital / Course orders NEVER store courier shipping fields.
      customer_address: isDigital ? '' : sanitizeText(c.recipient_address, 500),
      ...(isDigital ? {} : {
        recipient_name: sanitizeText(c.recipient_name, 120),
        recipient_phone: customerPhone,
        recipient_address: sanitizeText(c.recipient_address, 500),
        ...(c.city ? { city: c.city } : {}),
        ...(c.postal_code ? { postal_code: c.postal_code } : {}),
        ...(c.country ? { country: c.country } : {}),
        ...(c.weight_grams ? { weight_grams: c.weight_grams } : {}),
        ...(c.length_cm ? { length_cm: c.length_cm } : {}),
        ...(c.width_cm ? { width_cm: c.width_cm } : {}),
        ...(c.height_cm ? { height_cm: c.height_cm } : {}),
        ...(c.declared_value ? { declared_value: c.declared_value } : {}),
        ...(c.note ? { note: c.note } : {}),
        ...(c.pickup_store_id ? { pickup_store_id: c.pickup_store_id } : {}),
        ...(c.delivery_area ? { delivery_area: c.delivery_area } : {}),
        ...(c.delivery_area_id ? { delivery_area_id: c.delivery_area_id } : {}),
      }),
      ...(Object.keys(extracted.extra_fields).length > 0 ? { extra_fields: extracted.extra_fields } : {}),
      success_url: safeUrl(body.success_url ?? body.successUrl),
      cancel_url: safeUrl(body.cancel_url ?? body.cancelUrl),
      webhook_url: safeUrl(body.webhook_url ?? body.webhookUrl),
      ref: sanitizeText(body.ref ?? body.reference, 200),
      links: {
        telegram_link: safeUrl(body.telegram_link ?? body.telegramLink),
        facebook_group_link: safeUrl(body.facebook_group_link ?? body.facebookGroupLink),
        google_drive_link: safeUrl(body.google_drive_link ?? body.drive_url ?? body.googleDriveLink),
      },
      require_login: body.require_login === true || body.require_login === 'true',
      // Personal MFS verification modes (brand defaults are applied in the handler).
      verify_phone: body.verify_phone === true || body.verify_phone === 'true',
      verify_trx_id: body.verify_trx_id === true || body.verify_trx_id === 'true',
      provider: sanitizeText(body.provider ?? body.mfs_provider, 32).toLowerCase(),
      sender_phone: sanitizeText(body.sender_phone ?? body.senderPhone, 20).replace(/\D/g, ''),
      // EdTech fulfilment metadata (course access + Telegram group delivery).
      item_type: sanitizeText(body.item_type, 16).toLowerCase(),
      item_id: sanitizeText(body.item_id, 128),
      course_id: sanitizeText(body.course_id, 60).toLowerCase(),
      source: 'apiworker',
    },
  };
}

