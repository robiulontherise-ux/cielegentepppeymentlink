// authworker -> Neon (`sms_forwarder_settings` + `device_status`) and
// authworker -> checkoutworker (`ClientMfsObject` register / deactivate / status).
//
// The per-client `hmac_secret` never leaves the Workers: the authworker/checkoutworker hop
// is signed with the shared `HMAC_SECRET` (see worker/shared/mfsDevice.js), and the Neon
// rule rows keep `hmac_secret = NULL` (a per-device runtime key is never written to Neon).

import { currentTimestamp, hmacSha256Hex } from '../../shared/checkoutSignature.js';
import {
  MFS_DEVICE_MAX_PER_BRAND,
  mfsDeviceSignatureText,
} from '../../shared/mfsDevice.js';
import { withNeonClient } from '../mother-client/neon.js';
import { upsertProfileIdentity } from '../mother-client/neon.js';
import { generateHmacSecret, isHmacSecret } from '../mother-client/secret.js';
import { mirrorClientIdentity } from '../mother-client/kv-sync.js';
import { mergeDevices } from './bootstrap.js';

const MIGRATION_ERROR_CODES = new Set(['42703', '42P01', '42P10', '42P07', '42804']);

export function deviceDbError(error) {
  const code = String(error?.code || '');
  if (code === 'db_not_configured') return 'db_not_configured';
  if (MIGRATION_ERROR_CODES.has(code)) return 'migration_required';
  return 'db_error';
}

const LIST_RULES_SQL = `
  SELECT device_name, brand_id, country, is_active
    FROM public.sms_forwarder_settings
   WHERE user_id = $1
     AND COALESCE(is_active, true)
   ORDER BY created_at ASC
`;

// One row for (device_name, brand). A brand-less row is a valid fallback, and the
// returned `user_id` lets the route answer 403 for another client's device.
const FIND_RULE_SQL = `
  SELECT user_id, device_name, brand_id, country, sender_number, text_filter, headers,
         json_payload_template, webhook_url, webhook_edge_url, project_url, anon_key,
         ws_channel, heartbeat_edge_url, dashboard_url, is_active
    FROM public.sms_forwarder_settings
   WHERE device_name = $1
     AND (brand_id = $2 OR brand_id IS NULL)
   ORDER BY (brand_id IS NULL) ASC, (user_id = $3::uuid) DESC
   LIMIT 1
`;

// `nulls not distinct` unique key: (user_id, brand_id, device_name) — see migration 0005.
const UPSERT_RULE_SQL = `
  INSERT INTO public.sms_forwarder_settings (
    user_id, brand_id, country, device_name, sender_number, text_filter, headers,
    json_payload_template, webhook_url, webhook_edge_url, project_url, anon_key,
    ws_channel, heartbeat_edge_url, dashboard_url, is_active
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '', $12, $13, $14, true
  )
  ON CONFLICT (user_id, brand_id, device_name) DO UPDATE SET
    country               = EXCLUDED.country,
    sender_number         = EXCLUDED.sender_number,
    text_filter           = EXCLUDED.text_filter,
    headers               = EXCLUDED.headers,
    json_payload_template = EXCLUDED.json_payload_template,
    webhook_url           = EXCLUDED.webhook_url,
    webhook_edge_url      = EXCLUDED.webhook_edge_url,
    project_url           = EXCLUDED.project_url,
    anon_key              = '',
    ws_channel            = EXCLUDED.ws_channel,
    heartbeat_edge_url    = EXCLUDED.heartbeat_edge_url,
    dashboard_url         = EXCLUDED.dashboard_url,
    is_active             = true,
    updated_at            = now()
  RETURNING device_name, brand_id, country, is_active
`;

const UPSERT_STATUS_SQL = `
  INSERT INTO public.device_status (user_id, device_id, brand_id, country)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (user_id, device_id) DO UPDATE SET
    brand_id = EXCLUDED.brand_id,
    country  = EXCLUDED.country
  RETURNING device_id, brand_id, country
`;

const DEACTIVATE_RULE_SQL = `
  UPDATE public.sms_forwarder_settings
     SET is_active = false, updated_at = now()
   WHERE user_id = $1
     AND device_name = $2
     AND brand_id IS NOT DISTINCT FROM $3
  RETURNING device_name
`;

const DEACTIVATE_STATUS_SQL = `
  UPDATE public.device_status
     SET connected = false
   WHERE user_id = $1
     AND device_id = $2
  RETURNING device_id
`;

export async function listDeviceRules(env, userId) {
  return withNeonClient(env, async (client) => {
    const result = await client.query(LIST_RULES_SQL, [userId]);
    return result.rows || [];
  });
}

export async function findDeviceRule(env, { userId, brandId = '', deviceId = '' }) {
  return withNeonClient(env, async (client) => {
    const result = await client.query(FIND_RULE_SQL, [deviceId, brandId || null, userId]);
    return result.rows?.[0] || null;
  });
}


export async function upsertDeviceRule(env, {
  userId,
  brandId = '',
  deviceId,
  country,
  rule,
}) {
  return withNeonClient(env, async (client) => {
    const ruleRow = await client.query(UPSERT_RULE_SQL, [
      userId,
      brandId || null,
      country,
      deviceId,
      rule.sender_number,
      rule.text_filter,
      rule.headers,
      rule.json_payload_template,
      rule.webhook_edge_url,
      rule.webhook_edge_url,
      rule.project_url || '',
      rule.ws_channel || 'all_devices',
      rule.heartbeat_edge_url,
      rule.dashboard_url || '',
    ]);
    const statusRow = await client.query(UPSERT_STATUS_SQL, [userId, deviceId, brandId || null, country]);
    return {
      rule: ruleRow.rows?.[0] || null,
      status: statusRow.rows?.[0] || null,
    };
  });
}

export async function deactivateDeviceRule(env, { userId, brandId = '', deviceId }) {
  return withNeonClient(env, async (client) => {
    const ruleRow = await client.query(DEACTIVATE_RULE_SQL, [userId, deviceId, brandId || null]);
    await client.query(DEACTIVATE_STATUS_SQL, [userId, deviceId]);
    return { removed: (ruleRow.rowCount || 0) > 0 };
  });
}

// ---------- checkoutworker (ClientMfsObject) bridge ----------

async function callCheckoutMfs(env, {
  method = 'POST',
  action,
  clientId,
  brandId,
  deviceId = '',
  numbers = [],
}) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return { ok: false, status: 503, error: 'hmac_secret_not_configured', data: {} };
  if (!clientId || !brandId) return { ok: false, status: 400, error: 'missing_fields', data: {} };
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    mfsDeviceSignatureText(action, clientId, brandId, deviceId, ts),
  );
  const path = action === 'status' ? '/internal/mfs/status' : '/internal/mfs/device';
  const query = new URLSearchParams({ client_id: clientId, brand_id: brandId });
  if (deviceId) query.set('device_id', deviceId);
  const target = `https://checkoutworker${path}${method === 'GET' ? `?${query.toString()}` : ''}`;
  const headers = { 'x-access-ts': ts, 'x-access-signature': signature };
  const init = { method, headers };
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify({
      action,
      client_id: clientId,
      brand_id: brandId,
      device_id: deviceId,
      numbers,
    });
  }
  try {
    const binding = env?.CHECKOUT_WORKER;
    const response = binding && typeof binding.fetch === 'function'
      ? await binding.fetch(new Request(target, init))
      : await fetch(target, init);
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data.ok === true, status: response.status, error: data.error || '', data };
  } catch {
    return { ok: false, status: 502, error: 'checkout_unavailable', data: {} };
  }
}

export function registerClientDevice(env, { clientId, brandId, deviceId, numbers = [] }) {
  return callCheckoutMfs(env, { method: 'POST', action: 'register', clientId, brandId, deviceId, numbers });
}

export function deactivateClientDevice(env, { clientId, brandId, deviceId }) {
  return callCheckoutMfs(env, { method: 'POST', action: 'deactivate', clientId, brandId, deviceId });
}

export async function readBrandDeviceStatus(env, { clientId, brandId }) {
  const result = await callCheckoutMfs(env, { method: 'GET', action: 'status', clientId, brandId });
  return result.ok ? result.data : null;
}

// Live heartbeat status for every brand of the client (used by bootstrap / devices).
export async function readBrandStatuses(env, { clientId, brandIds = [] }) {
  const unique = [...new Set((Array.isArray(brandIds) ? brandIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
  const entries = await Promise.all(unique.map(async (brandId) => {
    const status = await readBrandDeviceStatus(env, { clientId, brandId });
    return [brandId, status || {}];
  }));
  return Object.fromEntries(entries);
}

export function maxDevicesFromStatus(status) {
  const value = Number(status?.max_devices);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : MFS_DEVICE_MAX_PER_BRAND;
}

// Neon rows + live DO state -> the device list the dashboard renders.
// A brand-less row (`brand_id = null`) is the country rule TEMPLATE (e.g. the seeded
// "Default Device"), not a registered device, so it is never listed here.
export async function listDevices(env, { clientId, brands = [], brandId = '' }) {
  const rows = await listDeviceRules(env, clientId);
  const brandIds = brandId
    ? [brandId]
    : (Array.isArray(brands) ? brands.map((brand) => String(brand?.id || brand?.brand_unique_code || '')) : []);
  const statuses = await readBrandStatuses(env, { clientId, brandIds });
  const scoped = rows.filter((row) => {
    const rowBrand = String(row.brand_id || '').trim();
    if (!rowBrand) return false;
    return brandId ? rowBrand === String(brandId) : true;
  });
  return mergeDevices(
    scoped.map((row) => ({ ...row, device_id: row.device_name })),
    statuses,
  );
}

// Guarantees the caller has a per-client `hmac_secret` (`whsec_...`). The Durable Object
// is the runtime source, the KV mirror lets ClientMfsObject seed itself, and the Neon
// `profiles.hmac_secret` write is best-effort (a Hyperdrive hiccup must not block a device).
export async function ensureClientHmacSecret({ env, record, email, clientId = '', telegramChatId = '' }) {
  const user = await record.getUser();
  let hmacSecret = isHmacSecret(user?.hmacSecret) ? user.hmacSecret : '';
  if (!hmacSecret) {
    hmacSecret = await generateHmacSecret();
    await record.saveHmacSecret(hmacSecret);
  }
  const id = String(clientId || user?.profileId || '').trim();
  if (id) {
    await mirrorClientIdentity(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, {
      clientId: id,
      email,
      hmacSecret,
      telegramChatId,
    }).catch(() => false);
  }
  try {
    const profile = await upsertProfileIdentity(env, { email, hmacSecret, telegramChatId });
    if (profile?.id && !user?.profileId) await record.saveProfileId(String(profile.id));
  } catch {
    // The Durable Object + KV mirror already hold the secret; retried on the next call.
  }
  return hmacSecret;
}
