import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { handleRequest } from '../src/index.js';
import { createBillingState, upsertBillingInvoice } from '../src/pricing-core.js';
import { markTrxUsed, matchBackupTrx, recordIncomingSms } from '../src/payment-store.js';

const BASE = 'https://billing.socialagent.site';
const HMAC = 'unit-test-hmac-secret-with-at-least-32-chars';

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function makeStub(invoice) {
  let state = createBillingState();
  state.client_id = invoice.client_id;
  state = upsertBillingInvoice(state, invoice).state;
  return {
    async getInvoice({ invoice_no }) {
      const inv = state.invoices[invoice_no] || null;
      return inv ? { ok: true, invoice: inv } : { ok: false, invoice: null };
    },
    async markPaid() { return { ok: true, invoice }; },
  };
}

test('matchBackupTrx fails closed for empty/fake/wrong-amount/reused TrxID and matches valid SMS once', async () => {
  const kv = makeKv();
  const session = { id: 'sess-1', invoice_no: 'BIL-1', method: 'nagad', amount: 500.07 };

  assert.equal((await matchBackupTrx(kv, { session, trxId: '' })).reason, 'invalid_trx_id');
  assert.equal((await matchBackupTrx(kv, { session, trxId: 'FAKETRX999' })).reason, 'trx_not_found');

  await recordIncomingSms(kv, { provider: 'nagad', trxId: 'UNDERPAID1', amount: 499.00, senderPhone: '01700000001' });
  assert.equal((await matchBackupTrx(kv, { session, trxId: 'UNDERPAID1' })).reason, 'amount_mismatch');

  await recordIncomingSms(kv, { provider: 'nagad', trxId: 'VALIDTRX77', amount: 500.07, senderPhone: '01700000001' });
  const ok = await matchBackupTrx(kv, { session, trxId: 'validtrx77' });
  assert.equal(ok.matched, true);
  assert.equal(ok.sms.trx_id, 'VALIDTRX77');

  await markTrxUsed(kv, 'VALIDTRX77', { invoiceNo: 'BIL-1', method: 'nagad' });
  const replay = await matchBackupTrx(kv, { session, trxId: 'VALIDTRX77' });
  assert.equal(replay.matched, false);
  assert.equal(replay.reason, 'trx_already_used');
});

test('POST /api/pay/sessions/:id/verify-trx rejects fake TrxID and never marks session paid', async () => {
  const invoice = {
    invoice_no: 'BIL-FAKE',
    client_id: 'client-1',
    amount: 100,
    currency: 'BDT',
    status: 'pending',
    items: [],
    created_at: new Date().toISOString(),
  };
  const kv = makeKv({
    'platform:pay-methods': JSON.stringify({
      platform_billing_brand_id: '12-000001',
      methods: { nagad: { enabled: true, qr_image_url: 'https://cdn.example/qr.png' } },
    }),
    'billing_invoice:BIL-FAKE': JSON.stringify({ invoice_no: 'BIL-FAKE', client_id: 'client-1' }),
    'pay_session:sess-fake': JSON.stringify({
      id: 'sess-fake',
      session_id: 'sess-fake',
      invoice_no: 'BIL-FAKE',
      client_id: 'client-1',
      method: 'nagad',
      amount: 100.05,
      status: 'pending',
      sender_phone: '01700000001',
      created_at: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
      expires_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
    }),
  });
  const stub = makeStub(invoice);
  const env = {
    HMAC_SECRET: HMAC,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: makeKv(),
    CLIENT_BILLING_OBJECT: { idFromName: (n) => n, get: () => stub },
    BILLING_HOST: 'billing.socialagent.site',
  };
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', HMAC).update(`billing|client-1|BIL-FAKE|100|${ts}`).digest('hex');

  const res = await handleRequest(new Request(`${BASE}/api/pay/sessions/sess-fake/verify-trx`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trx_id: 'FAKE123456', sig, ts }),
  }), env);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.verified, false);
  assert.equal(body.error, 'trx_not_found');

  const stored = JSON.parse(await kv.get('pay_session:sess-fake'));
  assert.equal(stored.status, 'pending');
});
