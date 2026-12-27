// BRAND_KV key helpers for invoices/orders.
//
// Kept in a dependency-free module so both `invoice.js` (worker side) and
// `brand-invoice-object.js` (Durable Object alarm) can use the exact same keys
// without a circular import.

export const INVOICE_PREFIX = 'invoice:';
export const ORDER_PREFIX = 'order:';
// Global invoice -> brand lookup (no brand in the URL). Written on every new invoice so
// support-report-worker can validate a customer-typed invoice id without Neon.
export const INVOICE_LOOKUP_PREFIX = 'invoice_lookup:';

export function invoiceKey(brandCode, invoiceNo) {
  return `${INVOICE_PREFIX}${brandCode}:${invoiceNo}`;
}

export function orderKey(brandCode, orderId) {
  return `${ORDER_PREFIX}${brandCode}:${orderId}`;
}

export function invoiceLookupKey(invoiceNo) {
  return `${INVOICE_LOOKUP_PREFIX}${invoiceNo}`;
}
