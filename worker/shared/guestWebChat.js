// Shared helpers for GuestWebChatShardObject routing (no `cloudflare:workers` import,
// so plain `node --test` can exercise the shard math and the append/read helpers with
// a fake DO namespace).
//
//   * 8 FIXED hash shards per brand: shard = hash(guest_session_id) % 8
//   * last 30 messages per guest session, 2,000-char cap
//   * 8 GB prune guard lives inside the DO itself (see guest-web-chat-object.js)

export const GUEST_WEB_CHAT_SHARDS = 8;
export const GUEST_WEB_CHAT_MAX_MESSAGES = 30;
export const GUEST_WEB_CHAT_MAX_CHARS = 2000;
export const GUEST_WEB_CHAT_PRUNE_BYTES = 8 * 1024 * 1024 * 1024;
export const GUEST_WEB_CHAT_PRUNE_ROWS = 500;

export function normalizeGuestText(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max);
}

export function normalizeGuestEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const role = String(raw.role || '').trim().toLowerCase();
  const content = normalizeGuestText(raw.content ?? raw.text ?? '', GUEST_WEB_CHAT_MAX_CHARS);
  if (!['user', 'assistant'].includes(role) || !content) return null;
  return { role, content };
}

// FNV-1a hash — deterministic across isolates, good enough for shard spread.
export function guestShardIndex(guestSessionId) {
  const text = String(guestSessionId || '');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % GUEST_WEB_CHAT_SHARDS;
}

export function guestChatObjectName(brandCode, guestSessionId) {
  const brand = normalizeGuestText(brandCode, 64).toLowerCase();
  return `webchat:${brand}:shard-${guestShardIndex(guestSessionId)}`;
}

export function guestChatStub(env, brandCode, guestSessionId) {
  const ns = env?.GUEST_WEB_CHAT_STORE;
  if (!ns || typeof ns.get !== 'function' || typeof ns.idFromName !== 'function') return null;
  if (!String(brandCode || '').trim() || !String(guestSessionId || '').trim()) return null;
  return ns.get(ns.idFromName(guestChatObjectName(brandCode, guestSessionId)));
}

export async function appendGuestChatTurn(env, { brandCode = '', guestSessionId = '', userText = '', assistantText = '', transcript = '' } = {}) {
  const stub = guestChatStub(env, brandCode, guestSessionId);
  if (!stub || typeof stub.append !== 'function') return { ok: false, skipped: true, error: 'guest_chat_store_unavailable' };
  const messages = [];
  const userContent = normalizeGuestText(transcript || userText, GUEST_WEB_CHAT_MAX_CHARS);
  if (userContent) messages.push({ role: 'user', content: userContent });
  const reply = normalizeGuestText(assistantText, GUEST_WEB_CHAT_MAX_CHARS);
  if (reply) messages.push({ role: 'assistant', content: reply });
  if (!messages.length) return { ok: false, skipped: true, error: 'empty_turn' };
  try {
    return await stub.append({ brand_code: brandCode, guest_session_id: guestSessionId, messages });
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

export async function readGuestChatHistory(env, { brandCode = '', guestSessionId = '', limit = GUEST_WEB_CHAT_MAX_MESSAGES } = {}) {
  const stub = guestChatStub(env, brandCode, guestSessionId);
  if (stub && typeof stub.history === 'function') {
    try {
      const result = await stub.history({ brand_code: brandCode, guest_session_id: guestSessionId, limit });
      return { ok: result?.ok !== false, messages: Array.isArray(result?.messages) ? result.messages : [] };
    } catch {
      return { ok: false, messages: [] };
    }
  }
  // Dashboard workers (site-read) have no direct DO binding: they call the
  // custom-web-ai-worker's internal read over the CUSTOM_WEB_AI_WORKER binding.
  const binding = env?.CUSTOM_WEB_AI_WORKER;
  if (binding && typeof binding.fetch === 'function' && brandCode && guestSessionId) {
    try {
      const qs = new URLSearchParams({ brand: brandCode, guest_session_id: guestSessionId, limit: String(limit) });
      const res = await binding.fetch(new Request(`https://custom-web-ai-worker/internal/web-chat-history?${qs}`));
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok && data?.ok !== false, messages: Array.isArray(data?.messages) ? data.messages : [] };
    } catch {
      return { ok: false, messages: [] };
    }
  }
  return { ok: false, skipped: true, messages: [] };
}

// Lists guest sessions across all 8 shards of one brand (dashboard history tab).
export async function listGuestChatSessions(env, { brandCode = '', limit = 100 } = {}) {
  const ns = env?.GUEST_WEB_CHAT_STORE;
  const brand = normalizeGuestText(brandCode, 64).toLowerCase();
  if (!ns || typeof ns.get !== 'function' || typeof ns.idFromName !== 'function' || !brand) {
    const binding = env?.CUSTOM_WEB_AI_WORKER;
    if (binding && typeof binding.fetch === 'function' && brand) {
      try {
        const qs = new URLSearchParams({ brand, limit: String(limit) });
        const res = await binding.fetch(new Request(`https://custom-web-ai-worker/internal/web-chat-history/sessions?${qs}`));
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok && data?.ok !== false, sessions: Array.isArray(data?.sessions) ? data.sessions : [] };
      } catch {
        return { ok: false, sessions: [] };
      }
    }
    return { ok: false, sessions: [], error: 'guest_chat_store_unavailable' };
  }
  const perShard = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 500);
  const sessions = [];
  for (let shard = 0; shard < GUEST_WEB_CHAT_SHARDS; shard += 1) {
    try {
      const stub = ns.get(ns.idFromName(`webchat:${brand}:shard-${shard}`));
      const result = await stub.listSessions({ brand_code: brand, limit: perShard });
      if (result && Array.isArray(result.sessions)) sessions.push(...result.sessions);
    } catch {
      // one shard hiccup must never blank the whole tab
    }
  }
  sessions.sort((a, b) => String(b.last_at || '').localeCompare(String(a.last_at || '')));
  return { ok: true, sessions: sessions.slice(0, Math.min(perShard, 500)) };
}

export default {
  GUEST_WEB_CHAT_SHARDS,
  GUEST_WEB_CHAT_MAX_MESSAGES,
  GUEST_WEB_CHAT_MAX_CHARS,
  GUEST_WEB_CHAT_PRUNE_BYTES,
  GUEST_WEB_CHAT_PRUNE_ROWS,
  normalizeGuestText,
  normalizeGuestEntry,
  guestShardIndex,
  guestChatObjectName,
  guestChatStub,
  appendGuestChatTurn,
  readGuestChatHistory,
  listGuestChatSessions,
};
