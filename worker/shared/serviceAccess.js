// Shared pure helper to enforce logical Global Service ON/OFF (`platform:pricing`)
// AND per-brand subscription `expires_at` state across checkout, courier, and notifications.
//
// Zero external dependencies (safe for worker unit tests with `node --test`).

export const LIFETIME_THRESHOLD_MS = 50 * 365 * 24 * 60 * 60 * 1000;
export const EXPIRING_SOON_DAYS = 7;
export const PRICING_KV_KEY = 'platform:pricing';

export function serviceStateKey(clientId) {
  return `client:${String(clientId || '').trim()}:services`;
}

// Pure expiry classifier shared by Billing, SuperAdmin, Courier, and Notifications.
// States: 'active' | 'expiring_soon' (<= 7d) | 'expired' | 'lifetime' | 'disabled'
export function classifyServiceExpiry(entry, { globalEnabled = true, now = Date.now() } = {}) {
  if (globalEnabled === false) {
    return {
      state: 'disabled',
      active: false,
      lifetime: false,
      days_left: 0,
      expires_at: '',
      warning: true,
      reason: 'service_disabled',
    };
  }
  if (!entry || typeof entry !== 'object') {
    return {
      state: 'expired',
      active: false,
      lifetime: false,
      days_left: 0,
      expires_at: '',
      warning: false,
      reason: 'subscription_inactive',
    };
  }
  const expiresAt = String(entry.expires_at || '').trim();
  const expiresMs = Date.parse(expiresAt);
  const isOn = String(entry.status || '').toLowerCase() === 'on';
  const isLifetimeFlag = entry.lifetime === true || String(entry.duration_type || '').toLowerCase() === 'lifetime';

  if (isOn && (isLifetimeFlag || (Number.isFinite(expiresMs) && expiresMs - now >= LIFETIME_THRESHOLD_MS))) {
    return {
      state: 'lifetime',
      active: true,
      lifetime: true,
      days_left: null,
      expires_at: expiresAt,
      warning: false,
      reason: 'lifetime_active',
    };
  }

  if (isOn && Number.isFinite(expiresMs) && expiresMs > now) {
    const daysLeft = Math.ceil((expiresMs - now) / (24 * 60 * 60 * 1000));
    const expiringSoon = daysLeft <= EXPIRING_SOON_DAYS;
    return {
      state: expiringSoon ? 'expiring_soon' : 'active',
      active: true,
      lifetime: false,
      days_left: daysLeft,
      expires_at: expiresAt,
      warning: expiringSoon,
      reason: expiringSoon ? 'expiring_soon' : 'active',
    };
  }

  return {
    state: 'expired',
    active: false,
    lifetime: false,
    days_left: 0,
    expires_at: expiresAt,
    warning: true,
    reason: 'subscription_expired',
  };
}

async function readJsonFromKv(kv, key) {
  if (!kv || typeof kv.get !== 'function' || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

// Reads global ON/OFF from `platform:pricing` in SOCIAL_AGENT_WEBSITE_SERVICE_KV.
// Defaults to `true` when the key or service entry is absent so existing deployments keep working.
export async function isServiceGloballyEnabled(env, serviceId) {
  const id = String(serviceId || '').trim().toLowerCase();
  if (!id) return true;
  const pricing = await readJsonFromKv(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, PRICING_KV_KEY);
  const list = Array.isArray(pricing?.services) ? pricing.services : [];
  const found = list.find((item) => String(item?.id || item?.service_id || '').trim().toLowerCase() === id);
  if (!found) return true;
  if (found.global_enabled === false) return false;
  return true;
}

// Checks both logical Global Service ON/OFF AND per-brand subscription state.
// If `enforceSubscription` is false (default true when clientId has a record or explicit),
// missing KV binding fails open only for unconfigured unit tests; explicit `global_enabled: false`
// or explicit expired/off `client:{id}:services` record ALWAYS blocks with the exact reason.
export async function checkServiceActive(env, { serviceId = '', clientId = '', requireRecord = false, now = Date.now() } = {}) {
  const id = String(serviceId || '').trim().toLowerCase();
  if (!id) return { ok: true, allowed: true, state: 'active', reason: 'no_service_id', http_status: 200 };

  const globalEnabled = await isServiceGloballyEnabled(env, id);
  if (!globalEnabled) {
    return {
      ok: false,
      allowed: false,
      state: 'disabled',
      reason: 'service_disabled',
      http_status: 403,
      days_left: 0,
      expires_at: '',
    };
  }

  const cid = String(clientId || '').trim();
  const brandKv = env?.BRAND_KV || null;
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
  if (!cid || (!brandKv && !serviceKv)) {
    if (requireRecord) {
      return { ok: false, allowed: false, state: 'expired', reason: 'subscription_expired', http_status: 402, days_left: 0, expires_at: '' };
    }
    return { ok: true, allowed: true, state: 'active', reason: 'no_subscription_store', http_status: 200 };
  }

  const key = serviceStateKey(cid);
  const [brandDoc, serviceDoc] = await Promise.all([
    readJsonFromKv(brandKv, key),
    serviceKv && serviceKv !== brandKv ? readJsonFromKv(serviceKv, key) : Promise.resolve(null),
  ]);
  const entry = brandDoc?.services?.[id] ?? serviceDoc?.services?.[id] ?? null;

  if (!entry) {
    if (requireRecord) {
      return { ok: false, allowed: false, state: 'expired', reason: 'subscription_expired', http_status: 402, days_left: 0, expires_at: '' };
    }
    return { ok: true, allowed: true, state: 'active', reason: 'untracked_legacy', http_status: 200 };
  }

  const classified = classifyServiceExpiry(entry, { globalEnabled: true, now });
  if (!classified.active) {
    return {
      ok: false,
      allowed: false,
      state: classified.state,
      reason: classified.reason,
      http_status: classified.state === 'disabled' ? 403 : 402,
      days_left: 0,
      expires_at: classified.expires_at,
    };
  }

  return {
    ok: true,
    allowed: true,
    state: classified.state,
    reason: classified.reason,
    http_status: 200,
    days_left: classified.days_left,
    expires_at: classified.expires_at,
    lifetime: classified.lifetime,
  };
}

export default {
  LIFETIME_THRESHOLD_MS,
  EXPIRING_SOON_DAYS,
  PRICING_KV_KEY,
  serviceStateKey,
  classifyServiceExpiry,
  isServiceGloballyEnabled,
  checkServiceActive,
};
