import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleCustomHostname } from '../middle-worker/src/index.js';
import {
  buildCreateCustomHostnameRequest,
  buildDeleteCustomHostnameRequest,
  buildLookupCustomHostnameRequest,
  normalizeHostname,
  summarizeCustomHostname,
} from '../middle-worker/src/custom-hostname.js';
import { normalizeDomainConfig } from '../shared/sectionStore.js';
import { SITE_WRITE_ROUTES, SITE_BUILDER_WRITE_ROUTES } from '../shared/sectionSite.js';
import { handleBrandRoutes } from '../src/brand.js';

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
    async get(key, type) {
      if (!store.has(key)) return null;
      const value = store.get(key);
      if (type === 'json') {
        try { return JSON.parse(value); } catch { return null; }
      }
      return value;
    },
    async put(key, value) { store.set(key, typeof value === 'string' ? value : JSON.stringify(value)); },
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
      worker_name: `nc-${BRAND}`,
      client_worker_url: `https://nc-${BRAND}.socialagent-pool.workers.dev`,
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

test('sectionStore defaults cname_target to cname.socialagent.site', () => {
  const normalized = normalizeDomainConfig({ brand_id: 'b-1', hostname: 'https://shop.example.com/' });
  assert.equal(normalized.hostname, 'shop.example.com');
  assert.equal(normalized.cname_target, 'cname.socialagent.site');
});

test('custom hostname helpers normalise and build the Cloudflare API requests including delete', () => {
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

  const del = buildDeleteCustomHostnameRequest({ zoneId: ZONE, token: TOKEN, hostnameId: 'ch_99' });
  assert.equal(del.ok, true);
  assert.match(del.url, new RegExp(`/zones/${ZONE}/custom_hostnames/ch_99$`));
  assert.equal(del.init.method, 'DELETE');
  assert.equal(buildDeleteCustomHostnameRequest({ zoneId: ZONE, token: TOKEN }).ok, false);

  assert.deepEqual(
    summarizeCustomHostname({
      success: true,
      result: {
        id: 'ch_1',
        hostname: 'shop.example.com',
        status: 'active',
        ssl: {
          status: 'active',
          validation_records: [
            { txt_name: '_acme-challenge.shop.example.com', txt_value: 'abc-txt', secret_token: 'must-strip' },
            { cname: '_cf.shop.example.com', cname_target: 'verify.cf.example' },
          ],
        },
        ownership_verification: { type: 'txt', name: '_cf-custom-hostname.shop.example.com', value: 'own-val' },
      },
    }),
    {
      hostname_id: 'ch_1',
      hostname: 'shop.example.com',
      status: 'active',
      ssl_status: 'active',
      is_active: true,
      ownership_verification: { type: 'txt', name: '_cf-custom-hostname.shop.example.com', value: 'own-val' },
      ssl_validation_records: [
        { txt_name: '_acme-challenge.shop.example.com', txt_value: 'abc-txt' },
        { cname: '_cf.shop.example.com', cname_target: 'verify.cf.example' },
      ],
    },
  );
  assert.equal(summarizeCustomHostname({ result: [{ id: 'ch_2', hostname: 'a.example.com', status: 'pending', ssl: { status: 'pending' } }] }).is_active, false);
});

test('create calls the Cloudflare API, preserves nocode routing, and stores hostname + SSL status in KV', async () => {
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
    const hostnameCalls = calls.filter((c) => /custom_hostnames$/.test(c.url));
    const routeCalls = calls.filter((c) => /\/workers\/routes$/.test(c.url));
    assert.equal(hostnameCalls.length, 1);
    assert.match(hostnameCalls[0].init.headers.authorization, /Bearer cf-custom-hostname-token/);
    assert.equal(routeCalls.length, 2);
    const routeBodies = routeCalls.map((c) => JSON.parse(c.init.body));
    assert.ok(routeBodies.some((r) => r.pattern === 'shop.example.com/*' && r.script === `nc-${BRAND}`));
    assert.ok(routeBodies.some((r) => r.pattern === 'www.shop.example.com/*' && r.script === `nc-${BRAND}`));
    const record = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('shop.example.com'));
    assert.equal(record.brand_unique_code, BRAND);
    assert.equal(record.custom_hostname_id, 'ch_100');
    assert.equal(record.ssl_status, 'active');
    assert.equal(record.origin, 'cname.socialagent.site');
    assert.equal(record.mode, 'nocode');
    assert.equal(record.subdomain, 'demo.socialagent.site');
    assert.equal(record.custom_domain, 'shop.example.com');
    assert.equal(record.client_worker_url, `https://nc-${BRAND}.socialagent-pool.workers.dev`);
    assert.equal(record.status, 'on');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('create replacing a previous hostname cleans up the old Cloudflare hostname and KV record', async () => {
  const env = makeEnv({
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER,
        status: 'on',
        subdomain: 'demo.socialagent.site',
        custom_domains: ['old.example.com'],
      }),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'old.example.com': JSON.stringify({
        hostname: 'old.example.com',
        brand_unique_code: BRAND,
        custom_hostname_id: 'ch_old',
        status: 'on',
      }),
    }),
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    if (init.method === 'DELETE') {
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      success: true,
      result: { id: 'ch_new', hostname: 'new.example.com', status: 'pending', ssl: { status: 'pending_validation' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const response = await handleCustomHostname(request({ action: 'create', hostname: 'new.example.com' }), env);
    assert.equal(response.status, 201);
    assert.equal(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/custom_hostnames/ch_old')), true);
    assert.equal(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('old.example.com'), null);
    assert.ok(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('new.example.com'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('delete removes Cloudflare custom hostname and owned KV entry while refusing another brand', async () => {
  const env = makeEnv({
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER,
        status: 'on',
        subdomain: 'demo.socialagent.site',
        custom_domains: ['shop.example.com'],
      }),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'shop.example.com': JSON.stringify({
        hostname: 'shop.example.com',
        brand_unique_code: BRAND,
        custom_hostname_id: 'ch_del',
        status: 'on',
      }),
      'other.example.com': JSON.stringify({
        hostname: 'other.example.com',
        brand_unique_code: '99-999999',
        custom_hostname_id: 'ch_other',
        status: 'on',
      }),
    }),
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const blocked = await handleCustomHostname(request({ action: 'delete', hostname: 'other.example.com' }), env);
    assert.equal(blocked.status, 403);
    assert.ok(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('other.example.com'));

    const res = await handleCustomHostname(request({ action: 'delete', hostname: 'shop.example.com' }), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deleted, true);
    assert.equal(body.cf_deleted, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'DELETE');
    assert.match(calls[0].url, /\/custom_hostnames\/ch_del$/);
    assert.equal(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('shop.example.com'), null);
    const updatedSite = JSON.parse(await env.NC_POOL_STATE_KV.get(`nc:pool:site:${BRAND}`));
    assert.deepEqual(updatedSite.custom_domains, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sync_brand writes the KV record without calling Cloudflare and preserves mode/client_worker_url', async () => {
  const env = makeEnv({
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'shop.example.com': JSON.stringify({
        hostname: 'shop.example.com',
        brand_unique_code: BRAND,
        mode: 'nocode',
        site_mode: 'nocode',
        client_worker_url: 'https://demo.socialagent.site',
        status: 'on',
      }),
    }),
  });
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
    assert.equal(record.mode, 'nocode');
    assert.equal(record.client_worker_url, `https://nc-${BRAND}.socialagent-pool.workers.dev`);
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

test('sectionSite cleans up old hostname/subdomain KV keys only when owned by the same brand', async () => {
  const clientId = '11111111-1111-4111-8111-111111111111';
  const brandId = '22222222-2222-4222-8222-222222222222';
  const otherBrandId = '33333333-3333-4333-8333-333333333333';
  const brandKv = makeKv({
    [`brand:${clientId}:${brandId}`]: JSON.stringify({
      id: brandId,
      client_id: clientId,
      name: 'Alpha Shop',
      brand_unique_code: BRAND,
    }),
  });
  const siteKv = makeKv({
    [`section:site:${clientId}:${brandId}:settings`]: JSON.stringify({
      brand_id: brandId,
      client_id: clientId,
      brand_unique_code: BRAND,
      site_name: 'Alpha Shop',
      domain: 'old.example.com',
      subdomain: 'oldsub.socialagent.site',
    }),
    'section:site:hostname:old.example.com': JSON.stringify({ client_id: clientId, brand_id: brandId, brand_unique_code: BRAND }),
    'old.example.com': JSON.stringify({ client_id: clientId, brand_id: brandId, brand_unique_code: BRAND }),
    'section:site:subdomain:oldsub.socialagent.site': JSON.stringify({ client_id: clientId, brand_id: brandId, brand_unique_code: BRAND }),
    'oldsub.socialagent.site': JSON.stringify({ client_id: clientId, brand_id: brandId, brand_unique_code: BRAND }),
    'section:site:hostname:foreign.example.com': JSON.stringify({ client_id: clientId, brand_id: otherBrandId, brand_unique_code: '88-000888' }),
    'foreign.example.com': JSON.stringify({ client_id: clientId, brand_id: otherBrandId, brand_unique_code: '88-000888' }),
  });
  const env = { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv };
  const saveSettings = SITE_BUILDER_WRITE_ROUTES.find((r) => r.path === '/settings').handler;
  const saveDomain = SITE_WRITE_ROUTES.find((r) => r.path === '/domain').handler;

  const res = await saveSettings({
    env,
    clientId,
    body: {
      brand_id: brandId,
      domain: 'new.example.com',
      subdomain: 'newsub.socialagent.site',
    },
  });
  assert.equal(res.ok, true);
  assert.equal(await siteKv.get('section:site:hostname:old.example.com'), null);
  assert.equal(await siteKv.get('old.example.com'), null);
  assert.equal(await siteKv.get('section:site:subdomain:oldsub.socialagent.site'), null);
  assert.equal(await siteKv.get('oldsub.socialagent.site'), null);
  assert.ok(await siteKv.get('section:site:hostname:new.example.com'));
  assert.ok(await siteKv.get('foreign.example.com'));

  // Calling POST /domain to switch to foreign.example.com must NOT delete foreign-owned record when changing back.
  await saveDomain({
    env,
    auth: { clientId, payload: { client_id: clientId } },
    clientId,
    body: { brand_id: brandId, hostname: 'final.example.com' },
  });
  assert.equal(await siteKv.get('section:site:hostname:new.example.com'), null);
  assert.ok(await siteKv.get('section:site:hostname:final.example.com'));
  assert.ok(await siteKv.get('foreign.example.com'));

  // Clearing domain removes the separate domain doc and active hostname keys.
  const cleared = await saveSettings({
    env,
    clientId,
    body: { brand_id: brandId, domain: '', domain_status: 'none', subdomain: 'newsub.socialagent.site' },
  });
  assert.equal(cleared.ok, true);
  assert.equal(await siteKv.get(`section:site:${clientId}:${brandId}:domain`), null);
  assert.equal(await siteKv.get('final.example.com'), null);
});

test('brand.js blocks website_url change and delete with 409 while custom domain is connected, allows once disconnected', async () => {
  const clientId = '11111111-1111-4111-8111-111111111111';
  const brandId = '22222222-2222-4222-8222-222222222222';
  const brandKv = makeKv({
    [`brand:${clientId}:${brandId}`]: JSON.stringify({
      id: brandId,
      client_id: clientId,
      name: 'Locked Brand',
      website_url: 'https://shop.example.com',
      custom_domain: 'shop.example.com',
      personal_api: false,
      status: 'completed',
      serial: 1,
      brand_code: '000900',
      brand_unique_code: BRAND,
    }),
  });
  const siteKv = makeKv({
    [`section:site:${clientId}:${brandId}:settings`]: JSON.stringify({
      brand_id: brandId,
      client_id: clientId,
      domain: 'shop.example.com',
      domain_status: 'active',
    }),
  });
  const env = {
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    BRAND_ALLOCATOR: {},
  };
  const auth = { payload: { client_id: clientId } };

  // Changing website_url while connected -> 409
  const putBlocked = await handleBrandRoutes(new Request(`https://socialagent.site/api/brands/${brandId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Locked Brand', website_url: 'https://other.example.com', personal_api: false }),
  }), env, auth);
  assert.equal(putBlocked.status, 409);

  // Updating unrelated field (name) with same website_url -> 200
  const putSameUrl = await handleBrandRoutes(new Request(`https://socialagent.site/api/brands/${brandId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Renamed Brand', website_url: 'https://shop.example.com', personal_api: false }),
  }), env, auth);
  assert.equal(putSameUrl.status, 200);

  // Deleting brand is disabled globally (Phase 2) -> 403 delete_disabled
  const delBlocked = await handleBrandRoutes(new Request(`https://socialagent.site/api/brands/${brandId}`, {
    method: 'DELETE',
  }), env, auth);
  assert.equal(delBlocked.status, 403);
  assert.equal((await delBlocked.json()).error, 'delete_disabled');

  // Disconnect custom domain in both KV records -> URL change now succeeds, delete remains 403
  await siteKv.put(`section:site:${clientId}:${brandId}:settings`, JSON.stringify({
    brand_id: brandId,
    client_id: clientId,
    domain: '',
    domain_status: 'none',
  }));
  const currentBrand = await brandKv.get(`brand:${clientId}:${brandId}`, 'json');
  await brandKv.put(`brand:${clientId}:${brandId}`, JSON.stringify({ ...currentBrand, custom_domain: '', hostname: '' }));

  const putAllowed = await handleBrandRoutes(new Request(`https://socialagent.site/api/brands/${brandId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Renamed Brand', website_url: 'https://other.example.com', personal_api: false }),
  }), env, auth);
  assert.equal(putAllowed.status, 200);

  const delStillDisabled = await handleBrandRoutes(new Request(`https://socialagent.site/api/brands/${brandId}`, {
    method: 'DELETE',
  }), env, auth);
  assert.equal(delStillDisabled.status, 403);
  assert.equal((await delStillDisabled.json()).error, 'delete_disabled');
});

test('SITE_BUILDER_WRITE_ROUTES /nc-admin/custom-hostname forwards auth, cookie, and x-requested-with via NC_MIDDLE_WORKER', async () => {
  const clientId = '11111111-1111-4111-8111-111111111111';
  const brandId = '22222222-2222-4222-8222-222222222222';
  const route = SITE_BUILDER_WRITE_ROUTES.find((r) => r.path === '/nc-admin/custom-hostname');
  assert.ok(route, 'Expected /nc-admin/custom-hostname proxy route');

  const captured = [];
  const env = {
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({
        id: brandId,
        client_id: clientId,
        brand_unique_code: BRAND,
        name: 'Neon',
      }),
      'brand:99-999999': JSON.stringify({
        id: 'other-brand-id',
        client_id: '99999999-9999-4999-8999-999999999999',
        brand_unique_code: '99-999999',
        name: 'Foreign',
      }),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    NC_MIDDLE_WORKER: {
      async fetch(req) {
        captured.push({
          url: req.url,
          method: req.method,
          auth: req.headers.get('authorization'),
          cookie: req.headers.get('cookie'),
          xRequestedWith: req.headers.get('x-requested-with'),
          xBrandCode: req.headers.get('x-brand-code'),
          body: await req.json(),
        });
        return new Response(JSON.stringify({ ok: true, hostname_id: 'ch_proxied' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };

  for (const action of ['create', 'verify', 'delete']) {
    const req = new Request('https://socialagent.site/api/site/write/nc-admin/custom-hostname', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'session=abc.def.ghi',
        'x-brand-code': BRAND,
        'x-requested-with': 'sa-section',
      },
    });
    const res = await route.handler({
      env,
      auth: { clientId, token: 'tok-from-session', payload: { client_id: clientId } },
      request: req,
      url: new URL(req.url),
      body: { action, brand_unique_code: BRAND, domain: 'rsgedu.shop' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
  }

  assert.equal(captured.length, 3);
  for (const [idx, action] of ['create', 'verify', 'delete'].entries()) {
    assert.equal(captured[idx].url, 'https://nocode-middle-worker/api/nc/custom-hostname');
    assert.equal(captured[idx].method, 'POST');
    assert.equal(captured[idx].auth, 'Bearer tok-from-session');
    assert.equal(captured[idx].cookie, 'session=abc.def.ghi');
    assert.equal(captured[idx].xRequestedWith, 'nc-admin');
    assert.equal(captured[idx].xBrandCode, BRAND);
    assert.equal(captured[idx].body.action, action);
  }

  // Ownership check denies a brand not owned by the caller
  const denied = await route.handler({
    env,
    auth: { clientId, token: 'tok-from-session', payload: { client_id: clientId } },
    request: new Request('https://socialagent.site/api/site/write/nc-admin/custom-hostname', {
      method: 'POST',
      headers: { 'x-brand-code': '99-999999' },
    }),
    url: new URL('https://socialagent.site/api/site/write/nc-admin/custom-hostname'),
    body: { action: 'create', domain: 'evil.example.com' },
  });
  assert.equal(denied.status, 403);
});

test('handleCustomHostname distinguishes app 401 from upstream Cloudflare 401/403 errors', async () => {
  const env = makeEnv();
  const unauthRes = await handleCustomHostname(
    new Request('https://nc-middle.example/api/nc/custom-hostname', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brand-code': BRAND },
      body: JSON.stringify({ action: 'create', hostname: 'rsgedu.shop' }),
    }),
    env,
  );
  assert.equal(unauthRes.status, 401);
  const unauthBody = await unauthRes.json();
  assert.equal(unauthBody.ok, false);
  assert.equal(unauthBody.error, 'auth_required');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    errors: [{ code: 10000, message: 'Authentication required.' }],
  }), { status: 403, headers: { 'content-type': 'application/json' } });
  try {
    const upstreamRes = await handleCustomHostname(request({ action: 'create', hostname: 'rsgedu.shop' }), env);
    assert.equal(upstreamRes.status, 502);
    const upstreamBody = await upstreamRes.json();
    assert.equal(upstreamBody.ok, false);
    assert.equal(upstreamBody.error, 'upstream_permission_denied');
    assert.equal(upstreamBody.upstream_status, 403);
    assert.doesNotMatch(upstreamBody.message, /authentication required/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('deadlock-proof delete clears KV and domain_routes even when CF hostname is 404 or never provisioned', async () => {
  const env = makeEnv({
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER,
        status: 'on',
        subdomain: 'neon.socialagent.site',
        custom_domains: [],
        domain_routes: { 'rsgedu.shop': { mode: 'nocode' } },
      }),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'rsgedu.shop': JSON.stringify({
        hostname: 'rsgedu.shop',
        brand_unique_code: BRAND,
        custom_hostname_id: 'ch_missing',
        status: 'on',
      }),
    }),
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    errors: [{ code: 1436, message: 'Not found' }],
  }), { status: 404, headers: { 'content-type': 'application/json' } });
  try {
    const res404 = await handleCustomHostname(request({ action: 'delete', hostname: 'rsgedu.shop' }), env);
    assert.equal(res404.status, 200);
    const body404 = await res404.json();
    assert.equal(body404.ok, true);
    assert.equal(body404.deleted, true);
    assert.equal(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('rsgedu.shop'), null);
    const updatedSite = JSON.parse(await env.NC_POOL_STATE_KV.get(`nc:pool:site:${BRAND}`));
    assert.equal(Object.prototype.hasOwnProperty.call(updatedSite.domain_routes || {}, 'rsgedu.shop'), false);

    // Unprovisioned hostname (no KV record, no hostname_id) still resolves cleanly
    const resUnprov = await handleCustomHostname(request({ action: 'delete', hostname: 'never-created.shop' }), env);
    assert.equal(resUnprov.status, 200);
    const bodyUnprov = await resUnprov.json();
    assert.equal(bodyUnprov.ok, true);
    assert.equal(bodyUnprov.deleted, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sectionSite saveSettings clears custom_domain on subdomain registry keys when disconnecting', async () => {
  const clientId = '11111111-1111-4111-8111-111111111111';
  const brandId = '22222222-2222-4222-8222-222222222222';
  const brandKv = makeKv({
    [`brand:${clientId}:${brandId}`]: JSON.stringify({
      id: brandId,
      client_id: clientId,
      name: 'Neon',
      brand_unique_code: BRAND,
      custom_domain: 'rsgedu.shop',
    }),
  });
  const siteKv = makeKv({
    [`section:site:${clientId}:${brandId}:settings`]: JSON.stringify({
      brand_id: brandId,
      client_id: clientId,
      brand_unique_code: BRAND,
      site_name: 'Neon',
      domain: 'rsgedu.shop',
      domain_status: 'pending_validation',
      subdomain: 'neon.socialagent.site',
    }),
    'section:site:subdomain:neon.socialagent.site': JSON.stringify({
      client_id: clientId,
      brand_id: brandId,
      brand_unique_code: BRAND,
      subdomain: 'neon.socialagent.site',
      custom_domain: 'rsgedu.shop',
    }),
    'neon.socialagent.site': JSON.stringify({
      client_id: clientId,
      brand_id: brandId,
      brand_unique_code: BRAND,
      subdomain: 'neon.socialagent.site',
      custom_domain: 'rsgedu.shop',
    }),
  });
  const env = { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv };
  const saveSettings = SITE_BUILDER_WRITE_ROUTES.find((r) => r.path === '/settings').handler;

  const res = await saveSettings({
    env,
    clientId,
    body: {
      brand_id: brandId,
      domain: '',
      domain_status: 'none',
      ssl_status: '',
      custom_hostname_id: '',
      subdomain: 'neon.socialagent.site',
    },
  });
  assert.equal(res.ok, true);
  const subKey = JSON.parse(await siteKv.get('section:site:subdomain:neon.socialagent.site'));
  const bareSubKey = JSON.parse(await siteKv.get('neon.socialagent.site'));
  assert.equal(subKey.custom_domain, '');
  assert.equal(bareSubKey.custom_domain, '');
});

test('external brand without No-Code site requires a valid https non-private non-self origin_url', async () => {
  const env = makeEnv({
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER,
        status: 'on',
        app_type: 'wordpress',
        subdomain: '',
        custom_domains: [],
      }),
    }),
  });
  const badOrigins = [
    '',
    'http://origin.example.org',
    'https://localhost',
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://169.254.169.254',
    'https://user:pass@origin.example.org',
    'https://rsgedu.online',
    'https://www.rsgedu.online',
  ];
  for (const origin_url of badOrigins) {
    const res = await handleCustomHostname(request({ action: 'create', hostname: 'rsgedu.online', origin_url }), env);
    assert.equal(res.status, 400, `Expected 400 for origin_url="${origin_url}"`);
    const body = await res.json();
    assert.equal(body.ok, false);
  }

  const okRes = await handleCustomHostname(request({
    action: 'sync_brand',
    hostname: 'rsgedu.online',
    origin_url: 'https://hosting.example.org',
  }), env);
  assert.equal(okRes.status, 200);
  const stored = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('rsgedu.online'));
  assert.equal(stored.mode, 'external_site');
  assert.equal(stored.origin_url, 'https://hosting.example.org');
});

test('No-Code brand clears any stale origin_url from KV during sync_brand', async () => {
  const env = makeEnv({
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'rsgedu.online': JSON.stringify({
        hostname: 'rsgedu.online',
        brand_unique_code: BRAND,
        mode: 'external_site',
        origin_url: 'https://stale-origin.example.org',
        status: 'on',
      }),
    }),
  });
  const res = await handleCustomHostname(request({
    action: 'sync_brand',
    hostname: 'rsgedu.online',
    origin_url: 'https://should-be-ignored.example.org',
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.has_nocode_site, true);
  const stored = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('rsgedu.online'));
  assert.equal(stored.mode, 'nocode');
  assert.equal(stored.origin_url, undefined);
});

test('action purge_cache enforces brand ownership and bumps cache_version in KV', async () => {
  const env = makeEnv({
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'rsgedu.online': JSON.stringify({
        hostname: 'rsgedu.online',
        brand_unique_code: BRAND,
        mode: 'external_site',
        origin_url: 'https://hosting.example.org',
        cache_version: 2,
        status: 'on',
      }),
      'foreign.example.com': JSON.stringify({
        hostname: 'foreign.example.com',
        brand_unique_code: '99-999999',
        mode: 'external_site',
        origin_url: 'https://foreign.example.org',
        cache_version: 1,
        status: 'on',
      }),
    }),
  });
  const denied = await handleCustomHostname(request({ action: 'purge_cache', hostname: 'foreign.example.com' }), env);
  assert.equal(denied.status, 403);

  const ok = await handleCustomHostname(request({ action: 'purge_cache', hostname: 'rsgedu.online' }), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.purged, true);
  assert.equal(body.cache_version, 3);
  const stored = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('rsgedu.online'));
  assert.equal(stored.cache_version, 3);
});

test('409 duplicate custom hostname re-adopts existing hostname and syncs client_worker_url across all KV namespaces', async () => {
  const WORKER_URL = 'https://nc-2-000002.socialagent-pool.workers.dev';
  const serviceKv = makeKv({
    'rsg.socialagent.site': JSON.stringify({
      hostname: 'rsg.socialagent.site',
      brand_unique_code: BRAND,
      status: 'on',
      mode: 'nocode',
      subdomain: 'rsg.socialagent.site',
      client_worker_url: WORKER_URL,
      worker_name: `nc-${BRAND}`,
    }),
    'rsgedu.online': JSON.stringify({
      hostname: 'rsgedu.online',
      brand_unique_code: BRAND,
      status: 'on',
      mode: 'nocode',
      client_worker_url: '',
    }),
  });
  const brandKv = makeKv({
    [`brand:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND,
      name: 'RSG SHOP',
    }),
  });
  const poolKv = makeKv({
    [`nc:pool:site:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND,
      owner_email: 'owner@example.com',
      subdomain: 'rsg.socialagent.site',
      worker_name: `nc-${BRAND}`,
      site_id: 'site-rsg-1',
      status: 'on',
      custom_domains: [],
    }),
  });
  const env = makeEnv({
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: poolKv,
  });

  const seenCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seenCalls.push({ url: String(url), method: init.method || 'GET' });
    if ((init.method || 'GET') === 'POST') {
      return new Response(JSON.stringify({
        success: false,
        errors: [{ code: 1406, message: 'Duplicate custom hostname found.' }],
      }), { status: 409, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      success: true,
      result: [{
        id: 'ch_existing_rsg',
        hostname: 'rsgedu.online',
        status: 'active',
        ssl: { status: 'active' },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const res = await handleCustomHostname(request({ action: 'create', hostname: 'rsgedu.online' }), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.adopted_existing, true);
    assert.equal(body.hostname_id, 'ch_existing_rsg');
    assert.equal(body.status, 'active');
    assert.equal(body.ssl_status, 'active');
    const chCalls = seenCalls.filter((c) => c.url.includes('/custom_hostnames'));
    const rtCalls = seenCalls.filter((c) => c.url.includes('/workers/routes'));
    assert.equal(chCalls.length, 2);
    assert.equal(chCalls[0].method, 'POST');
    assert.equal(chCalls[1].method, 'GET');
    assert.match(chCalls[1].url, /custom_hostnames\?hostname=rsgedu\.online/);
    assert.ok(rtCalls.length >= 2);

    for (const keyName of [
      'rsgedu.online',
      'www.rsgedu.online',
      'host:rsgedu.online',
      'host:www.rsgedu.online',
      'section:site:hostname:rsgedu.online',
      'section:site:hostname:www.rsgedu.online',
      `section:site:brand:${BRAND}`,
    ]) {
      const rec = JSON.parse(await serviceKv.get(keyName));
      assert.equal(rec.client_worker_url, WORKER_URL, keyName);
      assert.equal(rec.brand_unique_code, BRAND, keyName);
      assert.equal(rec.subdomain, 'rsg.socialagent.site', keyName);
    }

    const brandRec = JSON.parse(await brandKv.get(`brand:${BRAND}`));
    assert.equal(brandRec.custom_domain, 'rsgedu.online');
    assert.equal(brandRec.client_worker_url, WORKER_URL);
    assert.equal(brandRec.subdomain, 'rsg.socialagent.site');

    const poolRec = JSON.parse(await poolKv.get(`nc:pool:site:${BRAND}`));
    assert.ok(poolRec.custom_domains.includes('rsgedu.online'));
    assert.equal(poolRec.client_worker_url, WORKER_URL);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('direct custom-domain Worker routes attach on create/verify/409, adopt duplicates, and delete cleanly on disconnect', async () => {
  const serviceKv = makeKv();
  const brandKv = makeKv();
  const poolKv = makeKv({
    [`nc:pool:site:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND,
      owner_email: OWNER,
      site_type: 'edtech',
      worker_name: 'nc-rsg-000002',
      zone_id: ZONE,
      subdomain: 'rsg.socialagent.site',
      client_worker_url: 'https://nc-rsg-000002.socialagent-pool.workers.dev',
      status: 'on',
      custom_domains: [],
      domain_routes: {},
    }),
  });
  const env = makeEnv({
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: poolKv,
  });

  const routeCalls = [];
  const createdIds = { 'rsgedu.online/*': 'rt_apex_1', 'www.rsgedu.online/*': 'rt_www_1' };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.includes('/custom_hostnames')) {
      if (method === 'DELETE') {
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (method === 'POST') {
        return new Response(JSON.stringify({
          success: true,
          result: { id: 'ch_rsg_direct', hostname: 'rsgedu.online', status: 'active', ssl: { status: 'active' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        result: [{ id: 'ch_rsg_direct', hostname: 'rsgedu.online', status: 'active', ssl: { status: 'active' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/workers/routes')) {
      const parsedBody = init.body ? JSON.parse(init.body) : null;
      routeCalls.push({ url: u, method, body: parsedBody });
      if (method === 'POST') {
        return new Response(JSON.stringify({
          success: true,
          result: { id: createdIds[parsedBody.pattern] || 'rt_other', pattern: parsedBody.pattern, script: parsedBody.script },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (method === 'DELETE') {
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    // 1. Create attaches rsgedu.online/* and www.rsgedu.online/* -> nc-rsg-000002.
    const createRes = await handleCustomHostname(request({ action: 'create', hostname: 'rsgedu.online' }), env);
    assert.equal(createRes.status, 201);
    const createBody = await createRes.json();
    assert.equal(createBody.direct_routes_attached, 2);
    assert.equal(routeCalls.filter((c) => c.method === 'POST').length, 2);
    const poolAfterCreate = JSON.parse(await poolKv.get(`nc:pool:site:${BRAND}`));
    assert.equal(poolAfterCreate.domain_routes['rsgedu.online'].route_id, 'rt_apex_1');
    assert.equal(poolAfterCreate.domain_routes['rsgedu.online'].script, 'nc-rsg-000002');
    assert.equal(poolAfterCreate.domain_routes['www.rsgedu.online'].route_id, 'rt_www_1');
    assert.equal(poolAfterCreate.domain_routes['www.rsgedu.online'].script, 'nc-rsg-000002');

    // 2. Verify skips re-creating already attached identical routes.
    const verifyRes = await handleCustomHostname(request({ action: 'verify', hostname: 'rsgedu.online', hostname_id: 'ch_rsg_direct' }), env);
    assert.equal(verifyRes.status, 200);
    assert.equal(routeCalls.filter((c) => c.method === 'POST').length, 2);

    // 3. Delete cleans up both apex and www routes from Cloudflare and domain_routes.
    const delRes = await handleCustomHostname(request({ action: 'delete', hostname: 'rsgedu.online' }), env);
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json();
    assert.deepEqual(delBody.routes_deleted.sort(), ['rsgedu.online', 'www.rsgedu.online']);
    const deletes = routeCalls.filter((c) => c.method === 'DELETE');
    assert.ok(deletes.some((c) => c.url.endsWith('/workers/routes/rt_apex_1')));
    assert.ok(deletes.some((c) => c.url.endsWith('/workers/routes/rt_www_1')));
    const poolAfterDel = JSON.parse(await poolKv.get(`nc:pool:site:${BRAND}`));
    assert.deepEqual(poolAfterDel.domain_routes, {});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

