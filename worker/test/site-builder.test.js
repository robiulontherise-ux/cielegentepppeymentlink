// Website Builder -> KV + Durable Objects: site_settings / posts / nav categories /
// Server-Side Tracking / Custom Agent config, the gatewayworker routing mirror and the
// No-Code Client Worker mirror. Everything runs against fake KV (no Cloudflare runtime).
//
//   node --test test/site-builder.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import siteRead from '../site-read-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';

const SECRET = 'site-builder-test-secret-at-least-32-chars';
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

function brandSeed() {
  return {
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
  };
}

// A fake authworker that records every hop, so a test can prove `JWT_Secret` short-circuits it.
function makeAuth() {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      calls.push(new URL(request.url).pathname);
      return new Response(JSON.stringify({ ok: false }), { status: 401 });
    },
  };
}

function makeEnv({ kv = makeKv(brandSeed()), jwtSecret = SECRET, auth = null } = {}) {
  return {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: kv,
    JWT_Secret: jwtSecret,
    ALLOWED_ORIGINS: ORIGIN,
    AUTH_WORKER: auth ? { fetch: (request) => auth.fetch(request) } : undefined,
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

async function saveSettings(token, env, extra = {}) {
  return siteWrite.fetch(makeRequest('/api/site/write/settings', {
    method: 'POST',
    token,
    body: {
      brand_id: BRAND,
      site_name: 'Alpha Store',
      primary_color: '#22c55e',
      text_size: 'large',
      subdomain: 'alpha.mecopay.space',
      domain: 'shop.example.com',
      site_mode: 'nocode',
      site_type: 'ecommerce',
      website_service_active: true,
      ...extra,
    },
  }), env);
}

// ---------------------------------------------------------------------------
// 1) /health local_jwt boolean (never the secret)
// ---------------------------------------------------------------------------

test('/health reports local_jwt true with a secret and false without one', async () => {
  const withSecret = await (await siteRead.fetch(makeRequest('/health'), makeEnv())).json();
  assert.equal(withSecret.local_jwt, true);
  assert.equal(withSecret.neon, false);
  assert.equal(JSON.stringify(withSecret).includes(SECRET), false, 'the secret never leaves the Worker');

  const without = await (await siteRead.fetch(makeRequest('/health'), makeEnv({ jwtSecret: '' }))).json();
  assert.equal(without.local_jwt, false);
});

// ---------------------------------------------------------------------------
// 2) JWT_Secret set -> zero authworker hops
// ---------------------------------------------------------------------------

test('with JWT_Secret the site workers never call authworker (even for a bad token)', async () => {
  const auth = makeAuth();
  const env = makeEnv({ auth });
  const response = await siteRead.fetch(makeRequest('/api/site/read/settings', { token: 'not-a-jwt' }), env);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
  assert.deepEqual(auth.calls, [], 'no /api/auth/me hop');
});

test('without JWT_Secret the worker still delegates to authworker', async () => {
  const calls = [];
  const auth = {
    async fetch(request) {
      calls.push(new URL(request.url).pathname);
      return new Response(JSON.stringify({ ok: true, user: { email: 'owner@example.com', client_id: CLIENT } }), {
        status: 200,
      });
    },
  };
  const env = makeEnv({ auth, jwtSecret: '' });
  const response = await siteRead.fetch(
    makeRequest('/api/site/read/settings?brand_id=' + BRAND, { token: 'delegated' }),
    env,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ['/api/auth/me']);
});

// ---------------------------------------------------------------------------
// 3) site_settings -> KV + brand record + gatewayworker hostname registry
// ---------------------------------------------------------------------------

test('site-write saves site_settings to KV and mirrors the routing registries', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });

  const response = await saveSettings(token, env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.created, true);
  assert.equal(body.settings.site_name, 'Alpha Store');
  assert.equal(body.settings.brand_unique_code, BRAND_CODE);

  const stored = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:settings`));
  assert.equal(stored.site_name, 'Alpha Store');
  assert.equal(stored.primary_color, '#22c55e');
  assert.equal(stored.client_id, CLIENT);

  // gatewayworker routing record (single KV read): hostname -> brand_unique_code + mode
  const hostRecord = JSON.parse(kv.store.get('shop.example.com'));
  assert.equal(hostRecord.brand_unique_code, BRAND_CODE);
  assert.equal(hostRecord.mode, 'nocode');
  assert.equal(hostRecord.subdomain, 'alpha.mecopay.space');
  assert.equal(hostRecord.custom_domain, 'shop.example.com');
  assert.equal(hostRecord.client_worker_url, undefined);
  assert.equal(hostRecord.status, 'on');

  // the anonymous resolver keys
  const internal = JSON.parse(kv.store.get('section:site:hostname:shop.example.com'));
  assert.equal(internal.client_id, CLIENT);
  assert.equal(internal.brand_id, BRAND);
  const subdomainInternal = JSON.parse(kv.store.get('section:site:subdomain:alpha.mecopay.space'));
  assert.equal(subdomainInternal.brand_id, BRAND);

  // the brand record the Payment Hub / checkoutworker read
  const brand = JSON.parse(kv.store.get(`brand:${CLIENT}:${BRAND}`));
  assert.equal(brand.site_mode, 'nocode');
  assert.equal(brand.custom_domain, 'shop.example.com');
  assert.equal(brand.name, 'Alpha Brand', 'existing brand fields are preserved');

  const read = await siteRead.fetch(makeRequest(`/api/site/read/settings?brand_id=${BRAND}`, { token }), env);
  const readBody = await read.json();
  assert.equal(readBody.exists, true);
  assert.equal(readBody.settings.site_name, 'Alpha Store');
});

test('a second save keeps created:false and the same KV key', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await saveSettings(token, env);
  const second = await (await saveSettings(token, env, { site_name: 'Alpha Store 2' })).json();
  assert.equal(second.created, false);
  assert.equal(JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:settings`)).site_name, 'Alpha Store 2');
});

// ---------------------------------------------------------------------------
// 4) posts / categories -> KV document + No-Code BRAND_KV mirror
// ---------------------------------------------------------------------------

test('site-write mirrors a post into posts_index + post:{brand}:{category}:{slug}', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });

  const created = await siteWrite.fetch(makeRequest('/api/site/write/posts', {
    method: 'POST',
    token,
    body: {
      brand_id: BRAND,
      title: 'Physics Chapter 1',
      slug: 'physics-1',
      category_slug: 'classes',
      content: 'Hello',
      price: 500,
      product_type: 'digital',
      serial: 3,
    },
  }), env);
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.row.slug, 'physics-1');
  assert.equal(createdBody.nocode_synced, true);

  const document = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:posts`));
  assert.equal(document.rows.length, 1);
  assert.equal(document.rows[0].title, 'Physics Chapter 1');

  const index = JSON.parse(kv.store.get(`posts_index:${BRAND_CODE}:classes`));
  assert.equal(index.length, 1);
  assert.equal(index[0].slug, 'physics-1');
  assert.equal(index[0].serial, 3);

  const record = JSON.parse(kv.store.get(`post:${BRAND_CODE}:classes:physics-1`));
  assert.equal(record.title, 'Physics Chapter 1');
  assert.equal(record.product_category, 'edtech');
  assert.equal(record.price, 500);

  const list = await (await siteRead.fetch(makeRequest(`/api/site/read/posts?brand_id=${BRAND}`, { token }), env)).json();
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].slug, 'physics-1');

  const deleted = await siteWrite.fetch(makeRequest('/api/site/write/posts', {
    method: 'POST',
    token,
    body: { op: 'delete', brand_id: BRAND, id: createdBody.row.id },
  }), env);
  assert.equal(deleted.status, 200);
  assert.equal(JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:posts`)).rows.length, 0);
  assert.equal(JSON.parse(kv.store.get(`posts_index:${BRAND_CODE}:classes`)).length, 0);
  assert.equal(kv.store.has(`post:${BRAND_CODE}:classes:physics-1`), false);
});

test('site-write mirrors nav categories into posts_cats:{brand}', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  const response = await siteWrite.fetch(makeRequest('/api/site/write/site-categories', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, name: 'Classes', slug: 'classes', order_index: 2 },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(kv.store.get(`posts_cats:${BRAND_CODE}`)), ['classes']);
  const list = await (await siteRead.fetch(
    makeRequest(`/api/site/read/site-categories?brand_id=${BRAND}`, { token }),
    env,
  )).json();
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].name, 'Classes');
});

// ---------------------------------------------------------------------------
// 5) Server-Side Tracking -> KV + gatewayworker `capi`
// ---------------------------------------------------------------------------

test('site-write stores Server-Side Tracking and syncs the gateway capi block', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await saveSettings(token, env);

  const response = await siteWrite.fetch(makeRequest('/api/site/write/tracking-settings', {
    method: 'POST',
    token,
    body: {
      brand_id: BRAND,
      meta_enabled: true,
      meta_pixel_id: '1234567890',
      meta_access_token: 'EAAG-secret-token',
      ga4_enabled: false,
      tiktok_enabled: false,
      twitter_enabled: false,
      linkedin_enabled: false,
      pinterest_enabled: false,
    },
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).edge_synced, true);

  const stored = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:tracking_settings`));
  assert.equal(stored.meta_pixel_id, '1234567890');
  assert.equal(stored.meta_access_token, 'EAAG-secret-token');

  // gatewayworker reads `record.capi` -> buildCapiRequests(config)[channel]
  const hostRecord = JSON.parse(kv.store.get('shop.example.com'));
  assert.equal(hostRecord.capi.meta.pixel_id, '1234567890');
  assert.equal(hostRecord.capi.meta.access_token, 'EAAG-secret-token');
  assert.equal(hostRecord.capi.ga4, undefined, 'a disabled channel is never synced');

  // the lightweight tracking document never carries the token
  const tracking = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:tracking`));
  assert.equal(tracking.capi_enabled, true);
  assert.equal(JSON.stringify(tracking).includes('EAAG-secret-token'), false);

  const read = await (await siteRead.fetch(
    makeRequest(`/api/site/read/tracking-settings?brand_id=${BRAND}`, { token }),
    env,
  )).json();
  assert.equal(read.settings.meta_pixel_id, '1234567890');
});

// ---------------------------------------------------------------------------
// 6) Custom Agent configs (KV only)
// ---------------------------------------------------------------------------

test('agent-config saves and reads the Social / Web agent config from KV', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });

  const saved = await siteWrite.fetch(makeRequest('/api/site/write/agent-config', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, agent_type: 'social', config: { channel: 'whatsapp', autoSendPaymentLink: true } },
  }), env);
  assert.equal(saved.status, 200);

  const stored = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:agent_social`));
  assert.equal(stored.agent_type, 'social');
  assert.equal(stored.config.channel, 'whatsapp');

  const read = await (await siteRead.fetch(
    makeRequest(`/api/site/read/agent-config?brand_id=${BRAND}&agent_type=social`, { token }),
    env,
  )).json();
  assert.equal(read.exists, true);
  assert.equal(read.config.autoSendPaymentLink, true);
});

// ---------------------------------------------------------------------------
// 7) Public (anonymous) storefront reads
// ---------------------------------------------------------------------------

test('public-settings resolves a hostname without a session and hides private fields', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await saveSettings(token, env, { origin_url: 'https://origin.internal', ssl_status: 'active' });

  const response = await siteRead.fetch(makeRequest('/api/site/read/public-settings?hostname=shop.example.com'), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.settings.site_name, 'Alpha Store');
  assert.equal(body.settings.client_id, CLIENT);
  assert.equal(body.settings.brand_id, BRAND);
  assert.equal(body.settings.origin_url, undefined, 'the origin server is never public');
  assert.equal(body.settings.website_service_expires_at, undefined);

  const unknown = await siteRead.fetch(makeRequest('/api/site/read/public-settings?hostname=unknown.example.com'), env);
  assert.equal(unknown.status, 404);
});

test('public-rows serves posts anonymously for a live storefront', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await siteWrite.fetch(makeRequest('/api/site/write/posts', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, title: 'Public Post', slug: 'public-post', category_slug: 'general' },
  }), env);

  const response = await siteRead.fetch(
    makeRequest(`/api/site/read/public-rows?client_id=${CLIENT}&brand_id=${BRAND}&kind=posts`),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].title, 'Public Post');
});

// ---------------------------------------------------------------------------
// 8) /mode mirrors into site_settings + the gateway routing record
// ---------------------------------------------------------------------------

test('site-write /mode also updates site_settings and the hostname registry', async () => {
  const token = await ownerToken();
  const kv = makeKv(brandSeed());
  const env = makeEnv({ kv });
  await saveSettings(token, env);

  const response = await siteWrite.fetch(makeRequest('/api/site/write/mode', {
    method: 'POST',
    token,
    body: { brand_id: BRAND, mode: 'external_site', external_site_url: 'https://wordpress.example.com' },
  }), env);
  assert.equal(response.status, 200);

  const settings = JSON.parse(kv.store.get(`section:site:${CLIENT}:${BRAND}:settings`));
  assert.equal(settings.site_mode, 'external_site');
  assert.equal(settings.origin_url, 'https://wordpress.example.com/');

  const hostRecord = JSON.parse(kv.store.get('shop.example.com'));
  assert.equal(hostRecord.mode, 'external_site');
  assert.equal(hostRecord.origin_url, 'https://wordpress.example.com/');
});

