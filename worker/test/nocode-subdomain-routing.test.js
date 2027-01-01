import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleCreateSite, handleGetSite, handleRedeploySite } from '../middle-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';
import siteRead from '../site-read-worker/src/index.js';
import { handleRequest } from '../gateway-worker/src/index.js';
import clientWorker from '../nocode-client-worker/src/index.js';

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
    assert.equal(bareRecord.subdomain, SUB_HOST);
    assert.equal(bareRecord.custom_domain, '');
    assert.equal(bareRecord.client_worker_url, EXPECTED_WORKER_URL);

    const subInternal = JSON.parse(serviceKv.store.get(`section:site:subdomain:${SUB_HOST}`));
    assert.equal(subInternal.mode, 'nocode');
    assert.equal(subInternal.site_mode, 'nocode');
    assert.equal(subInternal.subdomain, SUB_HOST);
    assert.equal(subInternal.custom_domain, '');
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

  // 1. Settings save BEFORE handleCreateSite must write mode: "nocode" and NEVER fabricate https://{subdomain}.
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
  assert.equal(initialBare.client_worker_url, undefined);

  const initialSubInternal = JSON.parse(kv.store.get(`section:site:subdomain:${SUB_HOST}`));
  assert.equal(initialSubInternal.mode, 'nocode');
  assert.equal(initialSubInternal.client_worker_url, undefined);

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

  // 3. Attaching a custom domain in nocode mode keeps the exact same client_worker_url and subdomain.
  const nocodeCustomSave = await siteWrite.fetch(saveSettingsRequest({
    brand_id: BRAND,
    site_name: 'RSG Store NoCode',
    subdomain: SUB_HOST,
    domain: 'custom.rsg.example',
    site_mode: 'nocode',
  }), env);
  assert.equal(nocodeCustomSave.status, 200);

  const nocodeCustomBare = JSON.parse(kv.store.get('custom.rsg.example'));
  assert.equal(nocodeCustomBare.mode, 'nocode');
  assert.equal(nocodeCustomBare.subdomain, SUB_HOST);
  assert.equal(nocodeCustomBare.custom_domain, 'custom.rsg.example');
  assert.equal(nocodeCustomBare.client_worker_url, EXPECTED_WORKER_URL);

  const subAfterCustom = JSON.parse(kv.store.get(SUB_HOST));
  assert.equal(subAfterCustom.mode, 'nocode');
  assert.equal(subAfterCustom.subdomain, SUB_HOST);
  assert.equal(subAfterCustom.custom_domain, 'custom.rsg.example');
  assert.equal(subAfterCustom.client_worker_url, EXPECTED_WORKER_URL);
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

test('POST /api/site/write/nc-sites/create and GET /api/site/read/nc-sites/:brandCode reject 401/403 and accept authenticated session cookie', async () => {
  const serviceKv = makeKv();
  const brandKv = makeKv(makeBrandSeed());
  const poolKv = makeKv();
  const middleEnv = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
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
  const middleBinding = {
    async fetch(req) {
      const u = new URL(req.url);
      if (req.method === 'POST' && u.pathname === '/api/nc/sites/create') {
        return handleCreateSite(req, middleEnv);
      }
      const m = /^\/api\/nc\/sites\/([^/]+)$/.exec(u.pathname);
      if (req.method === 'GET' && m) {
        return handleGetSite(req, middleEnv, decodeURIComponent(m[1]));
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    },
  };
  const sectionEnv = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    JWT_Secret: JWT_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    NC_MIDDLE_WORKER: middleBinding,
  };

  // Unauthenticated calls must be rejected with HTTP 401.
  const unauthCreate = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/nc-sites/create', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'sa-section',
      origin: 'https://socialagent.site',
    },
    body: JSON.stringify({ brand_unique_code: BRAND_CODE, subdomain: 'rsg', site_type: 'ecommerce' }),
  }), sectionEnv);
  assert.equal(unauthCreate.status, 401);

  const unauthGet = await siteRead.fetch(new Request(`https://socialagent.site/api/site/read/nc-sites/${BRAND_CODE}`), sectionEnv);
  assert.equal(unauthGet.status, 401);

  const unauthMiddle = await handleCreateSite(new Request('https://nc-middle.socialagent.site/api/nc/sites/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND_CODE, subdomain: 'rsg', site_type: 'ecommerce' }),
  }), middleEnv);
  assert.equal(unauthMiddle.status, 401);

  // Cross-tenant authenticated caller must be rejected with HTTP 403.
  const otherNow = Math.floor(Date.now() / 1000);
  const otherJwt = signJwt({
    sub: 'other@example.com',
    email: 'other@example.com',
    client_id: 'client-other',
    iss: 'social-agent',
    iat: otherNow,
    exp: otherNow + 3600,
    jti: 'jti-other',
  });
  const crossTenantCreate = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/nc-sites/create', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'sa-section',
      origin: 'https://socialagent.site',
      cookie: `session=${otherJwt}`,
    },
    body: JSON.stringify({ brand_unique_code: BRAND_CODE, subdomain: 'rsg', site_type: 'ecommerce' }),
  }), sectionEnv);
  assert.equal(crossTenantCreate.status, 403);

  // Real authenticated same-origin HttpOnly `session=` cookie succeeds (201, then 409 existing, and 200 GET).
  const ownerJwt = authJwt();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/workers/routes')) {
      return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'route-rsg' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
  };
  try {
    const created = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/nc-sites/create', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'sa-section',
        origin: 'https://socialagent.site',
        cookie: `session=${ownerJwt}`,
      },
      body: JSON.stringify({
        brand_unique_code: BRAND_CODE,
        subdomain: 'rsg',
        site_type: 'ecommerce',
        siteName: 'RSG Store',
      }),
    }), sectionEnv);
    assert.equal(created.status, 201);
    const createdJson = await created.json();
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.site.subdomain, SUB_HOST);

    const existing = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/nc-sites/create', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'sa-section',
        origin: 'https://socialagent.site',
        cookie: `session=${ownerJwt}`,
      },
      body: JSON.stringify({
        brand_unique_code: BRAND_CODE,
        subdomain: 'rsg',
        site_type: 'ecommerce',
        siteName: 'RSG Store',
      }),
    }), sectionEnv);
    assert.equal(existing.status, 409);
    const existingJson = await existing.json();
    assert.equal(existingJson.site.subdomain, SUB_HOST);

    const fetched = await siteRead.fetch(new Request(`https://socialagent.site/api/site/read/nc-sites/${BRAND_CODE}`, {
      method: 'GET',
      headers: { cookie: `session=${ownerJwt}` },
    }), sectionEnv);
    assert.equal(fetched.status, 200);
    const fetchedJson = await fetched.json();
    assert.equal(fetchedJson.ok, true);
    assert.equal(fetchedJson.site.brand_unique_code, BRAND_CODE);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('gatewayworker routes nocode custom domains and fallback records to clientWorkerUrl, while external_site without originUrl returns Origin Not Configured', async () => {
  const CUSTOM_NOCODE = 'store.rsg.example';
  const STALE_SUB = 'stale.socialagent.site';
  const SITE_TYPE_ONLY = 'typeonly.socialagent.site';
  const EXTERNAL_NO_ORIGIN = 'broken-wp.example';

  const serviceKv = makeKv({
    // No-Code attached custom domain with explicit mode: 'nocode' and no origin_url.
    [CUSTOM_NOCODE]: JSON.stringify({
      hostname: CUSTOM_NOCODE,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SUB_HOST,
      custom_domain: CUSTOM_NOCODE,
      client_worker_url: EXPECTED_WORKER_URL,
    }),
    // Bare subdomain key missing mode, with fallback record at section:site:subdomain:{host}.
    [STALE_SUB]: JSON.stringify({
      hostname: STALE_SUB,
      brand_unique_code: BRAND_CODE,
      status: 'on',
    }),
    [`section:site:subdomain:${STALE_SUB}`]: JSON.stringify({
      hostname: STALE_SUB,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: STALE_SUB,
      custom_domain: '',
      client_worker_url: EXPECTED_WORKER_URL,
    }),
    // Legacy record using site_type: 'nocode' without mode field.
    [SITE_TYPE_ONLY]: JSON.stringify({
      hostname: SITE_TYPE_ONLY,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      site_type: 'nocode',
      client_worker_url: EXPECTED_WORKER_URL,
    }),
    // Real external_site missing origin_url -> MUST return 502 Origin Not Configured.
    [EXTERNAL_NO_ORIGIN]: JSON.stringify({
      hostname: EXTERNAL_NO_ORIGIN,
      brand_unique_code: '12-000777',
      status: 'on',
      mode: 'external_site',
    }),
  });
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (req) => {
    calls.push({ url: req.url, headers: new Headers(req.headers) });
    return new Response('<html><body>No-Code Worker OK</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  };
  try {
    for (const host of [CUSTOM_NOCODE, STALE_SUB, SITE_TYPE_ONLY]) {
      calls.length = 0;
      const res = await handleRequest(new Request(`https://${host}/products`), env, {});
      assert.equal(res.status, 200, `expected 200 for ${host}`);
      const body = await res.text();
      assert.match(body, /No-Code Worker OK/);
      assert.doesNotMatch(body, /Origin Not Configured/);
      assert.equal(calls.length, 1);
      assert.equal(new URL(calls[0].url).origin, EXPECTED_WORKER_URL);
      assert.equal(calls[0].headers.get('x-forwarded-host'), host);
      assert.equal(calls[0].headers.get('x-brand-code'), BRAND_CODE);
    }

    calls.length = 0;
    const extRes = await handleRequest(new Request(`https://${EXTERNAL_NO_ORIGIN}/`), env, {});
    assert.equal(extRes.status, 502);
    const extBody = await extRes.text();
    assert.match(extBody, /Origin Not Configured/);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleCreateSite discovers workers.dev subdomain, enables script subdomain, refuses self-looping fallback, and repairs poisoned 409 site', async () => {
  const serviceKv = makeKv();
  const poolKv = makeKv();
  const env = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: makeKv(makeBrandSeed()),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    JWT_Secret: JWT_SECRET,
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    // Intentionally omit CF_WORKERS_DEV_SUBDOMAIN to test account API lookup & missing-subdomain error.
  };

  const cfCalls = [];
  const origFetch = globalThis.fetch;
  try {
    // A. When neither env var nor account API provides a workers.dev subdomain, return 503 (never self-loop).
    globalThis.fetch = async (url, init = {}) => {
      cfCalls.push({ url: String(url), method: String(init.method || 'GET') });
      return { ok: false, status: 404, json: async () => ({ success: false, errors: [{ message: 'not configured' }] }) };
    };
    const missing = await handleCreateSite(createSiteRequest({
      brand_unique_code: BRAND_CODE,
      subdomain: 'rsg',
      site_type: 'ecommerce',
      siteName: 'RSG Store',
    }), env);
    assert.equal(missing.status, 503);
    const missingJson = await missing.json();
    assert.equal(missingJson.code, 'MISSING_WORKERS_DEV_SUBDOMAIN');
    assert.equal(serviceKv.store.has(SUB_HOST), false);

    // B. Account lookup succeeds -> deploys worker, enables workers.dev subdomain, writes real *.workers.dev URL.
    cfCalls.length = 0;
    globalThis.fetch = async (url, init = {}) => {
      const href = String(url);
      cfCalls.push({ url: href, method: String(init.method || 'GET') });
      if (href.endsWith('/workers/subdomain')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { subdomain: WORKER_DEV_SUB } }) };
      }
      if (href.includes('/workers/scripts/') && href.endsWith('/subdomain')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { enabled: true } }) };
      }
      if (href.includes('/workers/routes')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'route-rsg' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
    };
    const created = await handleCreateSite(createSiteRequest({
      brand_unique_code: BRAND_CODE,
      subdomain: 'rsg',
      site_type: 'ecommerce',
      siteName: 'RSG Store',
    }), env);
    assert.equal(created.status, 201);
    assert.ok(cfCalls.some((c) => c.method === 'GET' && c.url.endsWith('/workers/subdomain')));
    assert.ok(cfCalls.some((c) => c.method === 'POST' && c.url.includes('/workers/scripts/') && c.url.endsWith('/subdomain')));

    const bare = JSON.parse(serviceKv.store.get(SUB_HOST));
    assert.equal(bare.client_worker_url, EXPECTED_WORKER_URL);

    // C. Poison existing site & KV with self-looping https://rsg.socialagent.site -> 409 retry repairs both.
    const storedSite = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND_CODE}`));
    storedSite.client_worker_url = `https://${SUB_HOST}`;
    await poolKv.put(`nc:pool:site:${BRAND_CODE}`, JSON.stringify(storedSite));
    await serviceKv.put(SUB_HOST, JSON.stringify({
      hostname: SUB_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SUB_HOST,
      client_worker_url: `https://${SUB_HOST}`,
    }));
    await serviceKv.put(`section:site:subdomain:${SUB_HOST}`, JSON.stringify({
      hostname: SUB_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SUB_HOST,
      client_worker_url: `https://${SUB_HOST}`,
    }));

    const repaired = await handleCreateSite(createSiteRequest({
      brand_unique_code: BRAND_CODE,
      subdomain: 'rsg',
      site_type: 'ecommerce',
      siteName: 'RSG Store',
    }), env);
    assert.equal(repaired.status, 409);
    const repairedPool = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND_CODE}`));
    assert.equal(repairedPool.client_worker_url, EXPECTED_WORKER_URL);
    const repairedBare = JSON.parse(serviceKv.store.get(SUB_HOST));
    assert.equal(repairedBare.client_worker_url, EXPECTED_WORKER_URL);
    assert.equal(repairedBare.mode, 'nocode');
    assert.equal(repairedBare.subdomain, SUB_HOST);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('gatewayworker never fetches self/100:: when nocode client_worker_url is missing or loops onto subdomain', async () => {
  const MISSING_HOST = 'missing.socialagent.site';
  const SELF_LOOP_HOST = 'loop.socialagent.site';
  const CUSTOM_SUB_LOOP = 'customloop.example';
  const serviceKv = makeKv({
    [MISSING_HOST]: JSON.stringify({
      hostname: MISSING_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: MISSING_HOST,
    }),
    [SELF_LOOP_HOST]: JSON.stringify({
      hostname: SELF_LOOP_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SELF_LOOP_HOST,
      client_worker_url: `https://${SELF_LOOP_HOST}`,
    }),
    [CUSTOM_SUB_LOOP]: JSON.stringify({
      hostname: CUSTOM_SUB_LOOP,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SELF_LOOP_HOST,
      custom_domain: CUSTOM_SUB_LOOP,
      client_worker_url: `https://${SELF_LOOP_HOST}`,
    }),
  });
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };
  let fetchCount = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response('should never be called', { status: 200 });
  };
  try {
    const missingRes = await handleRequest(new Request(`https://${MISSING_HOST}/`), env, {});
    assert.equal(missingRes.status, 502);
    const missingBody = await missingRes.text();
    assert.match(missingBody, /No-Code Site Not Configured/);
    assert.doesNotMatch(missingBody, /CF_WORKERS_DEV_SUBDOMAIN|workers\.dev|522/i);

    const loopRes = await handleRequest(new Request(`https://${SELF_LOOP_HOST}/`), env, {});
    assert.equal(loopRes.status, 502);
    const loopBody = await loopRes.text();
    assert.match(loopBody, /Website Temporarily Unavailable/);
    assert.doesNotMatch(loopBody, /client_worker_url|workers\.dev|522/i);

    const customLoopRes = await handleRequest(new Request(`https://${CUSTOM_SUB_LOOP}/`), env, {});
    assert.equal(customLoopRes.status, 502);
    const customLoopBody = await customLoopRes.text();
    assert.match(customLoopBody, /Website Temporarily Unavailable/);
    assert.doesNotMatch(customLoopBody, /client_worker_url|workers\.dev|522/i);

    assert.equal(fetchCount, 0, 'gatewayworker must never fetch self/subdomain on nocode loop');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleCreateSite 409 retry and POST /api/site/write/nc-sites/:brandCode/redeploy push latest clientTemplate.js while preserving existing config', async () => {
  const serviceKv = makeKv();
  const brandKv = makeKv(makeBrandSeed());
  const poolKv = makeKv();
  const middleEnv = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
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
  const middleBinding = {
    async fetch(req) {
      const u = new URL(req.url);
      if (req.method === 'POST' && u.pathname === '/api/nc/sites/create') {
        return handleCreateSite(req, middleEnv);
      }
      const redeployMatch = /^\/api\/nc\/sites\/([^/]+)\/redeploy$/.exec(u.pathname);
      if (req.method === 'POST' && redeployMatch) {
        return handleRedeploySite(req, middleEnv, decodeURIComponent(redeployMatch[1]));
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    },
  };
  const sectionEnv = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    JWT_Secret: JWT_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    NC_MIDDLE_WORKER: middleBinding,
  };

  const uploads = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes('/workers/scripts/') && !href.endsWith('/subdomain') && init.method === 'PUT' && init.body) {
      const metaRaw = await init.body.get('metadata').text();
      const scriptRaw = await init.body.get('index.js').text();
      uploads.push({ href, metadata: JSON.parse(metaRaw), script: scriptRaw });
    }
    if (href.includes('/workers/routes')) {
      return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'route-rsg' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
  };

  try {
    // 1. Seed an older existing site with custom domain, edtech site_type, and design config.
    const existingRecord = {
      brand_unique_code: BRAND_CODE,
      site_type: 'edtech',
      owner_email: 'owner@example.com',
      account_slot: '1',
      cf_account_id: ACCOUNT_1,
      zone_id: ZONE_1,
      worker_name: `nc-${BRAND_CODE}`,
      worker_key: 'existing-secret-worker-key',
      serial: 51,
      subdomain: SUB_HOST,
      site_url: `https://${SUB_HOST}`,
      client_worker_url: EXPECTED_WORKER_URL,
      custom_domains: ['academy.rsg.example'],
      design_config: { siteName: 'RSG Academy', tagline: 'Learn better', primaryColor: '#10b981', categories: [{ id: 'courses', name: 'Courses' }] },
      status: 'on',
      created_at: '2026-12-01T00:00:00.000Z',
      last_deployed_at: '2026-12-01T00:00:00.000Z',
    };
    await poolKv.put(`nc:pool:site:${BRAND_CODE}`, JSON.stringify(existingRecord));

    const otherNow = Math.floor(Date.now() / 1000);
    const otherJwt = signJwt({
      sub: 'other@example.com',
      email: 'other@example.com',
      client_id: 'client-other',
      iss: 'social-agent',
      iat: otherNow,
      exp: otherNow + 3600,
      jti: 'jti-other-redeploy',
    });
    const ownerJwt = authJwt();

    // 2. Unauthenticated & cross-tenant redeploy calls are rejected.
    const unauth = await siteWrite.fetch(new Request(`https://socialagent.site/api/site/write/nc-sites/${BRAND_CODE}/redeploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: 'https://socialagent.site' },
    }), sectionEnv);
    assert.equal(unauth.status, 401);

    const crossTenant = await siteWrite.fetch(new Request(`https://socialagent.site/api/site/write/nc-sites/${BRAND_CODE}/redeploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: 'https://socialagent.site', cookie: `session=${otherJwt}` },
    }), sectionEnv);
    assert.equal(crossTenant.status, 403);
    assert.equal(uploads.length, 0, 'unauthorized requests must never redeploy');

    // 3. Another user hitting handleCreateSite 409 branch is also blocked (403).
    const otherCreate = await handleCreateSite(new Request('https://nc-middle.socialagent.site/api/nc/sites/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${otherJwt}` },
      body: JSON.stringify({ brand_unique_code: BRAND_CODE, subdomain: 'rsg', site_type: 'edtech' }),
    }), middleEnv);
    assert.equal(otherCreate.status, 403);
    assert.equal(uploads.length, 0);

    // 4. Owner Retry/Activate (409) uploads the latest clientTemplate.js while keeping bindings/config.
    const retryRes = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/nc-sites/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: 'https://socialagent.site', cookie: `session=${ownerJwt}` },
      body: JSON.stringify({ brand_unique_code: BRAND_CODE, subdomain: 'rsg', site_type: 'edtech' }),
    }), sectionEnv);
    assert.equal(retryRes.status, 409);
    assert.equal(uploads.length, 1, '409 retry must upload updated client worker script');
    assert.deepEqual(uploads[0].metadata.keep_bindings, ['secret_text'], 'existing WORKER_API_KEY secret is preserved');
    assert.equal(uploads[0].metadata.bindings.find((b) => b.name === 'SITE_TYPE')?.text, 'edtech');
    assert.match(uploads[0].script, /href="\/account">Dashboard</, 'latest header template is deployed');
    assert.doesNotMatch(uploads[0].script, /href="\/shop">Products</, 'old hardcoded Products button is gone');

    // 5. Same-origin POST /api/site/write/nc-sites/:brandCode/redeploy updates worker and preserves record fields.
    const redeployRes = await siteWrite.fetch(new Request(`https://socialagent.site/api/site/write/nc-sites/${BRAND_CODE}/redeploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: 'https://socialagent.site', cookie: `session=${ownerJwt}` },
    }), sectionEnv);
    assert.equal(redeployRes.status, 200);
    const redeployData = await redeployRes.json();
    assert.equal(redeployData.ok, true);
    assert.equal(uploads.length, 2);
    assert.deepEqual(uploads[1].metadata.keep_bindings, ['secret_text']);
    assert.equal(redeployData.site.site_type, 'edtech');
    assert.deepEqual(redeployData.site.custom_domains, ['academy.rsg.example']);
    assert.equal(redeployData.site.status, 'on');
    assert.notEqual(redeployData.site.last_deployed_at, existingRecord.last_deployed_at);

    const saved = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND_CODE}`));
    assert.equal(saved.worker_key, 'existing-secret-worker-key');
    assert.equal(saved.client_worker_url, EXPECTED_WORKER_URL);
    assert.deepEqual(saved.custom_domains, ['academy.rsg.example']);
    assert.equal(saved.design_config.siteName, 'RSG Academy');

    // 6. Redeploy with clear_branding wipes branding & footer while preserving categories/colors/config.
    const dirtyRecord = {
      ...saved,
      design_config: {
        ...saved.design_config,
        siteName: 'Old Store',
        tagline: 'Old Tagline',
        logoUrl: 'https://cdn.example/logo.png',
        faviconUrl: 'https://cdn.example/fav.png',
        siteNameColor: '#ff0000',
        footerNote: 'Old Footer',
        socialLinks: [{ label: 'Support', url: 'https://example.com/support' }],
        orderAccessEnabled: true,
        orderAccessUrl: 'https://example.com/orders',
        primaryColor: '#10b981',
        categories: [{ id: 'courses', name: 'Courses' }],
      },
    };
    await poolKv.put(`nc:pool:site:${BRAND_CODE}`, JSON.stringify(dirtyRecord));

    const clearRes = await siteWrite.fetch(new Request(`https://socialagent.site/api/site/write/nc-sites/${BRAND_CODE}/redeploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: 'https://socialagent.site', cookie: `session=${ownerJwt}` },
      body: JSON.stringify({ clear_branding: true }),
    }), sectionEnv);
    assert.equal(clearRes.status, 200);
    const clearData = await clearRes.json();
    assert.equal(clearData.ok, true);
    assert.equal(clearData.cleared_branding, true);
    assert.equal(uploads.length, 3);

    const cleared = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND_CODE}`));
    assert.equal(cleared.design_config.siteName, '');
    assert.equal(cleared.design_config.tagline, '');
    assert.equal(cleared.design_config.logoUrl, '');
    assert.equal(cleared.design_config.faviconUrl, '');
    assert.equal(cleared.design_config.siteNameColor, '');
    assert.equal(cleared.design_config.footerNote, '');
    assert.deepEqual(cleared.design_config.socialLinks, []);
    assert.equal(cleared.design_config.orderAccessUrl, '');
    assert.equal(cleared.design_config.orderAccessEnabled, false);
    assert.equal(cleared.design_config.primaryColor, '#10b981');
    assert.deepEqual(
      cleared.design_config.categories.map(({ id, name, slug, order_index, parent_id, description, featured }) => ({ id, name, slug, order_index, parent_id, description, featured })),
      [{ id: 'courses', name: 'Courses', slug: 'courses', order_index: 1, parent_id: null, description: '', featured: false }],
    );
    assert.equal(cleared.worker_key, 'existing-secret-worker-key');
    assert.deepEqual(cleared.custom_domains, ['academy.rsg.example']);
    assert.equal(cleared.site_type, 'edtech');
    assert.equal(cleared.status, 'on');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('syncHostRegistries copies client_worker_url, worker_name, subdomain, site_id, and brand_unique_code into host: apex and www keys', async () => {
  const serviceKv = makeKv({
    [SUB_HOST]: JSON.stringify({
      hostname: SUB_HOST,
      brand_unique_code: BRAND_CODE,
      status: 'on',
      mode: 'nocode',
      subdomain: SUB_HOST,
      worker_name: `nc-${BRAND_CODE}`,
      site_id: 'site-rsg-1',
      client_worker_url: EXPECTED_WORKER_URL,
    }),
  });
  const brandKv = makeKv(makeBrandSeed());
  const poolKv = makeKv({
    [`nc:pool:site:${BRAND_CODE}`]: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      owner_email: 'owner@example.com',
      subdomain: SUB_HOST,
      worker_name: `nc-${BRAND_CODE}`,
      site_id: 'site-rsg-1',
      client_worker_url: EXPECTED_WORKER_URL,
      status: 'on',
    }),
  });
  const sectionEnv = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: poolKv,
    JWT_Secret: JWT_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
  };
  const saveRes = await siteWrite.fetch(saveSettingsRequest({
    brand_id: BRAND,
    site_name: 'RSG Edu',
    domain: 'rsgedu.online',
    site_mode: 'nocode',
    status: 'on',
  }), sectionEnv);
  assert.equal(saveRes.status, 200);

  for (const hostKey of ['host:rsgedu.online', 'host:www.rsgedu.online', 'section:site:hostname:rsgedu.online', 'rsgedu.online']) {
    const raw = serviceKv.store.get(hostKey);
    assert.ok(raw, `expected KV key ${hostKey}`);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.client_worker_url, EXPECTED_WORKER_URL, hostKey);
    assert.equal(parsed.worker_name, `nc-${BRAND_CODE}`, hostKey);
    assert.equal(parsed.subdomain, SUB_HOST, hostKey);
    assert.equal(parsed.site_id, 'site-rsg-1', hostKey);
    assert.equal(parsed.brand_unique_code, BRAND_CODE, hostKey);
  }
  const brandIdxRaw = serviceKv.store.get(`section:site:brand:${BRAND_CODE}`);
  assert.ok(brandIdxRaw, 'expected section:site:brand index key');
  const brandIdx = JSON.parse(brandIdxRaw);
  assert.equal(brandIdx.client_worker_url, EXPECTED_WORKER_URL);
  assert.equal(brandIdx.subdomain, SUB_HOST);
  assert.equal(brandIdx.custom_domain, 'rsgedu.online');
});

test('upsertServiceHost mirrors No-Code client_worker_url across host:, www., section:site:hostname:, and section:site:brand: keys and accessmaintainworker gates domain-diagnostic to SuperAdmin', async () => {
  const { upsertServiceHost } = await import('../middle-worker/src/index.js');
  const fs = await import('node:fs');
  const serviceKv = makeKv();
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };

  const ok = await upsertServiceHost(env, {
    hostname: 'rsgedu.online',
    brandCode: BRAND_CODE,
    status: 'on',
    mode: 'nocode',
    siteMode: 'nocode',
    subdomain: SUB_HOST,
    customDomain: 'rsgedu.online',
    clientWorkerUrl: EXPECTED_WORKER_URL,
  });
  assert.equal(ok, true);

  for (const keyName of [
    'rsgedu.online',
    'www.rsgedu.online',
    'host:rsgedu.online',
    'host:www.rsgedu.online',
    'section:site:hostname:rsgedu.online',
    'section:site:hostname:www.rsgedu.online',
    `section:site:brand:${BRAND_CODE}`,
  ]) {
    const raw = serviceKv.store.get(keyName);
    assert.ok(raw, `expected KV key ${keyName}`);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.client_worker_url, EXPECTED_WORKER_URL, keyName);
    assert.equal(parsed.brand_unique_code, BRAND_CODE, keyName);
    assert.equal(parsed.subdomain, SUB_HOST, keyName);
  }

  const accessSrc = fs.readFileSync(new URL('../accessmaintainworker/src/index.js', import.meta.url), 'utf8');
  assert.match(accessSrc, /path === '\/api\/access\/admin\/domain-diagnostic'/);
  assert.match(accessSrc, /export async function handleAdminDomainDiagnostic[\s\S]{0,200}await requireSuperAdmin\(request, env\)/);
  assert.match(accessSrc, /diagnoseServiceHost\(env, hostname(?:, \{ probe \})?\)/);
});

test('handleRedeploySite preserves non-empty design_config fields, keeps plain_text bindings when env omits URLs, and leaves BRAND_KV posts intact', async () => {
  const serviceKv = makeKv();
  const brandKv = makeKv({
    ...makeBrandSeed(),
    [`posts_cats:${BRAND_CODE}`]: JSON.stringify(['news']),
    [`posts_index:${BRAND_CODE}:news`]: JSON.stringify([
      {
        slug: 'welcome-post',
        title: 'Welcome Post',
        excerpt: 'Existing post survives redeploy',
        category: 'news',
        published_at: '2026-12-10T00:00:00.000Z',
        status: 'published',
      },
    ]),
  });
  const poolKv = makeKv({
    [`nc:pool:site:${BRAND_CODE}`]: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      site_type: 'blog',
      owner_email: 'owner@example.com',
      account_slot: '1',
      cf_account_id: ACCOUNT_1,
      zone_id: ZONE_1,
      worker_name: `nc-${BRAND_CODE}`,
      worker_key: 'existing-secret-worker-key',
      serial: 52,
      subdomain: SUB_HOST,
      site_url: `https://${SUB_HOST}`,
      client_worker_url: EXPECTED_WORKER_URL,
      custom_domains: ['rsgedu.online'],
      design_config: {
        siteName: 'RSG Edu Blog',
        tagline: 'Real courses & articles',
        logoUrl: 'https://cdn.example/rsg-logo.png',
        primaryColor: '#0ea5e9',
        categories: [{ id: 'news', name: 'News' }],
      },
      status: 'on',
      created_at: '2026-12-01T00:00:00.000Z',
      last_deployed_at: '2026-12-01T00:00:00.000Z',
    }),
  });
  // Intentionally omit MIDDLE_WORKER_URL and AUTH_LOGIN_URL to verify keep_bindings preserves them.
  const middleEnv = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    JWT_Secret: JWT_SECRET,
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CF_WORKERS_DEV_SUBDOMAIN: WORKER_DEV_SUB,
  };
  const uploads = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes('/workers/scripts/') && !href.endsWith('/subdomain') && init.method === 'PUT' && init.body) {
      const metaRaw = await init.body.get('metadata').text();
      uploads.push({ href, metadata: JSON.parse(metaRaw) });
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
  };
  try {
    const res = await handleRedeploySite(new Request(`https://nc-middle.example/api/nc/sites/${BRAND_CODE}/redeploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
      body: JSON.stringify({
        design: { siteName: '', tagline: '', logoUrl: '', categories: [] },
      }),
    }), middleEnv, BRAND_CODE);
    assert.equal(res.status, 200);
    assert.equal(uploads.length, 1);
    assert.ok(uploads[0].metadata.keep_bindings.includes('secret_text'));
    assert.ok(uploads[0].metadata.keep_bindings.includes('plain_text'));
    assert.equal(uploads[0].metadata.bindings.find((b) => b.name === 'MIDDLE_WORKER_URL'), undefined);
    assert.equal(uploads[0].metadata.bindings.find((b) => b.name === 'AUTH_LOGIN_URL'), undefined);

    const saved = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND_CODE}`));
    assert.equal(saved.design_config.siteName, 'RSG Edu Blog');
    assert.equal(saved.design_config.tagline, 'Real courses & articles');
    assert.equal(saved.design_config.logoUrl, 'https://cdn.example/rsg-logo.png');
    assert.deepEqual(
      saved.design_config.categories.map(({ id, name, slug, order_index, parent_id, description, featured }) => ({ id, name, slug, order_index, parent_id, description, featured })),
      [{ id: 'news', name: 'News', slug: 'news', order_index: 1, parent_id: null, description: '', featured: false }],
    );
    assert.ok(brandKv.store.get(`posts_index:${BRAND_CODE}:news`).includes('Welcome Post'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('generated nocode-client-worker reads canonical BRAND_KV posts identically on custom host and subdomain when MIDDLE_WORKER_URL is unset', async () => {
  const brandKv = makeKv({
    [`brand:${BRAND_CODE}`]: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      name: 'RSG Canonical',
      tagline: 'Canonical Tagline',
      logo_url: 'https://cdn.example/canonical-logo.png',
    }),
    [`posts_cats:${BRAND_CODE}`]: JSON.stringify(['news']),
    [`posts_index:${BRAND_CODE}:news`]: JSON.stringify([
      {
        slug: 'canonical-post',
        title: 'Canonical Saved Post',
        excerpt: 'Read from BRAND_KV fallback',
        category: 'news',
        published_at: '2026-12-15T00:00:00.000Z',
        status: 'published',
      },
    ]),
  });
  const env = {
    BRAND_UNIQUE_CODE: BRAND_CODE,
    SITE_TYPE: 'blog',
    BRAND_KV: brandKv,
  };
  for (const host of ['rsgedu.online', SUB_HOST]) {
    const res = await clientWorker.fetch(new Request(`https://${host}/`, {
      headers: { 'x-forwarded-host': host },
    }), env, { waitUntil() {} });
    assert.equal(res.status, 200, host);
    const html = await res.text();
    assert.match(html, /Canonical Saved Post/, host);
  }
});

