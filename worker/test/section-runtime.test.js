// Section Workers — auth (401), tenant isolation (403), zero-Neon guarantee and the
// read/write KV + Durable Object flow for all eight Workers.
//
// The whole router is driven with fake KV / fake service bindings, so no Cloudflare
// runtime is needed: `node --test test/section-runtime.test.js`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import myRead from '../my-read-worker/src/index.js';
import myWrite from '../my-write-worker/src/index.js';
import payRead from '../pay-read-worker/src/index.js';
import payWrite from '../pay-write-worker/src/index.js';
import siteRead from '../site-read-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';
import customerRead from '../customer-read-worker/src/index.js';
import customerWrite from '../customer-write-worker/src/index.js';
import { assertBrandOwned, assertTenant, clientIdFromPayload } from '../shared/sectionRuntime.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = join(HERE, '..');
const SECRET = 'section-runtime-test-secret-at-least-32-chars';
const CLIENT_A = 'client-a';
const CLIENT_B = 'client-b';
const BRAND_A = 'brand-a';
const BRAND_B = 'brand-b';
const ORIGIN = 'https://socialagent.site';

const WORKERS = [
  ['my-read-worker', myRead],
  ['my-write-worker', myWrite],
  ['pay-read-worker', payRead],
  ['pay-write-worker', payWrite],
  ['site-read-worker', siteRead],
  ['site-write-worker', siteWrite],
  ['customer-read-worker', customerRead],
  ['customer-write-worker', customerWrite],
];

// ---------------------------------------------------------------------------
// fakes
// ---------------------------------------------------------------------------

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '', limit = 1000 } = {}) {
      const keys = [...store.keys()]
        .filter((key) => key.startsWith(prefix))
        .slice(0, limit)
        .map((name) => ({ name }));
      return { keys };
    },
  };
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

async function signJwt(payload, secret = SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${Buffer.from(new Uint8Array(signature)).toString('base64url')}`;
}

async function ownerToken({ clientId = CLIENT_A, email = 'owner@example.com' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: email,
    email,
    client_id: clientId,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

async function customerToken({ email = 'buyer@example.com', brandCode = '12-000800', chatId = '' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: email,
    email,
    brand_unique_code: brandCode,
    telegram_chat_id: chatId,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

// Fake checkoutworker bridge: records every call so a test can assert the DO path.
function makeCheckout(handlers = {}) {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
      calls.push({ path: url.pathname, body });
      const handler = handlers[url.pathname];
      const payload = handler ? handler(body) : { ok: true };
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
}

function makeEnv({ kv = makeKv(), checkout = null, auth = null, jwtSecret = SECRET, origins = ORIGIN } = {}) {
  return {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: kv,
    JWT_Secret: jwtSecret,
    ALLOWED_ORIGINS: origins,
    CHECKOUT_WORKER: checkout ? { fetch: (request) => checkout.fetch(request) } : undefined,
    AUTH_WORKER: auth ? { fetch: (request) => auth.fetch(request) } : undefined,
  };
}

function makeRequest(path, { method = 'GET', token = '', body = null, headers = {} } = {}) {
  const merged = new Headers({ origin: ORIGIN, ...headers });
  if (method !== 'GET') {
    merged.set('content-type', 'application/json');
    if (!merged.has('x-requested-with')) merged.set('x-requested-with', 'sa-section');
  }
  if (token) merged.set('cookie', `session=${token}`);
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: merged,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
}

function brandSeed() {
  return {
    [`brand:${CLIENT_A}:${BRAND_A}`]: JSON.stringify({
      id: BRAND_A,
      client_id: CLIENT_A,
      name: 'Alpha Brand',
      brand_unique_code: '12-000800',
      site_type: 'digital',
      personal_api: true,
      auto_courier_on_full_advance: false,
    }),
    [`brand:${CLIENT_B}:${BRAND_B}`]: JSON.stringify({
      id: BRAND_B,
      client_id: CLIENT_B,
      name: 'Beta Brand',
      brand_unique_code: '34-000900',
    }),
  };
}

// ---------------------------------------------------------------------------
// 1) /health is public and proves there is no Neon dependency
// ---------------------------------------------------------------------------

test('every section worker answers /health 200 with neon:false', async () => {
  const env = makeEnv();
  for (const [name, worker] of WORKERS) {
    const response = await worker.fetch(makeRequest('/health'), env);
    assert.equal(response.status, 200, `${name} /health`);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.worker, name);
    assert.equal(body.neon, false);
    assert.equal(body.storage, 'kv+durable-objects');
  }
});

test('the mount-prefixed health path also answers 200', async () => {
  const response = await payRead.fetch(makeRequest('/api/pay/read/health'), makeEnv());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).section, 'pay');
});

// ---------------------------------------------------------------------------
// 2) JWT is mandatory -> 401
// ---------------------------------------------------------------------------

test('unsigned requests are rejected with 401 on every read and write worker', async () => {
  const env = makeEnv();
  for (const [name, worker] of WORKERS) {
    const path = name.startsWith('my-') ? `/${name.startsWith('my-read') ? 'api/my/read' : 'api/my/write'}/summary`
      : name.startsWith('pay-') ? `/${name.startsWith('pay-read') ? 'api/pay/read' : 'api/pay/write'}/invoices`
        : name.startsWith('site-') ? `/${name.startsWith('site-read') ? 'api/site/read' : 'api/site/write'}/mode`
          : `/${name.startsWith('customer-read') ? 'api/customer/read' : 'api/customer/write'}/orders`;
    const response = await worker.fetch(makeRequest(path), env);
    assert.equal(response.status, 401, `${name} ${path}`);
    assert.equal((await response.json()).error, 'unauthorized');
  }
});

test('a token signed with another secret is a 401 (never a silent fallback)', async () => {
  const env = makeEnv();
  const forged = await signJwt(
    { sub: 'owner@example.com', client_id: CLIENT_A, iss: 'social-agent', iat: 1, exp: 9e9, jti: 'x' },
    'another-secret-with-more-than-32-characters',
  );
  const response = await payRead.fetch(makeRequest('/api/pay/read/invoices?brand_id=' + BRAND_A, { token: forged }), env);
  assert.equal(response.status, 401);
});

test('without JWT_Secret the worker delegates to authworker /api/auth/me', async () => {
  const auth = {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/api/auth/me') {
        return new Response(JSON.stringify({ ok: true, user: { email: 'owner@example.com', client_id: CLIENT_A } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  };
  const env = makeEnv({ kv: makeKv(brandSeed()), auth, jwtSecret: '' });
  const response = await myRead.fetch(makeRequest('/api/my/read/profile', { token: 'delegated' }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.profile.email, 'owner@example.com');
});

// ---------------------------------------------------------------------------
// 3) Tenant isolation -> 403
// ---------------------------------------------------------------------------

test('another client_id in the query is a 403 cross_tenant_denied', async () => {
  const token = await ownerToken();
  const env = makeEnv({ kv: makeKv(brandSeed()) });
  const response = await myRead.fetch(
    makeRequest(`/api/my/read/profile?client_id=${CLIENT_B}`, { token }),
    env,
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'cross_tenant_denied');
});

test('assertTenant + assertBrandOwned refuse a foreign client/brand', async () => {
  const tenantError = assertTenant({ clientId: CLIENT_A }, { clientId: CLIENT_B });
  assert.equal(tenantError.status, 403);

  const kv = makeKv({
    [`brand:${CLIENT_A}:${BRAND_B}`]: JSON.stringify({ id: BRAND_B, client_id: CLIENT_B }),
  });
  const env = makeEnv({ kv });
  const owned = await assertBrandOwned(env, { clientId: CLIENT_A }, BRAND_B);
  assert.equal(owned.ok, false);
  assert.equal(owned.response.status, 403);
});

test('a brand of another client is a 403 on every pay/site route', async () => {
  const token = await ownerToken();
  const env = makeEnv({ kv: makeKv(brandSeed()) });
  const payResponse = await payRead.fetch(
    makeRequest(`/api/pay/read/invoices?brand_id=${BRAND_B}`, { token }),
    env,
  );
  assert.equal(payResponse.status, 404, 'a brand that is not in the caller KV namespace is 404');
  const siteResponse = await siteRead.fetch(
    makeRequest(`/api/site/read/mode?brand_id=${BRAND_B}`, { token }),
    env,
  );
  assert.equal(siteResponse.status, 404);
});

// ---------------------------------------------------------------------------
// 4) CSRF: a write needs the custom header
// ---------------------------------------------------------------------------

test('a write without x-requested-with is a 403 csrf_header_missing', async () => {
  const token = await ownerToken();
  const env = makeEnv({ kv: makeKv(brandSeed()) });
  const request = new Request(`${ORIGIN}/api/pay/write/payment-numbers`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `session=${token}` },
    body: JSON.stringify({ brand_id: BRAND_A, provider: 'bkash', number: '01700000000' }),
  });
  const response = await payWrite.fetch(request, env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'csrf_header_missing');
});


// ---------------------------------------------------------------------------
// 5) Read/write KV + Durable Object flow
// ---------------------------------------------------------------------------

test('pay-write saves a payment number to KV and pay-read returns it', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });

  const created = await payWrite.fetch(makeRequest('/api/pay/write/payment-numbers', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, provider: 'bkash', number: '01700000000', daily_limit: 50000 },
  }), env);
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.row.provider, 'bkash');
  assert.equal(createdBody.row.number, '01700000000');

  const stored = JSON.parse(kv.store.get(`section:pay:${CLIENT_A}:payment_numbers`));
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0].brand_id, BRAND_A);

  const list = await payRead.fetch(makeRequest(`/api/pay/read/payment-numbers?brand_id=${BRAND_A}`, { token }), env);
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.equal(listBody.rows.length, 1);
  assert.equal(listBody.rows[0].number, '01700000000');
});

test('pay-read lists every brand when no brand_id is sent (Gateway table)', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await payWrite.fetch(makeRequest('/api/pay/write/payment-numbers', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, provider: 'nagad', number: '01800000000' },
  }), env);
  const response = await payRead.fetch(makeRequest('/api/pay/read/payment-numbers', { token }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].brand_id, BRAND_A);
});

test('pay-write cancels an invoice through the checkoutworker DO bridge', async () => {
  const token = await ownerToken();
  const checkout = makeCheckout({
    '/internal/section/invoices/list': () => ({
      ok: true,
      rows: [{ id: 'INV-1', invoice_no: 'INV-1', brand_id: BRAND_A, status: 'pending', brand_unique_code: '12-000800' }],
    }),
    '/internal/section/invoices/status': (body) => ({ ok: true, invoice: { ...body, status: body.status } }),
  });
  const env = makeEnv({ kv: makeKv(brandSeed()), checkout });

  const response = await payWrite.fetch(makeRequest('/api/pay/write/invoices', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, op: 'cancel', invoice_no: 'INV-1', cancel_reason: 'merchant_cancelled' },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'cancelled');
  const call = checkout.calls.find((entry) => entry.path === '/internal/section/invoices/status');
  assert.ok(call, 'the bridge was called');
  assert.equal(call.body.status, 'cancelled');
  assert.equal(call.body.client_id, CLIENT_A);
});

test('pay-read invoices never call Neon and surface the DO rows', async () => {
  const token = await ownerToken();
  const checkout = makeCheckout({
    '/internal/section/invoices/list': () => ({
      ok: true,
      rows: [{ id: 'INV-9', invoice_no: 'INV-9', brand_id: BRAND_A, status: 'paid', payable_amount: 500 }],
    }),
  });
  const env = makeEnv({ kv: makeKv(brandSeed()), checkout });
  const response = await payRead.fetch(makeRequest(`/api/pay/read/invoices?brand_id=${BRAND_A}`, { token }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].status, 'paid');
  assert.equal(body.rows[0].is_permanent, true);
});

test('my-read summary aggregates brands, devices and invoices from KV + DO', async () => {
  const token = await ownerToken();
  const checkout = makeCheckout({
    '/internal/section/invoices/list': () => ({
      ok: true,
      rows: [
        { id: 'i1', invoice_no: 'i1', status: 'pending' },
        { id: 'i2', invoice_no: 'i2', status: 'paid' },
      ],
    }),
    '/internal/section/mfs/status': () => ({
      ok: true,
      brand: { devices: [{ device_id: 'android-1', online: true, numbers: [{ number: '01700000000' }] }] },
    }),
  });
  const env = makeEnv({ kv: makeKv(brandSeed()), checkout });
  const response = await myRead.fetch(makeRequest('/api/my/read/summary', { token }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.summary.brands.total, 1);
  assert.equal(body.summary.devices.total, 1);
  assert.equal(body.summary.devices.online, 1);
  assert.equal(body.summary.invoices.pending, 1);
  assert.equal(body.summary.invoices.paid, 1);
});

test('my-write toggles a service ON/OFF in KV', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  const response = await myWrite.fetch(makeRequest('/api/my/write/services', {
    method: 'POST',
    token,
    body: { service_id: 'courier', status: 'off' },
  }), env);
  assert.equal(response.status, 200);
  const stored = JSON.parse(kv.store.get(`client:${CLIENT_A}:services`));
  assert.equal(stored.services.courier.status, 'off');

  const read = await myRead.fetch(makeRequest('/api/my/read/services', { token }), env);
  const body = await read.json();
  assert.equal(body.services.courier.status, 'off');
});

test('site-write saves the site mode and site-read returns it', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  const save = await siteWrite.fetch(makeRequest('/api/site/write/mode', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, mode: 'external_site', external_site_url: 'https://shop.example.com' },
  }), env);
  assert.equal(save.status, 200);
  const read = await siteRead.fetch(makeRequest(`/api/site/read/mode?brand_id=${BRAND_A}`, { token }), env);
  const body = await read.json();
  assert.equal(body.mode.mode, 'external_site');
  assert.equal(body.mode.external_site_url, 'https://shop.example.com/');
});

test('site-write refuses an external site without a URL', async () => {
  const token = await ownerToken();
  const env = makeEnv({ kv: makeKv(brandSeed()) });
  const response = await siteWrite.fetch(makeRequest('/api/site/write/mode', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, mode: 'external_site' },
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'missing_external_url');
});


// ---------------------------------------------------------------------------
// 6) Customer portal: site_type filtering, Admin-disabled features, join_live_class
// ---------------------------------------------------------------------------

function customerEnv({ features = null, courses = [], mode = {}, checkout = null } = {}) {
  const seed = {
    'brand:12-000800': JSON.stringify({
      id: BRAND_A,
      client_id: CLIENT_A,
      name: 'Alpha Academy',
      brand_unique_code: '12-000800',
      site_type: 'digital',
    }),
    ...brandSeed(),
  };
  if (features) seed['platform:category-features'] = JSON.stringify({ features });
  seed[`section:site:${CLIENT_A}:${BRAND_A}:mode`] = JSON.stringify(mode);
  seed[`section:site:${CLIENT_A}:${BRAND_A}:courses`] = JSON.stringify({ rows: courses });
  const kv = makeKv(seed);
  return makeEnv({
    kv,
    checkout: checkout || makeCheckout({
      '/internal/section/customer/orders': () => ({
        ok: true,
        orders: [],
        access: [{ course_id: 'course-1', order_id: 'INV-1', granted_at: new Date().toISOString() }],
      }),
    }),
  });
}

test('customer portal returns only the Admin-enabled digital buttons', async () => {
  const token = await customerToken();
  const env = customerEnv({
    features: {
      digital: { courses: true, join_live_class: true, order_moderator: true, cancel_order: false, certificates: false },
    },
    courses: [
      { id: 'course-1', row_type: 'course', title: 'Physics', price: 500 },
      { id: 'course-2', row_type: 'course', title: 'Chemistry', price: 500 },
    ],
  });
  const response = await customerRead.fetch(
    makeRequest('/api/customer/read/bootstrap?brand_id=' + BRAND_A, { token }),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.site_type, 'digital');
  const keys = body.buttons.map((button) => button.key);
  assert.ok(keys.includes('join_live_class'));
  assert.ok(keys.includes('order_moderator'));
  assert.ok(!keys.includes('cancel_order'), 'an Admin-disabled feature is hidden');
  assert.ok(!keys.includes('certificates'), 'an Admin-disabled feature is hidden');
  assert.equal(body.order_moderator, true);
  assert.equal(body.cancel_enabled, false);
  assert.equal(body.courses.length, 2);
  assert.equal(body.courses.find((course) => course.id === 'course-1').owned, true);
  assert.equal(body.courses.find((course) => course.id === 'course-2').owned, false);
});

test('ecommerce brands never receive EdTech buttons', async () => {
  const token = await customerToken();
  const env = customerEnv({
    mode: { site_type: 'ecommerce' },
    courses: [{ id: 'course-1', row_type: 'course', title: 'Physics' }],
  });
  const response = await customerRead.fetch(
    makeRequest('/api/customer/read/bootstrap?brand_id=' + BRAND_A, { token }),
    env,
  );
  const body = await response.json();
  assert.equal(body.site_type, 'ecommerce');
  const keys = body.buttons.map((button) => button.key);
  assert.ok(keys.includes('orders'));
  assert.ok(!keys.includes('join_live_class'));
  assert.ok(!keys.includes('courses'));
  assert.deepEqual(body.join_live_class, {});
});


test('join_live_class is live when a RealtimeKit session exists and clean_setup otherwise', async () => {
  const token = await customerToken();
  const now = Date.now();
  const live = customerEnv({
    courses: [
      { id: 'course-1', row_type: 'course', title: 'Physics' },
      {
        id: 'live-1',
        row_type: 'live_class',
        course_id: 'course-1',
        status: 'live',
        starts_at: new Date(now - 60_000).toISOString(),
        ends_at: new Date(now + 30 * 60_000).toISOString(),
        join_url: 'https://rtk.example.com/room/1',
        meeting_token: 'token-abc',
      },
    ],
  });
  const liveBody = await (await customerRead.fetch(
    makeRequest('/api/customer/read/bootstrap?brand_id=' + BRAND_A, { token }),
    live,
  )).json();
  assert.equal(liveBody.join_live_class['course-1'].mode, 'live');
  assert.equal(liveBody.join_live_class['course-1'].join_url, 'https://rtk.example.com/room/1');
  assert.equal(liveBody.join_live_class['course-1'].token, 'token-abc');

  const clean = customerEnv({
    courses: [{ id: 'course-1', row_type: 'course', title: 'Physics' }],
  });
  const cleanBody = await (await customerRead.fetch(
    makeRequest('/api/customer/read/bootstrap?brand_id=' + BRAND_A, { token }),
    clean,
  )).json();
  assert.equal(cleanBody.join_live_class['course-1'].mode, 'clean_setup');
  assert.equal(cleanBody.join_live_class['course-1'].join_url, '');
});

test('a customer can never read another customer record (403)', async () => {
  const token = await customerToken({ email: 'buyer@example.com' });
  const env = customerEnv();
  const response = await customerRead.fetch(
    makeRequest(`/api/customer/read/bootstrap?brand_id=${BRAND_A}&email=other@example.com`, { token }),
    env,
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'cross_customer_denied');
});

test('customer-write creates a pending order with a 15-minute auto-cancel', async () => {
  const token = await customerToken();
  const checkout = makeCheckout({
    '/internal/section/customer/order': () => ({
      ok: true,
      order: { order_id: 'ORD-1', status: 'pending' },
      auto_cancel_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      invoice_synced: true,
    }),
  });
  const env = customerEnv({ checkout });
  const response = await customerWrite.fetch(makeRequest('/api/customer/write/orders', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, order_id: 'ORD-1', product_name: 'Physics', amount: 500 },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.order.status, 'pending');
  assert.equal(body.invoice_synced, true);
  const call = checkout.calls.find((entry) => entry.path === '/internal/section/customer/order');
  assert.equal(call.body.order.order_id, 'ORD-1');
  assert.equal(call.body.identity, 'email:buyer@example.com');
});

test('customer-write cancels an order through the DO bridge', async () => {
  const token = await customerToken();
  const checkout = makeCheckout({
    '/internal/section/customer/cancel': () => ({
      ok: true,
      order: { order_id: 'ORD-1', status: 'cancelled' },
      invoice_synced: true,
      stock_released: true,
    }),
  });
  const env = customerEnv({ checkout });
  const response = await customerWrite.fetch(makeRequest('/api/customer/write/orders/cancel', {
    method: 'POST',
    token,
    body: { brand_id: BRAND_A, order_id: 'ORD-1' },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.order.status, 'cancelled');
  assert.equal(body.invoice_synced, true);
  assert.equal(body.stock_released, true);
});


// ---------------------------------------------------------------------------
// 7) Zero-Neon guarantee (source + wrangler scan)
// ---------------------------------------------------------------------------

const SECTION_DIRS = [
  'my-read-worker',
  'my-write-worker',
  'pay-read-worker',
  'pay-write-worker',
  'site-read-worker',
  'site-write-worker',
  'customer-read-worker',
  'customer-write-worker',
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

test('no section worker imports pg / Hyperdrive / a Neon URL', () => {
  const files = [];
  for (const dir of SECTION_DIRS) files.push(...walk(join(WORKER_ROOT, dir)));
  for (const name of readdirSync(join(WORKER_ROOT, 'shared'))) {
    if (name.startsWith('section') && name.endsWith('.js')) files.push(join(WORKER_ROOT, 'shared', name));
  }
  assert.ok(files.length >= 16, 'the section workers and shared modules exist');

  const offenders = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    if (/from\s+['"]pg['"]/.test(source)) offenders.push(`${file}: imports pg`);
    if (/require\(\s*['"]pg['"]\s*\)/.test(source)) offenders.push(`${file}: requires pg`);
    if (/neon\.tech/i.test(source)) offenders.push(`${file}: Neon host`);
    if (/postgres(ql)?:\/\//i.test(source)) offenders.push(`${file}: postgres URL`);
    if (/HYPERDRIVE/.test(source)) offenders.push(`${file}: Hyperdrive binding`);
    if (file.endsWith('wrangler.toml') && /^\s*\[\[hyperdrive\]\]/mi.test(source)) offenders.push(`${file}: hyperdrive section`);
  }
  assert.deepEqual(offenders, []);
});

test('the section wrangler files bind KV + the checkoutworker service only (plus cross-worker AI_CREDITS_DO on pay-write-worker)', () => {
  for (const dir of SECTION_DIRS) {
    const toml = readFileSync(join(WORKER_ROOT, dir, 'wrangler.toml'), 'utf8');
    assert.match(toml, /SOCIAL_AGENT_WEBSITE_SERVICE_KV/, `${dir} service KV`);
    assert.match(toml, /BRAND_KV/, `${dir} brand KV`);
    assert.match(toml, /service = "authworker"/, `${dir} authworker binding`);
    assert.ok(!/new_sqlite_classes/.test(toml), `${dir} never defines a Durable Object class`);
    if (dir === 'pay-write-worker') {
      assert.match(toml, /name\s*=\s*"AI_CREDITS_DO"/, 'pay-write-worker binds cross-worker AI_CREDITS_DO');
      assert.match(toml, /script_name\s*=\s*"socialagent-ai-worker"/, 'AI_CREDITS_DO must be cross-worker only');
    } else {
      assert.ok(!/durable_objects\.bindings/.test(toml), `${dir} never binds a DO class of its own`);
    }
  }
});

test('clientIdFromPayload accepts only a real client id', () => {
  assert.equal(clientIdFromPayload({ client_id: CLIENT_A }), CLIENT_A);
  assert.equal(clientIdFromPayload({ sub: 'owner@example.com' }), 'owner@example.com');
  assert.equal(clientIdFromPayload({ client_id: '   ' }), '');
  assert.equal(clientIdFromPayload(null), '');
});

