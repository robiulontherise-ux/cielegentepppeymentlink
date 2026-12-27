// Inbound social messages -> `socialagent-ai-worker` (`POST /internal/ai/social/ingest`).
//
// The signature/verify logic of the Meta webhook is untouched: this module only runs
// AFTER `X-Hub-Signature-256` matched. The forward is HMAC-signed with the shared
// HMAC_SECRET and returns immediately — Whisper/Gemma run in the AI Queue consumer.
//
// Supported shapes:
//   Messenger / Instagram : { object: "page"|"instagram", entry[].messaging[] }
//   WhatsApp Cloud API    : { object: "whatsapp_business_account", entry[].changes[].value.messages[] }
//   Telegram              : { update_id, message: { chat: { id }, text } }

import { AI_ACTIONS, signedAiHeaders } from '../../shared/aiSignature.js';
import { readKvJson } from '../../shared/sectionRuntime.js';

export const SOCIAL_INGEST_PATH = '/internal/ai/social/ingest';
export const MAX_MESSAGES_PER_EVENT = 20;

function text(value, max = 2000) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function metaChannel(object) {
  if (object === 'instagram') return 'instagram';
  if (object === 'whatsapp_business_account') return 'whatsapp';
  return 'messenger';
}

// Extracts every text message (and its sender) from a verified webhook body.
export function extractSocialMessages(payload, { fallbackChannel = 'messenger' } = {}) {
  const out = [];
  if (!payload || typeof payload !== 'object') return out;

  if (Array.isArray(payload.entry)) {
    const channel = metaChannel(String(payload.object || ''));
    for (const entry of payload.entry.slice(0, 10)) {
      if (!entry || typeof entry !== 'object') continue;

      // Messenger / Instagram DM
      for (const event of Array.isArray(entry.messaging) ? entry.messaging.slice(0, MAX_MESSAGES_PER_EVENT) : []) {
        const sender = text(event?.sender?.id, 120);
        const body = text(event?.message?.text);
        if (!sender || !body || event?.message?.is_echo === true) continue;
        out.push({
          channel,
          sender_id: sender,
          text: body,
          conversation_id: sender,
          message_id: text(event?.message?.mid, 120),
        });
      }

      // WhatsApp Cloud API
      for (const change of Array.isArray(entry.changes) ? entry.changes.slice(0, 10) : []) {
        const value = change?.value;
        for (const message of Array.isArray(value?.messages) ? value.messages.slice(0, MAX_MESSAGES_PER_EVENT) : []) {
          const sender = text(message?.from, 120);
          const body = text(message?.text?.body || message?.button?.text || message?.interactive?.button_reply?.title);
          if (!sender || !body) continue;
          out.push({
            channel: 'whatsapp',
            sender_id: sender,
            text: body,
            conversation_id: sender,
            message_id: text(message?.id, 120),
          });
        }
      }
    }
    return out;
  }

  // Telegram update
  const telegram = payload.message || payload.edited_message;
  if (telegram && typeof telegram === 'object') {
    const sender = text(telegram?.chat?.id, 120);
    const body = text(telegram?.text);
    if (sender && body) {
      out.push({
        channel: 'telegram',
        sender_id: sender,
        text: body,
        conversation_id: sender,
        message_id: text(telegram?.message_id, 60),
      });
    }
    return out;
  }

  // A plain `{ brand, channel, text, sender_id }` body (manual/test calls).
  if (text(payload.text)) {
    out.push({
      channel: text(payload.channel, 20) || fallbackChannel,
      sender_id: text(payload.sender_id || payload.from, 120),
      text: text(payload.text),
      conversation_id: text(payload.conversation_id || payload.sender_id, 120),
    });
  }
  return out;
}

// `page_id` / `phone_number_id` -> brand. The dashboard stores
// `meta:page:{id}` in BRAND_KV; `?brand=` on the webhook URL always wins.
export async function resolveBrandForEvent(env, payload, { queryBrand = '' } = {}) {
  const direct = text(queryBrand, 80);
  if (direct) return { brand: direct, clientId: '', brandId: '' };
  const ids = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry.slice(0, 5) : []) {
    if (entry?.id) ids.push(text(entry.id, 120));
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const id = change?.value?.metadata?.phone_number_id;
      if (id) ids.push(text(id, 120));
    }
  }
  for (const id of ids) {
    const record = await readKvJson(env?.BRAND_KV, `meta:page:${id}`, null);
    const brand = text(record?.brand_unique_code, 80);
    if (brand) {
      return {
        brand,
        clientId: text(record?.client_id, 120),
        brandId: text(record?.brand_id, 120),
      };
    }
  }
  return null;
}

// HMAC-signed forward through the AI_WORKER service binding. Never throws.
export async function forwardSocialMessages(env, { brand = '', clientId = '', brandId = '', messages = [] } = {}) {
  const target = env?.AI_WORKER;
  const secret = env?.HMAC_SECRET;
  if (!brand || !messages.length) return { ok: false, error: 'nothing_to_forward' };
  if (!target || typeof target.fetch !== 'function' || !secret) {
    return { ok: false, error: 'ai_worker_unavailable' };
  }
  const body = JSON.stringify({
    brand,
    client_id: clientId,
    brand_id: brandId,
    channel: messages[0].channel,
    messages,
  });
  try {
    const headers = await signedAiHeaders(secret, { action: AI_ACTIONS.SOCIAL_INGEST, brand, body });
    const response = await target.fetch(new Request(`https://socialagent-ai-worker${SOCIAL_INGEST_PATH}`, {
      method: 'POST',
      headers,
      body,
    }));
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data?.ok !== false, status: response.status, queued: data?.queued || 0, error: data?.error || '' };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

export default {
  SOCIAL_INGEST_PATH,
  extractSocialMessages,
  resolveBrandForEvent,
  forwardSocialMessages,
};
