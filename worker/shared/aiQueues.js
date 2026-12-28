// Pure Cloudflare AI queue + KV cache rules (no AI Gateway, no Neon).
//
//   customer voice  -> `ai-voice-queue`  (Whisper only, its own task limit)
//                   -> transcript job -> `ai-text-queue`
//   customer text   -> `ai-text-queue`   (Gemma -> llama fallback)
//   repeated failure-> `social-agent-ai-dlq`
//
// The KV cache is brand scoped and short lived (5-15 minutes). A product/config
// update bumps the brand's cache version, so the next question is a cache miss
// without scanning or deleting every key.

export const AI_TEXT_QUEUE = 'ai-text-queue';
export const AI_VOICE_QUEUE = 'ai-voice-queue';
export const AI_DLQ = 'social-agent-ai-dlq';

export const AI_CACHE_PREFIX = 'ai:cache:';
export const AI_CACHE_VERSION_PREFIX = 'ai:cachever:';
export const AI_CACHE_MIN_TTL_SECONDS = 300;
export const AI_CACHE_MAX_TTL_SECONDS = 900;
export const AI_CACHE_DEFAULT_TTL_SECONDS = 600;

const MAX_CACHE_TEXT = 600;

export function isVoiceJob(job = {}) {
  const type = String(job?.type || '').toLowerCase();
  return type === 'voice' || Boolean(job?.audio_base64);
}

export function isVoiceQueue(queueName) {
  return String(queueName || '').trim() === AI_VOICE_QUEUE;
}

// Deterministic short hash so the KV key stays readable and bounded.
export function cacheHash(value) {
  const raw = String(value === null || value === undefined ? '' : value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= raw.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function normalizeCacheText(value) {
  return String(value === null || value === undefined ? '' : value)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CACHE_TEXT);
}

export function cacheTtlSeconds(env = {}) {
  const value = Number(env?.AI_CACHE_TTL_SECONDS);
  if (!Number.isFinite(value) || value <= 0) return AI_CACHE_DEFAULT_TTL_SECONDS;
  return Math.min(Math.max(Math.trunc(value), AI_CACHE_MIN_TTL_SECONDS), AI_CACHE_MAX_TTL_SECONDS);
}

export function cacheVersionKey(brandCode) {
  return `${AI_CACHE_VERSION_PREFIX}${String(brandCode || '').trim()}`;
}

export function cacheKey({ brandCode = '', text = '', channel = 'web', version = 0 } = {}) {
  const brand = String(brandCode || '').trim();
  const normalized = normalizeCacheText(text);
  if (!brand || !normalized) return '';
  const channelKey = String(channel || 'web').trim().toLowerCase() || 'web';
  return `${AI_CACHE_PREFIX}${brand}:v${Math.max(0, Math.trunc(Number(version) || 0))}:${channelKey}:${cacheHash(normalized)}`;
}

// Reads the brand cache version. Missing KV -> version 0 (cache still works, simply
// cannot be bulk-invalidated until the KV binding exists).
export async function readCacheVersion(env, brandCode) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function') return 0;
  try {
    const raw = await kv.get(cacheVersionKey(brandCode));
    return Math.max(0, Math.trunc(Number(raw) || 0));
  } catch {
    return 0;
  }
}

// Bumps the brand version, which invalidates every cached answer for that brand in
// one write (the old keys expire on their own TTL).
export async function invalidateBrandCache(env, brandCode) {
  const kv = env?.BRAND_KV;
  const brand = String(brandCode || '').trim();
  if (!kv || typeof kv.put !== 'function' || !brand) return { ok: false, version: 0 };
  const current = await readCacheVersion(env, brand);
  const next = current + 1;
  try {
    await kv.put(cacheVersionKey(brand), String(next), { expirationTtl: 7 * 24 * 60 * 60 });
    return { ok: true, version: next };
  } catch {
    return { ok: false, version: current };
  }
}

export async function readCachedReply(env, { brandCode = '', text = '', channel = 'web' } = {}) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function') return null;
  const version = await readCacheVersion(env, brandCode);
  const key = cacheKey({ brandCode, text, channel, version });
  if (!key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || !parsed.reply) return null;
    return { ...parsed, cache: 'hit' };
  } catch {
    return null;
  }
}

export async function writeCachedReply(env, { brandCode = '', text = '', channel = 'web', payload = null } = {}) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.put !== 'function' || !payload?.reply) return false;
  const version = await readCacheVersion(env, brandCode);
  const key = cacheKey({ brandCode, text, channel, version });
  if (!key) return false;
  try {
    await kv.put(key, JSON.stringify({
      reply: payload.reply,
      products: Array.isArray(payload.products) ? payload.products : [],
      language: payload.language || '',
      model: payload.model || '',
      cached_at: new Date().toISOString(),
    }), { expirationTtl: cacheTtlSeconds(env) });
    return true;
  } catch {
    return false;
  }
}

// Voice job (Whisper) — keeps the audio only on the voice queue.
// The audio is NEVER silently truncated: callers must validate the decoded size
// (<= 2 MiB) before enqueueing, and the queue consumer re-checks before Whisper.
export function buildVoiceJob(job = {}) {
  return {
    ...job,
    type: 'voice',
    stage: 'transcribe',
    audio_base64: String(job?.audio_base64 || ''),
  };
}

// The transcript job pushed to `ai-text-queue` after Whisper succeeded. The audio is
// dropped so the text queue never re-transcribes the same note.
export function buildTranscriptJob(job = {}, transcript = '') {
  const text = String(transcript || '').trim();
  return {
    ...job,
    type: String(job?.type || '') === 'web' ? 'web' : 'social',
    stage: 'reply',
    text: text.slice(0, 4000),
    transcript: text.slice(0, 4000),
    audio_base64: '',
    transcribed_at: new Date().toISOString(),
  };
}

export default {
  AI_TEXT_QUEUE,
  AI_VOICE_QUEUE,
  AI_DLQ,
  AI_CACHE_PREFIX,
  AI_CACHE_VERSION_PREFIX,
  AI_CACHE_DEFAULT_TTL_SECONDS,
  AI_CACHE_MIN_TTL_SECONDS,
  AI_CACHE_MAX_TTL_SECONDS,
  isVoiceJob,
  isVoiceQueue,
  cacheHash,
  normalizeCacheText,
  cacheTtlSeconds,
  cacheKey,
  cacheVersionKey,
  readCacheVersion,
  invalidateBrandCache,
  readCachedReply,
  writeCachedReply,
  buildVoiceJob,
  buildTranscriptJob,
};
