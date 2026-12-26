import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRAND_INVOICE_PENDING_TTL_MS,
  BRAND_INVOICE_TRX_TTL_MS,
  createBrandInvoiceState,
  expireDueBrandInvoices,
  listBrandInvoices,
  markBrandInvoicePaid,
  nextBrandInvoiceAlarmAt,
  summarizeBrandInvoice,
  upsertBrandInvoice,
} from '../src/brand-invoice-core.js';

const BRAND = '12-000012';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

function invoice(overrides = {}) {
  return {
    invoice_no: 'PL-1',
    order_id: 'PL-1',
    brand_unique_code: BRAND,
    status: 'pending',
    product_type: 'digital',
    product_name: 'Demo',
    currency: 'BDT',
    payable_amount: 150,
    created_at: new Date(NOW).toISOString(),
    updated_at: new Date(NOW).toISOString(),
    ...overrides,
  };
}

test('pending summaries expire after 15 minutes, verify_trx_id after 24 hours', () => {
  const quick = summarizeBrandInvoice(invoice(), NOW);
  assert.equal(quick.expires_at, new Date(NOW + BRAND_INVOICE_PENDING_TTL_MS).toISOString());

  const trx = summarizeBrandInvoice(invoice({ verify_trx_id: true }), NOW);
  assert.equal(trx.expires_at, new Date(NOW + BRAND_INVOICE_TRX_TTL_MS).toISOString());

  const paid = summarizeBrandInvoice(invoice({ status: 'paid', paid_at: new Date(NOW).toISOString() }), NOW);
  assert.equal(paid.expires_at, '');
  assert.equal(summarizeBrandInvoice({}, NOW), null);
});

test('summaries never contain the customer token or webhook URL', () => {
  const summary = summarizeBrandInvoice(invoice({ customer_token: 'jwt', webhook_url: 'https://x', drive_url: 'https://y' }), NOW);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('customer_token'), false);
  assert.equal(serialized.includes('webhook_url'), false);
  assert.equal(serialized.includes('https://x'), false);
  assert.equal(serialized.includes('https://y'), false);
});

test('upsert keeps a paid invoice paid when a stale pending sync arrives later', () => {
  let state = createBrandInvoiceState();
  const paid = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ status: 'paid', paid_at: new Date(NOW).toISOString() }), NOW), NOW);
  assert.equal(paid.ok, true);
  state = paid.state;

  const stale = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ status: 'pending' }), NOW), NOW + 1000);
  assert.equal(stale.ok, true);
  assert.equal(stale.summary.status, 'paid');
  assert.equal(stale.summary.created_at, new Date(NOW).toISOString());
});

test('expireDueBrandInvoices removes 15-minute pending invoices and keeps verify_trx_id ones', () => {
  let state = createBrandInvoiceState();
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-QUICK' }), NOW), NOW).state;
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-TRX', verify_trx_id: true }), NOW), NOW).state;
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-PAID', status: 'paid' }), NOW), NOW).state;

  const after16 = expireDueBrandInvoices(state, NOW + 16 * 60 * 1000);
  assert.deepEqual(after16.expired, ['PL-QUICK']);
  assert.deepEqual(Object.keys(after16.state.invoices).sort(), ['PL-PAID', 'PL-TRX']);
  assert.equal(nextBrandInvoiceAlarmAt(after16.state), NOW + BRAND_INVOICE_TRX_TTL_MS);

  const after24h = expireDueBrandInvoices(after16.state, NOW + BRAND_INVOICE_TRX_TTL_MS + 1);
  assert.deepEqual(after24h.expired, ['PL-TRX']);
  assert.deepEqual(Object.keys(after24h.state.invoices), ['PL-PAID']);
  assert.equal(nextBrandInvoiceAlarmAt(after24h.state), 0);
});

test('markBrandInvoicePaid flips the summary once and reports `already`', () => {
  const state = upsertBrandInvoice(createBrandInvoiceState(), summarizeBrandInvoice(invoice(), NOW), NOW).state;
  const paid = markBrandInvoicePaid(state, 'PL-1', { paid_amount: 150 }, NOW + 60_000);
  assert.equal(paid.ok, true);
  assert.equal(paid.already, false);
  assert.equal(paid.summary.status, 'paid');
  assert.equal(paid.summary.expires_at, '');

  const again = markBrandInvoicePaid(paid.state, 'PL-1', {}, NOW + 120_000);
  assert.equal(again.ok, true);
  assert.equal(again.already, true);

  const missing = markBrandInvoicePaid(paid.state, 'PL-NOPE', {}, NOW);
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'invoice_not_found');
});

test('listBrandInvoices sorts newest first and filters by status', () => {
  let state = createBrandInvoiceState();
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-OLD', created_at: '2026-12-24T10:00:00.000Z' }), NOW), NOW).state;
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-NEW', created_at: '2026-12-24T11:00:00.000Z' }), NOW), NOW).state;
  state = upsertBrandInvoice(state, summarizeBrandInvoice(invoice({ invoice_no: 'PL-PAID', status: 'paid', created_at: '2026-12-24T09:00:00.000Z' }), NOW), NOW).state;

  assert.deepEqual(listBrandInvoices(state).map((item) => item.invoice_no), ['PL-NEW', 'PL-OLD', 'PL-PAID']);
  assert.deepEqual(listBrandInvoices(state, { status: 'paid' }).map((item) => item.invoice_no), ['PL-PAID']);
  assert.equal(listBrandInvoices(state, { limit: 1 }).length, 1);
});
