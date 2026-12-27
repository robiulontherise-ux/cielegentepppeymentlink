// Meta Ads Control — Meta ONLY, BRAND_KV only.
//
//   node --test test/meta-ads.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import siteRead from '../site-read-worker/src/index.js';
import siteWrite from '../site-write-worker/src/index.js';
import {
  computeCpa,
  computeRoas,
  emptyMetaAdsConfig,
  normalizeMetaAdsConfig,
  readMetaAdsConfig,
  saveMetaAdsConfig,
} from '../shared/metaAds.js';
import { encryptSecret } from '../shared/socialAgent.js';

const SECRET = 'meta-ads-test-jwt-secret-at-least-32-chars';
const HMAC = 'meta-ads-test-hmac-secret-at-least-32-chars';
const CLIENT = 'client-a';
const BRAND = 'brand-a';
const BRAND_CODE = '12-000902';
const ORIGIN = 'https://socialagent.site';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return { keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })) };
    },
  };
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

async function signJwt(payload, secret = SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${Buffer.from(new Uint8Array(signature)).toString('base64url')}`;
}

async function ownerToken(clientId = CLIENT) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: 'owner@example.com',
    email: 'owner@example.com',
    client_id: clientId,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

function makeEnv(extra = {}) {
  const kv = makeKv({
    [`brand:${CLIENT}:${BRAND}`]: { id: BRAND, client_id: CLIENT, name: 'Alpha', brand_unique_code: BRAND_CODE },
    [`invoice:${BRAND_CODE}:INV-1`]: { invoice_no: 'INV-1', status: 'paid', payable_amount: 1500, created_at: new Date().toISOString() },
    [`invoice:${BRAND_CODE}:INV-2`]: { invoice_no: 'INV-2', status: 'paid', payable_amount: 500, created_at: new Date().toISOString() },
    [`invoice:${BRAND_CODE}:INV-3`]: { invoice_no: 'INV-3', status: 'cancelled', payable_amount: 9000, created_at: new Date().toISOString() },
  });
  return {
    JWT_Secret: SECRET,
    HMAC_SECRET: HMAC,
    ALLOWED_ORIGINS: ORIGIN,
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    ...extra,
  };
}

async function writeCall(env, path, body, token) {
  return siteWrite.fetch(new Request(`https://socialagent.site/api/site/write${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'sa-section',
      origin: ORIGIN,
      cookie: `session=${token}`,
    },
    body: JSON.stringify(body),
  }), env);
}

async function readCall(env, path, token) {
  return siteRead.fetch(new Request(`https://socialagent.site/api/site/read${path}`, {
    headers: { accept: 'application/json', origin: ORIGIN, cookie: `session=${token}` },
  }), env);
}

test('act_... is validated strictly and auto rules default OFF', async () => {
  const env = makeEnv();
  const token = await ownerToken();

  const bad = await writeCall(env, '/meta-ads/config', { brand_id: BRAND, ad_account_id: '12345', access_token: 'tok-1234' }, token);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_ad_account_id');

  const ok = await writeCall(env, '/meta-ads/config', { brand_id: BRAND, ad_account_id: 'act_1234567890', access_token: 'EAAB-token-9999' }, token);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.config.ad_account_id, 'act_1234567890');
  assert.equal(body.config.has_access_token, true);
  assert.equal(body.config.access_token_last4, '9999');
  assert.equal(body.config.auto_rules, false, 'auto rules default OFF');
  assert.equal(body.config.cooldown_minutes >= 60, true);
  assert.equal(JSON.stringify(body).includes('EAAB-token-9999'), false, 'token never returned');

  const stored = await readMetaAdsConfig(env, BRAND_CODE);
  assert.match(stored.access_token, /^enc:v1:/);

  const read = await readCall(env, `/meta-ads?brand_id=${BRAND}`, token);
  assert.equal(read.status, 200);
  const view = await read.json();
  assert.equal(view.meta_only, true);
  assert.equal(JSON.stringify(view).includes('EAAB-token-9999'), false);
});

test('manual pause / resume requires a session and is IDOR-safe', async () => {
  const env = makeEnv();
  const anonymous = await siteWrite.fetch(new Request('https://socialagent.site/api/site/write/meta-ads/pause', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section', origin: ORIGIN },
    body: JSON.stringify({ brand_id: BRAND, object_id: 'c1' }),
  }), env);
  assert.equal(anonymous.status, 401);

  const foreign = await writeCall(env, '/meta-ads/pause', { brand_id: BRAND, object_id: 'c1' }, await ownerToken('other-client'));
  assert.equal(foreign.status, 404);

  const noToken = await writeCall(env, '/meta-ads/pause', { brand_id: BRAND, object_id: 'c1' }, await ownerToken());
  assert.equal(noToken.status, 409);
  assert.equal((await noToken.json()).error, 'access_token_missing');
});

test('CPA / ROAS are null when there are 0 orders or 0 spend', () => {
  assert.equal(computeCpa(1000, 0), null);
  assert.equal(computeCpa(1000, 4), 250);
  assert.equal(computeRoas(0, 1000), 0);
  assert.equal(computeRoas(2500, 0), null);
  assert.equal(computeRoas(2500, 1000), 2.5);
});

test('insights merge local order count + revenue and compute CPA / ROAS', async () => {
  const env = makeEnv();
  const config = normalizeMetaAdsConfig({
    ...emptyMetaAdsConfig(BRAND_CODE),
    ad_account_id: 'act_1234567890',
    access_token: await encryptSecret(env, 'EAAB-graph-token'),
  }, BRAND_CODE);
  await saveMetaAdsConfig(env, config);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/insights')) {
      return jsonResponse({ data: [{ spend: '1000', impressions: '10000', clicks: '200', ctr: '2', cpc: '5', cpm: '100' }] });
    }
    if (url.pathname.endsWith('/campaigns')) {
      return jsonResponse({ data: [{ id: 'c1', name: 'Summer', effective_status: 'ACTIVE' }] });
    }
    if (url.pathname.endsWith('/adsets')) {
      return jsonResponse({ data: [{ id: 'a1', name: 'Broad', effective_status: 'ACTIVE' }] });
    }
    return jsonResponse({ data: [] });
  };
  try {
    const token = await ownerToken();
    const response = await writeCall(env, '/meta-ads/insights', { brand_id: BRAND, date_preset: 'last_7d' }, token);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.insights.spend, 1000);
    assert.equal(body.insights.orders, 2, 'cancelled invoice is ignored');
    assert.equal(body.insights.revenue, 2000);
    assert.equal(body.insights.cpa, 500);
    assert.equal(body.insights.roas, 2);
    assert.equal(body.insights.campaigns[0].status, 'ACTIVE');
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('auto rules stay off unless enabled, and the dry run never writes to Meta', async () => {
  const env = makeEnv();
  const config = normalizeMetaAdsConfig({
    ...emptyMetaAdsConfig(BRAND_CODE),
    ad_account_id: 'act_1234567890',
    access_token: await encryptSecret(env, 'EAAB-graph-token'),
    enabled: true,
  }, BRAND_CODE);
  await saveMetaAdsConfig(env, config);

  let writes = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/insights')) {
      return jsonResponse({ data: [{ spend: '900', impressions: '1', clicks: '1', ctr: '1', cpc: '1', cpm: '1' }] });
    }
    if (url.pathname.endsWith('/campaigns')) {
      return jsonResponse({ data: [{ id: 'c1', name: 'Summer', effective_status: 'ACTIVE' }] });
    }
    if (url.pathname.endsWith('/adsets')) return jsonResponse({ data: [] });
    if (String(init.method || 'GET').toUpperCase() === 'POST') writes += 1;
    return jsonResponse({ success: true });
  };
  try {
    const token = await ownerToken();
    const response = await writeCall(env, '/meta-ads/dry-run', { brand_id: BRAND }, token);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.dry_run, true);
    assert.deepEqual(body.would_toggle, [], 'auto rules OFF -> nothing would be toggled');
    assert.equal(writes, 0, 'a dry run never calls the Graph write endpoint');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evaluateAutoRules pauses ACTIVE objects, respects the 60-minute cooldown and resumes next day', async () => {
  const { evaluateAutoRules } = await import('../shared/metaAds.js');
  const snapshot = {
    spend: 5000,
    orders: 0,
    cpa: null,
    campaigns: [
      { id: 'c1', name: 'Summer', status: 'ACTIVE' },
      { id: 'c2', name: 'Winter', status: 'PAUSED' },
    ],
    adsets: [{ id: 'a1', name: 'Broad', status: 'ACTIVE' }],
  };
  const config = normalizeMetaAdsConfig({
    ...emptyMetaAdsConfig(BRAND_CODE),
    enabled: true,
    auto_rules: true,
    max_spend_without_order: 1000,
    cooldown_minutes: 60,
  }, BRAND_CODE);

  const plan = evaluateAutoRules({ config, snapshot, now: Date.now() });
  assert.deepEqual(plan.actions.map((item) => `${item.action}:${item.object_id}`), ['pause:c1', 'pause:a1']);
  assert.equal(plan.actions.some((item) => item.object_id === 'c2'), false, 'already paused is never re-flipped');

  const cooling = evaluateAutoRules({
    config: { ...config, last_action_at: new Date().toISOString() },
    snapshot,
    now: Date.now(),
  });
  assert.equal(cooling.cooldown, true);
  assert.equal(cooling.actions.length, 0);

  const off = evaluateAutoRules({ config: { ...config, auto_rules: false }, snapshot, now: Date.now() });
  assert.equal(off.actions.length, 0);
  assert.equal(off.skipped[0].reason, 'auto_rules_off');

  // Auto resume only on a later UTC day, and only when the rule is ON.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const resumePlan = evaluateAutoRules({
    config: { ...config, max_spend_without_order: 0, auto_resume_next_day: true, last_pause_at: yesterday },
    snapshot: { ...snapshot, spend: 10, orders: 3, cpa: 3.33 },
    now: Date.now(),
  });
  assert.deepEqual(resumePlan.actions.map((item) => `${item.action}:${item.object_id}`), ['resume:c2']);
});

