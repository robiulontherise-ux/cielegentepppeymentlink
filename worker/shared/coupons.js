// Server-side coupon validation + KV storage shared by checkoutworker and apiworker.
//
//   coupon:{brand_unique_code}:{CODE} -> {
//     code, type: "percent" | "fixed", value, min_total, max_discount,
//     max_uses, used_count, status: "active" | "off", expires_at, updated_at
//   }
//
// The customer-facing checkout never trusts a discount sent by the browser: the
// quote endpoint re-reads the coupon, re-validates it and recomputes the payable
// amount before anything is signed. `used_count` is incremented exactly once, on
// the pending -> paid transition (see checkoutworker invoice.js).

import { roundMoney, couponDiscountFor } from './orderPricing.js';

export const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
export const COUPON_TYPES = Object.freeze(['percent', 'fixed']);

export function normalizeCouponCode(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return COUPON_CODE_RE.test(code) ? code : '';
}

export function couponKey(brandCode, code) {
  return `coupon:${brandCode}:${normalizeCouponCode(code)}`;
}

export function normalizeCouponRecord(raw, code = '') {
  if (!raw || typeof raw !== 'object') return null;
  const normalizedCode = normalizeCouponCode(raw.code || code);
  if (!normalizedCode) return null;
  // `flat` is the Admin Panel wording for a fixed-amount coupon; both are stored as `fixed`.
  const rawType = String(raw.type || '').toLowerCase() === 'flat' ? 'fixed' : String(raw.type || '').toLowerCase();
  const type = COUPON_TYPES.includes(rawType) ? rawType : 'fixed';
  const value = roundMoney(raw.value);
  if (value <= 0) return null;
  // `enabled:false` (Admin Panel toggle) is stored as `status:"off"`.
  const status = raw.enabled === false || String(raw.status || '').toLowerCase() === 'off' ? 'off' : 'active';
  const linkId = typeof raw.link_id === 'string'
    ? raw.link_id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 64)
    : '';
  return {
    code: normalizedCode,
    type,
    value: type === 'percent' ? Math.min(value, 100) : value,
    min_total: roundMoney(raw.min_total || 0),
    max_discount: roundMoney(raw.max_discount || 0),
    max_uses: Math.max(Math.trunc(Number(raw.max_uses) || 0), 0),
    used_count: Math.max(Math.trunc(Number(raw.used_count) || 0), 0),
    status,
    link_id: linkId,
    expires_at: typeof raw.expires_at === 'string' ? raw.expires_at.trim().slice(0, 40) : '',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

// Returns { ok, discount, coupon, error }. `coupon` is the public projection.
export function validateCoupon(raw, { subtotal = 0, now = Date.now(), linkId = '' } = {}) {
  const record = normalizeCouponRecord(raw);
  if (!record) return { ok: false, discount: 0, coupon: null, error: 'coupon_not_found' };
  if (record.status !== 'active') return { ok: false, discount: 0, coupon: null, error: 'coupon_inactive' };
  if (record.link_id) {
    const requestedLink = String(linkId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 64);
    if (!requestedLink || requestedLink !== record.link_id) {
      return { ok: false, discount: 0, coupon: null, error: 'coupon_wrong_product' };
    }
  }
  const expires = Date.parse(record.expires_at || '');
  if (Number.isFinite(expires) && expires <= now) {
    return { ok: false, discount: 0, coupon: null, error: 'coupon_expired' };
  }
  if (record.max_uses > 0 && record.used_count >= record.max_uses) {
    return { ok: false, discount: 0, coupon: null, error: 'coupon_exhausted' };
  }
  const result = couponDiscountFor(record, subtotal);
  if (!result.ok) return { ok: false, discount: 0, coupon: null, error: result.reason || 'coupon_invalid' };
  return {
    ok: true,
    discount: result.discount,
    coupon: {
      code: record.code,
      type: record.type,
      value: record.value,
      min_total: record.min_total,
      max_discount: record.max_discount,
      ...(record.link_id ? { link_id: record.link_id } : {}),
      discount: result.discount,
    },
    error: '',
  };
}

export async function readCoupon(kv, brandCode, code) {
  const normalized = normalizeCouponCode(code);
  if (!kv || !brandCode || !normalized) return null;
  try {
    const raw = await kv.get(couponKey(brandCode, normalized));
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizeCouponRecord(parsed, normalized);
  } catch {
    return null;
  }
}

// Read + validate in one call, against the current subtotal (and optional link_id scope).
export async function readAndValidateCoupon(kv, brandCode, code, { subtotal = 0, now = Date.now(), linkId = '' } = {}) {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return { ok: false, discount: 0, coupon: null, error: 'invalid_coupon_code' };
  const record = await readCoupon(kv, brandCode, normalized);
  return validateCoupon(record, { subtotal, now, linkId });
}

// Best-effort usage counter (paid transition only). Never throws.
export async function incrementCouponUsage(kv, brandCode, code) {
  const normalized = normalizeCouponCode(code);
  if (!kv || !brandCode || !normalized) return { ok: false, error: 'invalid_coupon' };
  const key = couponKey(brandCode, normalized);
  try {
    const raw = await kv.get(key);
    if (!raw) return { ok: false, error: 'coupon_not_found' };
    const record = normalizeCouponRecord(typeof raw === 'string' ? JSON.parse(raw) : raw, normalized);
    if (!record) return { ok: false, error: 'coupon_not_found' };
    const updated = { ...record, used_count: record.used_count + 1, updated_at: new Date().toISOString() };
    await kv.put(key, JSON.stringify(updated));
    return { ok: true, code: normalized, used_count: updated.used_count };
  } catch {
    return { ok: false, error: 'coupon_write_failed' };
  }
}

export function publicCoupon(record) {
  if (!record) return null;
  return {
    code: record.code,
    type: record.type,
    value: record.value,
    min_total: record.min_total,
    max_discount: record.max_discount,
    ...(record.link_id ? { link_id: record.link_id } : {}),
  };
}
