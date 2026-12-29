import test from 'node:test';
import assert from 'node:assert/strict';
import { handleBrandRoutes } from '../src/brand.js';

const CLIENT_ID = '00000000-0000-4000-8000-000000000001';
const DB_ID = '00000000-0000-4000-8000-000000000099';
const PUBLIC_BASE = 'https://brand-assets.socialagent.site';

function makeEnv() {
  const values = new Map();
  const queueEvents = [];
  const logoObjects = new Map();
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
      delete: async (key) => values.delete(key),
      list: async ({ prefix }) => ({
        keys: [...values.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      }),
    },
    BRAND_LOGOS: {
      put: async (key, bytes, options) => logoObjects.set(key, { bytes: [...new Uint8Array(bytes)], options }),
      get: async (key) => logoObjects.get(key) || null,
      delete: async (key) => logoObjects.delete(key),
    },
    BRAND_LOGO_PUBLIC_BASE_URL: PUBLIC_BASE,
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
    logoObjects,
  };
  Object.defineProperty(env, 'brandconsumetoneon', {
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

function form(name, logoUrl = '') {
  return {
    name,
    website_url: 'https://store.example',
    logo_url: logoUrl,
    support_email: 'help@example.com',
    personal_api: false,
    merchant_api: true,
    international_api: false,
    redirect_links: { allow_telegram: true, allow_drive: true },
  };
}

async function completePendingCreate(env, brand) {
  const pendingKey = `brand-request:${CLIENT_ID}:${brand.request_id}`;
  const pending = await env.BRAND_KV.get(pendingKey, 'json');
  const completed = { ...pending, id: DB_ID, db_id: DB_ID, status: 'completed' };
  await env.BRAND_KV.put(`brand:${CLIENT_ID}:${DB_ID}`, JSON.stringify(completed));
  return completed;
}

test('create stages a request ID, not a Brand ID, and queues exactly version 1', async () => {
  const env = makeEnv();
  const response = await handleBrandRoutes(request('/api/brands', 'POST', form('First')), env, auth);
  const result = await response.json();
  assert.equal(response.status, 202);
  assert.equal(result.brand.status, 'processing');
  assert.equal(result.brand.id, null);
  assert.match(result.brand.request_id, /^[0-9a-f-]{36}$/i);
  assert.equal(result.brand.serial, 1);
  assert.equal(result.brand.brand_code, '000001');
  assert.equal(result.brand.brand_unique_code, '1-000001');
  assert.match(result.brand.api_key, /^pk_live_/);
  assert.match(result.brand.webhook_secret, /^whsec_/);
  assert.equal(env.queueEvents.length, 1);
  assert.equal(env.queueEvents[0].suffix, '00');
  assert.deepEqual(env.queueEvents[0].event, {
    type: 'brand.create',
    client_id: CLIENT_ID,
    request_id: result.brand.request_id,
    version: 1,
    queued_at: result.brand.created_at,
  });
  const stored = await env.BRAND_KV.get(`brand-request:${CLIENT_ID}:${result.brand.request_id}`, 'json');
  assert.equal(stored.status, 'processing');
  assert.equal(stored.brand_unique_code, '1-000001');
  assert.equal(stored.client_id, CLIENT_ID);
});

test('serials are global across clients and composite codes remain globally distinct', async () => {
  const env = makeEnv();
  const otherClient = { payload: { client_id: '00000000-0000-4000-8000-000000000002' } };
  const firstResponse = await handleBrandRoutes(request('/api/brands', 'POST', form('Client One')), env, auth);
  const secondResponse = await handleBrandRoutes(request('/api/brands', 'POST', form('Client Two')), env, otherClient);
  const first = (await firstResponse.json()).brand;
  const second = (await secondResponse.json()).brand;
  assert.equal(first.serial, 1);
  assert.equal(second.serial, 2);
  assert.equal(first.brand_unique_code, '1-000001');
  assert.equal(second.brand_unique_code, '2-000002');
  assert.notEqual(first.brand_unique_code, second.brand_unique_code);
});

test('create uploads to the stable public object path derived from the composite code', async () => {
  const env = makeEnv();
  const logo = 'data:image/png;base64,Zm9v';
  const response = await handleBrandRoutes(request('/api/brands', 'POST', form('With logo', logo)), env, auth);
  const { brand } = await response.json();
  const objectKey = 'brands/1-000001/logo';
  assert.equal(brand.logo_url, `${PUBLIC_BASE}/${objectKey}`);
  assert.deepEqual([...env.logoObjects.keys()], [objectKey]);
  assert.equal(env.logoObjects.get(objectKey).options.httpMetadata.contentType, 'image/png');
  assert.equal(env.logoObjects.get(objectKey).options.httpMetadata.cacheControl, 'public, max-age=0, must-revalidate');
});

test('create rejects a case-insensitive duplicate name within the same client', async () => {
  const env = makeEnv();
  const first = await handleBrandRoutes(request('/api/brands', 'POST', form('Duplicate')), env, auth);
  assert.equal(first.status, 202);
  const duplicate = await handleBrandRoutes(request('/api/brands', 'POST', form(' duplicate ')), env, auth);
  assert.equal(duplicate.status, 409);
  assert.equal(env.queueEvents.length, 1);
});

test('updates increment the KV version only and replace a logo at the same object key', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(request('/api/brands', 'POST', form('Before', 'data:image/png;base64,Zm9v')), env, auth);
  const { brand } = await created.json();
  const pending = await env.BRAND_KV.get(`brand-request:${CLIENT_ID}:${brand.request_id}`, 'json');
  const completed = { ...pending, id: DB_ID, db_id: DB_ID, status: 'completed' };
  const key = `brand:${CLIENT_ID}:${DB_ID}`;
  await env.BRAND_KV.put(key, JSON.stringify(completed));

  const response = await handleBrandRoutes(
    request(`/api/brands/${DB_ID}`, 'PUT', form('After', 'data:image/webp;base64,YmFy')),
    env,
    auth,
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.brand.name, 'After');
  assert.equal(result.brand.version, 2);
  assert.equal(result.brand.id, DB_ID);
  assert.equal(result.brand.api_key, brand.api_key);
  assert.equal(result.brand.serial, brand.serial);
  assert.equal(result.brand.brand_unique_code, brand.brand_unique_code);
  assert.equal(result.brand.logo_url, `${PUBLIC_BASE}/brands/1-000001/logo`);
  assert.equal(env.queueEvents.length, 1);
  assert.deepEqual([...env.logoObjects.keys()], ['brands/1-000001/logo']);
  assert.equal(env.logoObjects.get('brands/1-000001/logo').options.httpMetadata.contentType, 'image/webp');
  const after = await env.BRAND_KV.get(key, 'json');
  assert.equal(after.name, 'After');
  assert.equal(after.version, 2);
  assert.equal(after.client_id, CLIENT_ID);
});

test('an update can derive the code-based logo key when no image key exists yet', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(request('/api/brands', 'POST', form('No logo')), env, auth);
  const { brand } = await created.json();
  const pending = await env.BRAND_KV.get(`brand-request:${CLIENT_ID}:${brand.request_id}`, 'json');
  const key = `brand:${CLIENT_ID}:${DB_ID}`;
  await env.BRAND_KV.put(key, JSON.stringify({ ...pending, id: DB_ID, status: 'completed' }));

  const response = await handleBrandRoutes(
    request(`/api/brands/${DB_ID}`, 'PUT', form('Now has logo', 'data:image/jpeg;base64,YWJj')),
    env,
    auth,
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.brand.logo_url, `${PUBLIC_BASE}/brands/1-000001/logo`);
  assert.equal((await env.BRAND_KV.get(key, 'json')).logo_key, 'brands/1-000001/logo');
});

test('update rejects a duplicate brand name for the same client without queuing', async () => {
  const env = makeEnv();
  const first = await handleBrandRoutes(request('/api/brands', 'POST', form('First')), env, auth);
  const second = await handleBrandRoutes(request('/api/brands', 'POST', form('Second')), env, auth);
  const firstBrand = (await first.json()).brand;
  const secondBrand = (await second.json()).brand;
  const firstPending = await env.BRAND_KV.get(`brand-request:${CLIENT_ID}:${firstBrand.request_id}`, 'json');
  const secondPending = await env.BRAND_KV.get(`brand-request:${CLIENT_ID}:${secondBrand.request_id}`, 'json');
  await env.BRAND_KV.put(`brand:${CLIENT_ID}:${DB_ID}`, JSON.stringify({ ...firstPending, id: DB_ID, status: 'completed' }));
  const secondDbId = '00000000-0000-4000-8000-000000000098';
  await env.BRAND_KV.put(`brand:${CLIENT_ID}:${secondDbId}`, JSON.stringify({ ...secondPending, id: secondDbId, status: 'completed' }));

  const response = await handleBrandRoutes(
    request(`/api/brands/${secondDbId}`, 'PUT', form('First')),
    env,
    auth,
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).message, 'A brand with this name already exists.');
  assert.equal(env.queueEvents.length, 2);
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

test('DELETE /api/brands/requests/:requestId removes a failed request and its R2 logo (KV-only)', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(
    request('/api/brands', 'POST', form('Failed Brand', 'data:image/png;base64,Zm9v')),
    env,
    auth,
  );
  const { brand } = await created.json();
  const reqKey = `brand-request:${CLIENT_ID}:${brand.request_id}`;
  const stored = await env.BRAND_KV.get(reqKey, 'json');
  await env.BRAND_KV.put(reqKey, JSON.stringify({ ...stored, status: 'failed', error: 'DB timeout' }));
  assert.equal(env.logoObjects.has('brands/1-000001/logo'), true);

  const response = await handleBrandRoutes(
    request(`/api/brands/requests/${brand.request_id}`, 'DELETE'),
    env,
    auth,
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result, { ok: true, deleted_request_id: brand.request_id });
  assert.equal(await env.BRAND_KV.get(reqKey, 'json'), null);
  assert.equal(env.logoObjects.has('brands/1-000001/logo'), false);
});

test('DELETE /api/brands/:brandId removes a completed brand from KV and R2 without touching Neon', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(
    request('/api/brands', 'POST', form('Ready Brand', 'data:image/webp;base64,YmFy')),
    env,
    auth,
  );
  const { brand } = await created.json();
  await completePendingCreate(env, brand);
  const brandKey = `brand:${CLIENT_ID}:${DB_ID}`;
  assert.ok(await env.BRAND_KV.get(brandKey, 'json'));
  assert.equal(env.logoObjects.has('brands/1-000001/logo'), true);

  const response = await handleBrandRoutes(
    request(`/api/brands/${DB_ID}`, 'DELETE'),
    env,
    auth,
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result, { ok: true, deleted_id: DB_ID });
  assert.equal(await env.BRAND_KV.get(brandKey, 'json'), null);
  assert.equal(env.logoObjects.has('brands/1-000001/logo'), false);
});

test('DELETE /api/brands/:brandId falls back to deleting a failed brand-request record only', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(
    request('/api/brands', 'POST', form('Fallback Failed')),
    env,
    auth,
  );
  const { brand } = await created.json();
  const reqKey = `brand-request:${CLIENT_ID}:${brand.request_id}`;
  const stored = await env.BRAND_KV.get(reqKey, 'json');
  await env.BRAND_KV.put(reqKey, JSON.stringify({ ...stored, status: 'failed' }));

  const response = await handleBrandRoutes(
    request(`/api/brands/${brand.request_id}`, 'DELETE'),
    env,
    auth,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, deleted_id: brand.request_id });
  assert.equal(await env.BRAND_KV.get(reqKey, 'json'), null);
});

test('DELETE returns 409 while brand or request is processing', async () => {
  const env = makeEnv();
  const created = await handleBrandRoutes(request('/api/brands', 'POST', form('Busy Brand')), env, auth);
  const { brand } = await created.json();
  const reqKey = `brand-request:${CLIENT_ID}:${brand.request_id}`;

  const reqDelete = await handleBrandRoutes(request(`/api/brands/requests/${brand.request_id}`, 'DELETE'), env, auth);
  assert.equal(reqDelete.status, 409);
  assert.equal((await reqDelete.json()).message, 'Wait for Brand creation to finish before deleting.');
  assert.ok(await env.BRAND_KV.get(reqKey, 'json'));

  const idFallbackDelete = await handleBrandRoutes(request(`/api/brands/${brand.request_id}`, 'DELETE'), env, auth);
  assert.equal(idFallbackDelete.status, 409);

  const stored = await env.BRAND_KV.get(reqKey, 'json');
  await env.BRAND_KV.put(`brand:${CLIENT_ID}:${DB_ID}`, JSON.stringify({ ...stored, id: DB_ID, status: 'processing' }));
  const brandDelete = await handleBrandRoutes(request(`/api/brands/${DB_ID}`, 'DELETE'), env, auth);
  assert.equal(brandDelete.status, 409);
  assert.ok(await env.BRAND_KV.get(`brand:${CLIENT_ID}:${DB_ID}`, 'json'));
});

test('DELETE enforces cross-tenant 404 protection and includes DELETE in Allow header', async () => {
  const env = makeEnv();
  const otherClient = { payload: { client_id: '00000000-0000-4000-8000-000000000002' } };
  const created = await handleBrandRoutes(request('/api/brands', 'POST', form('Private Brand')), env, auth);
  const { brand } = await created.json();
  const reqKey = `brand-request:${CLIENT_ID}:${brand.request_id}`;
  const stored = await env.BRAND_KV.get(reqKey, 'json');
  await env.BRAND_KV.put(reqKey, JSON.stringify({ ...stored, status: 'failed' }));
  await env.BRAND_KV.put(`brand:${CLIENT_ID}:${DB_ID}`, JSON.stringify({ ...stored, id: DB_ID, status: 'completed' }));

  const crossReq = await handleBrandRoutes(request(`/api/brands/requests/${brand.request_id}`, 'DELETE'), env, otherClient);
  assert.equal(crossReq.status, 404);
  assert.ok(await env.BRAND_KV.get(reqKey, 'json'));

  const crossBrand = await handleBrandRoutes(request(`/api/brands/${DB_ID}`, 'DELETE'), env, otherClient);
  assert.equal(crossBrand.status, 404);
  assert.ok(await env.BRAND_KV.get(`brand:${CLIENT_ID}:${DB_ID}`, 'json'));

  const badMethod = await handleBrandRoutes(request(`/api/brands/${DB_ID}`, 'PATCH'), env, auth);
  assert.equal(badMethod.status, 405);
  assert.match(badMethod.headers.get('allow') || '', /\bDELETE\b/);

  const badReqMethod = await handleBrandRoutes(request(`/api/brands/requests/${brand.request_id}`, 'GET'), env, auth);
  assert.equal(badReqMethod.status, 405);
  assert.match(badReqMethod.headers.get('allow') || '', /\bDELETE\b/);
});
