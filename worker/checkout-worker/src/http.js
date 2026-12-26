// Small HTTP helpers for checkoutworker (JSON endpoints + safe URL validation).

const MAX_BODY_BYTES = 64 * 1024;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

export function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

export function readBearer(request) {
  const header = request.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0;
}

export function sanitizeText(value, maxLength = 200) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

export function safeUrl(value, maxLength = 500) {
  const text = sanitizeText(value, maxLength);
  if (!text) return '';
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function stripBlockedKeys(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => stripBlockedKeys(item, depth + 1));
  const out = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (BLOCKED_KEYS.has(key)) continue;
    out[key] = stripBlockedKeys(item, depth + 1);
  }
  return out;
}

export async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  let text = '';
  try {
    text = await request.text();
  } catch {
    return { ok: false, error: 'unreadable_body' };
  }
  if (!text || text.length > MAX_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'invalid_json' };
    return { ok: true, value: stripBlockedKeys(parsed) };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}
