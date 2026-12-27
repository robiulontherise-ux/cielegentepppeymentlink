// Meta webhook (Facebook Messenger / Instagram DM / WhatsApp Cloud API).
//
//   GET  /webhooks/meta  -> the "Verify and save" handshake from the Meta App dashboard
//   POST /webhooks/meta  -> event delivery, verified with X-Hub-Signature-256
//
// Nothing is hardcoded: both values are encrypted Worker Secrets
//   META_VERIFY_TOKEN  the arbitrary token typed into the Meta dashboard
//   META_APP_SECRET    the Meta App secret used to sign every delivery
//
// A missing secret is a configuration error (503) — it never becomes a bypass.

import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { jsonResponse, timingSafeEqualText } from './http.js';
import { extractSocialMessages, forwardSocialMessages, resolveBrandForEvent } from './social-ingest.js';

export const META_WEBHOOK_PATH = '/webhooks/meta';
export const TELEGRAM_WEBHOOK_PATH = '/webhooks/telegram';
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

// GET handshake. Returns `{ ok, status, body, contentType }` so it can be unit tested
// without constructing a Response.
export function verifyMetaChallenge(searchParams, env = {}) {
  const params = searchParams || new URLSearchParams();
  const mode = String(params.get('hub.mode') || '').trim();
  const token = String(params.get('hub.verify_token') || '');
  const challenge = String(params.get('hub.challenge') || '');
  const expected = String(env?.META_VERIFY_TOKEN || '');

  if (!expected) {
    return { ok: false, status: 503, error: 'meta_verify_token_missing', body: 'META_VERIFY_TOKEN is not configured.' };
  }
  if (mode !== 'subscribe') {
    return { ok: false, status: 400, error: 'invalid_mode', body: 'hub.mode must be subscribe.' };
  }
  if (!timingSafeEqualText(token, expected)) {
    return { ok: false, status: 403, error: 'invalid_verify_token', body: 'The verify token is not valid.' };
  }
  // The challenge is echoed back verbatim as text/plain — Meta compares it byte for byte.
  return { ok: true, status: 200, challenge, body: challenge };
}

// POST signature check: `X-Hub-Signature-256: sha256=<lowercase hex>`.
export async function verifyMetaSignature(rawBody, header, secret) {
  const expected = String(secret || '');
  if (!expected) return { ok: false, error: 'meta_app_secret_missing' };
  const value = String(header || '').trim().toLowerCase();
  if (!value.startsWith('sha256=')) return { ok: false, error: 'signature_header_missing' };
  const provided = value.slice('sha256='.length);
  if (!provided) return { ok: false, error: 'signature_header_missing' };
  const computed = await hmacSha256Hex(expected, String(rawBody ?? ''));
  if (!timingSafeEqualHex(computed, provided)) return { ok: false, error: 'invalid_signature' };
  return { ok: true };
}

// The entrypoint used by apiworker's router.
export async function handleMetaWebhook(request, env = {}, ctx = null) {
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'GET') {
    const url = new URL(request.url);
    const result = verifyMetaChallenge(url.searchParams, env);
    if (!result.ok) {
      return result.error === 'meta_verify_token_missing'
        ? jsonResponse({ ok: false, error: result.error, message: result.body }, 503)
        : textResponse(result.body, result.status);
    }
    return textResponse(result.challenge, 200);
  }

  if (method === 'POST') {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);
    }
    let rawBody = '';
    try {
      rawBody = await request.text();
    } catch {
      return jsonResponse({ ok: false, error: 'unreadable_body' }, 400);
    }
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);
    }

    const signature = request.headers.get('x-hub-signature-256') || '';
    const verified = await verifyMetaSignature(rawBody, signature, env?.META_APP_SECRET);
    if (!verified.ok) {
      const status = verified.error === 'meta_app_secret_missing' ? 503 : 401;
      return jsonResponse({ ok: false, error: verified.error }, status);
    }

    // The event is accepted once the signature matches. Verified inbound messages are
    // forwarded to socialagent-ai-worker (`/internal/ai/social/ingest`, HMAC-signed) and
    // the Queue consumer runs Whisper/Gemma in the background — this endpoint always
    // answers 200 immediately.
    let event = null;
    try {
      event = JSON.parse(rawBody);
    } catch {
      event = null;
    }
    const url = new URL(request.url);
    const brandCtx = await resolveBrandForEvent(env, event, { queryBrand: url.searchParams.get('brand') || '' });
    const messages = extractSocialMessages(event);
    let forwarded = false;
    if (brandCtx && messages.length) {
      const task = forwardSocialMessages(env, { ...brandCtx, messages });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
      else await task;
      forwarded = true;
    }
    return jsonResponse({
      ok: true,
      received: true,
      object: typeof event?.object === 'string' ? event.object.slice(0, 40) : '',
      entries: Array.isArray(event?.entry) ? event.entry.length : 0,
      messages: messages.length,
      ai_forwarded: forwarded,
    }, 200);
  }

  return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
}

// POST /webhooks/telegram — Telegram sends `X-Telegram-Bot-Api-Secret-Token`. The update
// is forwarded to the AI worker exactly like a Meta message.
export async function handleTelegramWebhook(request, env = {}, ctx = null) {
  if (String(request.method || 'GET').toUpperCase() !== 'POST') {
    return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  }
  const expected = String(env?.TELEGRAM_AI_WEBHOOK_SECRET || env?.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (!expected) {
    return jsonResponse({ ok: false, error: 'telegram_webhook_secret_missing' }, 503);
  }
  const provided = String(request.headers.get('x-telegram-bot-api-secret-token') || '');
  if (!timingSafeEqualText(provided, expected)) {
    return jsonResponse({ ok: false, error: 'invalid_telegram_secret' }, 401);
  }
  const rawBody = await request.text().catch(() => '');
  if (!rawBody || rawBody.length > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  }
  let update = null;
  try {
    update = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }
  const url = new URL(request.url);
  const brandCtx = await resolveBrandForEvent(env, update, { queryBrand: url.searchParams.get('brand') || '' });
  const messages = extractSocialMessages(update);
  let forwarded = false;
  if (brandCtx && messages.length) {
    const task = forwardSocialMessages(env, { ...brandCtx, messages });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
    else await task;
    forwarded = true;
  }
  return jsonResponse({ ok: true, received: true, messages: messages.length, ai_forwarded: forwarded }, 200);
}
