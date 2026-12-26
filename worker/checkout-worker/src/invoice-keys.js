// BRAND_KV key helpers for invoices/orders.
//
// Kept in a dependency-free module so both `invoice.js` (worker side) and
// `brand-invoice-object.js` (Durable Object alarm) can use the exact same keys
// without a circular import.

export const INVOICE_PREFIX = 'invoice:';
export const ORDER_PREFIX = 'order:';

export function invoiceKey(brandCode, invoiceNo) {
  return `${INVOICE_PREFIX}${brandCode}:${invoiceNo}`;
}

export function orderKey(brandCode, orderId) {
  return `${ORDER_PREFIX}${brandCode}:${orderId}`;
}
