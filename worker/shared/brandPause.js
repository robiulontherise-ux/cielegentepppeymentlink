// Brand payment-pause state shared by support-report-worker (writer) and
// checkoutworker (reader).
//
// Storage: BRAND_KV `brand:pause:{brand_unique_code}` -> JSON
//   {
//     brand_unique_code, payment_paused, paused_at, unpaused_at,
//     distinct_reported_invoices, expiry_extension_ms, updated_at
//   }
//
// No Neon write is required: the paused window is preserved as
// `expiry_extension_ms`, and `applyExpiryExtension()` adds it to whatever
// `expires_at` the caller already has. That keeps the brand's remaining lifetime
// intact after an Unpause without touching the `brands` table.

export const BRAND_PAUSE_PREFIX = 'brand:pause:';

// Shown on the checkout page while a brand is paused after 3 valid reports.
export const PAYMENT_PAUSED_MESSAGE = 'এই ব্র্যান্ডের পেমেন্ট সাময়িকভাবে বন্ধ আছে (৩টি কাস্টমার রিপোর্ট পেয়ে অটো-পজ)। কিছুক্ষণ পর আবার চেষ্টা করুন।';

export function brandPauseKey(brandUniqueCode) {
  const code = typeof brandUniqueCode === 'string' ? brandUniqueCode.trim() : '';
  return code ? `${BRAND_PAUSE_PREFIX}${code}` : '';
}

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export function normalizeBrandPause(raw, brandUniqueCode = '') {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    brand_unique_code: String(source.brand_unique_code || brandUniqueCode || '').trim().slice(0, 64),
    payment_paused: source.payment_paused === true,
    paused_at: String(source.paused_at || '').slice(0, 40),
    unpaused_at: String(source.unpaused_at || '').slice(0, 40),
    distinct_reported_invoices: int(source.distinct_reported_invoices, 0),
    expiry_extension_ms: int(source.expiry_extension_ms, 0),
    updated_at: String(source.updated_at || '').slice(0, 40),
  };
}

export async function readBrandPause(env, brandUniqueCode) {
  const key = brandPauseKey(brandUniqueCode);
  const kv = env?.BRAND_KV;
  if (!key || !kv || typeof kv.get !== 'function') {
    return normalizeBrandPause(null, brandUniqueCode);
  }
  try {
    const raw = await kv.get(key);
    if (!raw) return normalizeBrandPause(null, brandUniqueCode);
    return normalizeBrandPause(JSON.parse(raw), brandUniqueCode);
  } catch {
    return normalizeBrandPause(null, brandUniqueCode);
  }
}

export async function writeBrandPause(env, brandUniqueCode, state) {
  const key = brandPauseKey(brandUniqueCode);
  const kv = env?.BRAND_KV;
  if (!key || !kv || typeof kv.put !== 'function') return { ok: false, error: 'brand_kv_not_configured' };
  const record = { ...normalizeBrandPause(state, brandUniqueCode), updated_at: new Date().toISOString() };
  try {
    await kv.put(key, JSON.stringify(record));
    return { ok: true, state: record };
  } catch {
    return { ok: false, error: 'brand_kv_write_failed' };
  }
}

// Unpause math: `expires_at += (now - paused_at)`.
export function pauseDurationMs({ pausedAt = '', now = Date.now() } = {}) {
  const started = Date.parse(String(pausedAt || ''));
  if (!Number.isFinite(started)) return 0;
  return Math.max(Math.trunc(now) - started, 0);
}

// Adds the stored pause window to any `expires_at` the caller already holds.
export function applyExpiryExtension(expiresAt, extensionMs) {
  const add = int(extensionMs, 0);
  if (!add) return expiresAt || '';
  const parsed = Date.parse(String(expiresAt || ''));
  if (!Number.isFinite(parsed)) return expiresAt || '';
  return new Date(parsed + add).toISOString();
}

export function pausedResponse(state) {
  return {
    ok: false,
    error: 'payment_paused',
    code: 'payment_paused',
    message: PAYMENT_PAUSED_MESSAGE,
    payment_paused: true,
    paused_at: state?.paused_at || '',
  };
}

export default {
  BRAND_PAUSE_PREFIX,
  PAYMENT_PAUSED_MESSAGE,
  brandPauseKey,
  normalizeBrandPause,
  readBrandPause,
  writeBrandPause,
  pauseDurationMs,
  applyExpiryExtension,
  pausedResponse,
};
