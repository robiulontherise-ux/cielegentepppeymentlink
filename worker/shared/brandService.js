// Brand service state — 100% `BRAND_KV` + `ClientMfsObject` (never Neon).
//
// The brand's service expiry (`expires_at`), its ON/OFF status and the Pause/Unpause
// window all live in KV + the Durable Object:
//   * `brand:{brand_unique_code}`         -> the canonical brand record (KV)
//   * `brand:pause:{brand_unique_code}`   -> { payment_paused, paused_at, expiry_extension_ms }
//
// `applyExpiryExtension(expires_at, expiry_extension_ms)` gives the EFFECTIVE expiry, so
// an Unpause keeps the brand's remaining lifetime intact without a `brands` table write.
// Neon is only used for the first login/signup, brand creation and the Android
// `/api/app/*` rules — never for a runtime billing / expiry / pause check.

import { applyExpiryExtension, normalizeBrandPause } from './brandPause.js';

export const SERVICE_STATUS_BLOCKED = Object.freeze(['off', 'disabled', 'inactive', 'blocked', 'expired']);

function text(value, max = 40) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeServiceStatus(value, fallback = 'on') {
  const status = text(value, 24).toLowerCase();
  return status || fallback;
}

// `expires_at + expiry_extension_ms` (Asia/Dhaka pause window). An invalid / empty
// `expires_at` is returned unchanged so a brand with no expiry never becomes "expired".
export function effectiveExpiry(expiresAt, extensionMs) {
  return applyExpiryExtension(text(expiresAt, 40), extensionMs);
}

export function isExpired(expiresAt, now = Date.now()) {
  const parsed = Date.parse(String(expiresAt || ''));
  return Number.isFinite(parsed) ? parsed <= Number(now) : false;
}

// One public view for the dashboard / bootstrap. Never contains a secret.
export function brandServiceView({ brandId = '', brand = null, pause = null, now = Date.now() } = {}) {
  const record = brand && typeof brand === 'object' ? brand : {};
  const pauseState = normalizeBrandPause(pause, text(record.brand_unique_code, 64));
  const rawExpiry = text(record.website_service_expires_at || record.service_expires_at || record.expires_at, 40);
  const expiresAt = effectiveExpiry(rawExpiry, pauseState.expiry_extension_ms);
  const status = normalizeServiceStatus(record.service_status || record.status, 'on');
  const blocked = SERVICE_STATUS_BLOCKED.includes(status);
  return {
    brand_id: text(brandId, 80),
    brand_unique_code: text(record.brand_unique_code, 64),
    status,
    service_on: !blocked,
    expires_at: rawExpiry,
    expiry_extension_ms: pauseState.expiry_extension_ms,
    // expires_at + the pause window, computed from KV only.
    effective_expires_at: expiresAt,
    expired: isExpired(expiresAt, now),
    payment_paused: pauseState.payment_paused === true,
    paused_at: pauseState.paused_at,
  };
}

export default {
  SERVICE_STATUS_BLOCKED,
  normalizeServiceStatus,
  effectiveExpiry,
  isExpired,
  brandServiceView,
};
