// Invoice status sync used by the customer DO alarm/cancel and by the section bridge.
//
// One cancel must land in every place the merchant or the customer can see it:
//   1. `InvoiceStoreObject` (the dashboard invoice list, auto-sharded)
//   2. `BrandInvoiceObject` (the per-brand summary + 15m/24h expiry alarm)
//   3. `BRAND_KV invoice:{brand}:{invoice_no}` (the checkout page record)
//
// A `paid` summary can never be downgraded (upsertBrandInvoice keeps `paid`), and the KV
// record is only rewritten while it is still unpaid.

import { invoiceKey } from './invoice-keys.js';
import { readShardRecords, writeShardRecord } from './shard-registry.js';

const DEFAULT_INVOICE_TTL_SECONDS = 30 * 24 * 60 * 60;

export async function syncInvoiceStatus(env, {
  clientId = '',
  brandId = '',
  brandCode = '',
  invoiceNo = '',
  order = {},
  status = '',
  patch = {},
} = {}) {
  const client = String(clientId || '').trim();
  const brand = String(brandId || '').trim();
  const code = String(brandCode || '').trim();
  const invoice = String(invoiceNo || order?.invoice_no || order?.order_id || '').trim();
  const nextStatus = String(status || '').trim().toLowerCase();
  if (!invoice || !nextStatus) return { ok: false, error: 'missing_params', results: {} };

  const stamp = new Date().toISOString();
  const applied = {
    status: nextStatus,
    cancel_reason: nextStatus === 'cancelled' ? String(patch.cancel_reason || order?.cancel_reason || '') : '',
    updated_at: stamp,
    paid_at: nextStatus === 'paid' ? String(patch.paid_at || order?.paid_at || stamp) : String(order?.paid_at || ''),
    ...(patch && typeof patch === 'object' ? patch : {}),
  };

  const results = { shard: false, brand_invoice: false, kv: false };

  if (client) {
    try {
      const existing = await readShardRecords(env, { kind: 'invoice', clientId: client, brandId: brand, limit: 200 });
      const record = (existing.rows || []).find((row) => (
        String(row.invoice_no || '') === invoice
        || String(row.order_id || '') === invoice
        || String(row.id || '') === invoice
      ));
      const base = record || { id: invoice, invoice_no: invoice, brand_id: brand, client_id: client };
      const write = await writeShardRecord(env, {
        kind: 'invoice',
        clientId: client,
        record: { ...base, ...applied },
      });
      results.shard = write.ok === true;
    } catch {
      results.shard = false;
    }
  }

  if (code) {
    try {
      const namespace = env?.BRAND_INVOICE_OBJECT;
      if (namespace && typeof namespace.idFromName === 'function') {
        const stub = namespace.get(namespace.idFromName(code));
        const response = await stub.upsertInvoice({
          invoice_no: invoice,
          order_id: order?.order_id || invoice,
          brand_unique_code: code,
          status: nextStatus,
          cancel_reason: applied.cancel_reason,
          product_name: order?.product_name || '',
          product_type: order?.product_type || '',
          currency: order?.currency || 'BDT',
          payable_amount: Number(order?.amount) || 0,
          paid_amount: nextStatus === 'paid' ? Number(order?.amount) || 0 : 0,
          created_at: order?.created_at || stamp,
          paid_at: applied.paid_at,
        });
        results.brand_invoice = response?.ok === true;
      }
    } catch {
      results.brand_invoice = false;
    }
  }

  const kv = env?.BRAND_KV;
  if (kv && code) {
    try {
      const key = invoiceKey(code, invoice);
      const raw = await kv.get(key);
      if (raw) {
        const stored = JSON.parse(raw);
        if (stored && typeof stored === 'object' && stored.status !== 'paid') {
          stored.status = nextStatus;
          stored.updated_at = stamp;
          if (applied.cancel_reason) stored.cancel_reason = applied.cancel_reason;
          await kv.put(key, JSON.stringify(stored), { expirationTtl: DEFAULT_INVOICE_TTL_SECONDS });
          results.kv = true;
        }
      }
    } catch {
      results.kv = false;
    }
  }

  return { ok: results.shard || results.brand_invoice || results.kv, results };
}

export default { syncInvoiceStatus };
