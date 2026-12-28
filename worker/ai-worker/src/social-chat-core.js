// Pure helpers for the sharded Social chat-history store (no `cloudflare:workers` import,
// so `node --test` can drive them).
//
// Eight FIXED hash shards per brand: `hash(platform + ":" + chat_id) % 8` ->
// `idFromName(\`chat_store_${n}:${brand_code}\`)`. Fixed shards mean no registry, no
// manifest and no alarm — a chat always lands in the same object.

export const SOCIAL_CHAT_SHARDS = 8;
export const SOCIAL_CHAT_MAX_MESSAGES = 10;
export const SOCIAL_CHAT_MAX_CHARS = 2000;
export const SOCIAL_CHAT_PRUNE_BYTES = 8 * 1024 * 1024 * 1024;
export const SOCIAL_CHAT_PRUNE_ROWS = 500;
export const SOCIAL_CHAT_DEFAULT_LIMIT = 10;

// Stable, dependency-free 32-bit string hash (FNV-1a).
export function hashText(value) {
  let hash = 0x811c9dc5;
  const text = String(value === null || value === undefined ? '' : value);
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function socialChatShardIndex(platform, chatId) {
  return hashText(`${String(platform || '').trim().toLowerCase()}:${String(chatId || '').trim()}`) % SOCIAL_CHAT_SHARDS;
}

export function socialChatObjectName(shardIndex, brandCode) {
  const index = Math.min(Math.max(Math.trunc(Number(shardIndex)) || 0, 0), SOCIAL_CHAT_SHARDS - 1);
  return `chat_store_${index}:${String(brandCode || '').trim()}`;
}

export function normalizeChatText(value, max = SOCIAL_CHAT_MAX_CHARS) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

// Only `user` / `assistant` turns are ever stored.
export function normalizeChatRole(value) {
  return String(value || '').trim().toLowerCase() === 'assistant' ? 'assistant' : 'user';
}

export function normalizeChatEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const content = normalizeChatText(entry.content ?? entry.text);
  if (!content) return null;
  return { role: normalizeChatRole(entry.role), content };
}

export default {
  SOCIAL_CHAT_SHARDS,
  SOCIAL_CHAT_MAX_MESSAGES,
  SOCIAL_CHAT_MAX_CHARS,
  SOCIAL_CHAT_PRUNE_BYTES,
  SOCIAL_CHAT_PRUNE_ROWS,
  SOCIAL_CHAT_DEFAULT_LIMIT,
  hashText,
  socialChatShardIndex,
  socialChatObjectName,
  normalizeChatText,
  normalizeChatRole,
  normalizeChatEntry,
};
