// Cloudflare AI queue routing + KV cache rules (no AI Gateway, no Neon).
// Prompt 5 uses deterministic FNV-1a sharding so one (brand, chat) thread stays ordered.

export const AI_TEXT_QUEUE_COUNT = 6;
export const AI_VOICE_QUEUE_COUNT = 10;
export const AI_TEXT_QUEUES = Object.freeze(Array.from({ length: AI_TEXT_QUEUE_COUNT }, (_, i) => `ai-text-${i}`));
export const AI_VOICE_QUEUES = Object.freeze(Array.from({ length: AI_VOICE_QUEUE_COUNT }, (_, i) => `ai-voice-${i}`));
export const AI_LEGACY_TEXT_QUEUE = 'ai-text-queue';
export const AI_LEGACY_VOICE_QUEUE = 'ai-voice-queue';
// Kept as aliases for callers draining the pre-Prompt-5 queues.
export const AI_TEXT_QUEUE = AI_LEGACY_TEXT_QUEUE;
export const AI_VOICE_QUEUE = AI_LEGACY_VOICE_QUEUE;
export const AI_DLQ = 'social-agent-ai-dlq';
export const MAX_VOICE_BYTES = 2 * 1024 * 1024;

export const AI_CACHE_PREFIX = 'ai:cache:';
export const AI_CACHE_VERSION_PREFIX = 'ai:cachever:';
export const AI_CACHE_MIN_TTL_SECONDS = 300;
export const AI_CACHE_MAX_TTL_SECONDS = 900;
export const AI_CACHE_DEFAULT_TTL_SECONDS = 600;

const MAX_CACHE_TEXT = 600;

// FNV-1a over UTF-16 code units, intentionally shared by producers and consumers.
export function shardHash(value) {
  const raw = String(value ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function shardIndex({ brandCode = '', chatId = '', count = 1 } = {}) {
  const total = Math.max(1, Math.trunc(Number(count) || 1));
  return shardHash(`${String(brandCode || '').trim()}:${String(chatId || '').trim()}`) % total;
}

export function aiTextQueueName(index) {
  return AI_TEXT_QUEUES[Math.abs(Math.trunc(Number(index) || 0)) % AI_TEXT_QUEUE_COUNT];
}

export function aiVoiceQueueName(index) {
  return AI_VOICE_QUEUES[Math.abs(Math.trunc(Number(index) || 0)) % AI_VOICE_QUEUE_COUNT];
}

export function queueNameForJob(job = {}, kind = null) {
  const voice = kind === 'voice' || kind === 'text' ? kind === 'voice' : isVoiceJob(job);
  const count = voice ? AI_VOICE_QUEUE_COUNT : AI_TEXT_QUEUE_COUNT;
  const index = shardIndex({ brandCode: job.brand_code || job.brand || '', chatId: job.chat_id || job.sender_id || job.conversation_id || '', count });
  return voice ? aiVoiceQueueName(index) : aiTextQueueName(index);
}

export function isTextQueue(queueName) {
  return AI_TEXT_QUEUES.includes(String(queueName || '').trim()) || String(queueName || '').trim() === AI_LEGACY_TEXT_QUEUE;
}

export function isVoiceJob(job = {}) {
  const type = String(job?.type || '').toLowerCase();
  return type === 'voice' || Boolean(job?.audio_base64);
}

export function isVoiceQueue(queueName) {
  const name = String(queueName || '').trim();
  return AI_VOICE_QUEUES.includes(name) || name === AI_LEGACY_VOICE_QUEUE;
}

export function queueBindings(env = {}, kind = 'text') {
  const prefix = kind === 'voice' ? 'AI_VOICE_' : 'AI_TEXT_';
  const count = kind === 'voice' ? AI_VOICE_QUEUE_COUNT : AI_TEXT_QUEUE_COUNT;
  const queues = Array.from({ length: count }, (_, i) => env?.[`${prefix}${i}`]).filter(Boolean);
  if (queues.length) return queues;
  const legacy = kind === 'voice' ? env?.AI_VOICE_QUEUE : env?.AI_QUEUE;
  return legacy ? [legacy] : [];
}

export function selectQueue(env = {}, job = {}, kind = null) {
  const voice = kind === 'voice' || (kind !== 'text' && isVoiceJob(job));
  const queues = queueBindings(env, voice ? 'voice' : 'text');
  if (!queues.length) return null;
  return queues[shardIndex({
    brandCode: job.brand_code || job.brand || '',
    chatId: job.chat_id || job.sender_id || job.conversation_id || '',
    count: queues.length,
  })] || queues[0];
}

// Deterministic short hash for readable, bounded KV keys.
export function cacheHash(value) { return shardHash(value).toString(16).padStart(8, '0'); }
export function normalizeCacheText(value) { return String(value == null ? '' : value).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, MAX_CACHE_TEXT); }
export function cacheTtlSeconds(env = {}) { const value = Number(env?.AI_CACHE_TTL_SECONDS); return !Number.isFinite(value) || value <= 0 ? AI_CACHE_DEFAULT_TTL_SECONDS : Math.min(Math.max(Math.trunc(value), AI_CACHE_MIN_TTL_SECONDS), AI_CACHE_MAX_TTL_SECONDS); }
export function cacheVersionKey(brandCode) { return `${AI_CACHE_VERSION_PREFIX}${String(brandCode || '').trim()}`; }
export function cacheKey({ brandCode = '', text = '', channel = 'web', version = 0 } = {}) {
  const brand = String(brandCode || '').trim(); const normalized = normalizeCacheText(text);
  if (!brand || !normalized) return '';
  return `${AI_CACHE_PREFIX}${brand}:v${Math.max(0, Math.trunc(Number(version) || 0))}:${String(channel || 'web').trim().toLowerCase() || 'web'}:${cacheHash(normalized)}`;
}
export async function readCacheVersion(env, brandCode) { const kv = env?.BRAND_KV; if (!kv?.get) return 0; try { return Math.max(0, Math.trunc(Number(await kv.get(cacheVersionKey(brandCode))) || 0)); } catch { return 0; } }
export async function invalidateBrandCache(env, brandCode) { const kv = env?.BRAND_KV; const brand = String(brandCode || '').trim(); if (!kv?.put || !brand) return { ok: false, version: 0 }; const current = await readCacheVersion(env, brand); const next = current + 1; try { await kv.put(cacheVersionKey(brand), String(next), { expirationTtl: 7 * 24 * 60 * 60 }); return { ok: true, version: next }; } catch { return { ok: false, version: current }; } }
export async function readCachedReply(env, { brandCode = '', text = '', channel = 'web' } = {}) { const kv = env?.BRAND_KV; if (!kv?.get) return null; const version = await readCacheVersion(env, brandCode); const key = cacheKey({ brandCode, text, channel, version }); if (!key) return null; try { const raw = await kv.get(key); if (!raw) return null; const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; return parsed && typeof parsed === 'object' && parsed.reply ? { ...parsed, cache: 'hit' } : null; } catch { return null; } }
export async function writeCachedReply(env, { brandCode = '', text = '', channel = 'web', payload = null } = {}) { const kv = env?.BRAND_KV; if (!kv?.put || !payload?.reply) return false; const version = await readCacheVersion(env, brandCode); const key = cacheKey({ brandCode, text, channel, version }); if (!key) return false; try { await kv.put(key, JSON.stringify({ reply: payload.reply, products: Array.isArray(payload.products) ? payload.products : [], language: payload.language || '', model: payload.model || '', cached_at: new Date().toISOString() }), { expirationTtl: cacheTtlSeconds(env) }); return true; } catch { return false; } }

export function buildVoiceJob(job = {}) { return { ...job, type: 'voice', stage: 'transcribe', audio_base64: String(job?.audio_base64 || '') }; }
export function buildTranscriptJob(job = {}, transcript = '') { const text = String(transcript || '').trim(); return { ...job, type: String(job?.type || '') === 'web' ? 'web' : 'social', stage: 'reply', text: text.slice(0, 4000), transcript: text.slice(0, 4000), audio_base64: '', transcribed_at: new Date().toISOString() }; }

export default { AI_TEXT_QUEUES, AI_VOICE_QUEUES, AI_TEXT_QUEUE, AI_VOICE_QUEUE, AI_LEGACY_TEXT_QUEUE, AI_LEGACY_VOICE_QUEUE, AI_DLQ, MAX_VOICE_BYTES, shardHash, shardIndex, aiTextQueueName, aiVoiceQueueName, queueNameForJob, isTextQueue, isVoiceJob, isVoiceQueue, queueBindings, selectQueue, cacheHash, normalizeCacheText, cacheTtlSeconds, cacheKey, cacheVersionKey, readCacheVersion, invalidateBrandCache, readCachedReply, writeCachedReply, buildVoiceJob, buildTranscriptJob };
