import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleSyncCache, SYNC_CACHE_PATH } from '../src/sync-cache.js';

const SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const OTHER_SECRET = 'another-unit-test-secret-with-32-chars-ok';
const HOST = 'shop.example.com';
const URL_UNDER_TEST = `https://socialagent.site${SYNC_CACHE_PATH}`;

function signJwt(payload, secret = SECRET) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function validToken(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    iss: 'social-agent',
    sub: 'owner@example.com',
    jti: 'jti-1',
    iat: now,
    exp: now + 3600,
    ...overrides,
  });
}

function makeKv(records = {}) {
  const store = new Map(
    Object.entries(records).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
  );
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

function makeEnv(records = {}) {
  return {
    JWT_Secret: SECRET,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(records),
  };
}

function post(body, { token = validToken(), headers = {} } = {}) {
  return new Request(URL_UNDER_TEST, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('sync-cache: only POST is allowed', async () => {
  const response = await handleSyncCache(new Request(URL_UNDER_TEST), makeEnv());
  assert.equal(response.status, 405);
});

test('sync-cache: missing token -> 401', async () => {
  const response = await handleSyncCache(post({ hostname: HOST }, { token: null }), makeEnv());
  assert.equal(response.status, 401);
});

test('sync-cache: token signed with another secret -> 401', async () => {
  const now = Math.floor(Date.now() / 1000);
  const foreign = signJwt({ iss: 'social-agent', sub: 'owner@example.com', jti: 'jti-1', exp: now + 3600 }, OTHER_SECRET);
  const response = await handleSyncCache(post({ hostname: HOST }, { token: foreign }), makeEnv());
  assert.equal(response.status, 401);
});

test('sync-cache: expired token -> 401', async () => {
  const now = Math.floor(Date.now() / 1000);
  const expired = validToken({ exp: now - 10 });
  const response = await handleSyncCache(post({ hostname: HOST }, { token: expired }), makeEnv());
  assert.equal(response.status, 401);
});

test('sync-cache: missing JWT_Secret -> 503', async () => {
  const env = makeEnv();
  delete env.JWT_Secret;
  const response = await handleSyncCache(post({ hostname: HOST }), env);
  assert.equal(response.status, 503);
});

test('sync-cache: upserts hostname records and preserves existing fields', async () => {
  const env = makeEnv({
    [HOST]: {
      hostname: HOST,
      brand_unique_code: '12-000012',
      status: 'on',
      origin_url: 'https://origin.example.net',
      custom_flag: 'keep-me',
    },
  });

  const response = await handleSyncCache(
    post({
      entries: [
        {
          hostname: 'Shop.Example.com',
          brand_unique_code: '12-000012',
          status: 'off',
          capi: { meta: { pixel_id: '123', access_token: 'token' } },
        },
        { hostname: 'second.example.com', brand_unique_code: '12-000013', status: 'on' },
      ],
    }),
    env,
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual({ ok: body.ok, synced: body.synced, deleted: body.deleted }, { ok: true, synced: 2, deleted: 0 });

  const first = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(HOST));
  assert.equal(first.hostname, HOST);
  assert.equal(first.status, 'off');
  assert.equal(first.origin_url, 'https://origin.example.net');
  assert.equal(first.custom_flag, 'keep-me');
  assert.deepEqual(first.capi, { meta: { pixel_id: '123', access_token: 'token' } });
  assert.ok(typeof first.updated_at === 'string');

  const second = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get('second.example.com'));
  assert.equal(second.brand_unique_code, '12-000013');
  assert.equal(second.status, 'on');
});

test('sync-cache: deletes records', async () => {
  const env = makeEnv({ [HOST]: { hostname: HOST, brand_unique_code: '12-000012', status: 'on' } });
  const response = await handleSyncCache(post({ entries: [{ hostname: HOST, delete: true }] }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.deleted, 1);
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(HOST), false);
});

test('sync-cache: invalid hostname / brand code is skipped, not written', async () => {
  const env = makeEnv();
  const response = await handleSyncCache(
    post({ entries: [{ hostname: 'not a host', brand_unique_code: '12-000012' }, { hostname: 'ok.example.com' }] }),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.synced, 0);
  assert.equal(body.skipped.length, 2);
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.size, 0);
});

test('sync-cache: invalid JSON / empty payload -> 400', async () => {
  assert.equal((await handleSyncCache(post('{not-json'), makeEnv())).status, 400);
  assert.equal((await handleSyncCache(post({}), makeEnv())).status, 400);
});

test('sync-cache: session cookie is accepted like a Bearer token', async () => {
  const env = makeEnv();
  const response = await handleSyncCache(
    post({ hostname: HOST, brand_unique_code: '12-000012' }, {
      token: null,
      headers: { cookie: `session=${validToken()}` },
    }),
    env,
  );
  assert.equal(response.status, 200);
  assert.ok(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(HOST));
});
