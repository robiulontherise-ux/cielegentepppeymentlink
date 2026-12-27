// Meta + Telegram inbound webhooks — opaque `webhook_code` routing, 100% BYOK.
//
//   GET  /webhooks/meta/{webhook_code}       Meta "Verify and save" handshake
//   POST /webhooks/meta/{webhook_code}       Messenger / Instagram / WhatsApp events
//   POST /webhooks/telegram/{webhook_code}   Telegram bot updates
//
// The public URL never contains a brand id or a slug — only the opaque code stored at
// `social:webhook:{code}` in the existing BRAND_KV. An unknown code is a 404.
//
// Verification is per-brand only:
//   * Meta GET    : constant-time compare of `hub.verify_token` with the brand's own token
//   * Meta POST   : X-Hub-Signature-256 HMAC-SHA256 with THAT brand's decrypted app secret
//   * Telegram    : X-Telegram-Bot-Api-Secret-Token vs the brand's own secret_token
// There is NO central/global fallback: a brand without a stored secret is refused.

import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { jsonResponse, timingSafeEqualText } from './http.js';
import { readKvJson, writeKvJson } from '../../shared/sectionRuntime.js';
import {
  DEDUPE_TTL_SECONDS,
  decryptSecret,
  dedupeKey,
  isValidWebhookCode,
  normalizeSocialConfig,
  socialConfigKey,
  webhookRecordKey,
} from '../../shared/socialAgent.js';
import { extractSocialMessages, forwardSocialMessages } from './social-ingest.js';
import { telegramDownloadVoice } from '../../shared/telegramBot.js';

export const META_WEBHOOK_PREFIX = '/webhooks/meta/';
export const TELEGRAM_WEBHOOK_PREFIX = '/webhooks/telegram/';
const MAX_BODY_BYTES = 512 * 1024;

function textResponse(body, status) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

// `/webhooks/meta/abc` -> `abc` (only for the matching prefix, never with extra segments).
export function webhookCodeFromPath(pathname, prefix) {
  const path = String(pathname || '');
  if (!path.startsWith(prefix)) return '';
  const rest = path.slice(prefix.length);
  if (!rest || rest.includes('/')) return '';
  try {
    return decodeURIComponent(rest);
  } catch {
    return '';
  }
}

// `webhook_code -> { brand, clientId, brandId, config }` or null.
export async function readBrandWebhookContext(env, webhookCode) {
  if (!isValidWebhookCode(webhookCode)) return null;
  const mapping = await readKvJson(env?.BRAND_KV, webhookRecordKey(webhookCode), null);
  const brand = String(mapping?.brand_code || '').trim();
  if (!brand) return null;
  const stored = await readKvJson(env?.BRAND_KV, socialConfigKey(brand), null);
  const config = normalizeSocialConfig(stored, brand);
  return {
    brand,
    clientId: String(mapping.client_id || config.client_id || '').trim(),
    brandId: String(mapping.brand_id || config.brand_id || '').trim(),
    config,
  };
}

// GET handshake against ONE brand's verify token.
export function verifyMetaChallenge(searchParams, expectedToken) {
  const params = searchParams || new URLSearchParams();
  const mode = String(params.get('hub.mode') || '').trim();
  const token = String(params.get('hub.verify_token') || '');
  const challenge = String(params.get('hub.challenge') || '');
  const expected = String(expectedToken || '');

  if (!expected) {
    return { ok: false, status: 403, error: 'brand_verify_token_missing', body: 'This brand has no verify token yet.' };
  }
  if (mode !== 'subscribe') {
    return { ok: false, status: 400, error: 'invalid_mode', body: 'hub.mode must be subscribe.' };
  }
  if (!timingSafeEqualText(token, expected)) {
    return { ok: false, status: 403, error: 'invalid_verify_token', body: 'The verify token is not valid.' };
  }
  return { ok: true, status: 200, challenge, body: challenge };
}

// POST signature check: `X-Hub-Signature-256: sha256=<lowercase hex>`.
export async function verifyMetaSignature(rawBody, header, secret) {
  const expected = String(secret || '');
  if (!expected) return { ok: false, error: 'brand_app_secret_missing' };
  const value = String(header || '').trim().toLowerCase();
  if (!value.startsWith('sha256=')) return { ok: false, error: 'signature_header_missing' };
  const provided = value.slice('sha256='.length);
  if (!provided) return { ok: false, error: 'signature_header_missing' };
  const computed = await hmacSha256Hex(expected, String(rawBody ?? ''));
  if (!timingSafeEqualHex(computed, provided)) return { ok: false, error: 'invalid_signature' };
  return { ok: true };
}

function metaChannelOf(event) {
  const object = String(event?.object || '').toLowerCase();
  if (object === 'instagram') return 'instagram';
  if (object === 'whatsapp_business_account') return 'whatsapp';
  return 'messenger';
}

// The brand's own app secret for the channel the event belongs to. Never a central secret.
async function brandAppSecret(env, config, channel) {
  const channels = config?.channels || {};
  const order = channel === 'instagram'
    ? ['instagram', 'messenger', 'whatsapp']
    : channel === 'whatsapp'
      ? ['whatsapp', 'messenger', 'instagram']
      : ['messenger', 'instagram', 'whatsapp'];
  for (const name of order) {
    const plain = await decryptSecret(env, channels[name]?.meta_app_secret);
    if (plain) return plain;
  }
  return '';
}

async function rememberOnce(env, key) {
  if (!key) return true;
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return true;
  const existing = await kv.get(key).catch(() => null);
  if (existing) return false;
  await kv.put(key, '1', { expirationTtl: DEDUPE_TTL_SECONDS }).catch(() => {});
  return true;
}

function deliver(env, ctx, task) {
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
  return task;
}

// POST /webhooks/meta/{code}
export async function handleMetaWebhook(request, env = {}, ctx = null, webhookCode = '') {
  const method = String(request.method || 'GET').toUpperCase();
  const context = await readBrandWebhookContext(env, webhookCode);
  if (!context) return jsonResponse({ ok: false, error: 'unknown_webhook_code' }, 404);

  if (method === 'GET') {
    const url = new URL(request.url);
    const result = verifyMetaChallenge(url.searchParams, context.config.verify_token);
    if (!result.ok) {
      return result.error === 'brand_verify_token_missing'
        ? jsonResponse({ ok: false, error: result.error, message: result.body }, result.status)
        : textResponse(result.body, result.status);
    }
    return textResponse(result.challenge, 200);
  }

  if (method !== 'POST') {
    return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);
  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse({ ok: false, error: 'unreadable_body' }, 400);
  }
  if (rawBody.length > MAX_BODY_BYTES) return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);

  let event = null;
  try {
    event = JSON.parse(rawBody);
  } catch {
    event = null;
  }
  const channel = metaChannelOf(event);
  const secret = await brandAppSecret(env, context.config, channel);
  const signature = request.headers.get('x-hub-signature-256') || '';
  const verified = await verifyMetaSignature(rawBody, signature, secret);
  if (!verified.ok) {
    // `signature_header_missing` = 401, anything else (missing brand secret / bad HMAC) = 403.
    const status = verified.error === 'signature_header_missing' ? 401 : 403;
    return jsonResponse({ ok: false, error: verified.error }, status);
  }

  const messages = extractSocialMessages(event);
  const fresh = [];
  for (const message of messages) {
    const once = await rememberOnce(env, message.message_id ? dedupeKey('meta', webhookCode, message.message_id) : '');
    if (once) fresh.push(message);
  }

  let forwarded = false;
  if (fresh.length) {
    const task = forwardSocialMessages(env, { ...context, messages: fresh });
    deliver(env, ctx, task);
    forwarded = true;
  }
  return jsonResponse({
    ok: true,
    received: true,
    object: typeof event?.object === 'string' ? event.object.slice(0, 40) : '',
    entries: Array.isArray(event?.entry) ? event.entry.length : 0,
    messages: fresh.length,
    ai_forwarded: forwarded,
  }, 200);
}


// POST /webhooks/telegram/{code} — text and voice notes reach the existing AI pipeline.
export async function handleTelegramWebhook(request, env = {}, ctx = null, webhookCode = '') {
  if (String(request.method || 'GET').toUpperCase() !== 'POST') {
    return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  }
  const context = await readBrandWebhookContext(env, webhookCode);
  if (!context) return jsonResponse({ ok: false, error: 'unknown_webhook_code' }, 404);

  const expected = String(context.config?.channels?.telegram?.secret_token || '').trim();
  if (!expected) return jsonResponse({ ok: false, error: 'brand_telegram_secret_missing' }, 403);
  const provided = String(request.headers.get('x-telegram-bot-api-secret-token') || '');
  if (!timingSafeEqualText(provided, expected)) {
    return jsonResponse({ ok: false, error: 'invalid_telegram_secret' }, 401);
  }

  const rawBody = await request.text().catch(() => '');
  if (!rawBody || rawBody.length > MAX_BODY_BYTES) return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  let update = null;
  try {
    update = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }

  const updateId = String(update?.update_id ?? '').trim();
  const message = update?.message || update?.edited_message || null;
  // Non-message updates (callback queries, channel posts, my_chat_member, ...) are ignored.
  if (!message || typeof message !== 'object') {
    return jsonResponse({ ok: true, received: true, ignored: true, messages: 0 }, 200);
  }
  if (message.from?.is_bot === true) {
    return jsonResponse({ ok: true, received: true, ignored: true, messages: 0 }, 200);
  }

  const chatId = String(message?.chat?.id ?? '').trim();
  const text = String(message?.text || message?.caption || '').trim();
  const voiceId = String(message?.voice?.file_id || message?.audio?.file_id || '').trim();
  if (!chatId || (!text && !voiceId)) {
    return jsonResponse({ ok: true, received: true, ignored: true, messages: 0 }, 200);
  }

  const once = await rememberOnce(env, updateId ? dedupeKey('telegram', webhookCode, updateId) : '');
  if (!once) {
    return jsonResponse({ ok: true, received: true, duplicate: true, messages: 0 }, 200);
  }

  const outgoing = {
    channel: 'telegram',
    sender_id: chatId,
    conversation_id: chatId,
    message_id: String(message?.message_id ?? ''),
    text: text.slice(0, 4000),
    audio_base64: '',
  };
  if (!text && voiceId) {
    const token = await decryptSecret(env, context.config?.channels?.telegram?.bot_token);
    if (token) {
      const voice = await telegramDownloadVoice(token, voiceId);
      if (voice.ok) outgoing.audio_base64 = voice.audio_base64;
    }
  }
  if (!outgoing.text && !outgoing.audio_base64) {
    return jsonResponse({ ok: true, received: true, ignored: true, messages: 0 }, 200);
  }

  const task = forwardSocialMessages(env, { ...context, messages: [outgoing] });
  deliver(env, ctx, task);
  return jsonResponse({ ok: true, received: true, messages: 1, ai_forwarded: true, voice: Boolean(outgoing.audio_base64) }, 200);
}

export default {
  META_WEBHOOK_PREFIX,
  TELEGRAM_WEBHOOK_PREFIX,
  webhookCodeFromPath,
  readBrandWebhookContext,
  verifyMetaChallenge,
  verifyMetaSignature,
  handleMetaWebhook,
  handleTelegramWebhook,
};

