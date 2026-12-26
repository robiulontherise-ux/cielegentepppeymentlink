// Stock release for a cancelled customer order.
//
// A cancelled order must give back the units it reserved. The movement is the exact
// inverse of `applyStockDecrement` (shared/inventory.js): the stock goes back up, the
// zero-block flag is re-evaluated and the movement is recorded on the inventory shard.
//
// Pure core (`planStockRelease`) is unit-testable; `releaseInvoiceStock` writes through
// `InventoryStoreObject` only when the invoice actually reserved units.

import { flagOn, lowStockState, normalizeStock, normalizeStockQuantity } from '../../shared/inventory.js';
import { readShardRecords, writeShardRecord } from './shard-registry.js';

// Accepts the order/invoice shape written by the customer portal and by checkoutworker.
export function planStockRelease(invoice = {}) {
  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const items = rawItems
    .map((item) => ({
      inventory_id: String(item?.inventory_id || item?.id || item?.product_id || '').trim().slice(0, 128),
      slug: String(item?.slug || item?.post_slug || '').trim().toLowerCase().slice(0, 120),
      qty: normalizeStockQuantity(item?.qty || item?.quantity || 1),
    }))
    .filter((item) => item.inventory_id || item.slug);
  const reserved = invoice.stock_reserved === true || invoice.stock_deducted === true;
  return { reserved, items };
}

// Inverse of applyStockDecrement. Unlimited stock (-1) and auto-decrement-off records
// are left untouched, so a release can never invent stock.
export function applyStockRelease(record, quantity = 1, now = Date.now()) {
  const base = record && typeof record === 'object' ? record : {};
  const qty = normalizeStockQuantity(quantity);
  const stock = normalizeStock(base.stock);
  if (base.stock_auto_decrement === false) {
    return { ok: true, changed: false, reason: 'auto_decrement_off', record: base, stock };
  }
  if (stock < 0) {
    return { ok: true, changed: false, reason: 'unlimited', record: base, stock };
  }
  const next = Math.min(stock + qty, 1000000);
  const blocked = flagOn(base.stock_block_when_zero) && next === 0;
  const updated = {
    ...base,
    stock: next,
    stock_blocked: blocked,
    stock_updated_at: new Date(now).toISOString(),
  };
  return { ok: true, changed: true, reason: 'released', record: updated, stock: next, low_stock: lowStockState(updated) };
}

// Writes the release to the client's inventory shard. Returns `{ released: false }`
// when the invoice never reserved stock — the cancel still succeeds.
export async function releaseInvoiceStock(env, { clientId = '', brandId = '', invoice = {} } = {}) {
  const plan = planStockRelease(invoice);
  const client = String(clientId || '').trim();
  if (!plan.reserved || !plan.items.length || !client) {
    return { released: false, reason: plan.reserved ? 'no_items' : 'not_reserved', items: 0 };
  }
  let released = 0;
  for (const item of plan.items) {
    try {
      const existing = await readShardRecords(env, { kind: 'inventory', clientId: client, brandId, limit: 500 });
      const record = (existing.rows || []).find((row) => (
        String(row.id || '') === item.inventory_id
        || String(row.slug || row.post_slug || '') === item.slug
      ));
      if (!record) continue;
      const applied = applyStockRelease(record, item.qty);
      if (!applied.changed) continue;
      const write = await writeShardRecord(env, {
        kind: 'inventory',
        clientId: client,
        record: { ...applied.record, id: String(record.id || item.inventory_id || item.slug), brand_id: brandId },
      });
      if (write.ok) released += 1;
    } catch {
      // one broken inventory row must never block the cancel
    }
  }
  return { released: released > 0, items: released };
}

export default { planStockRelease, applyStockRelease, releaseInvoiceStock };
