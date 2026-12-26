// Live sync bridge between the checkout flow, the sharded DO stores and every
// open screen (dashboard, TeleSales panel, customer checkout page).
//
// Every invoice / inventory change is written to the client's sharded Durable
// Object store (never Neon) and broadcast on the Hibernatable WebSocket that the
// screens hold open on `<kind>_store_1:<client_id>`.

import { broadcastLive, writeShardRecord } from './shard-registry.js';
import { normalizeKind } from './shard-store-core.js';

export function sanitizeId(value, max = 120) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

export function storeSignatureText(method, clientId, kind, ts) {
  return `store|${method}|${clientId}|${kind}|${ts}`;
}

// Compact, stable invoice summary stored inside `invoice_store_<n>`.
export function invoiceLiveRecord(invoice) {
  if (!invoice || typeof invoice !== 'object') return null;
  const invoiceNo = sanitizeId(invoice.invoice_no || invoice.invoice_number, 128);
  const id = sanitizeId(invoice.id || invoiceNo, 128);
  if (!id) return null;
  return {
    id,
    invoice_no: invoiceNo,
    brand_id: sanitizeId(invoice.brand_id || invoice.brand_unique_code, 120),
    brand_unique_code: sanitizeId(invoice.brand_unique_code, 80),
    invoice_number: invoiceNo,
    product_name: sanitizeId(invoice.product_name, 140),
    product_type: sanitizeId(invoice.product_type, 40),
    customer_name: sanitizeId(invoice.customer_name, 120),
    customer_phone: sanitizeId(invoice.customer_phone, 32),
    customer_email: sanitizeId(invoice.customer_email, 200),
    amount: Number(invoice.amount) || 0,
    total_amount: Number(invoice.total_amount ?? invoice.amount) || 0,
    payable_amount: Number(invoice.payable_amount ?? invoice.amount) || 0,
    status: sanitizeId(invoice.status, 40).toLowerCase(),
    trx_id: sanitizeId(invoice.trx_id, 80),
    is_full_cod: invoice.is_full_cod === true || invoice.product_type === 'physical_full_cod',
    tele_sales_cod_status: sanitizeId(invoice.tele_sales_cod_status, 40),
    authenticity_type: sanitizeId(invoice.authenticity_type, 40),
    created_at: sanitizeId(invoice.created_at, 40),
    updated_at: sanitizeId(invoice.updated_at || invoice.paid_at || new Date().toISOString(), 40),
  };
}

// Compact inventory summary stored inside `inventory_store_<n>`.
export function inventoryLiveRecord(item) {
  if (!item || typeof item !== 'object') return null;
  const id = sanitizeId(item.id || item.inventory_item_id || item.sku, 128);
  if (!id) return null;
  return {
    id,
    brand_id: sanitizeId(item.brand_id || item.brand_unique_code, 120),
    sku: sanitizeId(item.sku, 80),
    product_name: sanitizeId(item.product_name || item.name, 140),
    stock: Number(item.stock ?? item.quantity) || 0,
    reserved: Number(item.reserved) || 0,
    status: sanitizeId(item.status, 40).toLowerCase(),
    updated_at: sanitizeId(item.updated_at || new Date().toISOString(), 40),
  };
}

// Pushes one live event to every open screen of that client.
export async function pushLive(env, { clientId, kind = 'invoice', event }) {
  const id = sanitizeId(clientId, 120);
  if (!id || !event) return 0;
  return broadcastLive(env, { kind: normalizeKind(kind) || 'invoice', clientId: id, event });
}

// Writes a record into the sharded store and broadcasts the change.
export async function pushStoreRecord(env, kind, clientId, record, event = null) {
  const safeKind = normalizeKind(kind);
  const id = sanitizeId(clientId, 120);
  if (!safeKind || !id || !record) return { ok: false, error: 'invalid_input' };
  const result = await writeShardRecord(env, { kind: safeKind, clientId: id, record });
  if (result.ok) {
    await pushLive(env, {
      clientId: id,
      kind: safeKind,
      event: event || { type: `${safeKind}.updated`, record, shard: result.shard },
    });
  }
  return result;
}

// `type` is one of: created | updated | paid | cancelled | failed | cod_confirmed | call_log.
export async function pushInvoiceLive(env, { clientId, invoice, type = 'updated', callLog = null }) {
  const record = invoiceLiveRecord(invoice);
  if (!record) return { ok: false, error: 'invalid_invoice' };
  const event = {
    type: `invoice.${type}`,
    invoice_no: record.invoice_no,
    status: record.status,
    record,
  };
  if (callLog && typeof callLog === 'object') event.call_log = callLog;
  return pushStoreRecord(env, 'invoice', clientId, record, event);
}

export async function pushInventoryLive(env, { clientId, item, type = 'updated' }) {
  const record = inventoryLiveRecord(item);
  if (!record) return { ok: false, error: 'invalid_item' };
  return pushStoreRecord(env, 'inventory', clientId, record, {
    type: `inventory.${type}`,
    record,
  });
}

export default {
  sanitizeId,
  storeSignatureText,
  invoiceLiveRecord,
  inventoryLiveRecord,
  pushLive,
  pushStoreRecord,
  pushInvoiceLive,
  pushInventoryLive,
};
