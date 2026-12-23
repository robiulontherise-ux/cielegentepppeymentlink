import test from 'node:test';
import assert from 'node:assert/strict';
import { handleBrandRoutes } from '../src/brand.js';

const CLIENT_ID = '00000000-0000-4000-8000-000000000001';

function makeEnv() {
  const values = new Map();
  const queueEvents = [];
  let serial = 0;
  let code = 0;
  const queueBindings = {};
  for (let index = 0; index < 10; index += 1) {
    const suffix = String(index).padStart(2, '0');
    queueBindings[`BRAND_QUEUE_${suffix}`] = { send: async (event) => queueEvents.push({ suffix, event }) };
  }
  const env = {
    BRAND_KV: {
      get: async (key, type) => {
        const value = values.get(key);
        if (!value) return null;
        return type === 'json' ? JSON.parse(value) : value;
      },
      put: async (key, value) => values.set(key, value),
      list: async ({ prefix }) => ({
        keys: [...values.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      }),
    },
    BRAND_LOGOS: { put: async () => {}, get: async () => null, delete: async () => {} },
    BRAND_ALLOCATOR: {
      idFromName: (name) => name,
      get: () => ({
        allocateBrand: async () => {
          serial += 1;
          code += 1;
          const brandCode = String(code).padStart(6, '0');
          return { serial, brand_code: brandCode, brand_unique_code: `${serial}-${brandCode}` };
        },
      }),
    },
    ...queueBindings,
    values,
    queueEvents,
  };
  Object.defineProperty(env, 'worker to neon', {
    get() { throw new Error('KV-only update must not access Neon.'); },
  });
  return env;
}

function request(path, method, body) {
  return new Request(`https://socialagent.site${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

const auth = { payload: { client_id: CLIENT_ID } };

function form(name) {
  return {
    name,
    website_url: 'https://store.example',
    logo_url: '',
    support_email: 'help@example.com',
    personal_api: false,
    merchant_api: true,
    international_api: false,
    redirect_links: { allow_telegram: true, allow_drive: true },
  };
}

test('create writes a pending KV record, server credentials, serial/code, and one create queue event', async () => {
  const env = makeEnv();
  const response = await handleBrandRoutes(request('/api/brands', 'POST', form('First')), env, auth);
  const result = await response.json();
  assert.equal(response.status, 202);
  assert.equal(result.brand.status, 'processing');
  assert.equal(result.brand.serial, 1);
  assert.equal(result.brand.brand_code, '000001');
  assert.equal(result.brand.brand_unique_code, '1-000001');
  assert.match(result.brand.id, /^[0-9a-f-]{36}$/i);
  assert.match(result.brand.api_key, /^pk_live_/);
  assert.match(result.brand.webhook_secret, /^whsec_/);
  assert.equal(env.queueEvents.length, 1);
  assert.equal(env.queueEvents[0].suffix, '00');
  const stored = await env.BRAND_KV.get(`brand:${CLIENT_ID}:${result.brand.id}`, 'json');
  assert.equal(stored.status, 'processing');
  assert.equal(stored.brand_unique_code, '1-000001');
  assert.equal(env.queueEvents[0].event.brand_id, result.brand.id);
});

test('serials are global across clients and the combined Brand code remains globally distinct', async () => {
  const env = makeEnv();
  const otherClient = { payload: { client_id: '00000000-0000-4000-8000-000000000002' } };
  const firstResponse = await handleBrandRoutes(request('/api/brands', 'POST', form('Client One Brand')), env, auth);
  const secondResponse = await handleBrandRoutes(request('/api/brands', 'POST', form('Client Two Brand')), env, otherClient);
  const first = (await firstResponse.json()).brand;
  const second = (await secondResponse.json()).brand;
  assert.equal(first.serial, 1);
  assert.equal(second.serial, 2);
  assert.equal(first.brand_unique_code, '1-000001');
  assert.equal(second.brand_unique_code, '2-000002');
  assert.notEqual(first.brand_unique_code, second.brand_unique_code);
});

test('create rejects a case-insensitive duplicate name', async () => {
  const env = makeEnv();
  const first = await handleBrandRoutes(request('/api/brands', 'POST', form('Duplicate')), env, auth);
  assert.equal(first.status, 202);
  const duplicate = await handleBrandRoutes(request('/api/brands', 'POST', form(' duplicate ')), env, auth);
  assert.equal(duplicate.status, 409);
  assert.equal(env.queueEvents.length, 1);
});

test('update increments the KV version and preserves stable IDs without touching Neon', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(request('/api/brands', 'POST', form('Before')), env, auth);
  const { brand } = await created.json();
  const key = `brand:${CLIENT_ID}:${brand.id}`;
  const stored = await env.BRAND_KV.get(key, 'json');
  stored.status = 'completed';
  stored.db_id = brand.id;
  await env.BRAND_KV.put(key, JSON.stringify(stored));

  const response = await handleBrandRoutes(request(`/api/brands/${brand.id}`, 'PUT', form('After')), env, auth);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.brand.name, 'After');
  assert.equal(result.brand.version, 2);
  assert.equal(result.brand.id, brand.id);
  assert.equal(result.brand.api_key, brand.api_key);
  assert.equal(result.brand.serial, brand.serial);
  assert.equal(result.brand.brand_unique_code, brand.brand_unique_code);
  assert.equal(env.queueEvents.length, 1);
  const after = await env.BRAND_KV.get(key, 'json');
  assert.equal(after.name, 'After');
  assert.equal(after.version, 2);
});

test('server repeats the Personal MFS verification validation', async () => {
  const env = makeEnv();
  const response = await handleBrandRoutes(request('/api/brands', 'POST', {
    ...form('Invalid'),
    personal_api: true,
    redirect_links: { verify_trx_id: false, verify_phone: false },
  }), env, auth);
  assert.equal(response.status, 400);
  assert.equal(env.queueEvents.length, 0);
});
