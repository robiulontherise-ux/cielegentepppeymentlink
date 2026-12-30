import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleCreateSite,
  computeSerialRange,
  allocateSerial,
  getAccountLimit,
  FIRST_SITE_SERIAL,
} from '../middle-worker/src/index.js';

const ACCOUNT_1 = 'fb351b8bac2c238f7705938e9ca75f71';
const ACCOUNT_2 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ZONE_1 = '11111111111111111111111111111111';
const ZONE_2 = '22222222222222222222222222222222';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const TOKEN = 'test-api-token-with-more-than-20-chars';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: 'owner@example.com', email: 'owner@example.com', iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-1' });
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

function makeEnv({ withAccount2 = true } = {}) {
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
    CF_ACCOUNT_2_ID: withAccount2 ? ACCOUNT_2 : '',
    CF_ACCOUNT_2_TOKEN: withAccount2 ? TOKEN : '',
    CF_ACCOUNT_2_ZONE_ID: withAccount2 ? ZONE_2 : '',
    CF_ACCOUNT_2_ROOT_DOMAIN: withAccount2 ? 'shop2.socialagent.site' : '',
    CF_ACCOUNT_2_WORKERS_DEV_SUBDOMAIN: withAccount2 ? 'socialagent-pool-2' : '',
  };
}

function installFetchStub() {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (href.includes('/workers/routes')) {
      return { ok: true, status: 200, json: async () => ({ success: true, result: { id: `route-${calls.length}` } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: 'ok' } }) };
  };
  return {
    calls,
    restore() { globalThis.fetch = original; },
  };
}

function createSiteRequest(body) {
  return new Request('https://nc-middle.example/api/nc/sites/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
    body: JSON.stringify(body),
  });
}

async function createSite(env, brand, subdomain, extra = {}) {
  const response = await handleCreateSite(createSiteRequest({
    brand_unique_code: brand,
    subdomain,
    siteName: `Store ${brand}`,
    design: {
      primaryColor: '#123456',
      btnRadius: '18px',
      btnSize: 'lg',
      cardSize: 'lg',
      textSize: 'lg',
      orderAccessLabel: 'Order Now',
      orderAccessUrl: 'https://orders.example/start',
      socialLinks: [{ label: 'Telegram', url: 'https://t.me/example' }],
      categories: [{ id: 'digital', name: 'Digital' }, { id: 'physical', name: 'Physical' }],
    },
    ...extra,
  }), env);
  return { response, body: await response.json() };
}

// ---------- serial ranges & allocation ----------

test('Account 1 reserves 50 Workers: serials start at 51 and stop at 500', () => {
  assert.equal(FIRST_SITE_SERIAL, 51);
  assert.deepEqual(computeSerialRange(1, 500), { slot: 1, start: 51, end: 500, capacity: 450 });
  assert.deepEqual(computeSerialRange(2, 500), { slot: 2, start: 501, end: 1000, capacity: 500 });
  assert.deepEqual(computeSerialRange(3, 500), { slot: 3, start: 1001, end: 1500, capacity: 500 });
});

test('allocateSerial walks 51 -> 52 ... -> 500 and then rolls over to Account 2', () => {
  const limit = 500;

  assert.equal(allocateSerial({ counters: {}, limit, slots: [1] }).serial, 51);
  assert.equal(allocateSerial({ counters: { 1: { used: 1 } }, limit, slots: [1] }).serial, 52);
  assert.equal(allocateSerial({ counters: { 1: { used: 449 } }, limit, slots: [1] }).serial, 500);

  const rolled = allocateSerial({ counters: { 1: { used: 450 } }, limit, slots: [1, 2] });
  assert.equal(rolled.slot, 2);
  assert.equal(rolled.serial, 501);

  assert.equal(allocateSerial({ counters: { 1: { used: 450 } }, limit, slots: [1] }), null);
  assert.equal(getAccountLimit({}), 500);
  assert.equal(getAccountLimit({ ACCOUNT_WORKER_LIMIT: '2' }), 2);
});

// ---------- end-to-end site creation ----------

test('creating sites uses serial 51, 52 and then Account 2 at 501 with its own zone route', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const first = await createSite(env, '12-000012', 'first-shop');
    assert.equal(first.response.status, 201);
    assert.equal(first.body.serial, 51);
    assert.equal(first.body.account_slot, '1');
    assert.equal(first.body.site.subdomain, 'first-shop.socialagent.site');

    const second = await createSite(env, '12-000013', 'second-shop');
    assert.equal(second.response.status, 201);
    assert.equal(second.body.serial, 52);

    // Simulate Account 1 reaching serial 500 (450 No-Code Workers used).
    const counters = JSON.parse(env.NC_POOL_STATE_KV.store.get('nc:pool:counters'));
    env.NC_POOL_STATE_KV.store.set('nc:pool:counters', JSON.stringify({
      ...counters,
      1: { ...counters['1'], used: 450 },
    }));

    stub.calls.length = 0;
    const third = await createSite(env, '12-000014', 'third-shop');
    assert.equal(third.response.status, 201);
    assert.equal(third.body.serial, 501);
    assert.equal(third.body.account_slot, '2');
    assert.equal(third.body.site.subdomain, 'third-shop.shop2.socialagent.site');

    const scriptCall = stub.calls.find((call) => call.url.includes('/workers/scripts/'));
    assert.ok(scriptCall.url.includes(`/accounts/${ACCOUNT_2}/workers/scripts/`), 'Worker is deployed into Account 2');
    const routeCall = stub.calls.find((call) => call.url.includes('/workers/routes'));
    assert.ok(routeCall.url.includes(`/zones/${ZONE_2}/workers/routes`), 'route is created in Account 2 own zone');

    const countersAfter = JSON.parse(env.NC_POOL_STATE_KV.store.get('nc:pool:counters'));
    assert.equal(countersAfter['1'].used, 450);
    assert.equal(countersAfter['2'].used, 1);
    assert.equal(countersAfter['2'].last_serial, 501);
    assert.equal(countersAfter['2'].serial_start, 501);
    assert.equal(countersAfter['2'].serial_end, 1000);

    const sites = JSON.parse(env.NC_POOL_STATE_KV.store.get('nc:pool:sites'));
    assert.deepEqual(sites['1'], ['12-000012', '12-000013']);
    assert.deepEqual(sites['2'], ['12-000014']);

    const siteRecord = JSON.parse(env.NC_POOL_STATE_KV.store.get('nc:pool:site:12-000014'));
    assert.equal(siteRecord.serial, 501);
    assert.equal(siteRecord.zone_id, ZONE_2);
    assert.equal(siteRecord.cf_account_id, ACCOUNT_2);
    assert.equal(siteRecord.owner_email, 'owner@example.com');
    assert.ok(siteRecord.worker_key.length >= 24);
    assert.equal(siteRecord.worker_key_hash.length, 64);
    assert.equal(siteRecord.status, 'on');

    // SOCIAL_AGENT_WEBSITE_SERVICE_KV holds hostname -> brand + status (no passwords/sessions).
    const hostRecord = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get('third-shop.shop2.socialagent.site'));
    assert.equal(hostRecord.brand_unique_code, '12-000014');
    assert.equal(hostRecord.status, 'on');
    assert.equal(hostRecord.passwordHash, undefined);

    // KV holds only posts for the site.
    assert.deepEqual(JSON.parse(env.BRAND_KV.store.get('posts_index:12-000014')), []);
  } finally {
    stub.restore();
  }
});

test('the deployed Client Worker embeds categories, social links, order button, colours and sizes', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const created = await createSite(env, '12-000020', 'embed-shop');
    assert.equal(created.response.status, 201);

    const scriptCall = stub.calls.find((call) => call.url.includes('/workers/scripts/'));
    const form = scriptCall.init.body;
    const source = await form.get('index.js').text();
    const metadata = JSON.parse(await form.get('metadata').text());
    const names = metadata.bindings.map((binding) => binding.name);

    assert.ok(names.includes('BRAND_UNIQUE_CODE'));
    assert.ok(names.includes('MIDDLE_WORKER_URL'));
    assert.ok(names.includes('AUTH_LOGIN_URL'));
    assert.ok(names.includes('ORDER_ACCESS_URL'));
    assert.ok(names.includes('WORKER_API_KEY'));
    assert.ok(!names.includes('JWT_Secret'), 'JWT_Secret must never reach a Client Worker');

    assert.match(source, /"primaryColor":"#123456"/);
    assert.match(source, /"btnRadius":"18px"/);
    assert.match(source, /"btnSize":"lg"/);
    assert.match(source, /"cardSize":"lg"/);
    assert.match(source, /lg: '12px 22px'/, 'large button padding token exists');
    assert.match(source, /lg: '320px'/, 'large card width token exists');
    assert.match(source, /--btn-padding:' \+ BUTTON_PADDING\[design\.btnSize\]/);
    assert.match(source, /--card-min:' \+ CARD_MIN\[design\.cardSize\]/);
    assert.match(source, /prefers-reduced-motion/);
    assert.match(source, /nc-fade-up/);
    assert.match(source, /Order Now/);
    assert.match(source, /https:\/\/orders\.example\/start/);
    assert.match(source, /Telegram/);
    assert.match(source, /"digital"/);
    assert.match(source, /Physical/);
    assert.match(source, /AUTH_LOGIN_URL/);
    assert.doesNotMatch(source, /JWT_Secret/);
    assert.doesNotMatch(source, /WORKER_PURGE_SECRET/);
  } finally {
    stub.restore();
  }
});

test('a full pool without another configured account returns 503 POOL_EXHAUSTED', async () => {
  const env = makeEnv({ withAccount2: false });
  env.NC_POOL_STATE_KV.store.set('nc:pool:counters', JSON.stringify({ 1: { used: 450, active: 450 } }));
  const stub = installFetchStub();
  try {
    const { response, body } = await createSite(env, '12-000030', 'overflow-shop');
    assert.equal(response.status, 503);
    assert.equal(body.code, 'POOL_EXHAUSTED');
    assert.equal(stub.calls.length, 0, 'no Worker is deployed when the pool is full');
  } finally {
    stub.restore();
  }
});

test('duplicate brand or subdomain is rejected before deploying', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const first = await createSite(env, '12-000040', 'taken-shop');
    assert.equal(first.response.status, 201);

    const duplicateBrand = await createSite(env, '12-000040', 'other-shop');
    assert.equal(duplicateBrand.response.status, 409);

    const duplicateHost = await createSite(env, '12-000041', 'taken-shop');
    assert.equal(duplicateHost.response.status, 409);
    assert.match(duplicateHost.body.message, /already taken/);
  } finally {
    stub.restore();
  }
});


