// Product-type policy shared by paylinks, invoices and the 3-step UI.
//
// The category / delivery-zone / coupon policy lives in ../../shared/orderPricing.js
// so checkoutworker and apiworker always compute the exact same amounts.

export {
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  PRODUCT_TYPES,
  PRODUCT_TYPE_LABELS,
  ECOMMERCE_PAYMENT_MODES,
  DELIVERY_ZONES,
  DELIVERY_ZONE_LABELS,
  DEFAULT_DELIVERY_FEES,
  roundMoney,
  normalizeProductCategory,
  normalizeProductType,
  isDigitalOrCourseItem,
  normalizePaymentModes,
  legacyTypeToPaymentMode,
  paymentModeToProductType,
  resolveAdvanceAmount,
  normalizeDeliveryZone,
  normalizeDeliveryFees,
  deliveryFeeFor,
  computeOrderBreakdown,
} from '../../shared/orderPricing.js';

import {
  computeOrderBreakdown,
  normalizeProductType,
  roundMoney,
} from '../../shared/orderPricing.js';

// Physical/e-commerce orders NEVER receive digital delivery links (Telegram invite,
// Google Drive, PDF file delivery, or course unlock). Only digital / EdTech / course
// orders are eligible — and strictly once `status === 'paid'`.
export function isDigitalOrder(record) {
  if (!record || typeof record !== 'object') return false;
  const type = String(record.product_type || '').trim().toLowerCase();
  if (type.startsWith('physical_')) return false;
  const category = String(record.product_category || '').trim().toLowerCase();
  if (type === 'digital' || type.startsWith('digital_') || type === 'course' || type.startsWith('course_')) return true;
  if (category === 'edtech' || category === 'digital') return true;
  if (String(record.course_id || '').trim()) return true;
  return false;
}

// For a paylink the merchant already decided the amount the customer pays now; the
// product type only changes the explanation shown on Step 2 and what is due later.
export function describePayable({ productType, payableAmount }) {
  const amount = roundMoney(payableAmount);
  if (normalizeProductType(productType) === 'physical_cod' || amount <= 0) {
    return { payable: 0, cod_due: null, remaining_cod: null, requires_payment: false, note: 'No online payment is required for this order.' };
  }
  if (normalizeProductType(productType) === 'physical_advance') {
    return {
      payable: amount,
      cod_due: null,
      remaining_cod: null,
      requires_payment: true,
      note: 'This is the advance payment; the remaining amount is due on delivery (COD).',
    };
  }
  return { payable: amount, cod_due: 0, remaining_cod: 0, requires_payment: true, note: '' };
}

// Paylink quote: supports multi-mode E-commerce payment options (full_payment,
// advance_cod, full_cod) with fixed/% advance and strictly forces full_payment on
// digital / course items.
export function quotePaylink({ paylink, deliveryZone = '', selectedPaymentMode = '', coupon = null, brand = {} }) {
  const productType = normalizeProductType(paylink?.product_type);
  const advanceType = paylink?.advance_type === 'percent' ? 'percent' : 'fixed';
  const advanceValue = Number(paylink?.advance_value || 0);
  return computeOrderBreakdown({
    productCategory: paylink?.product_category,
    productType,
    productPrice: paylink?.payable_amount,
    directAmount: paylink?.payable_amount,
    advanceAmount: Number(paylink?.advance_amount) > 0 ? Number(paylink.advance_amount) : paylink?.payable_amount,
    advanceType,
    advanceValue,
    paymentModes: paylink?.payment_modes,
    selectedPaymentMode,
    courseId: paylink?.course_id || '',
    itemType: paylink?.item_type || '',
    deliveryZone: deliveryZone || paylink?.delivery_zone || '',
    deliveryFees: paylink?.delivery_fees || brand?.deliveryFees,
    coupon,
  });
}

