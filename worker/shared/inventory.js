// Inventory automation helpers shared by the No-Code Middle Worker and its tests.
//
// A product/post record carries:
//   stock                  -1 = unlimited, 0 = out of stock, >0 = units left
//   stock_auto_decrement   true  -> an order-paid webhook decrements the stock
//   stock_block_when_zero  true  -> reaching 0 sets `stock_blocked` (buy button off)
//   low_stock_alert        true  -> a low-stock Telegram/dashboard warning is raised
//   low_stock_threshold    the unit count at (or below) which the warning fires
//
// The manual stock click in the admin panel and the automation hook write the SAME
// fields, so both paths stay in sync. Inventory is completely separate from the
// courier settings: nothing here ever books a parcel.

export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

export function normalizeStock(value) {
  if (value === null || value === undefined || value === '') return -1;
  const parsed = Math.trunc(Number(value));
  if (!Number.isFinite(parsed)) return -1;
  return Math.max(parsed, -1);
}

export function normalizeStockQuantity(value) {
  const parsed = Math.trunc(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 100000) : 1;
}

export function normalizeLowStockThreshold(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_LOW_STOCK_THRESHOLD;
  const parsed = Math.trunc(Number(value));
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LOW_STOCK_THRESHOLD;
  return Math.min(parsed, 100000);
}

// Every automation flag is ON unless it is explicitly switched OFF ("false" / 0 / false).
export function flagOn(value) {
  return !(value === false || value === 'false' || value === 0 || value === '0');
}

export function lowStockAlertEnabled(record) {
  return flagOn(record?.low_stock_alert);
}

// `stock <= 0` blocks checkout only when `stock_block_when_zero` is ON.
export function stockBlocksCheckout(record) {
  const stock = normalizeStock(record?.stock);
  if (stock < 0) return false;
  return stock === 0 && flagOn(record?.stock_block_when_zero);
}

// Low-stock state for the dashboard warning + the Telegram alert.
export function lowStockState(record) {
  const stock = normalizeStock(record?.stock);
  const threshold = normalizeLowStockThreshold(record?.low_stock_threshold);
  const enabled = lowStockAlertEnabled(record);
  const low = enabled && stock >= 0 && stock <= threshold;
  return {
    enabled,
    threshold,
    stock,
    low,
    out_of_stock: stock === 0,
  };
}

export function applyStockDecrement(record, quantity = 1, now = Date.now()) {
  const base = record && typeof record === 'object' ? record : {};
  const qty = normalizeStockQuantity(quantity);
  const stock = normalizeStock(base.stock);
  if (base.stock_auto_decrement === false) {
    return { ok: true, changed: false, reason: 'auto_decrement_off', record: base, stock, low_stock: lowStockState(base) };
  }
  if (stock < 0) {
    return { ok: true, changed: false, reason: 'unlimited', record: base, stock, low_stock: lowStockState(base) };
  }
  const next = Math.max(stock - qty, 0);
  const blocked = flagOn(base.stock_block_when_zero) && next === 0;
  const updated = {
    ...base,
    stock: next,
    stock_blocked: blocked,
    stock_updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    changed: true,
    reason: blocked ? 'blocked' : 'decremented',
    record: updated,
    stock: next,
    blocked,
    low_stock: lowStockState(updated),
  };
}

export function inventoryItems(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      slug: String(item?.slug || item?.post_slug || '').trim().toLowerCase().slice(0, 120),
      category: String(item?.category || '').trim().toLowerCase().slice(0, 40),
      qty: normalizeStockQuantity(item?.qty || item?.quantity || 1),
    }))
    .filter((item) => item.slug);
}

export function inventorySignatureText({ brand = '', orderId = '', items = [], ts = '' } = {}) {
  const canonical = inventoryItems(items)
    .slice()
    .sort((a, b) => `${a.category}:${a.slug}`.localeCompare(`${b.category}:${b.slug}`))
    .map((item) => `${item.category}:${item.slug}:${item.qty}`)
    .join(',');
  return `inventory-paid|${String(brand || '').trim()}|${String(orderId || '').trim().slice(0, 128)}|${canonical}|${String(ts || '').trim().slice(0, 20)}`;
}

export function stockView(record) {
  const stock = normalizeStock(record?.stock);
  const low = lowStockState(record);
  return {
    stock,
    unlimited: stock < 0,
    blocked: record?.stock_blocked === true || stockBlocksCheckout(record),
    auto_decrement: flagOn(record?.stock_auto_decrement),
    block_when_zero: flagOn(record?.stock_block_when_zero),
    low_stock_alert: low.enabled,
    low_stock_threshold: low.threshold,
    low_stock: low.low,
    out_of_stock: low.out_of_stock,
    updated_at: record?.stock_updated_at || '',
  };
}

// ---------- Gadget authenticity (E-commerce "gadget" products only) ----------

export const AUTHENTICITY_TYPES = Object.freeze(['original', 'master_copy', 'copy']);

export const AUTHENTICITY_LABELS = Object.freeze({
  original: 'Original',
  master_copy: 'Master Copy',
  copy: 'Copy',
});

// A gadget product MUST declare one of the three values; anything else is empty so the
// admin panel can block the publish instead of silently selling an unlabelled copy.
export function normalizeAuthenticityType(value) {
  const text = String(value === null || value === undefined ? '' : value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return AUTHENTICITY_TYPES.includes(text) ? text : '';
}

export function authenticityView(record) {
  const productType = String(record?.product_type || record?.type || '').trim().toLowerCase();
  if (productType !== 'gadget') return { required: false, type: '', label: '' };
  const type = normalizeAuthenticityType(record?.authenticity_type);
  return { required: true, type, label: AUTHENTICITY_LABELS[type] || '' };
}

