// socialagent-ai-worker: credit wallet, model fallback, Whisper, zero-hallucination
// catalog, HMAC internal routes and the Queue retry path. No Cloudflare runtime needed.
//
//   cd worker && node --test test/ai-worker.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FREE_AI_REPLY_CREDITS,
  TOPUP_CREDITS,
  applyTopup,
  alertDecision,
  consumeCredit,
  creditAlertText,
  initialCreditRecord,
  markAlertSent,
  normalizeCreditRecord,
} from '../shared/aiCredits.js';
import {
  buildCatalog,
  buildProductCards,
  parseAiJson,
  resolveProductIds,
  sanitizeModelReply,
} from '../shared/aiCatalog.js';
import { handleCreditOp } from '../ai-worker/src/credit-core.js';
import {
  AiQueueRetryError,
  detectLanguage,
  generateAiReply,
  transcribeVoice,
} from '../ai-worker/src/engine.js';
import aiWorker, {
  handleQueue,
  handleRequest,
  replyForBrand,
  resolveBrandContext,
} from '../ai-worker/src/index.js';
import { signedAiHeaders } from '../shared/aiSignature.js';

const BRAND = '12-000001';
const HMAC = 'unit-test-ai-hmac-secret-at-least-32-chars';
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

// One fake AiCreditObject per brand, backed by an in-memory storage map.
function makeCreditNamespace() {
  const stores = new Map();
  return {
    idFromName(name) { return name; },
    get(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      const storage = {
        async get(key) {
          const value = map.get(key);
          return value ? JSON.parse(JSON.stringify(value)) : undefined;
        },
        async put(key, value) { map.set(key, JSON.parse(JSON.stringify(value))); },
      };
      return {
        async fetch(request) {
          const url = new URL(request.url);
          const payload = String(request.method).toUpperCase() === 'POST'
            ? await request.json().catch(() => ({}))
            : {};
          const result = await handleCreditOp(
            storage,
            url.pathname,
            payload,
            url.searchParams.get('brand') || payload.brand_unique_code || '',
          );
          return new Response(JSON.stringify(result.body), { status: result.status });
        },
      };
    },
  };
}

function makeAi({ failGemma = false, failAll = false, reply = null, transcript = 'দাম কত?' } = {}) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      if (model.includes('whisper')) return { text: transcript };
      if (failAll) throw new Error('429 rate limited');
      if (failGemma && model.includes('gemma')) throw new Error('429 rate limited');
      return {
        response: reply || JSON.stringify({ reply: 'নিন https://evil.example ৳999 টাকা', product_ids: ['p1', 'does-not-exist'] }),
      };
    },
  };
}

function seedEnv(overrides = {}) {
  const brandKv = makeKv({
    [`brand:${BRAND}`]: {
      brand_unique_code: BRAND,
      name: 'Alpha Store',
      status: 'on',
      client_id: CLIENT,
      brand_id: BRAND_ID,
      hostname: 'shop.example',
    },
    [`posts_cats:${BRAND}`]: ['general'],
    [`posts_index:${BRAND}:general`]: [
      { slug: 'p1', title: 'Smart Watch', category: 'general', price: 1250, serial: 1 },
    ],
    [`post:${BRAND}:general:p1`]: {
      slug: 'p1',
      title: 'Smart Watch',
      category: 'general',
      price: 1250,
      stock: 4,
      type: 'gadget',
      authenticity_type: 'original',
      thumb_url: 'https://cdn.example/watch.png',
    },
    [`paylink:${BRAND}:pl_demo`]: { link_id: 'pl_demo', payable_amount: 1250 },
  });
  const serviceKv = makeKv({
    [`section:site:${CLIENT}:${BRAND_ID}:agent_web`]: {
      config: { enabled: true, agentName: 'Maya', themeColor: '#10b981', greeting: 'হ্যালো' },
    },
    [`client:${CLIENT}:contact`]: { email: 'owner@example.com', alert_telegram_chat_id: '123456789' },
  });
  return {
    HMAC_SECRET: HMAC,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    AI_CREDITS_DO: makeCreditNamespace(),
    AI: makeAi(),
    TELEGRAM_ALERT_BOT_TOKEN: 'test-alert-bot-token',
    ...overrides,
  };
}

test('a brand starts with 3,000 free credits and each reply costs exactly 1', () => {
  const initial = initialCreditRecord(BRAND);
  assert.equal(initial.credits, FREE_AI_REPLY_CREDITS);
  assert.equal(FREE_AI_REPLY_CREDITS, 3000);

  const once = consumeCredit(initial);
  assert.equal(once.ok, true);
  assert.equal(once.record.credits, 2999);
  assert.equal(once.record.lifetime_used, 1);

  const empty = consumeCredit({ ...initial, credits: 0 });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'insufficient_credits');
  assert.equal(empty.record.credits, 0, 'the wallet never goes negative');
});

test('৳200 top-up adds exactly 3,000 credits; any other amount is rejected', () => {
  const base = normalizeCreditRecord({ credits: 0, brand_unique_code: BRAND });
  const ok = applyTopup(base, { amountBdt: 200, credits: 3000 });
  assert.equal(ok.ok, true);
  assert.equal(ok.record.credits, TOPUP_CREDITS);
  assert.equal(ok.record.spent_bdt, 200);
  assert.equal(ok.record.topups, 1);

  const bad = applyTopup(base, { amountBdt: 199, credits: 3000 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid_amount');
  assert.equal(bad.record.credits, 0);

  const forged = applyTopup(base, { amountBdt: 200, credits: 999999 });
  assert.equal(forged.ok, false);
  assert.equal(forged.error, 'invalid_credits');
});

test('<200 credits / 0 credits / service OFF alert fires once through the 3-tier target', () => {
  const low = normalizeCreditRecord({ credits: 200, brand_unique_code: BRAND });
  const first = alertDecision(low, { serviceOn: true });
  assert.equal(first.alert, true);
  assert.equal(first.reason, 'low');
  const marked = markAlertSent(low, 'low');
  assert.equal(alertDecision(marked, { serviceOn: true }).alert, false, 'low alert is once only');

  const empty = normalizeCreditRecord({ credits: 0, brand_unique_code: BRAND });
  assert.equal(alertDecision(empty, { serviceOn: true }).reason, 'empty');
  assert.equal(alertDecision(markAlertSent(empty, 'empty'), { serviceOn: true }).alert, false);

  const off = normalizeCreditRecord({ credits: 3000, brand_unique_code: BRAND });
  assert.equal(alertDecision(off, { serviceOn: false }).reason, 'service_disabled');
  assert.equal(alertDecision(markAlertSent(off, 'service_disabled'), { serviceOn: false }).alert, false);

  assert.match(creditAlertText({ brandCode: BRAND, credits: 120, reason: 'low' }), /৳200/);
  assert.match(creditAlertText({ brandCode: BRAND, credits: 0, reason: 'empty' }), /3,000|3000/);
});

test('zero-hallucination catalog: the model never writes a price or URL, the Worker attaches the real ones', async () => {
  const env = seedEnv();
  const context = await resolveBrandContext(env, { brand: BRAND });
  assert.equal(context.code, BRAND);
  assert.equal(context.serviceOn, true);

  const result = await replyForBrand(env, context, { text: 'দাম কত?' });
  assert.equal(result.ok, true);
  assert.equal(result.credits.credits, 2999, 'one successful reply = -1 credit');
  assert.equal(result.products.length, 1, 'unknown product ids are dropped');
  assert.equal(result.products[0].name, 'Smart Watch');
  assert.equal(result.products[0].price, 1250, 'price comes from the catalog, not the model');
  assert.equal(result.products[0].authenticity, 'Original');
  assert.match(result.products[0].link, /^https:\/\/shop\.example\/category\/general\/p1\?s=1$/);
  assert.doesNotMatch(result.reply, /evil\.example/, 'model URLs are stripped');
  assert.doesNotMatch(result.reply, /999/, 'model prices are stripped');

  const linked = buildCatalog({
    posts: [{ slug: 'p2', title: 'Course', category: 'general', price: 500, link_id: 'pl_demo' }],
  });
  assert.equal(linked[0].link_id, 'pl_demo');
});

test('catalog helpers parse fenced JSON and sanitize prose', () => {
  const parsed = parseAiJson('```json\n{"reply":"ok","product_ids":["a","b"]}\n```');
  assert.deepEqual(parsed, { reply: 'ok', product_ids: ['a', 'b'] });
  assert.equal(sanitizeModelReply('দাম ৳1450, দেখুন https://x.example/a'), 'দাম দেখুন');
  assert.equal(detectLanguage('দাম কত'), 'bn');
  assert.equal(detectLanguage('dam koto'), 'banglish');
  assert.equal(detectLanguage('what is the price'), 'en');

  const items = buildCatalog({ posts: [{ slug: 'a', title: 'A', price: 10 }, { slug: 'b', title: 'B', price: 20 }] });
  assert.deepEqual(resolveProductIds(['b', 'a', 'zzz'], items).map((item) => item.id), ['b', 'a']);
  const cards = buildProductCards(items, { linkFor: () => 'https://x?s=1' });
  assert.equal(cards[0].link, 'https://x?s=1');
});

test('Gemma 429 -> lighter verified fallback; both busy -> Queue retry (never a broken reply)', async () => {
  const env = seedEnv({ AI: makeAi({ failGemma: true }) });
  const result = await generateAiReply(env, {
    brandCode: BRAND, clientId: CLIENT, brandId: BRAND_ID, text: 'hello', hostname: 'shop.example',
  });
  assert.equal(result.ok, true);
  assert.match(result.model, /llama/, 'fallback model answered');
  assert.equal(result.used_fallback, true);
  assert.equal(env.AI.calls.length, 2);

  const busy = seedEnv({ AI: makeAi({ failAll: true }) });
  await assert.rejects(
    () => generateAiReply(busy, { brandCode: BRAND, clientId: CLIENT, brandId: BRAND_ID, text: 'hello' }),
    (error) => error instanceof AiQueueRetryError && error.reason === 'ai_busy',
  );
});

test('Whisper voice note becomes text and runs through the same reply pipeline', async () => {
  const env = seedEnv();
  const transcription = await transcribeVoice(env, new Uint8Array([1, 2, 3]));
  assert.equal(transcription.ok, true);
  assert.equal(transcription.text, 'দাম কত?');

  const body = JSON.stringify({ brand: BRAND, audio_base64: Buffer.from([1, 2, 3]).toString('base64') });
  const headers = await signedAiHeaders(HMAC, { action: 'web_voice', brand: BRAND, body });
  const response = await handleRequest(new Request('https://socialagent.site/api/ai/internal/ai/web/voice', {
    method: 'POST', headers, body,
  }), env);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.transcript, 'দাম কত?');
  assert.equal(data.ok, true);
  assert.equal(data.products[0].name, 'Smart Watch');
});

test('health + unsigned internal routes + signed social ingest (200 + queue push)', async () => {
  const env = seedEnv();
  const health = await aiWorker.fetch(new Request('https://socialagent.site/api/ai/health'), env, {});
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.service, 'socialagent-ai-worker');
  assert.equal(healthBody.ai, true);
  assert.equal(healthBody.queue, true);
  assert.equal(healthBody.neon, false);

  const unsignedCredits = await handleRequest(new Request(`https://socialagent.site/api/ai/credits?brand=${BRAND}`), env);
  assert.equal(unsignedCredits.status, 401);

  const unsignedIngest = await handleRequest(new Request('https://socialagent.site/api/ai/internal/ai/social/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand: BRAND, text: 'hi' }),
  }), env);
  assert.equal(unsignedIngest.status, 401);

  const queued = [];
  env.AI_QUEUE = { async sendBatch(messages) { queued.push(...messages); } };
  const body = JSON.stringify({
    brand: BRAND,
    channel: 'messenger',
    messages: [{ sender_id: 'u1', text: 'দাম কত?' }],
  });
  const headers = await signedAiHeaders(HMAC, { action: 'social_ingest', brand: BRAND, body });
  const ingest = await handleRequest(new Request('https://socialagent.site/api/ai/internal/ai/social/ingest', {
    method: 'POST', headers, body,
  }), env);
  assert.equal(ingest.status, 200);
  const ingestBody = await ingest.json();
  assert.equal(ingestBody.queued, 1);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].body.type, 'social');
  assert.equal(queued[0].body.sender_id, 'u1');
});

test('signed ৳200 top-up adds 3,000 credits through the DO', async () => {
  const env = seedEnv();
  const body = JSON.stringify({ brand: BRAND, amount_bdt: 200 });
  const headers = await signedAiHeaders(HMAC, { action: 'credits_topup', brand: BRAND, body });
  const response = await handleRequest(new Request('https://socialagent.site/api/ai/internal/ai/credits/topup', {
    method: 'POST', headers, body,
  }), env);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.added_credits, 3000);
  assert.equal(data.credits.credits, 6000, '3,000 free + 3,000 top-up');
});

test('queue consumer retries an ai_busy job (dead-letter after max_retries)', async () => {
  const env = seedEnv({ AI: makeAi({ failAll: true }) });
  const events = { ack: 0, retry: 0 };
  const batch = {
    messages: [{
      id: 'm1',
      body: { type: 'web', brand: BRAND, text: 'hello' },
      ack() { events.ack += 1; },
      retry() { events.retry += 1; },
    }],
  };
  const results = await handleQueue(batch, env);
  assert.equal(events.retry, 1);
  assert.equal(events.ack, 0);
  assert.equal(results[0].error, 'ai_busy');
});
