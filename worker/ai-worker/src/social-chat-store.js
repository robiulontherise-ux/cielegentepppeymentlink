// Routes a chat thread to its fixed shard and exposes read/write helpers for the AI
// pipeline. Never throws: a missing binding or a DO hiccup simply yields no history.

import { SOCIAL_CHAT_DEFAULT_LIMIT, socialChatObjectName, socialChatShardIndex } from './social-chat-core.js';

export function socialChatStub(env, { brandCode = '', platform = '', chatId = '' } = {}) {
  const ns = env?.SOCIAL_CHAT_STORE;
  const brand = String(brandCode || '').trim();
  const thread = String(chatId || '').trim();
  if (!ns || typeof ns.idFromName !== 'function' || !brand || !thread) return null;
  try {
    const index = socialChatShardIndex(platform, thread);
    return ns.get(ns.idFromName(socialChatObjectName(index, brand)));
  } catch {
    return null;
  }
}

export function socialChatShardFor(brandCode, platform, chatId) {
  return {
    shard: socialChatShardIndex(platform, chatId),
    object: socialChatObjectName(socialChatShardIndex(platform, chatId), brandCode),
  };
}

// Last N turns (default 10), oldest first, as `{ role, content }`.
export async function readSocialChatHistory(env, { brandCode = '', platform = '', chatId = '', limit = SOCIAL_CHAT_DEFAULT_LIMIT } = {}) {
  const stub = socialChatStub(env, { brandCode, platform, chatId });
  if (!stub || typeof stub.history !== 'function') return [];
  try {
    const result = await stub.history({ brand_code: brandCode, platform, chat_id: chatId, limit });
    return Array.isArray(result?.messages) ? result.messages : [];
  } catch {
    return [];
  }
}

// Writes the inbound `user` turn and the `assistant` reply together (one trim on write).
export async function appendSocialChatTurns(env, { brandCode = '', platform = '', chatId = '', userText = '', replyText = '' } = {}) {
  const stub = socialChatStub(env, { brandCode, platform, chatId });
  if (!stub || typeof stub.append !== 'function') return { ok: false, error: 'chat_store_unavailable' };
  const messages = [];
  if (String(userText || '').trim()) messages.push({ role: 'user', content: userText });
  if (String(replyText || '').trim()) messages.push({ role: 'assistant', content: replyText });
  if (!messages.length) return { ok: false, error: 'empty_messages' };
  try {
    return await stub.append({ brand_code: brandCode, platform, chat_id: chatId, messages });
  } catch {
    return { ok: false, error: 'chat_store_failed' };
  }
}

export default {
  socialChatStub,
  socialChatShardFor,
  readSocialChatHistory,
  appendSocialChatTurns,
};
