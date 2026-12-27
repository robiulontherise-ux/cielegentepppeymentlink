// `GET /api/app/bootstrap` payload builder (pure, unit-testable).
//
// One call gives the dashboard / Android app everything it needs after login:
//   brands      [{ id, name, brand_unique_code }]
//   devices     [{ brand_id, device_id, country, online, last_heartbeat_at, numbers }]
//   sms_rules   the country-wise rule document (`platform:sms-rules`)
//   message_code + message  what the UI must tell the client next
//
// Message codes:
//   no_brand  -> the client has not created a Brand yet
//   no_device -> a Brand exists but no Android device is registered yet
//   ok        -> nothing to do

export const NO_BRAND_MESSAGE = 'আপনি এখনো কোনো ব্র্যান্ড তৈরি করেননি। আগে Brand তৈরি করে আসুন।';
export const NO_DEVICE_MESSAGE = 'আপনি এখনো কোনো ডিভাইস অ্যাড করেননি। My Section → Apps এর নিচে গিয়ে ডিভাইস অ্যাড করুন।';
export const DEFAULT_DEVICE_COUNTRY = 'Bangladesh';

export function brandView(brand) {
  if (!brand || typeof brand !== 'object') return null;
  const id = String(brand.id || brand.brand_unique_code || '').trim();
  const name = String(brand.name || '').trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    brand_unique_code: String(brand.brand_unique_code || '').trim(),
  };
}

export function buildBootstrapMessage({ brandCount = 0, deviceCount = 0 } = {}) {
  if (!brandCount) return { message_code: 'no_brand', message: NO_BRAND_MESSAGE };
  if (!deviceCount) return { message_code: 'no_device', message: NO_DEVICE_MESSAGE };
  return { message_code: 'ok', message: '' };
}

export function normalizeDeviceNumbers(numbers) {
  const out = [];
  for (const entry of Array.isArray(numbers) ? numbers : []) {
    if (!entry || typeof entry !== 'object') continue;
    const number = String(entry.number || '').replace(/\D/g, '');
    if (!number) continue;
    out.push({
      number,
      provider: String(entry.provider || '').trim().toLowerCase(),
      slot: Number(entry.slot) || 1,
      active: entry.active === true,
      limit_reached: entry.limit_reached === true,
      limit_reason: String(entry.limit_reason || '').slice(0, 60),
      provider_enabled: entry.provider_enabled !== false,
      // Count limits/counters (legacy names kept for the Android app)
      daily_limit: Number(entry.daily_count_limit ?? entry.daily_limit) || 0,
      monthly_limit: Number(entry.monthly_count_limit ?? entry.monthly_limit) || 0,
      daily_used: Number(entry.daily_count_used ?? entry.daily_used) || 0,
      monthly_used: Number(entry.monthly_count_used ?? entry.monthly_used) || 0,
      // Amount + count, limit + used (live from ClientMfsObject)
      daily_count_limit: Number(entry.daily_count_limit) || 0,
      monthly_count_limit: Number(entry.monthly_count_limit) || 0,
      daily_amount_limit: Number(entry.daily_amount_limit) || 0,
      monthly_amount_limit: Number(entry.monthly_amount_limit) || 0,
      daily_count_used: Number(entry.daily_count_used) || 0,
      monthly_count_used: Number(entry.monthly_count_used) || 0,
      daily_amount_used: Number(entry.daily_amount_used) || 0,
      monthly_amount_used: Number(entry.monthly_amount_used) || 0,
    });
  }
  return out;
}

export function deviceView({ brandId, deviceId, country, online = false, lastHeartbeatAt = 0, numbers = [] }) {
  return {
    brand_id: String(brandId || '').trim(),
    device_id: String(deviceId || '').trim(),
    country: String(country || '').trim() || DEFAULT_DEVICE_COUNTRY,
    online: online === true,
    last_heartbeat_at: Number(lastHeartbeatAt) || 0,
    numbers: normalizeDeviceNumbers(numbers),
  };
}

// Merges the Neon rule rows with the live ClientMfsObject heartbeat state.
// `ruleRows`  [{ brand_id, device_id, country }]
// `statusByBrand` { [brand_id]: { devices: [{ device_id, online, last_heartbeat_at, numbers }] } }
export function mergeDevices(ruleRows = [], statusByBrand = {}) {
  const devices = new Map();
  const key = (brandId, deviceId) => `${String(brandId || '').trim()}|${String(deviceId || '').trim()}`;

  for (const row of Array.isArray(ruleRows) ? ruleRows : []) {
    const brandId = String(row?.brand_id || '').trim();
    const deviceId = String(row?.device_id || row?.device_name || '').trim();
    if (!deviceId) continue;
    const status = statusByBrand?.[brandId];
    const live = (Array.isArray(status?.devices) ? status.devices : [])
      .find((entry) => String(entry?.device_id || '') === deviceId) || null;
    devices.set(key(brandId, deviceId), deviceView({
      brandId,
      deviceId,
      country: row?.country,
      online: live?.online === true,
      lastHeartbeatAt: live?.last_heartbeat_at,
      numbers: live?.numbers,
    }));
  }

  // A device that already heartbeats but has no Neon rule row yet still has to show up.
  for (const [brandId, status] of Object.entries(statusByBrand || {})) {
    for (const live of Array.isArray(status?.devices) ? status.devices : []) {
      const deviceId = String(live?.device_id || '').trim();
      if (!deviceId) continue;
      const mapKey = key(brandId, deviceId);
      if (devices.has(mapKey)) continue;
      devices.set(mapKey, deviceView({
        brandId,
        deviceId,
        online: live?.online === true,
        lastHeartbeatAt: live?.last_heartbeat_at,
        numbers: live?.numbers,
      }));
    }
  }

  return [...devices.values()].sort((a, b) => (
    a.brand_id === b.brand_id
      ? a.device_id.localeCompare(b.device_id)
      : a.brand_id.localeCompare(b.brand_id)
  ));
}

export function buildBootstrapPayload({
  brands = [],
  devices = [],
  smsRules = null,
  mfsProviders = null,
  brandServices = [],
} = {}) {
  const brandList = (Array.isArray(brands) ? brands : []).map(brandView).filter(Boolean);
  const deviceList = Array.isArray(devices) ? devices : [];
  return {
    ok: true,
    brands: brandList,
    devices: deviceList,
    sms_rules: smsRules,
    // `platform:mfs-providers` — which wallets are ON and their four limits. Public
    // configuration only (never a secret), used by GatewaySettings / DashboardTab.
    mfs_providers: mfsProviders,
    // Per-brand live service state from ClientMfsObject (KV + DO, never Neon):
    //   { brand_id, personal_mfs: { yearly_personal_mfs_total, yearly_limit,
    //     warning_limit, warning, permanently_disabled, disabled_at } }
    brand_services: Array.isArray(brandServices) ? brandServices : [],
    ...buildBootstrapMessage({ brandCount: brandList.length, deviceCount: deviceList.length }),
  };
}

export default {
  NO_BRAND_MESSAGE,
  NO_DEVICE_MESSAGE,
  DEFAULT_DEVICE_COUNTRY,
  brandView,
  buildBootstrapMessage,
  deviceView,
  mergeDevices,
  buildBootstrapPayload,
};
