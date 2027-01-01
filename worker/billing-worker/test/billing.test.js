import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';
import {
  applyServiceState,
  buildPendingInvoice,
  cancelBillingInvoice,
  computeInvoiceTotals,
  createBillingState,
  expireDueServices,
  expirePendingInvoices,
  listBillingInvoices,
  markBillingInvoicePaid,
  normalizePricing,
  publicServiceList,
  upsertBillingInvoice,
} from '../src/pricing-core.js';

const BASE = 'https://billing.socialagent.site';
const CLIENT_ID = 'client-1';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authToken() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: 'owner@example.com',
    client_id: CLIENT_ID,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: 'jti-1',
  });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function createStub(clientId, kv) {
  let state = createBillingState();
  state.client_id = clientId;
  return {
    state: () => state,
    async createInvoice(invoice) {
      const result = upsertBillingInvoice(state, invoice);
      state = result.state;
      return { ok: true, invoice: result.invoice };
    },
    async markPaid({ invoice_no }) {
      const result = markBillingInvoicePaid(state, invoice_no);
      state = result.state;
      if (result.enabled.length) {
        await applyServiceState(kv, clientId, result.enabled.map((entry) => ({
          ...entry,
          status: 'on',
          invoice_no,
        })));
      }
      return { ok: true, invoice: result.invoice, enabled: result.enabled };
    },
    async cancelInvoice({ invoice_no }) {
      const result = cancelBillingInvoice(state, invoice_no);
      state = result.state;
      return { ok: result.ok, invoice: result.invoice };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async listInvoices() {
      return { ok: true, invoices: listBillingInvoices(state) };
    },
    async getServices() {
      return { ok: true, services: state.services };
    },
  };
}

function makeEnv() {
  const kv = makeKv({
    'platform:pricing': JSON.stringify({
      currency: 'USD',
      services: [
        { id: 'no-code-website', name: 'No-Code Website Builder', price: 5, available: true },
        { id: 'capi', name: 'Server-Side Tracking', price: 2, available: true },
        { id: 'courier', name: 'Courier Auto-Book', price: 3, available: false },
      ],
      edtech_topup: {
        video: [{ id: 'video-300', name: 'Video 300 minutes', minutes: 300, price: 5 }],
        live: [{ id: 'live-120', name: 'Live 120 minutes', minutes: 120, price: 4 }],
      },
    }),
  });
  const stubs = new Map();
  return {
    kv,
    stubs,
    env: {
      SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
      CLIENT_BILLING_OBJECT: {
        idFromName: (name) => name,
        get: (name) => {
          if (!stubs.has(name)) stubs.set(name, createStub(name, kv));
          return stubs.get(name);
        },
      },
      JWT_Secret: JWT_SECRET,
      HMAC_SECRET,
      ALLOWED_ORIGINS: 'https://socialagent.site',
      BILLING_HOST: 'billing.socialagent.site',
    },
  };
}

// PDF rule: Site CAPI (`capi`) requires the CNAME edge cache. These tests start from a
// client that already owns it, so the invoice flow itself stays the focus.
function grantCnameEdgeCache(env) {
  env.CLIENT_BILLING_OBJECT.get(CLIENT_ID).state().services['custom-domain'] = {
    status: 'on',
    expires_at: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
  };
  return env;
}

function post(path, { token, body } = {}) {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}


test('GET /api/pricing reads platform:pricing from KV (never the browser)', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`${BASE}/api/pricing`), env);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.source, 'kv');
  assert.equal(json.currency, 'USD');
  assert.equal(json.services.length, 3);
  assert.equal(json.topup.video[0].id, 'video-300');
});

test('POST /api/invoices requires a dashboard session', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(post('/api/invoices', { body: { service_ids: ['capi'] } }), env);
  assert.equal(response.status, 401);
});

test('POST /api/invoices prices the selected services on the server', async () => {
  const { env } = makeEnv();
  grantCnameEdgeCache(env);
  const response = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['no-code-website', 'capi'], amount: 1, price: 1 },
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.invoice.amount, 7);
  assert.equal(json.invoice.status, 'pending');
  assert.match(json.invoice.invoice_no, /^BIL-/);
  assert.ok(json.pay_url.startsWith(`/invoice/${json.invoice.invoice_no}?sig=`));
  assert.ok(json.cancel_url.includes('/cancel?sig='));
});

test('an unavailable service is rejected', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['courier'] },
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'service_unavailable');
});

test('invoice page shows Cancel button and hides Download Invoice while unpaid', async () => {
  const { env } = makeEnv();
  grantCnameEdgeCache(env);
  const created = await (await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['capi'] },
  }), env)).json();
  const page = await handleRequest(new Request(`${BASE}${created.pay_url}`), env);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Cancel invoice/);
  assert.equal(html.includes('Download Invoice'), false);
  assert.equal(html.includes('saDownloadInvoicePdf'), false);

  const url = new URL(`${BASE}${created.pay_url}`);
  const receiptRes = await handleRequest(
    new Request(`${BASE}/api/invoices/${created.invoice.invoice_no}/receipt?sig=${url.searchParams.get('sig')}&ts=${url.searchParams.get('ts')}`),
    env,
  );
  assert.equal(receiptRes.status, 403);
  assert.equal((await receiptRes.json()).error, 'invoice_unpaid');
});

test('a pending invoice can be cancelled inside 15 minutes, then is already cancelled', async () => {
  const { env } = makeEnv();
  grantCnameEdgeCache(env);
  const created = await (await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['capi'] },
  }), env)).json();
  const first = await handleRequest(post(created.cancel_url, { body: {} }), env);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).status, 'cancelled');
  const second = await handleRequest(post(created.cancel_url, { body: {} }), env);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).already, true);
});

test('direct /pay is rejected (402) for non-zero invoices and verified SMS webhook turns ONLY purchased services ON', async () => {
  const { env, kv } = makeEnv();
  grantCnameEdgeCache(env);
  await kv.put('platform:pay-methods', JSON.stringify({
    platform_billing_brand_id: '12-000001',
    methods: { nagad: { enabled: true, qr_image_url: 'https://cdn.example/qr.png' } },
  }));
  const created = await (await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['no-code-website', 'capi'] },
  }), env)).json();
  const url = new URL(`${BASE}${created.pay_url}`);
  const payPath = `/api/invoices/${created.invoice.invoice_no}/pay?sig=${url.searchParams.get('sig')}&ts=${url.searchParams.get('ts')}`;
  const blocked = await handleRequest(post(payPath, { body: {} }), env);
  assert.equal(blocked.status, 402);
  assert.equal((await blocked.json()).error, 'payment_verification_required');

  const sessionRes = await handleRequest(post('/api/pay/sessions', {
    body: {
      invoice_no: created.invoice.invoice_no,
      sig: url.searchParams.get('sig'),
      ts: url.searchParams.get('ts'),
      method: 'nagad',
      sender_phone: '01700000099',
    },
  }), env);
  assert.equal(sessionRes.status, 201);
  const sessionJson = await sessionRes.json();
  const exactAmount = sessionJson.session.amount;

  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`pay-sms|nagad|01700000099|${exactAmount}|TRXBIL100|${ts}`)
    .digest('hex');
  const webhook = await handleRequest(post('/internal/pay/sms', {
    body: {
      provider: 'nagad',
      sender_phone: '01700000099',
      amount: exactAmount,
      trx_id: 'TRXBIL100',
      ts,
      signature,
    },
  }), env);
  assert.equal(webhook.status, 200);
  const json = await webhook.json();
  assert.equal(json.ok, true);
  assert.equal(json.matched, true);
  assert.equal(json.paid, true);
  const stored = JSON.parse(await kv.get(`client:${CLIENT_ID}:services`));
  assert.equal(stored.services['no-code-website'].status, 'on');
  assert.equal(stored.services.capi.status, 'on');
  assert.ok(Date.parse(stored.services.capi.expires_at) > Date.now() + 29 * 24 * 60 * 60 * 1000);

  const receiptRes = await handleRequest(
    new Request(`${BASE}/api/invoices/${created.invoice.invoice_no}/receipt?sig=${url.searchParams.get('sig')}&ts=${url.searchParams.get('ts')}`),
    env,
  );
  assert.equal(receiptRes.status, 200);
});

test('the DO alarm expiry call turns only the expired service OFF', async () => {
  const { env, kv } = makeEnv();
  await applyServiceState(kv, CLIENT_ID, [
    { service_id: 'capi', status: 'on', expires_at: new Date(Date.now() + 86400000).toISOString() },
    { service_id: 'courier', status: 'on', expires_at: new Date(Date.now() + 86400000).toISOString() },
  ]);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`service-expire|${CLIENT_ID}|capi|${ts}`)
    .digest('hex');
  const response = await handleRequest(post('/internal/services/expire', {
    body: { client_id: CLIENT_ID, service_id: 'capi', ts, signature },
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  const stored = JSON.parse(await kv.get(`client:${CLIENT_ID}:services`));
  assert.equal(stored.services.capi.status, 'off');
  assert.equal(stored.services.courier.status, 'on');
});

test('EdTech top-up invoices use the KV package price and a signed HMAC request', async () => {
  const { env } = makeEnv();
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`topup|12-000300|${CLIENT_ID}|video|video-300|${ts}`)
    .digest('hex');
  const response = await handleRequest(post('/api/topup/invoices', {
    body: {
      brand_unique_code: '12-000300',
      client_id: CLIENT_ID,
      kind: 'video',
      package_id: 'video-300',
      price: 999,
      ts,
      signature,
    },
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.amount, 5);
  assert.equal(json.minutes, 300);
  assert.ok(json.pay_url.startsWith('/invoice/'));
  const bad = await handleRequest(post('/api/topup/invoices', {
    body: {
      brand_unique_code: '12-000300',
      client_id: CLIENT_ID,
      kind: 'video',
      package_id: 'video-300',
      ts,
      signature: 'f'.repeat(64),
    },
  }), env);
  assert.equal(bad.status, 401);
});

test('pure state: pending invoices expire after 15 minutes; a service warning appears near expiry', () => {
  const now = Date.parse('2026-12-25T10:00:00.000Z');
  const pending = buildPendingInvoice({
    clientId: CLIENT_ID,
    items: [{ service_id: 'capi', price: 2 }],
    amount: 2,
    now,
  });
  let state = upsertBillingInvoice(createBillingState(), pending, now).state;
  const early = expirePendingInvoices(state, now + 14 * 60 * 1000);
  assert.equal(early.expired.length, 0);
  const late = expirePendingInvoices(state, now + 16 * 60 * 1000);
  assert.equal(late.expired.length, 1);
  state = late.state;
  assert.equal(state.invoices[pending.invoice_no].status, 'expired');

  const paidInvoice = buildPendingInvoice({ clientId: CLIENT_ID, items: [{ service_id: 'capi', price: 2 }], amount: 2, now });
  const paidState = markBillingInvoicePaid(
    upsertBillingInvoice(createBillingState(), paidInvoice, now).state,
    paidInvoice.invoice_no,
    { now },
  );
  const soon = publicServiceList(paidState.state, { services: [{ id: 'capi', name: 'CAPI', price: 2 }] }, now + 28 * 24 * 60 * 60 * 1000);
  assert.equal(soon[0].status, 'on');
  assert.equal(soon[0].warning, true);
  const expired = expireDueServices(paidState.state, now + 31 * 24 * 60 * 60 * 1000);
  assert.equal(expired.expired.length, 1);
  assert.equal(expired.state.services.capi.status, 'off');
});

test('pure state: normalizePricing accepts the dashboard shapes', () => {
  assert.equal(normalizePricing({ currency: 'USD', nocode: { tier3: [{ id: 'capi', price: 2 }] } }).services[0].id, 'capi');
  assert.equal(normalizePricing({ currency: 'USD', capi: 2 }).services[0].price, 2);
  assert.equal(normalizePricing({ currency: 'BDT', social_bot_base: 499 }).services[0].price, 500);
  assert.ok(normalizePricing(null).services.length > 0);
  const totals = computeInvoiceTotals({
    serviceIds: ['capi', 'capi'],
    pricing: { currency: 'USD', services: [{ id: 'capi', price: 2 }] },
  });
  assert.equal(totals.total, 2);
});
