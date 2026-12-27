// Bangla QR (Personal / Business) rules — pure module, no Cloudflare import.
//
// Two separate QR types, each with its own `method_group`:
//   personal_bangla_qr : method_group 'personal'     — limit source Nagad / CellFin /
//                        Custom (Asia/Dhaka day+month) + counted in the brand's
//                        yearly ৳4,00,000 Personal MFS total.
//   business_bangla_qr : method_group 'business_qr'  — no personal daily/monthly limit
//                        (Unlimited) and NEVER counted in the yearly Personal MFS total.
//                        Needs NO Trade License: only a mandatory disclaimer checkbox.
//
// Both types share ONE Android SMS forwarder and the same BEFORE-SCAN 10-minute
// sender-number lock: the customer submits their own sender number before scanning /
// downloading, the `(brand_id, qr_type, sender_number)` triple is locked for 10 minutes
// and a second request for the same number is rejected until the lock expires or is
// cancelled. The SAME sender number can never sit in `personal` and `business_qr` at the
// same time (`number_in_other_group`), so two live QR payments can never race.
//
// Backup verification: when the customer paid without a lock (or the 10 minutes expired,
// or they paid from another number) the invoice's TrxID mode (`trx_id + amount`) still
// marks it paid — see `verify_trx_id` in client-mfs-core.js.

export const BANGLA_QR_TYPES = Object.freeze(['personal_bangla_qr', 'business_bangla_qr']);
export const BANGLA_QR_LOCK_MS = 10 * 60 * 1000;

// Which yearly/limit bucket each QR type belongs to. `business_qr` is Unlimited and is
// never added to `yearly_personal_mfs_total`.
export const BANGLA_QR_METHOD_GROUP = Object.freeze({
  personal_bangla_qr: 'personal',
  business_bangla_qr: 'business_qr',
});

export const BANGLA_QR_LIMIT_PRESETS = Object.freeze({
  nagad: Object.freeze({
    daily_amount_limit: 50000,
    daily_count_limit: 50,
    monthly_amount_limit: 300000,
    monthly_count_limit: 250,
  }),
  cellfin: Object.freeze({
    daily_amount_limit: 30000,
    daily_count_limit: 20,
    monthly_amount_limit: 100000,
    monthly_count_limit: 50,
  }),
  custom: Object.freeze({
    daily_amount_limit: 0,
    daily_count_limit: 0,
    monthly_amount_limit: 0,
    monthly_count_limit: 0,
  }),
});

export const BANGLA_QR_LIMIT_SOURCES = Object.freeze(['nagad', 'cellfin', 'custom']);
export const BANGLA_QR_LIMIT_FIELDS = Object.freeze([
  'daily_amount_limit',
  'daily_count_limit',
  'monthly_amount_limit',
  'monthly_count_limit',
]);

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function limitValue(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

export function normalizeQrType(value) {
  const key = text(value, 40).toLowerCase();
  return BANGLA_QR_TYPES.includes(key) ? key : '';
}

// `personal` | `business_qr` | '' — the yearly-total bucket of a QR type.
export function methodGroupForQrType(value) {
  const type = normalizeQrType(value);
  return type ? BANGLA_QR_METHOD_GROUP[type] : '';
}

export function normalizeLimitSource(value) {
  const key = text(value, 20).toLowerCase();
  return BANGLA_QR_LIMIT_SOURCES.includes(key) ? key : 'nagad';
}

// Business QR is always Unlimited. Personal QR uses the preset of its limit source,
// or the four custom numbers when `custom` is selected.
export function resolveQrLimits({ qrType = 'personal_bangla_qr', limitSource = 'nagad', custom = {} } = {}) {
  if (normalizeQrType(qrType) === 'business_bangla_qr') {
    return {
      unlimited: true,
      limit_source: 'business',
      daily_amount_limit: 0,
      daily_count_limit: 0,
      monthly_amount_limit: 0,
      monthly_count_limit: 0,
    };
  }
  const source = normalizeLimitSource(limitSource);
  const preset = source === 'custom' ? custom : BANGLA_QR_LIMIT_PRESETS[source];
  return {
    unlimited: false,
    limit_source: source,
    daily_amount_limit: limitValue(preset?.daily_amount_limit),
    daily_count_limit: limitValue(preset?.daily_count_limit),
    monthly_amount_limit: limitValue(preset?.monthly_amount_limit),
    monthly_count_limit: limitValue(preset?.monthly_count_limit),
  };
}

export function normalizeSenderNumber(value) {
  const digits = String(value === null || value === undefined ? '' : value).replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 13 && digits.startsWith('880')) return `0${digits.slice(3)}`;
  if (digits.length === 11 && digits.startsWith('01')) return digits;
  if (digits.length === 10 && digits.startsWith('1')) return `0${digits}`;
  return digits.length >= 10 && digits.length <= 13 ? digits : '';
}

export function normalizeAmount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 100) / 100 : 0;
}

// Public view: never a secret, only the uploaded QR URL + the resolved limits.
export function normalizeBanglaQrConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const personal = source.personal_bangla_qr && typeof source.personal_bangla_qr === 'object'
    ? source.personal_bangla_qr : {};
  const business = source.business_bangla_qr && typeof source.business_bangla_qr === 'object'
    ? source.business_bangla_qr : {};
  const personalSource = normalizeLimitSource(personal.limit_source);
  return {
    personal_bangla_qr: {
      enabled: personal.enabled === true,
      method_group: BANGLA_QR_METHOD_GROUP.personal_bangla_qr,
      qr_image_url: text(personal.qr_image_url, 500),
      // The merchant's own receiving number for this group. The SAME number may never sit
      // in `personal` and `business_qr` at once (see receivingNumberGroupConflict).
      receiving_number: normalizeSenderNumber(personal.receiving_number),
      limit_source: personalSource,
      limits: resolveQrLimits({
        qrType: 'personal_bangla_qr',
        limitSource: personalSource,
        custom: personal.custom_limits || personal.limits || {},
      }),
      updated_at: text(personal.updated_at, 40),
    },
    business_bangla_qr: {
      enabled: business.enabled === true,
      method_group: BANGLA_QR_METHOD_GROUP.business_bangla_qr,
      qr_image_url: text(business.qr_image_url, 500),
      receiving_number: normalizeSenderNumber(business.receiving_number),
      // Business Bangla QR needs NO Trade License — only this mandatory disclaimer.
      // Stored as `true` once the merchant accepted it (checked server-side on enable).
      disclaimer_accepted: business.disclaimer_accepted === true,
      disclaimer_accepted_at: text(business.disclaimer_accepted_at, 40),
      limits: resolveQrLimits({ qrType: 'business_bangla_qr' }),
      updated_at: text(business.updated_at, 40),
    },
    updated_at: text(source.updated_at, 40),
  };
}

// The customer-facing payload: only enabled types with a real QR image.
export function publicBanglaQrConfig(raw, { mfsProviders = null } = {}) {
  const config = normalizeBanglaQrConfig(raw);
  const providers = mfsProviders && typeof mfsProviders === 'object'
    ? (Array.isArray(mfsProviders.providers) ? mfsProviders.providers : [])
    : [];
  const enabledProviders = providers
    .filter((entry) => entry && entry.enabled === true && entry.provider)
    .map((entry) => ({ provider: String(entry.provider), label: String(entry.label || entry.provider) }));
  const types = BANGLA_QR_TYPES.map((type) => {
    const entry = config[type];
    return {
      type,
      method_group: entry.method_group,
      enabled: entry.enabled === true && Boolean(entry.qr_image_url),
      qr_image_url: entry.qr_image_url,
      limits: entry.limits,
      // Business Bangla QR: no Trade License, only the mandatory disclaimer checkbox.
      disclaimer_required: type === 'business_bangla_qr',
      disclaimer_accepted: entry.disclaimer_accepted === true,
      download_qr: true,
      copy_address: false,
      lock_minutes: BANGLA_QR_LOCK_MS / 60000,
    };
  });
  return {
    types,
    mfs_providers: enabledProviders,
    lock_minutes: BANGLA_QR_LOCK_MS / 60000,
  };
}

// ---------- 10-minute number lock (pure state helpers) ----------

export function qrLockKey(brandId, qrType, senderNumber) {
  const brand = text(brandId, 80);
  const type = normalizeQrType(qrType);
  const number = normalizeSenderNumber(senderNumber);
  if (!brand || !type || !number) return '';
  return `${brand}|${type}|${number}`;
}

export function isLockActive(lock, now = Date.now()) {
  const until = Number(lock?.locked_until);
  return Number.isFinite(until) && until > now;
}

// state.qr_locks: { "<brand>|<type>|<sender>": { sender_number, amount, qr_type,
//   brand_id, locked_until, created_at } }
export function readQrLock(state, { brandId = '', qrType = '', senderNumber = '' } = {}, now = Date.now()) {
  const locks = state?.qr_locks && typeof state.qr_locks === 'object' ? state.qr_locks : {};
  const key = qrLockKey(brandId, qrType, senderNumber);
  if (!key) return null;
  const lock = locks[key];
  return isLockActive(lock, now) ? { ...lock, key } : null;
}

export function acquireQrLock(state, {
  brandId = '',
  qrType = '',
  senderNumber = '',
  amount = 0,
  now = Date.now(),
} = {}) {
  const type = normalizeQrType(qrType);
  const number = normalizeSenderNumber(senderNumber);
  const value = normalizeAmount(amount);
  const brand = text(brandId, 80);
  if (!brand || !type || !number || !value) {
    return { ok: false, error: 'invalid_lock_fields', state };
  }
  const locks = { ...(state?.qr_locks && typeof state.qr_locks === 'object' ? state.qr_locks : {}) };
  // Drop expired locks so the map never grows.
  for (const [key, lock] of Object.entries(locks)) {
    if (!isLockActive(lock, now)) delete locks[key];
  }
  const key = qrLockKey(brand, type, number);
  const existing = locks[key];
  if (isLockActive(existing, now)) {
    return {
      ok: false,
      error: 'number_locked',
      duplicate: true,
      lock: { ...existing, key },
      state,
    };
  }
  // The same sender number can never be live in `personal` and `business_qr` at once:
  // a lock of the OTHER QR type for the same brand + number blocks this one.
  for (const [otherKey, lock] of Object.entries(locks)) {
    if (!isLockActive(lock, now)) continue;
    if (String(lock.brand_id || '') !== brand) continue;
    if (normalizeSenderNumber(lock.sender_number) !== number) continue;
    if (normalizeQrType(lock.qr_type) === type) continue;
    return {
      ok: false,
      error: 'number_in_other_group',
      duplicate: true,
      lock: { ...lock, key: otherKey },
      state,
    };
  }
  const lock = {
    brand_id: brand,
    qr_type: type,
    sender_number: number,
    amount: value,
    created_at: now,
    locked_until: now + BANGLA_QR_LOCK_MS,
  };
  locks[key] = lock;
  return { ok: true, lock: { ...lock, key }, state: { ...state, qr_locks: locks } };
}

export function releaseQrLock(state, { brandId = '', qrType = '', senderNumber = '' } = {}) {
  const key = qrLockKey(brandId, qrType, senderNumber);
  const locks = { ...(state?.qr_locks && typeof state.qr_locks === 'object' ? state.qr_locks : {}) };
  if (!key || !locks[key]) return { ok: false, error: 'lock_not_found', state };
  delete locks[key];
  return { ok: true, state: { ...state, qr_locks: locks } };
}

// Save-time guard: the merchant's own receiving number can never be stored in BOTH the
// `personal` and `business_qr` groups. `qrType` is the group being saved; the other
// group's saved number is compared. Returns `{ conflict, error, other_type }`.
export function receivingNumberGroupConflict(config, { qrType = '', receivingNumber = '' } = {}) {
  const type = normalizeQrType(qrType);
  const number = normalizeSenderNumber(receivingNumber);
  if (!type || !number) return { conflict: false, error: '', other_type: '' };
  const normalized = normalizeBanglaQrConfig(config);
  const other = type === 'personal_bangla_qr' ? 'business_bangla_qr' : 'personal_bangla_qr';
  const otherNumber = normalized[other]?.receiving_number || '';
  if (otherNumber && otherNumber === number) {
    return {
      conflict: true,
      error: 'number_in_other_group',
      other_type: other,
      method_group: BANGLA_QR_METHOD_GROUP[other],
    };
  }
  return { conflict: false, error: '', other_type: other };
}

export default {
  BANGLA_QR_TYPES,
  BANGLA_QR_LOCK_MS,
  BANGLA_QR_METHOD_GROUP,
  BANGLA_QR_LIMIT_PRESETS,
  BANGLA_QR_LIMIT_SOURCES,
  BANGLA_QR_LIMIT_FIELDS,
  normalizeQrType,
  methodGroupForQrType,
  normalizeLimitSource,
  resolveQrLimits,
  normalizeSenderNumber,
  normalizeAmount,
  normalizeBanglaQrConfig,
  publicBanglaQrConfig,
  receivingNumberGroupConflict,
  qrLockKey,
  isLockActive,
  readQrLock,
  acquireQrLock,
  releaseQrLock,
};
