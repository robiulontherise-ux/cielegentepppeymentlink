// Social Agent dashboard API — BYOK storage, masked GET, preserve-on-partial-save,
// IDOR protection, opaque webhook regeneration and Telegram auto setWebhook/deleteWebhook.
//
//   node --test test/social-config.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { decryptSecret, socialConfigKey, webhookRecordKey } from '../../shared/socialAgent.js';

const BASE = 'https://api.socialagent.site';
const SECRET = 'unit-test-social-config-hmac-secret-32';
const CLIENT = 'client-a';
const BRAND_ID = 'brand-a';
const BRAND = '12-000901';
const HEADERS = {
  'content-type': 'application/json',
  'x-requested-with': 'sa-section',
  origin: 'https://socialagent.site',
};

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

function makeEnv(overrides = {}) {
  return {
    HMAC_SECRET: SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site,https://www.socialagent.site',
    BRAND_KV: makeKv({
      [`brand:${CLIENT}:${BRAND_ID}`]: { id: BRAND_ID, client_id: CLIENT, brand_unique_code: BRAND, name: 'Alpha' },
      [`brand:${CLIENT}:brand-c`]: { id: 'brand-c', client_id: 'other-client', brand_unique_code: '99-999999' },
    }),
    AUTH_WORKER: {
      async fetch() {
        return jsonResponse({ ok: true, user: { client_id: CLIENT, email: 'owner@example.com' } });
      },
    },
    ...overrides,
  };
}

function api(path, { method = 'GET', body = null, headers = HEADERS } = {}) {
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
  });
}

async function readConfig(env) {
  const response = await handleRequest(api(`/api/social/config?brand_id=${BRAND_ID}`), env);
  return { response, body: await response.json() };
}

test('GET /api/social/config issues an opaque webhook_code + unique verify token', async () => {
  const env = makeEnv();
  const { response, body } = await readConfig(env);
  assert.equal(response.status, 200);
  assert.equal(body.brand_code, BRAND);
  assert.match(body.webhook_code, /^[A-Za-z0-9_-]{20,80}$/);
  assert.match(body.verify_token, /^sa_verify_/);
  assert.equal(body.webhook_urls.meta, `https://api.socialagent.site/webhooks/meta/${body.webhook_code}`);
  assert.equal(body.webhook_urls.telegram, `https://api.socialagent.site/webhooks/telegram/${body.webhook_code}`);
  assert.equal(body.channels.messenger.configured, false);

  const mapping = JSON.parse(await env.BRAND_KV.get(webhookRecordKey(body.webhook_code)));
  assert.equal(mapping.brand_code, BRAND);
  assert.equal(mapping.client_id, CLIENT);

test('GET requires a session and refuses another client brand (IDOR-safe)', async () => {
  const env = makeEnv();
  const anonymous = await handleRequest(new Request(`${BASE}/api/social/config?brand_id=${BRAND_ID}`), {
    ...env,
    AUTH_WORKER: { async fetch() { return jsonResponse({ ok: false }, 401); } },
  });
  assert.equal(anonymous.status, 401);

  const foreign = await handleRequest(api(`/api/social/config?brand_id=${BRAND_ID}`, {
    headers: { ...HEADERS, cookie: 'session=x' },
  }), {
    ...env,
    AUTH_WORKER: { async fetch() { return jsonResponse({ ok: true, user: { client_id: 'other-client' } }); } },
  });
  assert.equal(foreign.status, 404);

  // A record that exists under the requested key but belongs to another client is a 403.
  const crossTenant = await handleRequest(api('/api/social/config?brand_id=brand-c'), env);
  assert.equal(crossTenant.status, 403);
  assert.equal((await crossTenant.json()).error, 'cross_tenant_denied');

  const unknown = await handleRequest(api('/api/social/config?brand_id=missing'), env);
  assert.equal(unknown.status, 404);
});

test('POST saves encrypted BYOK secrets, returns masks only and preserves masked fields', async () => {
  const env = makeEnv();
  const first = await handleRequest(api('/api/social/config', {
    method: 'POST',
    body: {
      brand_id: BRAND_ID,
      channels: {
        messenger: { page_id: 'PAGE1', page_access_token: 'EAAB-page-token-1234', meta_app_secret: 'app-secret-9876' },
      },
    },
  }), env);
  assert.equal(first.status, 200);
  const saved = await first.json();
  assert.equal(saved.channels.messenger.configured, true);
  assert.equal(saved.channels.messenger.has_page_token, true);
  assert.equal(saved.channels.messenger.page_token_last4, '1234');
  assert.equal(saved.channels.messenger.has_app_secret, true);
  assert.equal(saved.channels.messenger.app_secret_last4, '9876');
  assert.equal(JSON.stringify(saved).includes('EAAB-page-token-1234'), false, 'raw token never returned');

  const stored = JSON.parse(await env.BRAND_KV.get(socialConfigKey(BRAND)));
  assert.match(stored.channels.messenger.page_access_token, /^enc:v1:/);
  assert.equal(await decryptSecret(env, stored.channels.messenger.page_access_token), 'EAAB-page-token-1234');
  assert.equal(await decryptSecret(env, stored.channels.messenger.meta_app_secret), 'app-secret-9876');
  assert.equal(JSON.parse(await env.BRAND_KV.get('meta:page:PAGE1')).brand_unique_code, BRAND);

  // Re-saving with masked values keeps the ciphertext unchanged.
  const second = await handleRequest(api('/api/social/config', {
    method: 'POST',
    body: {
      brand_id: BRAND_ID,
      channels: { messenger: { page_access_token: '••••1234', meta_app_secret: '' } },
    },
  }), env);
  assert.equal(second.status, 200);
  const storedAgain = JSON.parse(await env.BRAND_KV.get(socialConfigKey(BRAND)));
  assert.equal(storedAgain.channels.messenger.page_access_token, stored.channels.messenger.page_access_token);
  assert.equal(storedAgain.channels.messenger.meta_app_secret, stored.channels.messenger.meta_app_secret);
});

test('POST without a platform encryption secret fails closed (503)', async () => {
  const env = makeEnv({ HMAC_SECRET: '' });
  const response = await handleRequest(api('/api/social/config', {
    method: 'POST',
    body: { brand_id: BRAND_ID, channels: { messenger: { page_id: 'P', page_access_token: 't', meta_app_secret: 's' } } },
  }), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'encryption_secret_missing');
});

test('POST requires the dashboard CSRF header', async () => {
  const env = makeEnv();
  const response = await handleRequest(api('/api/social/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://socialagent.site' },
    body: { brand_id: BRAND_ID, channels: {} },
  }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'csrf_header_missing');
});


test('Telegram: save validates getMe, auto setWebhook and shows Connected: @username', async () => {
  const env = makeEnv();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (url.includes('/getMe')) return jsonResponse({ ok: true, result: { id: 42, username: 'alpha_bot' } });
    if (url.includes('/setWebhook')) return jsonResponse({ ok: true, result: true });
    if (url.includes('/deleteWebhook')) return jsonResponse({ ok: true, result: true });
    return jsonResponse({ ok: false }, 404);
  };
  try {
    const response = await handleRequest(api('/api/social/config', {
      method: 'POST',
      body: { brand_id: BRAND_ID, channels: { telegram: { bot_token: '123456:ABCDEF-test-token' } } },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.channels.telegram.configured, true);
    assert.equal(body.channels.telegram.bot_username, 'alpha_bot');
    assert.equal(body.channels.telegram.bot_token_last4, 'oken');
    assert.equal(JSON.stringify(body).includes('123456:ABCDEF-test-token'), false);

    const setWebhook = calls.find((call) => call.url.includes('/setWebhook'));
    assert.ok(setWebhook, 'setWebhook is called automatically');
    assert.equal(setWebhook.body.url, `https://api.socialagent.site/webhooks/telegram/${body.webhook_code}`);
    assert.match(setWebhook.body.secret_token, /^sa_tg_/);

    const stored = JSON.parse(await env.BRAND_KV.get(socialConfigKey(BRAND)));
    assert.match(stored.channels.telegram.bot_token, /^enc:v1:/);
    assert.equal(await decryptSecret(env, stored.channels.telegram.bot_token), '123456:ABCDEF-test-token');

    // Disconnect calls deleteWebhook and clears the token + username.
    const disconnected = await handleRequest(api('/api/social/disconnect', {
      method: 'POST',
      body: { brand_id: BRAND_ID, channel: 'telegram' },
    }), env);
    assert.equal(disconnected.status, 200);
    const after = await disconnected.json();
    assert.equal(after.channels.telegram.configured, false);
    assert.equal(after.channels.telegram.bot_username, '');
    assert.ok(calls.some((call) => call.url.includes('/deleteWebhook')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Telegram: an invalid Bot Token is rejected and nothing is stored', async () => {
  const env = makeEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ ok: false, description: 'Unauthorized' }, 401);
  try {
    const response = await handleRequest(api('/api/social/config', {
      method: 'POST',
      body: { brand_id: BRAND_ID, channels: { telegram: { bot_token: 'bad-token' } } },
    }), env);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'telegram_bot_token_invalid');
    assert.equal(await env.BRAND_KV.get(socialConfigKey(BRAND)), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Regenerate replaces the opaque code (old URL 404s) and re-registers Telegram', async () => {
  const env = makeEnv();
  const originalFetch = globalThis.fetch;
  const setWebhookCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/getMe')) return jsonResponse({ ok: true, result: { id: 42, username: 'alpha_bot' } });
    if (url.includes('/setWebhook')) {
      setWebhookCalls.push(JSON.parse(String(init.body)));
      return jsonResponse({ ok: true, result: true });
    }
    return jsonResponse({ ok: true, result: true });
  };
  try {
    const before = await readConfig(env);
    await handleRequest(api('/api/social/config', {
      method: 'POST',
      body: { brand_id: BRAND_ID, channels: { telegram: { bot_token: '123456:token' } } },
    }), env);

    const response = await handleRequest(api('/api/social/webhook/regenerate', {
      method: 'POST',
      body: { brand_id: BRAND_ID },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.notEqual(body.webhook_code, before.body.webhook_code);
    assert.notEqual(body.verify_token, before.body.verify_token);
    assert.equal(body.telegram_webhook.ok, true);
    assert.equal(setWebhookCalls.at(-1).url, `https://api.socialagent.site/webhooks/telegram/${body.webhook_code}`);

    assert.equal(await env.BRAND_KV.get(webhookRecordKey(before.body.webhook_code)), null, 'old code is deleted');
    assert.ok(await env.BRAND_KV.get(webhookRecordKey(body.webhook_code)));

    const oldChallenge = await handleRequest(new Request(
      `${BASE}/webhooks/meta/${before.body.webhook_code}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(before.body.verify_token)}&hub.challenge=1`,
    ), env);
    assert.equal(oldChallenge.status, 404);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

});
