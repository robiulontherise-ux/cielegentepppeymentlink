// Shared HMAC helpers for the influencer coupon internal routes.
//
// billingworker calls accessmaintainworker (`POST /internal/coupons/validate` and
// `POST /internal/coupons/redeem`) with a service binding. Both sides build the
// exact same signing text here, so a signature can never drift between the two
// Workers. The secret is the shared `HMAC_SECRET` (or the `hmac_secret` compat
// spelling) and is never returned, logged or embedded in HTML.

import { hmacSha256Hex, normalizeAmount, normalizeTimestamp, timingSafeEqualHex } from './checkoutSignature.js';

export const COUPON_SIGNATURE_MAX_AGE_SECONDS = 15 * 60;

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeCouponCode(value) {
  return text(value, 32).toUpperCase();
}

export function couponValidateText({ code, clientId, amount, currency, ts } = {}) {
  return [
    'coupon-validate',
    normalizeCouponCode(code),
    text(clientId, 120),
    normalizeAmount(amount),
    text(currency, 8).toUpperCase() || 'BDT',
    normalizeTimestamp(ts),
  ].join('|');
}

export function couponRedeemText({
  code,
  invoiceNo,
  buyerEmail,
  grossAmount,
  netPaidAmount,
  discountAmount,
  currency,
  ts,
} = {}) {
  return [
    'coupon-redeem',
    normalizeCouponCode(code),
    text(invoiceNo, 128),
    text(buyerEmail, 200).toLowerCase(),
    normalizeAmount(grossAmount),
    normalizeAmount(netPaidAmount),
    normalizeAmount(discountAmount),
    text(currency, 8).toUpperCase() || 'BDT',
    normalizeTimestamp(ts),
  ].join('|');
}

export async function signCouponRequest(secret, signingText) {
  if (!secret) return '';
  return hmacSha256Hex(secret, signingText);
}

export function isFreshCouponTimestamp(ts, { maxAgeSeconds = COUPON_SIGNATURE_MAX_AGE_SECONDS, now = Date.now() } = {}) {
  const normalized = normalizeTimestamp(ts);
  if (!normalized) return false;
  const stamp = Number(normalized);
  return Math.abs(Math.floor(now / 1000) - stamp) <= maxAgeSeconds;
}

export async function verifyCouponRequest(secret, signingText, signature, ts, options = {}) {
  try {
    if (!secret || !isFreshCouponTimestamp(ts, options)) return false;
    const expected = await signCouponRequest(secret, signingText);
    return timingSafeEqualHex(expected, String(signature || '').trim().toLowerCase());
  } catch {
    return false;
  }
}

export default {
  couponValidateText,
  couponRedeemText,
  signCouponRequest,
  isFreshCouponTimestamp,
  verifyCouponRequest,
};
