// Influencer coupon KV mirror + the global coupon-box ON/OFF switch.
//
// Neon (`public.influencer_coupons`) stays the source of truth for the admin, but the
// checkout hot path must never wait for a Neon round-trip. Every create / edit / quota
// change therefore writes a mirror record:
//
//   SOCIAL_AGENT_WEBSITE_SERVICE_KV
//     coupon:{CODE}                  -> one influencer coupon (mirror of Neon)
//     platform:billing-settings      -> { show_coupon_box: boolean }
//
// billingworker validates `coupon:{CODE}` with ONE KV read (< 5 ms) and only falls back
// to the HMAC-signed accessmaintainworker route when the mirror key is missing (a coupon
// created before this mirror existed). `used_count` is incremented in Neon AND in the
// mirror exactly once, on the paid transition (idempotent by invoice number).
//
// NOTE: brand (client-owned) coupons live in BRAND_KV under `coupon:{brand}:{CODE}`
// (see worker/shared/coupons.js). The two namespaces never collide.

export const BILLING_SETTINGS_KV_KEY = 'platform:billing-settings';
export const COUPON_MIRROR_PREFIX = 'coupon:';
export const INFLUENCER_COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
export const MAX_PERCENT_TOTAL = 100;

export function normalizeInfluencerCouponCode(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return INFLUENCER_COUPON_CODE_RE.test(code) ? code : '';
}

export function couponMirrorKey(code) {
  const normalized = normalizeInfluencerCouponCode(code);
  return normalized ? `${COUPON_MIRROR_PREFIX}${normalized}` : '';
}

export function roundMoney(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

export function clampPercent(value, fallback = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.round(numeric * 100) / 100, 100);
}

function normalizeStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  if (status === 'paused' || status === 'suspended') return 'paused';
  if (status === 'expired') return 'expired';
  return 'active';
}

function normalizeQuota(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Math.trunc(Number(value));
  return Number.isFinite(numeric) ? Math.max(numeric, 0) : null;
}

// ---------------------------------------------------------------------------
// platform:billing-settings — the global coupon box ON/OFF
// ---------------------------------------------------------------------------

export function normalizeBillingSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    // Default ON: an untouched platform keeps the coupon input exactly as before.
    show_coupon_box: source.show_coupon_box === false ? false : true,
    updated_at: typeof source.updated_at === 'string' ? source.updated_at.slice(0, 40) : '',
  };
}

export async function readBillingSettings(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const stored = await kv?.get(BILLING_SETTINGS_KV_KEY);
    if (stored) raw = JSON.parse(stored);
  } catch {
    raw = null;
  }
  return { settings: normalizeBillingSettings(raw), raw, source: raw ? 'kv' : 'fallback' };
}

export async function saveBillingSettings(env, patch, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.put !== 'function') return { ok: false, error: 'kv_not_configured', settings: null };
  const current = (await readBillingSettings(env)).settings;
  const input = patch && typeof patch === 'object' ? patch : {};
  const next = {
    ...current,
    ...(Object.prototype.hasOwnProperty.call(input, 'show_coupon_box')
      ? { show_coupon_box: input.show_coupon_box === true || input.show_coupon_box === 'true' }
      : {}),
    updated_at: new Date(now).toISOString(),
  };
  try {
    await kv.put(BILLING_SETTINGS_KV_KEY, JSON.stringify(next));
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160), settings: null };
  }
  return { ok: true, error: '', settings: next };
}

// ---------------------------------------------------------------------------
// coupon:{CODE} mirror
// ---------------------------------------------------------------------------

export function couponMirrorRecord(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return null;
  const code = normalizeInfluencerCouponCode(row.code || row.coupon_code || '');
  if (!code) return null;
  const maxUses = normalizeQuota(row.max_uses);
  return {
    code,
    influencer_email: typeof row.influencer_email === 'string' ? row.influencer_email.trim().toLowerCase() : '',
    discount_pct: clampPercent(row.discount_pct, 10),
    commission_pct: clampPercent(row.commission_pct, 40),
    max_uses: maxUses,
    used_count: Math.max(Math.trunc(Number(row.used_count)) || 0, 0),
    status: normalizeStatus(row.status),
    valid_from: typeof row.valid_from === 'string' ? row.valid_from.slice(0, 40) : '',
    // `expires_at` (Admin Panel wording) is accepted as an alias of Neon's `valid_until`.
    valid_until: typeof (row.valid_until || row.expires_at) === 'string'
      ? String(row.valid_until || row.expires_at).slice(0, 40)
      : '',
    conversions: Math.max(Math.trunc(Number(row.conversions)) || 0, 0),
    source: 'neon',
    updated_at: new Date(now).toISOString(),
  };
}

export async function readCouponMirror(env, code) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const key = couponMirrorKey(code);
  if (!kv || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return couponMirrorRecord(parsed);
  } catch {
    return null;
  }
}

export async function writeCouponMirror(env, row, now = Date.now()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const record = couponMirrorRecord(row, now);
  if (!kv || !record) return { ok: false, error: 'invalid_coupon', coupon: null };
  try {
    await kv.put(couponMirrorKey(record.code), JSON.stringify(record));
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160), coupon: null };
  }
  return { ok: true, error: '', coupon: record };
}

// Paid transition only. `extra` lets the caller bump the conversion counter.
export async function incrementCouponMirrorUsage(env, code, extra = {}, now = Date.now()) {
  const existing = await readCouponMirror(env, code);
  if (!existing) return { ok: false, error: 'coupon_not_found', coupon: null };
  const next = {
    ...existing,
    used_count: existing.used_count + 1,
    ...(extra && typeof extra === 'object' ? extra : {}),
    updated_at: new Date(now).toISOString(),
  };
  return writeCouponMirror(env, next, now);
}

// ---------------------------------------------------------------------------
// Validation (identical rules to accessmaintainworker/src/coupons.js)
// ---------------------------------------------------------------------------

// `discount_pct + commission_pct <= 100` is enforced for every Super Admin edit.
export function validateCouponTerms({ discount_pct: discountPct, commission_pct: commissionPct, max_uses: maxUses }) {
  const discount = clampPercent(discountPct, 10);
  const commission = clampPercent(commissionPct, 40);
  if (!Number.isFinite(Number(discountPct)) || Number(discountPct) < 0) {
    return { ok: false, error: 'invalid_discount_pct', discount_pct: discount, commission_pct: commission };
  }
  if (!Number.isFinite(Number(commissionPct)) || Number(commissionPct) < 0) {
    return { ok: false, error: 'invalid_commission_pct', discount_pct: discount, commission_pct: commission };
  }
  if (discount + commission > MAX_PERCENT_TOTAL) {
    return { ok: false, error: 'pct_total_exceeds_100', discount_pct: discount, commission_pct: commission };
  }
  let quota = null;
  if (maxUses !== undefined) {
    quota = normalizeQuota(maxUses);
    if (maxUses !== null && quota === null) {
      return { ok: false, error: 'invalid_max_uses', discount_pct: discount, commission_pct: commission };
    }
  }
  return { ok: true, error: '', discount_pct: discount, commission_pct: commission, max_uses: quota };
}

export function validateMirrorCoupon(record, { amount = 0, now = Date.now() } = {}) {
  const coupon = couponMirrorRecord(record, now);
  if (!coupon) return { ok: false, valid: false, error: 'coupon_not_found', coupon: null };
  if (coupon.status !== 'active') return { ok: false, valid: false, error: 'coupon_inactive', coupon };
  const validFrom = Date.parse(coupon.valid_from || '');
  if (Number.isFinite(validFrom) && validFrom > now) {
    return { ok: false, valid: false, error: 'coupon_not_started', coupon };
  }
  const validUntil = Date.parse(coupon.valid_until || '');
  if (Number.isFinite(validUntil) && validUntil <= now) {
    return { ok: false, valid: false, error: 'coupon_expired', coupon };
  }
  if (coupon.max_uses === null) return { ok: false, valid: false, error: 'quota_not_set', coupon };
  if (coupon.max_uses <= 0) return { ok: false, valid: false, error: 'coupon_blocked', coupon };
  if (coupon.used_count >= coupon.max_uses) return { ok: false, valid: false, error: 'coupon_exhausted', coupon };
  const gross = roundMoney(amount);
  if (!(gross > 0)) return { ok: false, valid: false, error: 'invalid_amount', coupon };
  const discount = roundMoney((gross * coupon.discount_pct) / 100);
  return {
    ok: true,
    valid: true,
    error: '',
    coupon,
    discount_amount: discount,
    payable_amount: roundMoney(Math.max(gross - discount, 0)),
    remaining_uses: Math.max(coupon.max_uses - coupon.used_count, 0),
  };
}

export default {
  BILLING_SETTINGS_KV_KEY,
  COUPON_MIRROR_PREFIX,
  normalizeInfluencerCouponCode,
  couponMirrorKey,
  normalizeBillingSettings,
  readBillingSettings,
  saveBillingSettings,
  couponMirrorRecord,
  readCouponMirror,
  writeCouponMirror,
  incrementCouponMirrorUsage,
  validateCouponTerms,
  validateMirrorCoupon,
};
