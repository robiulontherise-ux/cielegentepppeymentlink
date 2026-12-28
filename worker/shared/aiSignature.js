// HMAC signing for every internal AI hop (never a browser, never a new secret).
//
// The signature reuses the platform `HMAC_SECRET` (byte-identical to apiworker /
// checkoutworker) and a canonical text:
//
//   ai|<action>|<brand_unique_code>|<ts>|<body>
//
// `body` is the exact raw request text, so the receiver verifies the body it actually
// parsed. Timestamps are integer UNIX seconds with a short window (replay-safe).

import { hmacSha256Hex, normalizeTimestamp, timingSafeEqualHex } from './checkoutSignature.js';

export const AI_SIGNATURE_HEADER = 'x-ai-signature';
export const AI_TIMESTAMP_HEADER = 'x-ai-timestamp';
export const AI_ACTION_HEADER = 'x-ai-action';
export const AI_BRAND_HEADER = 'x-ai-brand';
export const AI_SIGNATURE_TTL_SECONDS = 300;
export const AI_MAX_FUTURE_SKEW_SECONDS = 60;

export const AI_ACTIONS = Object.freeze({
  SOCIAL_INGEST: 'social_ingest',
  WEB_MESSAGE: 'web_message',
  WEB_VOICE: 'web_voice',
  CREDITS_TOPUP: 'credits_topup',
  CREDITS_STATUS: 'credits_status',
  BAILEYS_SEND: 'baileys_send',
});

export function aiSignatureText({ action, brand, ts, body }) {
  const cleanAction = String(action === null || action === undefined ? '' : action).trim().toLowerCase();
  const cleanBrand = String(brand === null || brand === undefined ? '' : brand).trim();
  const stamp = normalizeTimestamp(ts);
  if (!cleanAction || !cleanBrand || !stamp) return '';
  return `ai|${cleanAction}|${cleanBrand}|${stamp}|${String(body === null || body === undefined ? '' : body)}`;
}

export async function signAiRequest(secret, { action, brand, ts, body }) {
  const text = aiSignatureText({ action, brand, ts, body });
  if (!text) throw new Error('action, brand and ts are required for an AI signature.');
  return hmacSha256Hex(secret, text);
}

export async function verifyAiRequest(secret, { action, brand, ts, signature, body, now = Date.now() }) {
  try {
    if (typeof secret !== 'string' || secret.length < 32) return { ok: false, error: 'hmac_secret_missing' };
    const stamp = normalizeTimestamp(ts);
    if (!stamp) return { ok: false, error: 'invalid_timestamp' };
    const tsNumber = Number(stamp);
    const nowSec = Math.floor(now / 1000);
    if (tsNumber - nowSec > AI_MAX_FUTURE_SKEW_SECONDS) return { ok: false, error: 'timestamp_in_future' };
    if (nowSec - tsNumber > AI_SIGNATURE_TTL_SECONDS) return { ok: false, error: 'signature_expired' };
    const expected = await signAiRequest(secret, { action, brand, ts: stamp, body });
    if (!timingSafeEqualHex(expected, signature)) return { ok: false, error: 'invalid_signature' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'invalid_signature' };
  }
}

// Builds the headers a caller (apiworker / client worker / custom-web-ai-worker) sends.
export async function signedAiHeaders(secret, { action, brand, body }) {
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = await signAiRequest(secret, { action, brand, ts, body });
  return {
    'content-type': 'application/json',
    [AI_ACTION_HEADER]: action,
    [AI_BRAND_HEADER]: brand,
    [AI_TIMESTAMP_HEADER]: ts,
    [AI_SIGNATURE_HEADER]: signature,
  };
}

// Reads the signature block from an inbound Request.
export function readAiSignatureHeaders(request) {
  return {
    action: String(request.headers.get(AI_ACTION_HEADER) || '').trim().toLowerCase(),
    brand: String(request.headers.get(AI_BRAND_HEADER) || '').trim(),
    ts: String(request.headers.get(AI_TIMESTAMP_HEADER) || '').trim(),
    signature: String(request.headers.get(AI_SIGNATURE_HEADER) || '').trim().toLowerCase(),
  };
}

export default {
  AI_SIGNATURE_HEADER,
  AI_TIMESTAMP_HEADER,
  AI_ACTION_HEADER,
  AI_BRAND_HEADER,
  AI_SIGNATURE_TTL_SECONDS,
  AI_ACTIONS,
  aiSignatureText,
  signAiRequest,
  verifyAiRequest,
  signedAiHeaders,
  readAiSignatureHeaders,
};
