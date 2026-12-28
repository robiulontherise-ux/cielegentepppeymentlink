// Prompt 4 final gaps — No-Code guest history via AI worker -> custom worker
// (HMAC-signed, no double-writes), voice queue decoded >2 MiB guard before
// Whisper, Orders page gated live-join, stale legal copy cleanup.
//
//   cd worker && node --test test/prompt4-gaps.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { handleRequest as handleCustomRequest } from '../custom-web-ai-worker/src/index.js';
import {
  MAX_VOICE_BYTES,
  decodedBase64Bytes,
  dispatchGuestHistory,
  handleQueue,
  handleRequest as handleAiRequest,
} from '../ai-worker/src/index.js';
import { buildVoiceJob } from '../shared/aiQueues.js';
import { signedAiHeaders } from '../shared/aiSignature.js';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFile(path.join(here, '..', rel), 'utf8');

const HMAC = 'unit-test-hmac-secret-with-at-least-32-chars!!';
const BRAND = '12-000001';
const GUEST = 'g-guest12345';

// Fake GuestWebChatShardObject namespace (same shape as prompt4-def.test.js).
function fakeGuestEnv(secret = HMAC) {
  const shards = new Map();
  const stubFor = (name) => {
    if (!shards.has(name)) {
      const rows = [];
      shards.set(name, {
        rows,
        async append({ brand_code, guest_session_id, messages }) {
          for (const m of messages) rows.push({ brand_code, guest_session_id, role: m.role, content: m.content });
          return { ok: true, written: messages.length };
        },
        async history({ guest_session_id, limit }) {
          const mine = rows.filter((r) => r.guest_session_id === guest_session_id);
          return { ok: true, messages: mine.slice(-Number(limit || 30)) };
        },
        async listSessions({ brand_code, limit }) {
          return { ok: true, sessions: [] };
        },
      });
    }
    return shards.get(name);
  };
  return {
    shards,
    env: {
      HMAC_SECRET: secret,
      GUEST_WEB_CHAT_STORE: { idFromName: (n) => n, get: (n) => stubFor(n) },
    },
  };
}

function allRows(shards) {
  return [...shards.values()].flatMap((s) => s.rows);
}

// ---------------------------------------------------------------------------
// 1 — POST /internal/web-chat-history: Origin/Referer 403, HMAC 401, valid append
// ---------------------------------------------------------------------------

test('1: POST internal guest history rejects Origin/Referer with 403', async () => {
  const { env, shards } = fakeGuestEnv();
  const body = JSON.stringify({ brand_code: BRAND, guest_session_id: GUEST, user_text: 'hi', assistant_text: 'hello' });
  const headers = await signedAiHeaders(HMAC, { action: 'guest_history', brand: BRAND, body });
  for (const extra of [{ origin: 'https://evil.example' }, { referer: 'https://evil.example/x' }]) {
    const res = await handleCustomRequest(new Request('https://custom.test/internal/web-chat-history', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body,
    }), env);
    assert.equal(res.status, 403);
  }
  assert.equal(allRows(shards).length, 0, 'nothing stored');
});

test('1: POST internal guest history rejects missing/invalid HMAC with 401', async () => {
  const { env, shards } = fakeGuestEnv();
  const body = JSON.stringify({ brand_code: BRAND, guest_session_id: GUEST, user_text: 'hi', assistant_text: 'hello' });

  const unsigned = await handleCustomRequest(new Request('https://custom.test/internal/web-chat-history', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  }), env);
  assert.equal(unsigned.status, 401);

  const wrongHeaders = await signedAiHeaders('a-totally-different-secret-with-32-chars!!', { action: 'guest_history', brand: BRAND, body });
  const wrong = await handleCustomRequest(new Request('https://custom.test/internal/web-chat-history', {
    method: 'POST',
    headers: wrongHeaders,
    body,
  }), env);
  assert.equal(wrong.status, 401);

  // tampered body after signing
  const headers = await signedAiHeaders(HMAC, { action: 'guest_history', brand: BRAND, body });
  const tampered = await handleCustomRequest(new Request('https://custom.test/internal/web-chat-history', {
    method: 'POST',
    headers,
    body: body.replace('hi', 'bye'),
  }), env);
  assert.equal(tampered.status, 401);
  assert.equal(allRows(shards).length, 0, 'nothing stored');
});

test('1: POST internal guest history appends text-only turn on valid signed call', async () => {
  const { env, shards } = fakeGuestEnv();
  const body = JSON.stringify({
    brand_code: BRAND,
    guest_session_id: GUEST,
    user_text: 'price please',
    transcript: '',
    assistant_text: '৳1250 only',
    audio_base64: 'SHOULD-NEVER-BE-STORED',
  });
  const headers = await signedAiHeaders(HMAC, { action: 'guest_history', brand: BRAND, body });
  const res = await handleCustomRequest(new Request('https://custom.test/internal/web-chat-history', {
    method: 'POST',
    headers,
    body,
  }), env);
  assert.equal(res.status, 200);
  const rows = allRows(shards);
  assert.deepEqual(rows.map((r) => [r.role, r.content]), [['user', 'price please'], ['assistant', '৳1250 only']]);
  assert.ok(!JSON.stringify(rows).includes('SHOULD-NEVER-BE-STORED'), 'raw audio never stored');
});

test('1: dispatchGuestHistory signs and posts text-only turn to the custom worker', async () => {
  const seen = [];
  const env = {
    HMAC_SECRET: HMAC,
    CUSTOM_WEB_AI_WORKER: {
      async fetch(request) {
        seen.push(request);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  };
  const result = await dispatchGuestHistory(env, {
    brandCode: BRAND, guestSessionId: GUEST, userText: 'hello', assistantText: 'hi there',
  });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  const req = seen[0];
  assert.equal(req.method, 'POST');
  assert.ok(new URL(req.url).pathname.endsWith('/internal/web-chat-history'));
  assert.equal(req.headers.get('x-ai-action'), 'guest_history');
  assert.equal(req.headers.get('x-ai-brand'), BRAND);
  assert.ok(req.headers.get('x-ai-signature'));
  assert.equal(req.headers.get('origin'), null, 'service-binding call carries no Origin');
  const payload = JSON.parse(await req.text());
  assert.deepEqual(Object.keys(payload).sort(), ['assistant_text', 'brand_code', 'guest_session_id', 'transcript', 'user_text']);
});

// ---------------------------------------------------------------------------
// 1b — handleWebMessage/handleWebVoice forward ONLY when store_guest_history
// ---------------------------------------------------------------------------

function makeAiEnv(overrides = {}) {
  const brandKv = new Map(Object.entries({
    [`brand:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND, name: 'Alpha Store', status: 'on',
      client_id: 'client-a', brand_id: 'brand-a', hostname: 'shop.example',
    }),
  }));
  const kv = {
    async get(key) { return brandKv.has(key) ? brandKv.get(key) : null; },
    async put(key, value) { brandKv.set(key, String(value)); },
  };
  const aiCalls = [];
  return {
    HMAC_SECRET: HMAC,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    BRAND_KV: kv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: { async get() { return null; }, async put() {} },
    AI_CREDITS_DO: {
      idFromName: (n) => n,
      get() {
        const record = { brand_unique_code: BRAND, credits: 2999, used: 1, free_granted: 3000, topped_up: 0, total_granted: 3000 };
        return {
          async fetch() {
            return new Response(JSON.stringify({
              ok: true, record, view: { credits: 2999 },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          },
        };
      },
    },
    AI: {
      async run(model, input) {
        aiCalls.push({ model, input });
        if (model.includes('whisper')) return { text: 'দাম কত?' };
        return { response: JSON.stringify({ reply: '৳1250 টাকা', product_ids: [] }) };
      },
    },
    aiCalls,
    ...overrides,
  };
}

async function signedAiPost(pathname, action, payload) {
  const body = JSON.stringify(payload);
  const headers = await signedAiHeaders(HMAC, { action, brand: BRAND, body });
  return new Request(`https://socialagent.site/api/ai${pathname}`, { method: 'POST', headers, body });
}

test('1b: handleWebMessage forwards guest history ONLY when store_guest_history === true', async () => {
  const dispatches = [];
  const env = makeAiEnv({
    CUSTOM_WEB_AI_WORKER: {
      async fetch(request) {
        dispatches.push(JSON.parse(await request.text()));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  });
  const waited = [];
  const ctx = { waitUntil(p) { waited.push(p); } };

  // Without the flag (Custom widget path): NO dispatch -> no double-write.
  const noFlag = await handleAiRequest(await signedAiPost('/internal/ai/web/message', 'web_message', {
    brand: BRAND, client_id: 'client-a', brand_id: 'brand-a', text: 'price?', channel: 'web', guest_session_id: GUEST,
  }), env, ctx);
  assert.equal(noFlag.status, 200);
  assert.equal(dispatches.length, 0);
  assert.equal(waited.length, 0);

  // With the flag (No-Code path): exactly one signed dispatch via waitUntil.
  const withFlag = await handleAiRequest(await signedAiPost('/internal/ai/web/message', 'web_message', {
    brand: BRAND, client_id: 'client-a', brand_id: 'brand-a', text: 'warranty?', channel: 'web',
    guest_session_id: GUEST, store_guest_history: true,
  }), env, ctx);
  assert.equal(withFlag.status, 200);
  await Promise.all(waited);
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].guest_session_id, GUEST);
  assert.equal(dispatches[0].user_text, 'warranty?');
  assert.ok(dispatches[0].assistant_text.length > 0);
  assert.ok(!('audio_base64' in dispatches[0]), 'no raw audio forwarded');
});

test('1b: handleWebVoice forwards transcript-only history ONLY when store_guest_history === true', async () => {
  const dispatches = [];
  const env = makeAiEnv({
    CUSTOM_WEB_AI_WORKER: {
      async fetch(request) {
        dispatches.push(JSON.parse(await request.text()));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  });
  const waited = [];
  const ctx = { waitUntil(p) { waited.push(p); } };
  const audio = Buffer.from('tiny-audio').toString('base64');

  const noFlag = await handleAiRequest(await signedAiPost('/internal/ai/web/voice', 'web_voice', {
    brand: BRAND, client_id: 'client-a', brand_id: 'brand-a', audio_base64: audio, mime_type: 'audio/webm', guest_session_id: GUEST,
  }), env, ctx);
  assert.equal(noFlag.status, 200);
  assert.equal(dispatches.length, 0);

  const withFlag = await handleAiRequest(await signedAiPost('/internal/ai/web/voice', 'web_voice', {
    brand: BRAND, client_id: 'client-a', brand_id: 'brand-a', audio_base64: audio, mime_type: 'audio/webm',
    guest_session_id: GUEST, store_guest_history: true,
  }), env, ctx);
  assert.equal(withFlag.status, 200);
  await Promise.all(waited);
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].transcript, 'দাম কত?');
  assert.ok(!('audio_base64' in dispatches[0]), 'raw audio never forwarded to history store');
});

test('1b: No-Code template sets store_guest_history; custom worker never sends it', async () => {
  const template = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.match(template, /store_guest_history: true/);
  const custom = await read('custom-web-ai-worker/src/index.js');
  // The custom worker's /message and /voice payloads must NOT carry the flag
  // (its turns are written by rememberGuestTurn, exactly once).
  const customPayloads = custom.slice(custom.indexOf('async function handleMessage'), custom.indexOf('async function handleHealth'));
  assert.doesNotMatch(customPayloads, /store_guest_history/);
  const aiWrangler = await read('ai-worker/wrangler.toml');
  assert.match(aiWrangler, /CUSTOM_WEB_AI_WORKER/);
  assert.match(aiWrangler, /custom-web-ai-worker/);
});

// ---------------------------------------------------------------------------
// 2 — voice queue decoded >2 MiB guard before Whisper; no silent 7 MiB slice
// ---------------------------------------------------------------------------

test('2: decodedBase64Bytes matches real decoded length at the 2 MiB boundary', () => {
  assert.equal(MAX_VOICE_BYTES, 2 * 1024 * 1024);
  const exact = Buffer.alloc(MAX_VOICE_BYTES, 65).toString('base64');
  assert.equal(decodedBase64Bytes(exact), MAX_VOICE_BYTES);
  const over = Buffer.alloc(MAX_VOICE_BYTES + 1, 65).toString('base64');
  assert.ok(decodedBase64Bytes(over) > MAX_VOICE_BYTES);
  assert.equal(decodedBase64Bytes(''), 0);
});

test('2: handleQueue voice queue rejects >2 MiB decoded audio before Whisper and acks', async () => {
  const env = makeAiEnv();
  const overAudio = Buffer.alloc(MAX_VOICE_BYTES + 16, 66).toString('base64');
  let acked = false;
  let retried = false;
  const batch = {
    queue: 'ai-voice-queue',
    messages: [{
      id: 'm1',
      body: { type: 'voice', brand: BRAND, audio_base64: overAudio, sender_id: 'u1' },
      ack() { acked = true; },
      retry() { retried = true; },
    }],
  };
  const results = await handleQueue(batch, env);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].error, 'voice_too_large');
  assert.equal(acked, true, 'acked without retry');
  assert.equal(retried, false, 'never retried');
  assert.equal(env.aiCalls.length, 0, 'Whisper never called');
});

test('2: no silent 7 MiB slice remains in ai-worker, aiQueues, or client template', async () => {
  const [aiSrc, queuesSrc] = await Promise.all([
    read('ai-worker/src/index.js'),
    read('shared/aiQueues.js'),
  ]);
  assert.doesNotMatch(aiSrc, /slice\(0, 7 \* 1024 \* 1024\)/);
  assert.doesNotMatch(queuesSrc, /slice\(0, 7 \* 1024 \* 1024\)/);
  const template = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.doesNotMatch(template, /7 \* 1024 \* 1024/);
  // buildVoiceJob passes audio through untouched (validation happens upstream)
  const job = buildVoiceJob({ audio_base64: 'QUJD' });
  assert.equal(job.audio_base64, 'QUJD');
  assert.equal(job.type, 'voice');
});

// ---------------------------------------------------------------------------
// 3 — Orders page never exposes raw join_url
// ---------------------------------------------------------------------------

test('3: renderOrdersPage gates live join behind the live-join endpoint (no raw join_url)', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  const start = src.indexOf('function renderOrdersPage');
  const rest = src.slice(start);
  const endRel = rest.search(/\nfunction [A-Za-z]/);
  const ordersBlock = endRel > 0 ? rest.slice(0, endRel) : rest.slice(0, 4000);
  assert.ok(ordersBlock.length > 0);
  // No anchor may be built from the raw join_url value.
  assert.doesNotMatch(ordersBlock, /href="[^"]*join_url/);
  assert.doesNotMatch(ordersBlock, /safeUrl\([^)]*join_url/);
  assert.doesNotMatch(ordersBlock, /target="_blank"/);
  assert.match(ordersBlock, /\/account\/api\/course\//);
  assert.match(ordersBlock, /\/live-join/);
  assert.match(ordersBlock, /can_join_live/);
  assert.match(ordersBlock, /Join Live Class \(not started\)/);
});

// ---------------------------------------------------------------------------
// 4 — stale legal copy cleanup
// ---------------------------------------------------------------------------

test('4: legal copy has no WABA / TikTok Business API leftovers', async () => {
  const fs = await import('node:fs');
  const legalPath = path.join(here, '..', '..', 'src', 'pages', 'LegalPages.jsx');
  if (!fs.existsSync(legalPath)) {
    // This repo has no LegalPages.jsx (legal copy lives elsewhere / not shipped);
    // assert the runtime frontend has no stale references at all.
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });
    const offenders = walk(path.join(here, '..', '..', 'src'))
      .filter((f) => /\.(jsx?|tsx)$/.test(f))
      .filter((f) => /whatsapp_business_messaging|whatsapp_business_management|TikTok Business API/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
    return;
  }
  const src = await readFile(legalPath, 'utf8');
  assert.doesNotMatch(src, /whatsapp_business_messaging|whatsapp_business_management|TikTok Business API/);
});
