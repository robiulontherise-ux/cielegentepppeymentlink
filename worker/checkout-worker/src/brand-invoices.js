// Durable Object bridges for invoices (BrandInvoiceObject) and Personal MFS
// (ClientMfsObject). Kept separate from `invoice.js` so the Durable Objects can
// import invoice helpers without a circular import.

import { summarizeBrandInvoice } from './brand-invoice-core.js';
import { buildCustomerOrderPayload } from './customer-order.js';

export function brandInvoiceStub(env, brandCode) {
  const binding = env?.BRAND_INVOICE_OBJECT;
  const code = String(brandCode || '').trim();
  if (!binding || !code) return null;
  try {
    return binding.get(binding.idFromName(code));
  } catch {
    return null;
  }
}

export function clientMfsStub(env, clientId) {
  const binding = env?.CLIENT_MFS_OBJECT;
  const id = String(clientId || '').trim();
  if (!binding || !id) return null;
  try {
    return binding.get(binding.idFromName(id));
  } catch {
    return null;
  }
}

export async function syncBrandInvoice(env, invoice) {
  const summary = summarizeBrandInvoice(invoice);
  if (!summary) return { ok: false, error: 'invalid_invoice' };
  const stub = brandInvoiceStub(env, invoice.brand_unique_code);
  if (!stub || typeof stub.upsertInvoice !== 'function') {
    return { ok: false, error: 'brand_invoice_object_unavailable' };
  }
  try {
    return await stub.upsertInvoice(summary);
  } catch {
    return { ok: false, error: 'brand_invoice_object_failed' };
  }
}

export async function markBrandInvoicePaid(env, invoice) {
  const stub = brandInvoiceStub(env, invoice?.brand_unique_code);
  if (!stub || typeof stub.markPaid !== 'function') {
    return { ok: false, error: 'brand_invoice_object_unavailable' };
  }
  try {
    return await stub.markPaid({
      invoice_no: invoice.invoice_no,
      patch: {
        paid_amount: Number(invoice.paid_amount ?? invoice.payable_amount ?? 0),
        paid_at: invoice.paid_at || new Date().toISOString(),
        trx_id: invoice.trx_id || '',
        paid_via: invoice.paid_via || '',
        paid_via_mode: invoice.paid_via_mode || '',
      },
      order: buildCustomerOrderPayload(invoice),
      customer_token: invoice.customer_token || '',
    });
  } catch {
    return { ok: false, error: 'brand_invoice_object_failed' };
  }
}

export async function readBrandInvoices(env, brandCode, { status = '', limit = 100 } = {}) {
  const stub = brandInvoiceStub(env, brandCode);
  if (!stub || typeof stub.listInvoices !== 'function') {
    return { ok: false, error: 'brand_invoice_object_unavailable', invoices: [] };
  }
  try {
    return await stub.listInvoices({ status, limit });
  } catch {
    return { ok: false, error: 'brand_invoice_object_failed', invoices: [] };
  }
}
