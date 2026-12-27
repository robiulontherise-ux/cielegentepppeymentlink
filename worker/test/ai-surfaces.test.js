// AI surfaces: the No-Code auto-render widget (ON / OFF / 0 credits), custom-web-ai-worker
// API key + Origin allowlist, checkoutworker return_url allowlist, apiworker ingest, and
// the WhatsApp / TikTok dashboard options.
//
//   cd worker && node --test test/ai-surfaces.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHmac } from 'node:crypto';

import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';
import customWeb from '../custom-web-ai-worker/src/index.js';
import { handleRequest as checkoutRequest } from '../checkout-worker/src/index.js';
import apiWorker from '../api-worker/src/index.js';
import { generateWebAgentKey, generateWebAgentProxySecret, normalizeWebAgentRecord } from '../shared/webAgentKey.js';
import { readAiSignatureHeaders, verifyAiRequest } from '../shared/aiSignature.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRAND = '12-000700';
const HMAC = 'unit-test-surfaces-hmac-secret-32-chars';
const CLIENT = 'client-a';
const BRAND_ID = 'brand-a';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

test('WhatsApp has exactly 2 options (BYOK active + Baileys coming soon) and TikTok is live', async () => {
  const source = await readFile(path.join(here, '..', '..', 'src', 'components', 'my-site', 'SocialCustomAgent.tsx'), 'utf8');
  assert.doesNotMatch(source, /embedded/i, 'the Embedded Signup option is removed');
  assert.doesNotMatch(source, /Embedded Signup/i);
  assert.match(source, /Business API \(BYOK/);
  assert.match(source, /Baileys/);
  assert.match(source, /Coming Soon/);
  assert.match(source, /TikTok Business Messaging/);
  assert.match(source, /soon: false/, 'TikTok is a live channel now');
  assert.match(source, /Pending TikTok App Keys/);
  const whatsappOptions = source.slice(source.indexOf("id: 'byok' as const"), source.indexOf('].map((option)'));
  assert.equal((whatsappOptions.match(/id: '(byok|qr)' as const/g) || []).length, 2, 'only 2 WhatsApp options');
});

async function loadClientWorker() {
  const source = buildClientWorkerSource({ design: DEFAULT_DESIGN });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const mod = await import(moduleUrl);
  return mod.default;
}

function clientEnv({ enabled = true, credits = 3000, host = 'shop-a.example' } = {}) {
  const kv = makeKv({
    [`brand:${BRAND}`]: { brand_unique_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID },
    [`section:site:${CLIENT}:${BRAND_ID}:agent_web`]: {
      config: { enabled, agentName: 'Maya', themeColor: '#10b981', greeting: 'হ্যালো', position: 'right' },
    },
    [`section:site:hostname:${host}`]: {
      hostname: host, brand_unique_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID, status: 'on',
    },
  });
  return {
    BRAND_UNIQUE_CODE: BRAND,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    WORKER_API_KEY: 'worker-api-key-with-enough-length',
    AI_PROXY_SECRET: 'unit-test-proxy-secret-with-32-chars-min',
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    AI_WORKER: {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/credits/status')) {
          return jsonResponse({ ok: true, service_on: true, credits: { credits } });
        }
        return jsonResponse({
          ok: true,
          reply: 'নমস্কার!',
          products: [{ name: 'Smart Watch', price: 1250, currency: 'BDT', link: 'https://shop-a.example/category/general/p1?s=1' }],
        });
      },
    },
  };
}

async function withMiddleFetch(fn) {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = {
    default: { match: async () => null, put: async () => {}, delete: async () => {} },
  };
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/nc/v1/posts')) return jsonResponse({ ok: true, posts: [] });
    if (href.includes('/api/nc/v1/sitemap')) return jsonResponse({ ok: true, categories: [], posts: [] });
    if (href.includes('/api/nc/v1/brand')) return jsonResponse({ ok: true, brand: { brand_unique_code: BRAND } });
    return jsonResponse({ ok: true });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

test('No-Code: widget auto-renders only when enabled + hostname matches + credits > 0', async () => {
  const worker = await loadClientWorker();
  await withMiddleFetch(async () => {
    const on = await worker.fetch(new Request('https://shop-a.example/'), clientEnv({ host: 'shop-a.example', credits: 3000 }), { waitUntil() {} });
    assert.equal(on.status, 200);
    const onHtml = await on.text();
    assert.match(onHtml, /id="sa-ai-fab"/, 'enabled + credits -> floating AI button');
    assert.match(onHtml, /\/__sa_ai\/message/, 'same-origin proxy route');
    assert.match(onHtml, /data-credits="3000"/);

    const off = await worker.fetch(new Request('https://shop-b.example/'), clientEnv({ host: 'shop-b.example', enabled: false }), { waitUntil() {} });
    const offHtml = await off.text();
    assert.doesNotMatch(offHtml, /sa-ai-fab/, 'service OFF -> nothing rendered');

    const zero = await worker.fetch(new Request('https://shop-c.example/'), clientEnv({ host: 'shop-c.example', credits: 0 }), { waitUntil() {} });
    const zeroHtml = await zero.text();
    assert.doesNotMatch(zeroHtml, /sa-ai-fab/, '0 credits -> nothing rendered');

    const foreign = await worker.fetch(new Request('https://evil.example/'), clientEnv({ host: 'shop-a.example' }), { waitUntil() {} });
    const foreignHtml = await foreign.text();
    assert.doesNotMatch(foreignHtml, /sa-ai-fab/, 'an unregistered hostname renders nothing');
  });
});

test('No-Code: the same-origin proxy forwards to the AI worker with the per-brand secret', async () => {
  const worker = await loadClientWorker();
  await withMiddleFetch(async () => {
    const env = clientEnv({ host: 'shop-d.example' });
    const response = await worker.fetch(new Request('https://shop-d.example/__sa_ai/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'দাম কত?' }),
    }), env, { waitUntil() {} });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.reply, 'নমস্কার!');
    assert.equal(data.products[0].price, 1250);
  });
});

test('custom-web-ai-worker: API key + Origin allowlist (403 domain_not_allowed) + widget.js', async () => {
  const generated = await generateWebAgentKey();
  const record = normalizeWebAgentRecord({
    public_id: generated.public_id,
    brand_unique_code: BRAND,
    client_id: CLIENT,
    brand_id: BRAND_ID,
    key_hash: generated.key_hash,
    status: 'active',
    registered_hostnames: ['shop.example'],
  });
  const kv = makeKv({
    [`webagent:key:${generated.public_id}`]: record,
    [`webagent:hash:${generated.key_hash}`]: record,
    [`brand:${BRAND}`]: { brand_unique_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID, status: 'on' },
  });
  const env = {
    HMAC_SECRET: HMAC,
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    AI_WORKER: {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/credits/status')) {
          return jsonResponse({ ok: true, service_on: true, credits: { credits: 3000 } });
        }
        return jsonResponse({ ok: true, reply: 'হ্যালো!', products: [] });
      },
    },
  };

  const health = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/health'), env);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.service, 'custom-web-ai-worker');
  assert.equal(healthBody.neon, false);

  const widget = await customWeb.fetch(new Request(`https://socialagent.site/api/web-agent/widget.js?key=${generated.public_id}`), env);
  assert.equal(widget.status, 200);
  assert.match(await widget.text(), /sa-ai-btn/);

  const denied = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ key: generated.public_id, text: 'hi' }),
  }), env);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'domain_not_allowed');

  const noKey = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
    body: JSON.stringify({ text: 'hi' }),
  }), env);
  assert.equal(noKey.status, 401);

  const allowed = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
    body: JSON.stringify({ key: generated.public_id, text: 'দাম কত?' }),
  }), env);
  assert.equal(allowed.status, 200);
  const allowedBody = await allowed.json();
  assert.equal(allowedBody.reply, 'হ্যালো!');
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://shop.example');
});
test('custom-web-ai-worker: without HMAC_SECRET the brand proxy secret signs the AI hop', async () => {
  const generated = await generateWebAgentKey();
  const proxySecret = generateWebAgentProxySecret();
  const record = normalizeWebAgentRecord({
    public_id: generated.public_id,
    brand_unique_code: BRAND,
    client_id: CLIENT,
    brand_id: BRAND_ID,
    key_hash: generated.key_hash,
    status: 'active',
    registered_hostnames: ['shop.example'],
  });
  const kv = makeKv({
    [`webagent:key:${generated.public_id}`]: record,
    [`webagent:proxy:${BRAND}`]: { brand_unique_code: BRAND, secret: proxySecret },
    [`brand:${BRAND}`]: { brand_unique_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID, status: 'on' },
  });

  const seen = [];
  const env = {
    // Deliberately NO HMAC_SECRET: a Custom Website deployment may only carry the
    // per-brand `webagent:proxy:{brand}` secret.
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    AI_WORKER: {
      async fetch(request) {
        const url = new URL(request.url);
        const raw = await request.text();
        const headers = readAiSignatureHeaders(request);
        const verified = await verifyAiRequest(proxySecret, { ...headers, body: raw });
        seen.push({ path: url.pathname, verified: verified.ok, action: headers.action });
        if (!verified.ok) return jsonResponse({ ok: false, error: verified.error }, 401);
        if (url.pathname.endsWith('/credits/status')) {
          return jsonResponse({ ok: true, service_on: true, credits: { credits: 3000 } });
        }
        return jsonResponse({ ok: true, reply: 'হ্যালো!', products: [] });
      },
    },
  };

  const health = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/health'), env);
  const healthBody = await health.json();
  assert.equal(healthBody.hmac_secret, false, 'health reports the missing platform secret');
  assert.equal(healthBody.brand_proxy_secret, 'kv webagent:proxy:{brand}');

  const response = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
    body: JSON.stringify({ key: generated.public_id, text: 'দাম কত?' }),
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reply, 'হ্যালো!');
  assert.deepEqual(seen.map((entry) => entry.verified), [true, true], 'both hops are signed with the brand proxy secret');
  assert.deepEqual(seen.map((entry) => entry.action), ['credits_status', 'web_message']);
});

test('custom-web-ai-worker: no secret at all is a 503 (never an unsigned hop)', async () => {
  const generated = await generateWebAgentKey();
  const record = normalizeWebAgentRecord({
    public_id: generated.public_id,
    brand_unique_code: BRAND,
    client_id: CLIENT,
    brand_id: BRAND_ID,
    key_hash: generated.key_hash,
    status: 'active',
    registered_hostnames: ['shop.example'],
  });
  const kv = makeKv({ [`webagent:key:${generated.public_id}`]: record });
  let hops = 0;
  const env = {
    BRAND_KV: kv,
    AI_WORKER: { async fetch() { hops += 1; return jsonResponse({ ok: true }); } },
  };
  const response = await customWeb.fetch(new Request('https://socialagent.site/api/web-agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
    body: JSON.stringify({ key: generated.public_id, text: 'hi' }),
  }), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'ai_worker_unavailable');
  assert.equal(hops, 0, 'the AI worker is never called without a signature');
});



test('checkoutworker: a browser return_url on a foreign domain is 403 domain_not_allowed', async () => {
  const kv = makeKv({
    [`brand:${BRAND}`]: {
      brand_unique_code: BRAND,
      client_id: CLIENT,
      brand_id: BRAND_ID,
      status: 'on',
      hostname: 'shop.example',
      api_key: 'brand-api-key',
      webhook_secret: 'brand-webhook-secret',
    },
    [`paylink:${BRAND}:pl_demo`]: { link_id: 'pl_demo', title: 'Demo', payable_amount: 100, currency: 'BDT' },
  });
  const env = {
    HMAC_SECRET: HMAC,
    JWT_Secret: 'checkout-jwt-secret-at-least-32-characters',
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
  };

  const foreignReturn = await checkoutRequest(new Request(
    `https://checkout.socialagent.site/pay/${BRAND}/pl_demo?sig=abc&ts=1&return_url=${encodeURIComponent('https://evil.example/steal')}`,
    { headers: { origin: 'https://shop.example' } },
  ), env);
  assert.equal(foreignReturn.status, 403);
  assert.match(await foreignReturn.text(), /Domain Not Allowed/);
  assert.equal(foreignReturn.headers.get('x-checkout-error'), 'domain_not_allowed');

  const foreignOrigin = await checkoutRequest(new Request(
    `https://checkout.socialagent.site/pay/${BRAND}/pl_demo?sig=abc&ts=1`,
    { headers: { origin: 'https://evil.example' } },
  ), env);
  assert.equal(foreignOrigin.status, 403);
  assert.equal(foreignOrigin.headers.get('x-checkout-error'), 'domain_not_allowed');

  // Server-to-server (no Origin) keeps the existing signature path: not a domain error.
  const s2s = await checkoutRequest(new Request(
    `https://checkout.socialagent.site/pay/${BRAND}/pl_demo?sig=abc&ts=1&return_url=${encodeURIComponent('https://evil.example/steal')}`,
  ), env);
  assert.equal(s2s.status, 403);
  assert.notEqual(s2s.headers.get('x-checkout-error'), 'domain_not_allowed');
});

test('apiworker: a verified Meta webhook forwards to the AI worker and answers 200 immediately', async () => {
  const raw = JSON.stringify({
    object: 'page',
    entry: [{ id: 'PAGE1', messaging: [{ sender: { id: 'u1' }, message: { text: 'দাম কত?' } }] }],
  });
  const signature = `sha256=${createHmac('sha256', 'app-secret-with-at-least-32-characters').update(raw).digest('hex')}`;
  const forwarded = [];
  const env = {
    META_APP_SECRET: 'app-secret-with-at-least-32-characters',
    HMAC_SECRET: HMAC,
    BRAND_KV: makeKv({
      'meta:page:PAGE1': { brand_unique_code: BRAND, client_id: CLIENT, brand_id: BRAND_ID },
    }),
    AI_WORKER: {
      async fetch(request) {
        forwarded.push({
          url: String(request.url),
          headers: Object.fromEntries(request.headers),
          body: await request.text(),
        });
        return jsonResponse({ ok: true, queued: 1 });
      },
    },
  };

  let pending = null;
  const ctx = { waitUntil(promise) { pending = promise; } };
  const response = await apiWorker.fetch(new Request('https://api.socialagent.site/webhooks/meta', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body: raw,
  }), env, ctx);
  if (pending) await pending;
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.received, true);
  assert.equal(data.messages, 1);
  assert.equal(data.ai_forwarded, true);
  assert.equal(forwarded.length, 1);
  assert.match(forwarded[0].url, /\/internal\/ai\/social\/ingest$/);
  assert.ok(forwarded[0].headers['x-ai-signature'], 'the forward is HMAC-signed');
  const sent = JSON.parse(forwarded[0].body);
  assert.equal(sent.brand, BRAND);
  assert.equal(sent.messages[0].text, 'দাম কত?');
  assert.equal(sent.messages[0].channel, 'messenger');

  const unsigned = await apiWorker.fetch(new Request('https://api.socialagent.site/webhooks/meta', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw,
  }), env, { waitUntil(promise) { return promise; } });
  assert.equal(unsigned.status, 401);
});

test('apiworker: the Telegram webhook verifies its secret and forwards the update', async () => {
  const forwarded = [];
  const env = {
    TELEGRAM_AI_WEBHOOK_SECRET: 'tg-secret',
    HMAC_SECRET: HMAC,
    AI_WORKER: {
      async fetch(request) {
        forwarded.push(await request.text());
        return jsonResponse({ ok: true, queued: 1 });
      },
    },
  };
  const body = JSON.stringify({ update_id: 1, message: { chat: { id: 555 }, text: 'হ্যালো' } });
  let pending = null;
  const ctx = { waitUntil(promise) { pending = promise; } };
  const ok = await apiWorker.fetch(new Request(`https://api.socialagent.site/webhooks/telegram?brand=${BRAND}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'tg-secret' },
    body,
  }), env, ctx);
  if (pending) await pending;
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ai_forwarded, true);
  assert.equal(JSON.parse(forwarded[0]).messages[0].channel, 'telegram');

  const bad = await apiWorker.fetch(new Request('https://api.socialagent.site/webhooks/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
    body,
  }), env, { waitUntil() {} });
  assert.equal(bad.status, 401);
});
