// TikTok Business Messaging: clean_setup, signed state, webhook 200 + dedupe + AI queue.
//
//   cd worker && node --test api-worker/test/tiktok.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import { handleRequest } from '../src/index.js';
import {
  extractTikTokMessages,
  signTikTokState,
  tiktokEventId,
  verifyTikTokState,
} from '../src/tiktok.js';

const BRAND = '12-000001';
const HMAC = 'unit-test-hmac-secret-with-at-least-32-chars';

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
  };
}

function makeEnv(overrides = {}) {
  const brandKv = makeKv({
    [`brand:${BRAND}`]: {
      brand_unique_code: BRAND,
      name: 'Alpha Store',
      status: 'on',
      client_id: 'client-a',
      brand_id: 'brand-a',
    },
  });
  const captured = [];
  const env = {
    HMAC_SECRET: HMAC,
    BRAND_KV: brandKv,
    AI_WORKER: {
      async fetch(request) {
        captured.push({ url: request.url, headers: request.headers, body: await request.clone().text() });
        return new Response(JSON.stringify({ ok: true, queued: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
    ...overrides,
  };
  return { env, brandKv, captured };
}

test('without TIKTOK_CLIENT_KEY / SECRET the OAuth start is a clean 503 tiktok_not_configured', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`https://socialagent.site/api/social/oauth/tiktok/start?brand=${BRAND}`), env, {});
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'tiktok_not_configured');
  assert.match(body.setup, /TIKTOK_CLIENT_KEY/);
});

test('state is HMAC signed and expires', async () => {
  const state = await signTikTokState(HMAC, { brand: BRAND, client_id: 'client-a', ts: Math.floor(Date.now() / 1000) });
  const ok = await verifyTikTokState(HMAC, state);
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.brand, BRAND);

  const wrong = await verifyTikTokState('another-secret-with-at-least-32-characters', state);
  assert.equal(wrong.ok, false);

  const old = await signTikTokState(HMAC, { brand: BRAND, ts: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal((await verifyTikTokState(HMAC, old)).error, 'expired_state');
});

test('extractTikTokMessages reads sender + text from the event payload', () => {
  const messages = extractTikTokMessages({
    event_id: 'evt-1',
    event: { data: { sender_id: 'u1', conversation_id: 'c1', text: 'দাম কত?' } },
  });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sender_id, 'u1');
  assert.equal(messages[0].text, 'দাম কত?');
  assert.equal(messages[0].channel, 'tiktok');
  assert.equal(tiktokEventId({ event_id: 'evt-1' }), 'evt-1');
});

test('webhook answers 200 immediately, dedupes the event id and pushes to the AI queue', async () => {
  const { env, brandKv, captured } = makeEnv();
  const payload = JSON.stringify({
    event_id: 'evt-100',
    event: { data: { sender_id: 'u1', conversation_id: 'c1', text: 'দাম কত?' } },
  });
  const first = await handleRequest(new Request(`https://socialagent.site/webhooks/tiktok?brand=${BRAND}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  }), env, {});
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.queued, 1);
  assert.equal(captured.length, 1);
  assert.match(captured[0].url, /internal\/ai\/social\/ingest$/);
  assert.equal(captured[0].headers.get('x-ai-action'), 'social_ingest');
  const forwarded = JSON.parse(captured[0].body);
  assert.equal(forwarded.channel, 'tiktok');
  assert.equal(forwarded.messages[0].text, 'দাম কত?');
  assert.equal(brandKv.store.has('social:tiktok:event:evt-100'), true);

  const second = await handleRequest(new Request(`https://socialagent.site/webhooks/tiktok?brand=${BRAND}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  }), env, {});
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.deduped, true);
  assert.equal(captured.length, 1, 'a retried delivery never re-queues');
});

test('an unknown brand is acknowledged with 200 (TikTok must not retry forever)', async () => {
  const { env, captured } = makeEnv();
  const response = await handleRequest(new Request('https://socialagent.site/webhooks/tiktok?brand=99-999999', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event_id: 'x', text: 'hi' }),
  }), env, {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).skipped, 'unknown_brand');
  assert.equal(captured.length, 0);
});
