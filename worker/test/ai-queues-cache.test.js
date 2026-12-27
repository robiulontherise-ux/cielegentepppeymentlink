// Pure Cloudflare AI queues + brand KV cache.
//
//   cd worker && node --test test/ai-queues-cache.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_CACHE_MAX_TTL_SECONDS,
  AI_CACHE_MIN_TTL_SECONDS,
  AI_TEXT_QUEUE,
  AI_VOICE_QUEUE,
  buildTranscriptJob,
  cacheKey,
  cacheTtlSeconds,
  invalidateBrandCache,
  isVoiceQueue,
  normalizeCacheText,
  readCacheVersion,
  readCachedReply,
  writeCachedReply,
} from '../shared/aiQueues.js';
import { handleQueue } from '../ai-worker/src/index.js';

const BRAND = '12-000001';
const HMAC = 'unit-test-ai-hmac-secret-at-least-32-chars';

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

test('cache text is normalised, keys are brand scoped and the TTL stays 5-15 minutes', () => {
  assert.equal(normalizeCacheText('  দাম   কত? '), 'দাম কত?');
  const key = cacheKey({ brandCode: BRAND, text: 'দাম কত?', channel: 'web', version: 2 });
  assert.match(key, /^ai:cache:12-000001:v2:web:[0-9a-f]{8}$/);
  assert.equal(cacheKey({ brandCode: BRAND, text: 'দাম কত?', channel: 'web', version: 2 }), key);
  assert.notEqual(cacheKey({ brandCode: '12-000002', text: 'দাম কত?', channel: 'web', version: 2 }), key);

  assert.equal(cacheTtlSeconds({}), 600);
  assert.equal(cacheTtlSeconds({ AI_CACHE_TTL_SECONDS: '60' }), AI_CACHE_MIN_TTL_SECONDS);
  assert.equal(cacheTtlSeconds({ AI_CACHE_TTL_SECONDS: '99999' }), AI_CACHE_MAX_TTL_SECONDS);
  assert.equal(cacheTtlSeconds({ AI_CACHE_TTL_SECONDS: '720' }), 720);
});

test('KV cache hit returns the stored reply and invalidateBrandCache makes it a miss', async () => {
  const env = { BRAND_KV: makeKv() };
  const written = await writeCachedReply(env, {
    brandCode: BRAND,
    text: 'দাম কত?',
    channel: 'web',
    payload: { reply: 'স্মার্ট ওয়াচ ৳1250', products: [{ id: 'p1' }], language: 'bn', model: 'gemma' },
  });
  assert.equal(written, true);

  const hit = await readCachedReply(env, { brandCode: BRAND, text: '  দাম   কত? ', channel: 'web' });
  assert.equal(hit.reply, 'স্মার্ট ওয়াচ ৳1250');
  assert.equal(hit.cache, 'hit');
  assert.equal(hit.products.length, 1);

  assert.equal(await readCacheVersion(env, BRAND), 0);
  const bumped = await invalidateBrandCache(env, BRAND);
  assert.equal(bumped.ok, true);
  assert.equal(bumped.version, 1);
  assert.equal(await readCachedReply(env, { brandCode: BRAND, text: 'দাম কত?', channel: 'web' }), null);
});

test('voice queue transcribes with Whisper, drops the audio and pushes a text job', async () => {
  const queued = [];
  const env = {
    AI: {
      async run(model) {
        assert.match(model, /whisper/);
        return { text: 'দাম কত?' };
      },
    },
    AI_QUEUE: { async sendBatch(messages) { queued.push(...messages); } },
  };
  const events = { ack: 0, retry: 0 };
  const results = await handleQueue({
    queue: AI_VOICE_QUEUE,
    messages: [{
      id: 'v1',
      body: { type: 'voice', brand: BRAND, channel: 'whatsapp', sender_id: 'u1', audio_base64: 'AQID' },
      ack() { events.ack += 1; },
      retry() { events.retry += 1; },
    }],
  }, env);

  assert.equal(events.ack, 1);
  assert.equal(events.retry, 0);
  assert.equal(results[0].stage, 'transcribed');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].body.type, 'social');
  assert.equal(queued[0].body.text, 'দাম কত?');
  assert.equal(queued[0].body.audio_base64, '');
  assert.equal(queued[0].body.sender_id, 'u1');
});

test('a failed Whisper retries (dead-letter after max_retries)', async () => {
  const env = {
    AI: { async run() { throw new Error('whisper down'); } },
    AI_QUEUE: { async sendBatch() { throw new Error('must not queue'); } },
  };
  const events = { ack: 0, retry: 0 };
  const results = await handleQueue({
    queue: AI_VOICE_QUEUE,
    messages: [{
      id: 'v2',
      body: { type: 'voice', brand: BRAND, audio_base64: 'AQID' },
      ack() { events.ack += 1; },
      retry() { events.retry += 1; },
    }],
  }, env);
  assert.equal(events.retry, 1);
  assert.equal(events.ack, 0);
  assert.equal(results[0].retry, true);
});

test('queue names and transcript jobs stay separated', () => {
  assert.equal(AI_TEXT_QUEUE, 'ai-text-queue');
  assert.equal(AI_VOICE_QUEUE, 'ai-voice-queue');
  assert.equal(isVoiceQueue('ai-voice-queue'), true);
  assert.equal(isVoiceQueue('ai-text-queue'), false);
  const next = buildTranscriptJob({ type: 'voice', brand: BRAND, audio_base64: 'AQID', sender_id: 'u1' }, 'হ্যালো');
  assert.equal(next.type, 'social');
  assert.equal(next.audio_base64, '');
  assert.equal(next.transcript, 'হ্যালো');
});
