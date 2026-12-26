import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleCustomHostname } from '../middle-worker/src/index.js';
import {
  buildCreateCustomHostnameRequest,
  buildLookupCustomHostnameRequest,
  normalizeHostname,
  summarizeCustomHostname,
} from '../middle-worker/src/custom-hostname.js';

const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const OWNER = 'owner@example.com';
const BRAND = '12-000900';
const ZONE = '11111111111111111111111111111111';
const TOKEN = 'cf-custom-hostname-token';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: OWNER, email: OWNER, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-1' });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return { keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

function makeEnv(overrides = {}) {
  const pool = makeKv({
    [`nc:pool:site:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND,
      owner_email: OWNER,
      status: 'on',
      subdomain: 'demo.socialagent.site',
      custom_domains: [],
    }),
  });
  return {
    NC_POOL_STATE_KV: pool,
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    JWT_Secret: JWT_SECRET,
    MAIN_ZONE_ID: ZONE,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CUSTOM_HOSTNAME_ORIGIN: 'cname.socialagent.site',
    ...overrides,
  };
}

function request(body) {
  return new Request('https://nc-middle.example/api/nc/custom-hostname', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': BRAND,
    },
    body: JSON.stringify(body),
  });
}

test('custom hostname helpers normalise and build the Cloudflare API requests', () => {
  assert.equal(normalizeHostname('https://Shop.Example.com/path'), 'shop.example.com');
  assert.equal(normalizeHostname('shop.example.com:443'), 'shop.example.com');
  assert.equal(normalizeHostname('not a host'), '');

  const create = buildCreateCustomHostnameRequest({ zoneId: ZONE, token: TOKEN, hostname: 'shop.example.com' });
  assert.equal(create.ok, true);
  assert.match(create.url, new RegExp(`/zones/${ZONE}/custom_hostnames$`));
  assert.equal(create.init.method, 'POST');
  assert.match(create.init.body, /shop\.example\.com/);

  const lookup = buildLookupCustomHostnameRequest({ zoneId: ZONE, token: TOKEN, hostname: 'shop.example.com' });
  assert.match(lookup.url, /custom_hostnames\?hostname=shop\.example\.com/);

  assert.deepEqual(
    summarizeCustomHostname({ success: true, result: { id: 'ch_1', hostname: 'shop.example.com', status: 'active', ssl: { status: 'active' } } }),
    { hostname_id: 'ch_1', hostname: 'shop.example.com', status: 'active', ssl_status: 'active', is_active: true },
  );
  assert.equal(summarizeCustomHostname({ result: [{ id: 'ch_2', hostname: 'a.example.com', status: 'pending', ssl: { status: 'pending' } }] }).is_active, false);
});

test('create calls the Cloudflare API and stores the hostname + SSL status in KV', async () => {
  const env = makeEnv();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({
      success: true,
      result: { id: 'ch_100', hostname: 'shop.example.com', status: 'active', ssl: { status: 'active' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const response = await handleCustomHostname(request({ action: 'create', hostname: 'shop.example.com' }), env);
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.hostname_id, 'ch_100');
    assert.equal(body.ssl_status, 'active');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /custom_hostnames$/);
    assert.match(calls[0].init.headers.authorization, /Bearer cf-custom-hostname-token/);
    const record = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('shop.example.com'));
    assert.equal(record.brand_unique_code, BRAND);
    assert.equal(record.custom_hostname_id, 'ch_100');
    assert.equal(record.ssl_status, 'active');
    assert.equal(record.origin, 'cname.socialagent.site');
    assert.equal(record.status, 'on');
  } finally {
    globalThis.fetch = originalFetch;
  }

test('sync_brand writes the KV record without calling Cloudflare', async () => {
  const env = makeEnv();
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}'); };
  try {
    const response = await handleCustomHostname(request({
      action: 'sync_brand',
      hostname: 'shop.example.com',
      hostname_id: 'ch_1',
      status: 'active',
      ssl_status: 'active',
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).synced, true);
    assert.equal(called, false);
    const record = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('shop.example.com'));
    assert.equal(record.ssl_status, 'active');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a missing Cloudflare token returns a clean setup state (no crash)', async () => {
  const env = makeEnv({ CF_ACCOUNT_1_TOKEN: '' });
  const response = await handleCustomHostname(request({ action: 'create', hostname: 'shop.example.com' }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.configured, false);
  assert.equal(body.state, 'clean_setup');
  assert.deepEqual(body.required_env, ['CF_CUSTOM_HOSTNAME_ZONE_ID', 'CF_CUSTOM_HOSTNAME_TOKEN']);
});

});
