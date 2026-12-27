// Client-owned (brand) coupons in BRAND_KV + the product/course grid column settings.
// Runs the real site-read-worker / site-write-worker routers against fake KV.
//
//   node --test test/site-coupons.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import siteRead from '../site-read-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';

const SECRET = 'site-coupon-test-secret-at-least-32-chars';
const CLIENT = 'client-a';
const BRAND = 'brand-a';
const BRAND_CODE = '12-000800';
const ORIGIN = 'https://socialagent.site';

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
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
      };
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

async function ownerToken() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: 'owner@example.com',
    email: 'owner@example.com',
    client_id: CLIENT,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

function makeEnv() {
  const kv = makeKv({
    [`brand:${CLIENT}:${BRAND}`]: JSON.stringify({
      id: BRAND,
      client_id: CLIENT,
      name: 'Alpha Brand',
      brand_unique_code: BRAND_CODE,
      website_url: 'https://shop.example.com',
    }),
    [`brand:${BRAND_CODE}`]: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      name: 'Alpha Brand',
      status: 'on',
    }),
  });
  return {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: kv,
    JWT_Secret: SECRET,
    ALLOWED_ORIGINS: ORIGIN,
  };
}

function makeRequest(path, { method = 'GET', token = '', body = null } = {}) {
  const headers = new Headers({ origin: ORIGIN });
  if (method !== 'GET') {
    headers.set('content-type', 'application/json');
    headers.set('x-requested-with', 'sa-section');
  }
  if (token) headers.set('cookie', `session=${token}`);
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
}
test('grid columns are saved (mobile 3 / desktop 4) and default to 2 / 3', async () => {
  const env = makeEnv();
  const token = await ownerToken();

  const saved = await (await siteWrite.fetch(makeRequest('/api/site/write/settings', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, site_name: 'Alpha Store', mobile_cols: 3, desktop_cols: 4 },
  }), env)).json();
  assert.equal(saved.ok, true);
  assert.equal(saved.settings.mobile_cols, 3);
  assert.equal(saved.settings.desktop_cols, 4);

  const read = await (await siteRead.fetch(makeRequest(`/api/site/read/settings?brand_id=${BRAND}`, { token }), env)).json();
  assert.equal(read.settings.mobile_cols, 3);
  assert.equal(read.settings.desktop_cols, 4);

  const fallback = await (await siteWrite.fetch(makeRequest('/api/site/write/settings', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, mobile_cols: 9, desktop_cols: 1 },
  }), env)).json();
  assert.equal(fallback.settings.mobile_cols, 2);
  assert.equal(fallback.settings.desktop_cols, 3);
});

test('brand coupons live in BRAND_KV (coupon:{brand}:{CODE} + coupons:{brand})', async () => {
  const env = makeEnv();
  const token = await ownerToken();

  const created = await (await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, code: 'save10', type: 'percent', value: 10, max_uses: 5 },
  }), env)).json();
  assert.equal(created.ok, true);
  assert.equal(created.coupon.code, 'SAVE10');
  assert.equal(created.coupon.type, 'percent');
  assert.equal(created.coupon.value, 10);
  assert.equal(created.coupon.status, 'active');

  const record = JSON.parse(env.BRAND_KV.store.get(`coupon:${BRAND_CODE}:SAVE10`));
  assert.equal(record.code, 'SAVE10');
  const index = JSON.parse(env.BRAND_KV.store.get(`coupons:${BRAND_CODE}`));
  assert.equal(index.brand, BRAND_CODE);
  assert.equal(index.coupons.length, 1);
  assert.equal(index.coupons[0].code, 'SAVE10');

  const listed = await (await siteRead.fetch(makeRequest(`/api/site/read/coupons?brand_id=${BRAND}`, { token }), env)).json();
  assert.equal(listed.ok, true);
  assert.equal(listed.coupons.length, 1);

  // `flat` is stored as `fixed`; `enabled:false` becomes status "off".
  const flat = await (await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, code: 'FLAT50', type: 'flat', value: 50, enabled: false },
  }), env)).json();
  assert.equal(flat.coupon.type, 'fixed');
  assert.equal(flat.coupon.status, 'off');

  const deleted = await (await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, op: 'delete', code: 'SAVE10' },
  }), env)).json();
  assert.equal(deleted.ok, true);
  assert.equal(env.BRAND_KV.store.has(`coupon:${BRAND_CODE}:SAVE10`), false);
  assert.equal(deleted.coupons.length, 1);
});

test('a coupon write requires an owned brand and a valid code', async () => {
  const env = makeEnv();
  const token = await ownerToken();

  const badCode = await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, code: '<script>', value: 10, type: 'percent' },
  }), env);
  assert.equal(badCode.status, 400);

  const badValue = await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, code: 'ZERO01', value: 0, type: 'percent' },
  }), env);
  assert.equal(badValue.status, 400);

  const foreign = await siteWrite.fetch(makeRequest('/api/site/write/coupons', {
    method: 'POST',
    token,
    body: { brand_id: 'other-brand', code: 'SAVE10', value: 10, type: 'percent' },
  }), env);
  assert.equal(foreign.status, 404);
});

