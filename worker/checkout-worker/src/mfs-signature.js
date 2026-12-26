// Canonical HMAC-SHA256 signing text for the Android Personal-MFS forwarder.
//
// Every heartbeat / SMS / register frame carries
//   { client_id, brand_id, device_id, timestamp, signature }
// and is signed with the CLIENT'S OWN `hmac_secret` (`whsec_<hex>` issued by
// authworker on the client's first login). The global `HMAC_SECRET` and
// `JWT_Secret` are never used for these frames.
//
// The signing text is deliberately a flat pipe-separated string so the Android app
// can reproduce it without a canonical-JSON implementation:
//   heartbeat|client|brand|device|ts
//   sms|client|brand|device|ts|provider|sender_phone|amount|trx_id
//   register|client|brand|device|ts|number:provider:daily:monthly,...
//
// `verifyPayloadText` performs a constant-time comparison.

import { hmacSha256Hex, verifyPayloadText } from '../../shared/checkoutSignature.js';
import { normalizeAmountValue, normalizePhone, normalizeProvider, normalizeTrxId } from './client-mfs-core.js';

export const MFS_SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
export const MFS_SIGNATURE_MAX_FUTURE_MS = 60 * 1000;

export function normalizeMfsTimestamp(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  // Accept seconds or milliseconds and normalise to milliseconds.
  return numeric < 1e12 ? Math.trunc(numeric * 1000) : Math.trunc(numeric);
}

export function isFreshMfsTimestamp(timestamp, now = Date.now(), maxAgeMs = MFS_SIGNATURE_MAX_AGE_MS) {
  const ts = normalizeMfsTimestamp(timestamp);
  if (!ts) return false;
  if (ts - now > MFS_SIGNATURE_MAX_FUTURE_MS) return false;
  return now - ts <= maxAgeMs;
}

function part(value) {
  return String(value ?? '').trim();
}

export function heartbeatSigningText({ clientId, brandId, deviceId, timestamp }) {
  return ['heartbeat', part(clientId), part(brandId), part(deviceId), part(normalizeMfsTimestamp(timestamp))].join('|');
}

export function smsSigningText({ clientId, brandId, deviceId, timestamp, provider, senderPhone, amount, trxId }) {
  const normalizedAmount = normalizeAmountValue(amount);
  return [
    'sms',
    part(clientId),
    part(brandId),
    part(deviceId),
    part(normalizeMfsTimestamp(timestamp)),
    normalizeProvider(provider),
    normalizePhone(senderPhone),
    normalizedAmount === null ? '' : String(normalizedAmount),
    normalizeTrxId(trxId),
  ].join('|');
}

// Numbers are sorted by phone number so the signature never depends on array order.
export function registerSigningText({ clientId, brandId, deviceId, timestamp, numbers = [] }) {
  const serialized = (Array.isArray(numbers) ? numbers : [])
    .map((entry) => ({
      number: normalizePhone(entry?.number),
      provider: normalizeProvider(entry?.provider),
      daily: Number(entry?.daily_limit) > 0 ? Math.trunc(Number(entry.daily_limit)) : 0,
      monthly: Number(entry?.monthly_limit) > 0 ? Math.trunc(Number(entry.monthly_limit)) : 0,
    }))
    .filter((entry) => entry.number)
    .sort((a, b) => a.number.localeCompare(b.number))
    .map((entry) => `${entry.number}:${entry.provider}:${entry.daily}:${entry.monthly}`)
    .join(',');
  return ['register', part(clientId), part(brandId), part(deviceId), part(normalizeMfsTimestamp(timestamp)), serialized].join('|');
}

export async function signMfsFrame(secret, text) {
  return hmacSha256Hex(secret, text);
}

export async function verifyMfsSignature(secret, text, signature) {
  if (typeof secret !== 'string' || secret.length < 16) return false;
  return verifyPayloadText(text, String(signature ?? '').trim().toLowerCase(), secret);
}
