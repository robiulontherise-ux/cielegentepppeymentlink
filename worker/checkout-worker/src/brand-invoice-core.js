// Pure BrandInvoiceObject state machine (no `cloudflare:workers` import, so it is
// unit testable with plain `node --test`).
//
// One BrandInvoiceObject per `brand_unique_code`. It keeps a secret-free summary of
// every invoice created by /pay, /web, /social or apiworker so the merchant
// dashboard can list them together, and it expires unpaid pending invoices:
//   verify_trx_id === true -> 24 hours
//   otherwise              -> 15 minutes

export const BRAND_INVOICE_PENDING_TTL_MS = 15 * 60 * 1000;
export const BRAND_INVOICE_TRX_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_BRAND_INVOICES = 500;
export const MAX_BRAND_INVOICE_LIST = 200;

const STATUSES = new Set(['pending', 'paid', 'confirmed', 'expired', 'cancelled', 'refunded']);

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function money(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

function stamp(value, fallback = '') {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

export function invoiceExpiryMs(invoice) {
  return invoice?.verify_trx_id === true ? BRAND_INVOICE_TRX_TTL_MS : BRAND_INVOICE_PENDING_TTL_MS;
}

// Secret-free projection stored in the Durable Object (never a customer JWT,
// webhook URL or forwarder token).
export function summarizeBrandInvoice(invoice, now = Date.now()) {
  const invoiceNo = text(invoice?.invoice_no, 128);
  if (!invoiceNo) return null;
  const status = STATUSES.has(String(invoice?.status || '').toLowerCase())
    ? String(invoice.status).toLowerCase()
    : 'pending';
  const createdAt = stamp(invoice?.created_at, new Date(now).toISOString());
  const verifyTrxId = invoice?.verify_trx_id === true;
  const expiresAt = status === 'pending'
    ? new Date(Date.parse(createdAt) + invoiceExpiryMs({ verify_trx_id: verifyTrxId })).toISOString()
    : '';
  return {
    invoice_no: invoiceNo,
    order_id: text(invoice?.order_id, 128) || invoiceNo,
    brand_unique_code: text(invoice?.brand_unique_code, 80),
    status,
    channel: text(invoice?.channel, 16),
    link_id: text(invoice?.link_id, 64),
    product_type: text(invoice?.product_type, 32),
    product_name: text(invoice?.product_name, 160),
    currency: text(invoice?.currency, 8).toUpperCase(),
    payable_amount: money(invoice?.payable_amount),
    paid_amount: money(invoice?.paid_amount ?? invoice?.payable_amount),
    total_amount: money(invoice?.total_amount ?? invoice?.payable_amount),
    advance_amount: money(invoice?.advance_amount ?? 0),
    cod_due: invoice?.cod_due !== undefined && invoice?.cod_due !== null && invoice?.cod_due !== ''
      ? money(invoice.cod_due)
      : 0,
    delivery_zone: text(invoice?.delivery_zone, 32),
    delivery_charge: money(invoice?.delivery_charge ?? invoice?.delivery_fee ?? invoice?.courier_charge ?? 0),
    ...(Array.isArray(invoice?.order_items) && invoice.order_items.length > 0 ? {
      order_items: invoice.order_items.slice(0, 30).map((item) => ({
        variant_id: text(item?.variant_id || item?.id, 48),
        variant_label: text(item?.variant_label || item?.label, 80),
        image_url: /^https:\/\//i.test(String(item?.image_url || '')) ? String(item.image_url).trim().slice(0, 500) : '',
        size: text(item?.size, 24),
        qty: Math.max(1, Math.min(99, Math.trunc(Number(item?.qty ?? 1) || 1))),
        unit_price: money(item?.unit_price),
      })),
    } : {}),
    customer_name: text(invoice?.customer_name, 120),
    customer_email: text(invoice?.customer_email, 160),
    customer_phone: text(invoice?.customer_phone, 32),
    require_login: invoice?.require_login === true,
    verify_phone: invoice?.verify_phone === true,
    verify_trx_id: verifyTrxId,
    provider: text(invoice?.provider, 32).toLowerCase(),
    sender_phone: text(invoice?.sender_phone, 32),
    course_id: text(invoice?.course_id, 60).toLowerCase(),
    created_at: createdAt,
    updated_at: stamp(invoice?.updated_at, new Date(now).toISOString()),
    paid_at: stamp(invoice?.paid_at, ''),
    expires_at: expiresAt,
  };
}

export function createBrandInvoiceState() {
  return { invoices: {} };
}

export function sanitizeBrandInvoiceState(raw) {
  const base = createBrandInvoiceState();
  if (!raw || typeof raw !== 'object' || !raw.invoices || typeof raw.invoices !== 'object') return base;
  const invoices = {};
  for (const [invoiceNo, summary] of Object.entries(raw.invoices)) {
    if (typeof invoiceNo !== 'string' || !invoiceNo) continue;
    if (!summary || typeof summary !== 'object') continue;
    invoices[invoiceNo] = {
      ...summary,
      invoice_no: invoiceNo,
      status: STATUSES.has(String(summary.status || '').toLowerCase()) ? String(summary.status).toLowerCase() : 'pending',
      payable_amount: money(summary.payable_amount),
      paid_amount: money(summary.paid_amount),
    };
  }
  return { invoices };
}

function trimInvoices(invoices) {
  const entries = Object.entries(invoices)
    .sort((a, b) => Date.parse(b[1].created_at || 0) - Date.parse(a[1].created_at || 0))
    .slice(0, MAX_BRAND_INVOICES);
  return Object.fromEntries(entries);
}

export function upsertBrandInvoice(state, summary, now = Date.now()) {
  const current = sanitizeBrandInvoiceState(state);
  if (!summary || typeof summary.invoice_no !== 'string' || !summary.invoice_no) {
    return { ok: false, error: 'invalid_invoice', state: current, summary: null };
  }
  const existing = current.invoices[summary.invoice_no] || null;
  const merged = {
    ...(existing || {}),
    ...summary,
    // A paid invoice can never go back to pending because a stale sync arrives late.
    status: existing?.status === 'paid' ? 'paid' : summary.status,
    created_at: existing?.created_at || summary.created_at,
    updated_at: new Date(now).toISOString(),
  };
  const invoices = trimInvoices({ ...current.invoices, [merged.invoice_no]: merged });
  return { ok: true, error: '', state: { invoices }, summary: merged };
}

export function markBrandInvoicePaid(state, invoiceNo, patch = {}, now = Date.now()) {
  const current = sanitizeBrandInvoiceState(state);
  const key = text(invoiceNo, 128);
  const existing = key ? current.invoices[key] : null;
  if (!existing) return { ok: false, error: 'invoice_not_found', state: current, summary: null, already: false };
  if (existing.status === 'paid') return { ok: true, error: '', state: current, summary: existing, already: true };
  const summary = {
    ...existing,
    status: 'paid',
    paid_amount: money(patch.paid_amount ?? existing.payable_amount),
    paid_at: stamp(patch.paid_at, new Date(now).toISOString()),
    expires_at: '',
    updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    error: '',
    state: { invoices: { ...current.invoices, [key]: summary } },
    summary,
    already: false,
  };
}


export function expireDueBrandInvoices(state, now = Date.now()) {
  const current = sanitizeBrandInvoiceState(state);
  const expired = [];
  const invoices = {};
  for (const [invoiceNo, summary] of Object.entries(current.invoices)) {
    const dueAt = Date.parse(summary.expires_at || '');
    if (summary.status === 'pending' && Number.isFinite(dueAt) && dueAt <= now) {
      expired.push(invoiceNo);
      continue;
    }
    invoices[invoiceNo] = summary;
  }
  return { state: { invoices }, expired };
}

export function nextBrandInvoiceAlarmAt(state) {
  const current = sanitizeBrandInvoiceState(state);
  let earliest = 0;
  for (const summary of Object.values(current.invoices)) {
    if (summary.status !== 'pending') continue;
    const dueAt = Date.parse(summary.expires_at || '');
    if (!Number.isFinite(dueAt)) continue;
    if (!earliest || dueAt < earliest) earliest = dueAt;
  }
  return earliest;
}

export function listBrandInvoices(state, { status = '', limit = MAX_BRAND_INVOICE_LIST } = {}) {
  const current = sanitizeBrandInvoiceState(state);
  const wanted = String(status || '').trim().toLowerCase();
  const max = Number.isFinite(Number(limit))
    ? Math.min(Math.max(Number(limit), 1), MAX_BRAND_INVOICE_LIST)
    : MAX_BRAND_INVOICE_LIST;
  return Object.values(current.invoices)
    .filter((summary) => !wanted || summary.status === wanted)
    .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))
    .slice(0, max);
}

