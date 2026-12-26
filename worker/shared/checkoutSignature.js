// Shared HMAC-SHA256 checkout signature helper.
//
// ONE canonical payload for every channel (apiworker, checkoutworker, webhook,
// SMS forwarder):
//
//   `${channel}|${brand_unique_code}|${record_id}|${payable_amount}|${ts}`
//
// - `channel`            : "pay" | "social" | "web" | "sms"
// - `brand_unique_code`  : the brand code from BRAND_KV / the service KV
// - `record_id`          : invoice_no, order_id, paylink link_id or trx_id
// - `payable_amount`     : normalised to a stable decimal string (see normalizeAmount)
// - `ts`                 : integer UNIX seconds
//
// The signature is lowercase hex. Verification is constant-time (byte compare).
// No secret is ever stored, logged or returned by this module.

export const SIGNATURE_CHANNELS = Object.freeze(['pay', 'social', 'web', 'sms']);
export const MIN_SECRET_LENGTH = 32;
export const DEFAULT_MAX_AGE_SECONDS = 15 * 60;
export const MAX_FUTURE_SKEW_SECONDS = 60;

const encoder = new TextEncoder();
const LOWER_HEX_RE = /^[0-9a-f]+$/;

function assertSecret(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The HMAC secret must be configured with at least ${MIN_SECRET_LENGTH} characters.`);
  }
  return secret;
}

// Stable amount text shared by the signer and the verifier: numbers are rounded to
// two decimals and trailing zeros are dropped, so 150, "150.00" and 150.0 all sign
// the exact same payload.
export function normalizeAmount(value) {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string' ? value.replace(/,/g, '').trim() : value;
  if (raw === '') return '';
  const numeric = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(numeric)) return '';
  const rounded = Math.round(numeric * 100) / 100;
  return String(rounded);
}

// Timestamps are integer UNIX seconds only (never milliseconds, never decimals).
export function normalizeTimestamp(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? String(value) : '';
  }
  const text = String(value ?? '').trim();
  if (!/^[0-9]{1,12}$/.test(text)) return '';
  const numeric = Number(text);
  return Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : '';
}

export function currentTimestamp(now = Date.now()) {
  return String(Math.floor(now / 1000));
}

export function buildSignaturePayload({ channel, brandUniqueCode, recordId, payableAmount, ts }) {
  const cleanChannel = String(channel ?? '').trim().toLowerCase();
  if (!SIGNATURE_CHANNELS.includes(cleanChannel)) {
    throw new Error(`Unsupported signature channel "${cleanChannel}".`);
  }
  const brand = String(brandUniqueCode ?? '').trim();
  const record = String(recordId ?? '').trim();
  if (!brand) throw new Error('brand_unique_code is required for signing.');
  if (!record) throw new Error('record_id is required for signing.');

  const amount = normalizeAmount(payableAmount);
  if (amount === '') throw new Error('payable_amount must be a finite number.');

  const stamp = normalizeTimestamp(ts);
  if (!stamp) throw new Error('ts must be integer UNIX seconds.');

  return `${cleanChannel}|${brand}|${record}|${amount}|${stamp}`;
}

export async function importHmacKey(secret, usages = ['sign', 'verify']) {
  const safeSecret = assertSecret(secret);
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(safeSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  );
}

export function bytesToHex(bytes) {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !LOWER_HEX_RE.test(clean)) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

// Constant-time comparison: the loop always walks the full length, so a partial
// match cannot be detected through timing.
export function timingSafeEqualBytes(a, b) {
  if (!a || !b) return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

export function timingSafeEqualHex(a, b) {
  const left = hexToBytes(a);
  const right = hexToBytes(b);
  if (!left || !right) return false;
  return timingSafeEqualBytes(left, right);
}

export async function hmacSha256Hex(secret, text) {
  const key = await importHmacKey(secret, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(String(text ?? '')));
  return bytesToHex(new Uint8Array(digest));
}

export async function signCheckoutSignature(fields, secret) {
  const payload = buildSignaturePayload(fields);
  return hmacSha256Hex(secret, payload);
}

export async function verifyCheckoutSignature(fields, signature, secret, options = {}) {
  try {
    if (typeof signature !== 'string' || !LOWER_HEX_RE.test(signature.trim().toLowerCase())) return false;
    const expected = await signCheckoutSignature(fields, secret);
    if (!timingSafeEqualHex(expected, signature)) return false;

    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const maxAgeSeconds = options.maxAgeSeconds === undefined ? DEFAULT_MAX_AGE_SECONDS : Number(options.maxAgeSeconds);
    const maxFutureSkew = options.maxFutureSkewSeconds === undefined
      ? MAX_FUTURE_SKEW_SECONDS
      : Number(options.maxFutureSkewSeconds);

    const ts = Number(normalizeTimestamp(fields?.ts));
    const nowSec = Math.floor(now / 1000);
    if (!ts) return false;
    if (ts - nowSec > maxFutureSkew) return false;
    // maxAgeSeconds <= 0 disables expiry (permanent paylinks / invoice links).
    if (maxAgeSeconds > 0 && nowSec - ts > maxAgeSeconds) return false;
    return true;
  } catch {
    return false;
  }
}

// Arbitrary-text helpers (webhook body signing, SMS forwarder signing).
export async function signPayloadText(text, secret) {
  return hmacSha256Hex(secret, text);
}

export async function verifyPayloadText(text, signature, secret) {
  try {
    const expected = await signPayloadText(text, secret);
    return timingSafeEqualHex(expected, signature);
  } catch {
    return false;
  }
}

// Signature block for outbound URLs: `?sig=...&ts=...`.
export async function createSignedQuery(fields, secret) {
  const ts = normalizeTimestamp(fields?.ts) || currentTimestamp();
  const sig = await signCheckoutSignature({ ...fields, ts }, secret);
  return { sig, ts };
}

