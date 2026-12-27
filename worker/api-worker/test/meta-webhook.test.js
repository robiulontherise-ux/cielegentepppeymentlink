// Opaque `webhook_code` routing for the BYOK Meta + Telegram webhooks.
//
//   node --test test/meta-webhook.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { verifyMetaChallenge, verifyMetaSignature, webhookCodeFromPath, META_WEBHOOK_PREFIX } from '../src/meta-webhook.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';
import { encryptSecret, emptySocialConfig, normalizeSocialConfig, socialConfigKey, webhookRecordKey } from '../../shared/socialAgent.js';

const BASE = 'https://api.socialagent.site';
const SECRET = 'unit-test-social-hmac-secret-32-chars-min';
const BRAND = '12-000900';
const CLIENT = 'client-a';
const BRAND_ID = 'brand-a';
const CODE = 'opaqueWebhookCodeForTests_0123456789';
const VERIFY = 'sa_verify_test_token_value';
const APP_SECRET = 'meta-app-secret-for-tests-0123456789';
const TG_SECRET = 'sa_tg_test_secret_token';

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

async function seedBrand(env, { code = CODE, verify = VERIFY } = {}) {
  const config = normalizeSocialConfig(emptySocialConfig(BRAND), BRAND);
  config.client_id = CLIENT;
  config.brand_id = BRAND_ID;
  config.webhook_code = code;
  config.verify_token = verify;
  config.channels.messenger.page_id = 'PAGE1';
  config.channels.messenger.page_access_token = await encryptSecret(env, 'page-token-value');
  config.channels.messenger.page_token_last4 = 'alue';
  config.channels.messenger.meta_app_secret = await encryptSecret(env, APP_SECRET);
  config.channels.messenger.app_secret_last4 = '6789';
  config.channels.telegram.secret_token = TG_SECRET;
  await env.BRAND_KV.put(socialConfigKey(BRAND), JSON.stringify(config));
  await env.BRAND_KV.put(webhookRecordKey(code), JSON.stringify({
    brand_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID, created_at: new Date().toISOString(),
  }));
}

async function makeEnv() {
  const env = {
    HMAC_SECRET: SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BRAND_KV: makeKv(),
    AI_WORKER: {
      calls: [],
      async fetch(request) {
        this.calls.push(await request.text());
        return jsonResponse({ ok: true, queued: 1 });
      },
    },
  };
  await seedBrand(env);
  return env;
}

function challengeUrl(code, { mode = 'subscribe', token = VERIFY, challenge = '1158201444' } = {}) {
  const params = new URLSearchParams();
  if (mode !== null) params.set('hub.mode', mode);
  if (token !== null) params.set('hub.verify_token', token);
  if (challenge !== null) params.set('hub.challenge', challenge);
  return `${BASE}/webhooks/meta/${code}?${params.toString()}`;
}

test('webhookCodeFromPath only accepts one opaque segment', () => {
  assert.equal(webhookCodeFromPath(`${META_WEBHOOK_PREFIX}${CODE}`, META_WEBHOOK_PREFIX), CODE);
  assert.equal(webhookCodeFromPath('/webhooks/meta/abc/def', META_WEBHOOK_PREFIX), '');
  assert.equal(webhookCodeFromPath('/webhooks/meta/', META_WEBHOOK_PREFIX), '');

test('GET /webhooks/meta/{code} returns the challenge for the brand verify token', async () => {
  const env = await makeEnv();
  const ok = await handleRequest(new Request(challengeUrl(CODE)), env);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-type') || '', /^text\/plain/);
  assert.equal(await ok.text(), '1158201444');

  const wrong = await handleRequest(new Request(challengeUrl(CODE, { token: 'nope' })), env);
  assert.equal(wrong.status, 403);

  const wrongMode = await handleRequest(new Request(challengeUrl(CODE, { mode: 'unsubscribe' })), env);
  assert.equal(wrongMode.status, 400);
});

test('an unknown webhook_code is a 404 and a brand without a verify token is refused', async () => {
  const env = await makeEnv();
  const unknown = await handleRequest(new Request(challengeUrl('unknownOpaqueCode_000000000000')), env);
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, 'unknown_webhook_code');

  const noCode = await handleRequest(new Request(`${BASE}/webhooks/meta`), env);
  assert.equal(noCode.status, 404);

  await seedBrand(env, { verify: '' });
  const missing = await handleRequest(new Request(challengeUrl(CODE)), env);
  assert.equal(missing.status, 403);
  assert.equal((await missing.json()).error, 'brand_verify_token_missing');
});

test('verifyMetaChallenge compares against the supplied brand token only', () => {
  const params = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'abc', 'hub.challenge': '42' });
  assert.equal(verifyMetaChallenge(params, 'abc').ok, true);
  assert.equal(verifyMetaChallenge(params, 'other').ok, false);
  assert.equal(verifyMetaChallenge(params, '').error, 'brand_verify_token_missing');
});

test('POST /webhooks/meta/{code} verifies HMAC with THAT brand app secret and forwards', async () => {
  const env = await makeEnv();
  const raw = JSON.stringify({
    object: 'page',
    entry: [{ id: 'PAGE1', messaging: [{ sender: { id: 'u1' }, message: { mid: 'm1', text: 'দাম কত?' } }] }],
  });
  const signature = await hmacSha256Hex(APP_SECRET, raw);
  let pending = null;
  const response = await handleRequest(new Request(`${BASE}/webhooks/meta/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: raw,
  }), env, { waitUntil(promise) { pending = promise; } });
  if (pending) await pending;
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ai_forwarded, true);
  assert.equal(body.messages, 1);
  assert.equal(env.AI_WORKER.calls.length, 1);
  const sent = JSON.parse(env.AI_WORKER.calls[0]);
  assert.equal(sent.brand, BRAND);
  assert.equal(sent.messages[0].channel, 'messenger');
});


test('POST rejects a missing header (401), a wrong signature (403) and a brand with no app secret (403, no global fallback)', async () => {
  const env = await makeEnv();
  const raw = JSON.stringify({ object: 'page', entry: [{ id: 'PAGE1', messaging: [] }] });
  const signature = await hmacSha256Hex(APP_SECRET, raw);

  const missing = await handleRequest(new Request(`${BASE}/webhooks/meta/${CODE}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: raw,
  }), env);
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, 'signature_header_missing');

  const invalid = await handleRequest(new Request(`${BASE}/webhooks/meta/${CODE}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` }, body: raw,
  }), env);
  assert.equal(invalid.status, 403);
  assert.equal((await invalid.json()).error, 'invalid_signature');

  // A central META_APP_SECRET is deliberately present but MUST NOT be used.
  const noBrandSecret = await makeEnv();
  const config = JSON.parse(await noBrandSecret.BRAND_KV.get(socialConfigKey(BRAND)));
  config.channels.messenger.meta_app_secret = '';
  await noBrandSecret.BRAND_KV.put(socialConfigKey(BRAND), JSON.stringify(config));
  const denied = await handleRequest(new Request(`${BASE}/webhooks/meta/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: raw,
  }), { ...noBrandSecret, META_APP_SECRET: APP_SECRET });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'brand_app_secret_missing');
});

test('verifyMetaSignature never accepts an unsigned payload', async () => {
  const payload = '{"object":"page"}';
  const signature = await hmacSha256Hex(APP_SECRET, payload);
  assert.equal((await verifyMetaSignature(payload, signature, APP_SECRET)).error, 'signature_header_missing');
  assert.equal((await verifyMetaSignature(payload, `sha256=${signature}`, APP_SECRET)).ok, true);
  assert.equal((await verifyMetaSignature(payload, `sha256=${signature}`, '')).error, 'brand_app_secret_missing');
});

test('a repeated message mid is deduplicated (short TTL in BRAND_KV)', async () => {
  const env = await makeEnv();
  const raw = JSON.stringify({
    object: 'page',
    entry: [{ id: 'PAGE1', messaging: [{ sender: { id: 'u1' }, message: { mid: 'dup-1', text: 'hi' } }] }],
  });
  const signature = await hmacSha256Hex(APP_SECRET, raw);
  const send = () => handleRequest(new Request(`${BASE}/webhooks/meta/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: raw,
  }), env, { waitUntil(promise) { return promise; } });
  const first = await send();
  const second = await send();
  assert.equal((await first.json()).messages, 1);
  assert.equal((await second.json()).messages, 0);
  assert.equal(env.AI_WORKER.calls.length, 1);
});

test('POST /webhooks/telegram/{code} verifies the brand secret_token and dedups update_id', async () => {
  const env = await makeEnv();
  const update = JSON.stringify({ update_id: 77, message: { message_id: 5, chat: { id: 555 }, text: 'হ্যালো' } });

  const bad = await handleRequest(new Request(`${BASE}/webhooks/telegram/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
    body: update,
  }), env);
  assert.equal(bad.status, 401);

  let pending = null;
  const ok = await handleRequest(new Request(`${BASE}/webhooks/telegram/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': TG_SECRET },
    body: update,
  }), env, { waitUntil(promise) { pending = promise; } });
  if (pending) await pending;
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ai_forwarded, true);

  const duplicate = await handleRequest(new Request(`${BASE}/webhooks/telegram/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': TG_SECRET },
    body: update,
  }), env);
  assert.equal((await duplicate.json()).duplicate, true);

  const ignored = await handleRequest(new Request(`${BASE}/webhooks/telegram/${CODE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': TG_SECRET },
    body: JSON.stringify({ update_id: 78, callback_query: { id: 'x' } }),
  }), env);
  assert.equal(ignored.status, 200);
  assert.equal((await ignored.json()).ignored, true);

  const unknown = await handleRequest(new Request(`${BASE}/webhooks/telegram/nope_000000000000000000`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': TG_SECRET },
    body: update,
  }), env);
  assert.equal(unknown.status, 404);
});

test('/health advertises the opaque webhook + BYOK dashboard endpoints', async () => {
  const env = await makeEnv();
  const response = await handleRequest(new Request(`${BASE}/health`), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.endpoints.includes('GET /webhooks/meta/{webhook_code}'));
  assert.ok(body.endpoints.includes('POST /webhooks/telegram/{webhook_code}'));
  assert.ok(body.endpoints.includes('POST /api/social/config'));
});

});
