// Platform billing: /api/pay-methods hides OFF methods and the platform SMS match
// marks a ClientBillingObject invoice paid (+30 days) or adds +3,000 AI credits.
//
//   cd worker && node --test billing-worker/test/billing-sms-match.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { handleRequest } from '../src/index.js';
import { createBillingState, markBillingInvoicePaid, upsertBillingInvoice } from '../src/pricing-core.js';

const BASE = 'https://billing.socialagent.site';
const HMAC = 'unit-test-hmac-secret-with-at-least-32-chars';
const BRAND = '12-000001';

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function makeStub() {
  let state = createBillingState();
  state.client_id = 'client-1';
  return {
    state: () => state,
    async createInvoice(invoice) {
      const result = upsertBillingInvoice(state, invoice);
      state = result.state;
      return { ok: true, invoice: result.invoice };
    },
    async markPaid({ invoice_no, patch = {} }) {
      const result = markBillingInvoicePaid(state, invoice_no, { patch });
      state = result.state;
      return { ok: true, invoice: result.invoice, enabled: result.enabled };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async getServices() { return { ok: true, services: state.services }; },
  };
}

function makeEnv({ billingBrand = BRAND, methods = null } = {}) {
  const serviceKv = makeKv({
    'platform:pay-methods': JSON.stringify({
      platform_billing_brand_id: billingBrand,
      methods: methods || {
        bangla_qr: { enabled: true, qr_image_url: 'https://cdn.example/qr.png' },
        rizon: { enabled: false },
      },
    }),
  });
  const stub = makeStub();
  const aiCalls = [];
  const env = {
    HMAC_SECRET: HMAC,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: makeKv(),
    CLIENT_BILLING_OBJECT: { idFromName: (name) => name, get: () => stub },
    AI_WORKER: {
      async fetch(request) {
        aiCalls.push(await request.clone().text());
        return new Response(JSON.stringify({ ok: true, added_credits: 3000, credits: { credits: 6000 } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      },
    },
    ALERT_EMAIL_FROM: 'billing@socialagent.site',
    BILLING_HOST: 'billing.socialagent.site',
  };
  return { env, stub, serviceKv, aiCalls };
}

function signedSmsBody({ brand = BRAND, sender = '01700000001', amount = 200, trx = 'TRX1', ts = Math.floor(Date.now() / 1000) } = {}) {
  const signature = createHmac('sha256', HMAC).update(`billing-sms|${brand}|${sender}|${amount}|${trx}|${ts}`).digest('hex');
  return { brand_unique_code: brand, client_id: 'client-1', sender_phone: sender, amount, trx_id: trx, ts, signature };
}

function post(path, body) {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('GET /api/pay-methods returns only enabled:true methods', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`${BASE}/api/pay-methods`), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  const methods = body.methods.map((entry) => entry.method);
  assert.ok(methods.includes('bangla_qr'));
  assert.equal(methods.includes('rizon'), false, 'a switched-OFF method is hidden');
  assert.equal(body.methods.find((entry) => entry.method === 'bangla_qr').copy_address, false);
});

test('a verified platform SMS marks the pending invoice paid and adds +3,000 AI credits', async () => {
  const { env, stub, aiCalls } = makeEnv();
  const created = await stub.createInvoice({
    invoice_no: 'BIL-TEST-1',
    client_id: 'client-1',
    kind: 'services',
    status: 'pending',
    currency: 'BDT',
    amount: 200,
    items: [{ service_id: 'ai-credits-3000', name: 'AI Credits', price: 200 }],
    meta: { ai_credits: true, brand_unique_code: BRAND },
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
  assert.equal(created.ok, true);
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('billing_invoice:BIL-TEST-1', JSON.stringify({
    client_id: 'client-1', amount: 200, kind: 'services',
  }));

  const response = await handleRequest(post('/internal/billing/sms-match', signedSmsBody()), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.matched, true);
  assert.equal(body.status, 'paid');
  assert.equal(body.credits_added, 3000);
  assert.equal(body.plan_days, 0);
  assert.equal(aiCalls.length, 1);
  assert.match(aiCalls[0], /"amount_bdt":200/);
  assert.equal(stub.state().invoices['BIL-TEST-1'].status, 'paid');
  assert.equal(stub.state().invoices['BIL-TEST-1'].trx_id, 'TRX1');
});

test('a plan invoice gets +30 days (services enabled) and no AI credits call', async () => {
  const { env, stub, aiCalls } = makeEnv();
  await stub.createInvoice({
    invoice_no: 'BIL-TEST-2',
    client_id: 'client-1',
    kind: 'services',
    status: 'pending',
    currency: 'BDT',
    amount: 499,
    items: [{ service_id: 'no-code-website', name: 'No-Code Website', price: 499, days: 30 }],
    meta: {},
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('billing_invoice:BIL-TEST-2', JSON.stringify({
    client_id: 'client-1', amount: 499, kind: 'services',
  }));

  const response = await handleRequest(post('/internal/billing/sms-match', signedSmsBody({ amount: 499, trx: 'TRX2' })), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.matched, true);
  assert.equal(body.plan_days, 30);
  assert.equal(body.credits_added, 0);
  assert.equal(aiCalls.length, 0);
});

test('a brand that is not the platform billing brand is rejected (403)', async () => {
  const { env } = makeEnv({ billingBrand: '12-999999' });
  const response = await handleRequest(post('/internal/billing/sms-match', signedSmsBody()), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'not_platform_billing_brand');
});

test('an invalid signature is rejected before any invoice lookup', async () => {
  const { env } = makeEnv();
  const body = signedSmsBody();
  body.signature = 'deadbeef';
  const response = await handleRequest(post('/internal/billing/sms-match', body), env);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_signature');
});

