import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleCreateSite } from '../middle-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';
import { handleRequest } from '../gateway-worker/src/index.js';

const ACCOUNT_1 = 'fb351b8bac2c238f7705938e9ca75f71';
const ZONE_1 = '11111111111111111111111111111111';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const TOKEN = 'test-api-token-with-more-than-20-chars';
const CLIENT = 'client-rsg';
const BRAND = 'brand-rsg';
const BRAND_CODE = '12-000950';
const SUB_HOST = 'rsg.socialagent.site';
const WORKER_DEV_SUB = 'socialagent-pool';
const EXPECTED_WORKER_URL = `https://nc-${BRAND_CODE}.${WORKER_DEV_SUB}.workers.dev`;

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt() {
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

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function makeBrandSeed() {
  return {
    [`brand:${CLIENT}:${BRAND}`]: JSON.stringify({
      id: BRAND,
      client_id: CLIENT,
      name: 'RSG Store',
      brand_unique_code: BRAND_CODE,
    }),
    [`brand:${BRAND_CODE}`]: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      client_id: CLIENT,
      brand_id: BRAND,
      name: 'RSG Store',
      status: 'on',
    }),
  };
}

function createSiteRequest(body) {
  return new Request('https://nc-middle.example/api/nc/sites/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
    body: JSON.stringify(body),
  });
}

function saveSettingsRequest(body) {
  return new Request('https://socialagent.site/api/site/write/settings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'sa-section',
      origin: 'https://socialagent.site',
      authorization: `Bearer ${authJwt()}`,
    },
    body: JSON.stringify(body),
  });
}

test('handleCreateSite writes mode: "nocode" and client_worker_url on 201 and refreshes them on 409', async () => {
  const serviceKv = makeKv();
  const env = {
    NC_POOL_STATE_KV: makeKv(),
    BRAND_KV: makeKv(makeBrandSeed()),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    JWT_Secret: JWT_SECRET,
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CF_WORKERS_DEV_SUBDOMAIN: WORKER_DEV_SUB,
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/workers/routes')) {
      return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'route-rsg' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
  };
  try {
    const created = await handleCreateSite(createSiteRequest({
      brand_unique_code: BRAND_CODE,
      subdomain: 'rsg',
      site_type: 'ecommerce',
      siteName: 'RSG Store',
    }), env);
    assert.equal(created.status, 201);

    const bareRecord = JSON.parse(serviceKv.store.get(SUB_HOST));
    assert.equal(bareRecord.mode, 'nocode');
    assert.equal(bareRecord.site_mode, 'nocode');
    assert.equal(bareRecord.client_worker_url, EXPECTED_WORKER_URL);

    const subInternal = JSON.parse(serviceKv.store.get(`section:site:subdomain:${SUB_HOST}`));
    assert.equal(subInternal.mode, 'nocode');
    assert.equal(subInternal.site_mode, 'nocode');
    assert.equal(subInternal.client_worker_url, EXPECTED_WORKER_URL);

    // Simulate a stale bare record missing mode / client_worker_url, then re-run handleCreateSite (409).
    await serviceKv.put(SUB_HOST, JSON.stringify({
      hostname: SUB_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
    }));
    await serviceKv.delete(`section:site:subdomain:${SUB_HOST}`);

    const duplicate = await handleCreateSite(createSiteRequest({
      brand_unique_code: BRAND_CODE,
      subdomain: 'rsg',
      site_type: 'ecommerce',
      siteName: 'RSG Store',
    }), env);
    assert.equal(duplicate.status, 409);

    const repairedBare = JSON.parse(serviceKv.store.get(SUB_HOST));
    assert.equal(repairedBare.mode, 'nocode');
    assert.equal(repairedBare.site_mode, 'nocode');
    assert.equal(repairedBare.client_worker_url, EXPECTED_WORKER_URL);

    const repairedSub = JSON.parse(serviceKv.store.get(`section:site:subdomain:${SUB_HOST}`));
    assert.equal(repairedSub.mode, 'nocode');
    assert.equal(repairedSub.site_mode, 'nocode');
    assert.equal(repairedSub.client_worker_url, EXPECTED_WORKER_URL);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('syncHostRegistries always writes mode: "nocode" and never clobbers nocode/client_worker_url to external_site', async () => {
  const kv = makeKv(makeBrandSeed());
  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: kv,
    JWT_Secret: JWT_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
  };

  // 1. Settings save BEFORE handleCreateSite must still write mode: "nocode" + client_worker_url on bare subdomain.
  const firstSave = await siteWrite.fetch(saveSettingsRequest({
    brand_id: BRAND,
    site_name: 'RSG Store',
    subdomain: SUB_HOST,
    site_type: 'ecommerce',
  }), env);
  assert.equal(firstSave.status, 200);

  const initialBare = JSON.parse(kv.store.get(SUB_HOST));
  assert.equal(initialBare.mode, 'nocode');
  assert.equal(initialBare.site_mode, 'nocode');
  assert.equal(initialBare.client_worker_url, `https://${SUB_HOST}`);

  const initialSubInternal = JSON.parse(kv.store.get(`section:site:subdomain:${SUB_HOST}`));
  assert.equal(initialSubInternal.mode, 'nocode');
  assert.equal(initialSubInternal.client_worker_url, `https://${SUB_HOST}`);

  // 2. Once handleCreateSite populates a dedicated client_worker_url, saving settings again must preserve it.
  await kv.put(SUB_HOST, JSON.stringify({
    ...initialBare,
    mode: 'nocode',
    site_mode: 'nocode',
    client_worker_url: EXPECTED_WORKER_URL,
  }));

  const secondSave = await siteWrite.fetch(saveSettingsRequest({
    brand_id: BRAND,
    site_name: 'RSG Store Updated',
    subdomain: SUB_HOST,
    domain: 'shop.rsg.example',
    site_mode: 'external_site',
    origin_url: 'https://wp.rsg.example',
  }), env);
  assert.equal(secondSave.status, 200);

  const preservedSubBare = JSON.parse(kv.store.get(SUB_HOST));
  assert.equal(preservedSubBare.mode, 'nocode');
  assert.equal(preservedSubBare.site_mode, 'nocode');
  assert.equal(preservedSubBare.client_worker_url, EXPECTED_WORKER_URL);

  const preservedSubInternal = JSON.parse(kv.store.get(`section:site:subdomain:${SUB_HOST}`));
  assert.equal(preservedSubInternal.mode, 'nocode');
  assert.equal(preservedSubInternal.client_worker_url, EXPECTED_WORKER_URL);

  // Custom domain still honors external_site mode independently.
  const customBare = JSON.parse(kv.store.get('shop.rsg.example'));
  assert.equal(customBare.mode, 'external_site');
  assert.equal(customBare.origin_url, 'https://wp.rsg.example/');
});

test('gatewayworker routes {sub}.socialagent.site with mode: "nocode" to clientWorkerUrl instead of Origin Not Configured', async () => {
  const serviceKv = makeKv({
    [SUB_HOST]: JSON.stringify({
      hostname: SUB_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      site_mode: 'nocode',
      client_worker_url: EXPECTED_WORKER_URL,
    }),
  });
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (req) => {
    calls.push({ url: req.url, headers: new Headers(req.headers) });
    return new Response('<html><body>RSG Client Worker</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  };
  try {
    const res = await handleRequest(new Request(`https://${SUB_HOST}/shop?ref=test`), env, {});
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /RSG Client Worker/);
    assert.doesNotMatch(body, /Origin Not Configured/);
    assert.equal(calls.length, 1);
    const upstream = new URL(calls[0].url);
    assert.equal(upstream.origin, EXPECTED_WORKER_URL);
    assert.equal(upstream.pathname, '/shop');
    assert.equal(upstream.search, '?ref=test');
    assert.equal(calls[0].headers.get('x-brand-code'), BRAND_CODE);
    assert.equal(calls[0].headers.get('x-forwarded-host'), SUB_HOST);
  } finally {
    globalThis.fetch = origFetch;
  }
});
