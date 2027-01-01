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
export const ADMIN_COUPON_PREFIX = 'admin_coupon:';
export const ADMIN_COUPONS_INDEX_KEY = 'admin_coupons:index';
export const ADMIN_COUPON_REDEEM_PREFIX = 'admin_coupon_redeem:';
export const ADMIN_COUPON_DURATIONS = Object.freeze(['1_month', 'n_months', 'lifetime']);
export const FREE_GRANT_BRAND_PREFIX = 'free_grant:brand:';
export const FREE_GRANT_ACCOUNT_PREFIX = 'free_grant:account:';
export const FREE_GRANTS_INDEX_KEY = 'free_grants:index';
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
  // Default ON: an untouched platform keeps coupon inputs enabled.
  const legacyBox = source.show_coupon_box === false ? false : true;
  const showInfluencer = Object.prototype.hasOwnProperty.call(source, 'show_influencer_coupons')
    ? source.show_influencer_coupons !== false
    : legacyBox;
  const showAdmin = Object.prototype.hasOwnProperty.call(source, 'show_admin_coupons')
    ? source.show_admin_coupons !== false
    : legacyBox;
  return {
    show_coupon_box: legacyBox,
    show_influencer_coupons: showInfluencer,
    show_admin_coupons: showAdmin,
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

function toStrictBool(value) {
  return value === true || value === 'true';
}

export async function saveBillingSettings(env, patch, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.put !== 'function') return { ok: false, error: 'kv_not_configured', settings: null };
  const current = (await readBillingSettings(env)).settings;
  const input = patch && typeof patch === 'object' ? patch : {};
  const hasBox = Object.prototype.hasOwnProperty.call(input, 'show_coupon_box');
  const hasInfluencer = Object.prototype.hasOwnProperty.call(input, 'show_influencer_coupons');
  const hasAdmin = Object.prototype.hasOwnProperty.call(input, 'show_admin_coupons');

  let showInfluencer = hasInfluencer ? toStrictBool(input.show_influencer_coupons) : current.show_influencer_coupons;
  let showAdmin = hasAdmin ? toStrictBool(input.show_admin_coupons) : current.show_admin_coupons;
  let showBox = hasBox ? toStrictBool(input.show_coupon_box) : current.show_coupon_box;

  if (hasBox && !hasInfluencer && !hasAdmin) {
    showInfluencer = showBox;
    showAdmin = showBox;
  } else if ((hasInfluencer || hasAdmin) && !hasBox) {
    showBox = Boolean(showInfluencer || showAdmin);
  }

  const next = {
    ...current,
    show_coupon_box: showBox,
    show_influencer_coupons: showInfluencer,
    show_admin_coupons: showAdmin,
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

// ---------------------------------------------------------------------------
// Standalone Admin Custom Text Coupons (NO QR codes, up to 100% off, KV store)
// ---------------------------------------------------------------------------

export function adminCouponKey(code) {
  const normalized = normalizeInfluencerCouponCode(code);
  return normalized ? `${ADMIN_COUPON_PREFIX}${normalized}` : '';
}

export function normalizeDurationType(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'lifetime' || raw === 'forever') return 'lifetime';
  if (raw === 'n_months' || raw === 'months' || raw === 'custom_months') return 'n_months';
  return '1_month';
}

export function adminCouponRecord(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return null;
  const code = normalizeInfluencerCouponCode(row.code || row.coupon_code || '');
  if (!code) return null;
  const rawDiscount = Number(row.discount_pct);
  if (!Number.isFinite(rawDiscount) || rawDiscount < 1 || rawDiscount > 100) return null;
  const discountPct = Math.round(rawDiscount * 100) / 100;
  const durationType = normalizeDurationType(row.duration_type);
  const rawMonths = Math.trunc(Number(row.duration_months));
  const durationMonths = durationType === 'n_months'
    ? (Number.isFinite(rawMonths) && rawMonths >= 1 ? Math.min(rawMonths, 120) : 1)
    : (durationType === '1_month' ? 1 : null);
  const expiresAt = typeof (row.expires_at || row.valid_until) === 'string'
    ? String(row.expires_at || row.valid_until).trim().slice(0, 40)
    : '';
  return {
    code,
    kind: 'admin',
    discount_pct: discountPct,
    duration_type: durationType,
    duration_months: durationMonths,
    max_uses: normalizeQuota(row.max_uses),
    used_count: Math.max(Math.trunc(Number(row.used_count)) || 0, 0),
    status: normalizeStatus(row.status),
    expires_at: expiresAt,
    valid_until: expiresAt,
    note: typeof row.note === 'string' ? row.note.trim().slice(0, 160) : '',
    created_by: typeof row.created_by === 'string' ? row.created_by.trim().toLowerCase().slice(0, 160) : '',
    updated_at: typeof row.updated_at === 'string' && row.updated_at ? row.updated_at.slice(0, 40) : new Date(now).toISOString(),
  };
}

export function validateAdminCoupon(record, { amount = 0, now = Date.now() } = {}) {
  const coupon = adminCouponRecord(record, now);
  if (!coupon) return { ok: false, valid: false, error: 'coupon_not_found', coupon: null };
  if (coupon.status !== 'active') return { ok: false, valid: false, error: 'coupon_inactive', coupon };
  const expires = Date.parse(coupon.expires_at || coupon.valid_until || '');
  if (Number.isFinite(expires) && expires <= now) {
    return { ok: false, valid: false, error: 'coupon_expired', coupon };
  }
  if (coupon.max_uses !== null && coupon.max_uses <= 0) {
    return { ok: false, valid: false, error: 'coupon_blocked', coupon };
  }
  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
    return { ok: false, valid: false, error: 'coupon_exhausted', coupon };
  }
  const gross = roundMoney(amount);
  if (!(gross > 0)) return { ok: false, valid: false, error: 'invalid_amount', coupon };
  const discount = roundMoney((gross * coupon.discount_pct) / 100);
  const payable = roundMoney(Math.max(gross - discount, 0));
  return {
    ok: true,
    valid: true,
    error: '',
    coupon,
    discount_amount: discount,
    payable_amount: payable,
    remaining_uses: coupon.max_uses === null ? null : Math.max(coupon.max_uses - coupon.used_count, 0),
  };
}

async function readJsonArray(kv, key) {
  if (!kv) return [];
  try {
    const raw = await kv.get(key);
    if (!raw) return [];
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function readAdminCoupon(env, code) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const key = adminCouponKey(code);
  if (!kv || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return adminCouponRecord(parsed);
  } catch {
    return null;
  }
}

export async function writeAdminCoupon(env, row, now = Date.now()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.put !== 'function') return { ok: false, error: 'kv_not_configured', coupon: null };
  const existing = await readAdminCoupon(env, row?.code || row?.coupon_code || '');
  const record = adminCouponRecord({
    ...(existing || {}),
    ...row,
    used_count: Object.prototype.hasOwnProperty.call(row || {}, 'used_count')
      ? row.used_count
      : (existing?.used_count || 0),
    updated_at: new Date(now).toISOString(),
  }, now);
  if (!record) return { ok: false, error: 'invalid_admin_coupon', coupon: null };
  try {
    await kv.put(adminCouponKey(record.code), JSON.stringify(record));
    const index = await readJsonArray(kv, ADMIN_COUPONS_INDEX_KEY);
    if (!index.includes(record.code)) {
      await kv.put(ADMIN_COUPONS_INDEX_KEY, JSON.stringify([...index, record.code].sort()));
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160), coupon: null };
  }
  return { ok: true, error: '', coupon: record };
}

export async function deleteAdminCoupon(env, code) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const normalized = normalizeInfluencerCouponCode(code);
  if (!kv || !normalized) return { ok: false, error: 'invalid_code' };
  try {
    if (typeof kv.delete === 'function') await kv.delete(adminCouponKey(normalized));
    const index = await readJsonArray(kv, ADMIN_COUPONS_INDEX_KEY);
    const next = index.filter((item) => item !== normalized);
    await kv.put(ADMIN_COUPONS_INDEX_KEY, JSON.stringify(next));
    return { ok: true, code: normalized };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

export async function listAdminCoupons(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return [];
  const index = await readJsonArray(kv, ADMIN_COUPONS_INDEX_KEY);
  const items = [];
  for (const code of index) {
    const coupon = await readAdminCoupon(env, code);
    if (coupon) items.push(coupon);
  }
  return items;
}

export async function incrementAdminCouponUsage(env, code, invoiceNo = '', now = Date.now()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const normalized = normalizeInfluencerCouponCode(code);
  if (!kv || !normalized) return { ok: false, error: 'invalid_code', coupon: null };
  const safeInv = String(invoiceNo || '').trim().slice(0, 128);
  if (safeInv) {
    const markerKey = `${ADMIN_COUPON_REDEEM_PREFIX}${safeInv}`;
    try {
      const seen = await kv.get(markerKey);
      if (seen) {
        const existing = await readAdminCoupon(env, normalized);
        return { ok: true, already: true, coupon: existing };
      }
      await kv.put(markerKey, normalized, { expirationTtl: 90 * 24 * 60 * 60 });
    } catch {
      // Proceed cautiously if marker check fails
    }
  }
  const existing = await readAdminCoupon(env, normalized);
  if (!existing) return { ok: false, error: 'coupon_not_found', coupon: null };
  return writeAdminCoupon(env, { ...existing, used_count: existing.used_count + 1 }, now);
}

// ---------------------------------------------------------------------------
// Free Grant (৳0 / lifetime) by brand or account (KV store)
// ---------------------------------------------------------------------------

export function normalizeGrantTargetType(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'brand') return 'brand';
  if (raw === 'account' || raw === 'client' || raw === 'email') return 'account';
  return '';
}

export function normalizeGrantTargetId(value) {
  return String(value || '').trim().toLowerCase().slice(0, 160);
}

export function freeGrantKey(targetType, targetId) {
  const type = normalizeGrantTargetType(targetType);
  const id = normalizeGrantTargetId(targetId);
  if (!type || !id) return '';
  return type === 'brand' ? `${FREE_GRANT_BRAND_PREFIX}${id}` : `${FREE_GRANT_ACCOUNT_PREFIX}${id}`;
}

export function applyBrandGrantDiscount(grant, rawAmount) {
  const gross = roundMoney(rawAmount);
  if (!grant || grant.active !== true) {
    return { applied: false, is_free: false, discount_pct: 0, discount_amount: 0, payable_amount: gross };
  }
  const parsedPct = Number(grant.discount_pct);
  const discountPct = Number.isFinite(parsedPct) && parsedPct >= 1 && parsedPct <= 100
    ? Math.round(parsedPct * 100) / 100
    : 100;
  const discountAmount = roundMoney((gross * discountPct) / 100);
  const payableAmount = roundMoney(Math.max(gross - discountAmount, 0));
  return {
    applied: true,
    is_free: discountPct >= 100 || payableAmount === 0,
    discount_pct: discountPct,
    discount_amount: discountAmount,
    payable_amount: payableAmount,
  };
}

export async function saveFreeGrant(
  env,
  {
    target_type: targetType,
    target_id: targetId,
    discount_pct: rawDiscountPct = 100,
    duration_type: rawDurationType = 'lifetime',
    duration_months: rawDurationMonths = null,
    note = '',
    granted_by: grantedBy = '',
  } = {},
  now = Date.now(),
) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.put !== 'function') return { ok: false, error: 'kv_not_configured', grant: null };
  const type = normalizeGrantTargetType(targetType);
  const id = normalizeGrantTargetId(targetId);
  const key = freeGrantKey(type, id);
  if (!key) return { ok: false, error: 'invalid_grant_target', grant: null };

  const parsedPct = rawDiscountPct === '' || rawDiscountPct === null || rawDiscountPct === undefined
    ? 100
    : Number(rawDiscountPct);
  if (!Number.isFinite(parsedPct) || parsedPct < 1 || parsedPct > 100) {
    return { ok: false, error: 'invalid_discount_pct', grant: null };
  }
  const discountPct = Math.round(parsedPct * 100) / 100;
  const normDuration = ADMIN_COUPON_DURATIONS.includes(String(rawDurationType || '').trim().toLowerCase())
    ? String(rawDurationType).trim().toLowerCase()
    : 'lifetime';
  const durationMonths = normDuration === 'n_months'
    ? Math.min(Math.max(Math.trunc(Number(rawDurationMonths) || 1), 1), 120)
    : (normDuration === '1_month' ? 1 : null);

  const grant = {
    active: true,
    target_type: type,
    target_id: id,
    discount_pct: discountPct,
    is_free: discountPct >= 100,
    amount: discountPct >= 100 ? 0 : null,
    duration_type: normDuration,
    duration_months: durationMonths,
    note: String(note || '').trim().slice(0, 160),
    granted_by: String(grantedBy || '').trim().toLowerCase().slice(0, 160),
    granted_at: new Date(now).toISOString(),
  };
  try {
    await kv.put(key, JSON.stringify(grant));
    const index = await readJsonArray(kv, FREE_GRANTS_INDEX_KEY);
    const exists = index.some((entry) => entry && entry.target_type === type && entry.target_id === id);
    if (!exists) {
      await kv.put(FREE_GRANTS_INDEX_KEY, JSON.stringify([...index, { target_type: type, target_id: id }]));
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160), grant: null };
  }
  return { ok: true, error: '', grant };
}

export async function revokeFreeGrant(env, { target_type: targetType, target_id: targetId } = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const type = normalizeGrantTargetType(targetType);
  const id = normalizeGrantTargetId(targetId);
  const key = freeGrantKey(type, id);
  if (!kv || !key) return { ok: false, error: 'invalid_grant_target' };
  try {
    if (typeof kv.delete === 'function') await kv.delete(key);
    const index = await readJsonArray(kv, FREE_GRANTS_INDEX_KEY);
    const next = index.filter((entry) => !(entry && entry.target_type === type && entry.target_id === id));
    await kv.put(FREE_GRANTS_INDEX_KEY, JSON.stringify(next));
    return { ok: true, target_type: type, target_id: id };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

export async function readFreeGrantFor(env, { clientId = '', brandCode = '', email = '' } = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return null;
  const candidates = [];
  if (brandCode) candidates.push(freeGrantKey('brand', brandCode));
  if (clientId) candidates.push(freeGrantKey('account', clientId));
  if (email) candidates.push(freeGrantKey('account', email));
  if (clientId) candidates.push(freeGrantKey('brand', clientId));
  for (const key of candidates.filter(Boolean)) {
    try {
      const raw = await kv.get(key);
      if (!raw) continue;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && parsed.active === true) return parsed;
    } catch {
      // continue checking other keys
    }
  }
  return null;
}

export async function listFreeGrants(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return [];
  const index = await readJsonArray(kv, FREE_GRANTS_INDEX_KEY);
  const items = [];
  for (const entry of index) {
    const key = freeGrantKey(entry?.target_type, entry?.target_id);
    if (!key) continue;
    try {
      const raw = await kv.get(key);
      if (!raw) continue;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && parsed.active === true) items.push(parsed);
    } catch {
      // skip corrupt record
    }
  }
  return items;
}

export default {
  BILLING_SETTINGS_KV_KEY,
  COUPON_MIRROR_PREFIX,
  ADMIN_COUPON_PREFIX,
  ADMIN_COUPONS_INDEX_KEY,
  ADMIN_COUPON_DURATIONS,
  FREE_GRANT_BRAND_PREFIX,
  FREE_GRANT_ACCOUNT_PREFIX,
  FREE_GRANTS_INDEX_KEY,
  normalizeInfluencerCouponCode,
  couponMirrorKey,
  adminCouponKey,
  freeGrantKey,
  normalizeBillingSettings,
  readBillingSettings,
  saveBillingSettings,
  couponMirrorRecord,
  readCouponMirror,
  writeCouponMirror,
  incrementCouponMirrorUsage,
  validateCouponTerms,
  validateMirrorCoupon,
  adminCouponRecord,
  validateAdminCoupon,
  readAdminCoupon,
  writeAdminCoupon,
  deleteAdminCoupon,
  listAdminCoupons,
  incrementAdminCouponUsage,
  saveFreeGrant,
  revokeFreeGrant,
  readFreeGrantFor,
  listFreeGrants,
};
