// Shared Personal-MFS device contract (authworker <-> checkoutworker).
//
// authworker owns the browser/Android device API (`/api/app/devices`) and forwards the
// register / deactivate / status calls to `ClientMfsObject` through the CHECKOUT_WORKER
// service binding. The hop is HMAC-SHA256 signed with the shared `HMAC_SECRET` — the
// per-client `hmac_secret` never travels between the two Workers.
//
//   signature text: mfs-device|<ACTION>|<client_id>|<brand_id>|<device_id>|<ts>
//   action:         status | register | deactivate
//   header:         x-access-signature (hex) + x-access-ts (unix seconds, ±15 min)

export const MFS_DEVICE_MAX_PER_BRAND = 2;
export const MFS_DEVICE_SIGNATURE_TTL_SECONDS = 15 * 60;
export const MFS_DEVICE_ACTIONS = Object.freeze(['status', 'register', 'deactivate']);
export const MFS_DEVICE_DEFAULT_COUNTRY = 'Bangladesh';

const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const BRAND_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const COUNTRY_RE = /^[A-Za-z][A-Za-z .'-]{1,63}$/;

export function mfsDeviceSignatureText(action, clientId, brandId, deviceId, ts) {
  return `mfs-device|${String(action || '').toLowerCase()}|${String(clientId || '').trim()}|${String(brandId || '').trim()}|${String(deviceId || '').trim()}|${String(ts || '').trim()}`;
}

// "Walton Primo" -> "Walton-Primo": the Durable Object only accepts id-safe keys, and the
// dashboard / Android app use the same value as `device_name` in Neon.
export function normalizeDeviceId(value) {
  const raw = String(value ?? '').trim().replace(/\s+/g, '-').slice(0, 64);
  return DEVICE_ID_RE.test(raw) ? raw : '';
}

export function normalizeDeviceBrandId(value) {
  const raw = String(value ?? '').trim().slice(0, 128);
  return BRAND_ID_RE.test(raw) ? raw : '';
}

export function normalizeDeviceCountry(value) {
  const raw = String(value ?? '').trim().slice(0, 64);
  if (!raw) return MFS_DEVICE_DEFAULT_COUNTRY;
  return COUNTRY_RE.test(raw) ? raw : '';
}

export function normalizeMaxDevices(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : MFS_DEVICE_MAX_PER_BRAND;
}

export default {
  MFS_DEVICE_MAX_PER_BRAND,
  MFS_DEVICE_SIGNATURE_TTL_SECONDS,
  MFS_DEVICE_ACTIONS,
  MFS_DEVICE_DEFAULT_COUNTRY,
  mfsDeviceSignatureText,
  normalizeDeviceId,
  normalizeDeviceBrandId,
  normalizeDeviceCountry,
  normalizeMaxDevices,
};
