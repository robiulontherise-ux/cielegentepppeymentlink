// No-Code Custom Domain: the free subdomain is never touched and `brand_serial`
// (`brand_unique_code` + `serial`) never changes when a custom domain is attached,
// replaced or detached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleCreateSite,
  handleAttachDomain,
  handleDetachDomain,
  handleDomainStatus,
} from '../middle-worker/src/index.js';

const ACCOUNT_1 = 'fb351b8bac2c238f7705938e9ca75f71';
const ZONE_1 = '11111111111111111111111111111111';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const TOKEN = 'test-api-token-with-more-than-20-chars';
const OWNER = 'owner@example.com';
const BRAND = 'b1042';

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

function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key) => (store.has(key) ? store.get(key) : null),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

function makeEnv() {
  return {
    NC_POOL_STATE_KV: makeKv(),
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    JWT_Secret: JWT_SECRET,
    ACCOUNT_WORKER_LIMIT: '500',
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CF_WORKERS_DEV_SUBDOMAIN: 'socialagent-pool',
  };
}

function installFetchStub() {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: String(init.method || 'GET'), init });
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: `route-${calls.length}` } }) };
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

function jsonRequest(path, body) {
  return new Request(`https://nc-middle.example${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
    body: JSON.stringify(body),
  });
}

function siteRecord(env) {
  return JSON.parse(env.NC_POOL_STATE_KV.store.get(`nc:pool:site:${BRAND}`));
}

function hostRecord(env, hostname) {
  const raw = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(hostname);
  return raw ? JSON.parse(raw) : null;
}

async function createSite(env) {
  const response = await handleCreateSite(jsonRequest('/api/nc/sites/create', {
    brand_unique_code: BRAND,
    subdomain: 'demo-shop',
    siteName: 'Demo Shop',
  }), env);
  return { response, body: await response.json() };
}

async function attach(env, hostname) {
  const response = await handleAttachDomain(jsonRequest('/api/nc/domains/attach', {
    brand_unique_code: BRAND,
    hostname,
    cf_zone_id: ZONE_1,
    route_type: 'route',
  }), env);
  return { response, body: await response.json() };
}

async function detach(env, hostname) {
  const response = await handleDetachDomain(jsonRequest('/api/nc/domains/detach', {
    brand_unique_code: BRAND,
    hostname,
  }), env);
  return { response, body: await response.json() };
}

test('the free subdomain and brand_serial survive attach / replace / detach', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const created = await createSite(env);
    assert.equal(created.response.status, 201);

    const original = siteRecord(env);
    const freeSubdomain = original.subdomain;
    assert.equal(freeSubdomain, 'demo-shop.socialagent.site');
    assert.equal(original.brand_unique_code, BRAND);
    assert.equal(original.serial, 51);
    assert.deepEqual(original.custom_domains, []);

    // 1. Attach a custom domain: the free subdomain stays and serial/brand never move.
    const first = await attach(env, 'shop.example.com');
    assert.equal(first.response.status, 200);
    assert.equal(first.body.hostname, 'shop.example.com');
    let site = siteRecord(env);
    assert.deepEqual(site.custom_domains, ['shop.example.com']);
    assert.equal(site.subdomain, freeSubdomain, 'the free subdomain is kept alongside the custom domain');
    assert.equal(site.serial, 51, 'brand_serial must not change');
    assert.equal(site.brand_unique_code, BRAND);
    assert.equal(site.worker_name, original.worker_name);
    assert.equal(hostRecord(env, 'shop.example.com').brand_unique_code, BRAND);
    assert.ok(hostRecord(env, freeSubdomain), 'the free subdomain keeps its routing record');

    // 2. Add a second domain while keeping the first (no serial change).
    assert.equal((await attach(env, 'shop2.example.com')).response.status, 200);
    site = siteRecord(env);
    assert.deepEqual(site.custom_domains, ['shop.example.com', 'shop2.example.com']);
    assert.equal(site.serial, 51);
    assert.equal(site.subdomain, freeSubdomain);

    // 3. Replace a custom domain later: detach the old one, keep the serial/brand.
    assert.equal((await detach(env, 'shop.example.com')).response.status, 200);
    site = siteRecord(env);
    assert.deepEqual(site.custom_domains, ['shop2.example.com']);
    assert.equal(site.serial, 51);
    assert.equal(site.subdomain, freeSubdomain);
    assert.equal(hostRecord(env, 'shop.example.com'), null, 'the replaced hostname is unregistered');
    assert.ok(hostRecord(env, freeSubdomain), 'the free subdomain still resolves');

    // 4. Swap in a brand-new domain without touching brand_serial.
    assert.equal((await attach(env, 'new.example.com')).response.status, 200);
    assert.equal((await detach(env, 'shop2.example.com')).response.status, 200);
    site = siteRecord(env);
    assert.deepEqual(site.custom_domains, ['new.example.com']);
    assert.equal(site.serial, 51);
    assert.equal(site.brand_unique_code, BRAND);
    assert.equal(site.worker_name, original.worker_name);
    assert.equal(site.account_slot, original.account_slot);
    assert.ok(hostRecord(env, 'new.example.com'));
    assert.equal(hostRecord(env, 'shop2.example.com'), null);

    // 5. Status endpoint reports the free subdomain and the custom domain together.
    const statusUrl = new URL(`https://nc-middle.example/api/nc/domains/status?brand_unique_code=${BRAND}`);
    const statusResponse = await handleDomainStatus(
      new Request(statusUrl.href, { headers: { authorization: `Bearer ${authJwt()}` } }),
      env,
      statusUrl,
    );
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json();
    assert.equal(status.subdomain, freeSubdomain);
    assert.deepEqual(status.custom_domains, ['new.example.com']);
  } finally {
    stub.restore();
  }
});
