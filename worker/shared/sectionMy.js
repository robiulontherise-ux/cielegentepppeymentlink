// My Section routes — profile preferences, dashboard summary, brand/device overview,
// webhook/alert settings and service ON/OFF state.
//
// Zero Neon: KV + the existing checkoutworker Durable Objects (through the
// CHECKOUT_WORKER service binding) only.

import {
  assertTenant,
  callCheckout,
  jsonError,
  readClientContact,
  readKvJson,
  updateClientContact,
  writeKvJson,
} from './sectionRuntime.js';
import {
  normalizeProfilePreferences,
  normalizeServiceStates,
  normalizeWebhookSettings,
  readCategoryFeatures,
  readSettings,
  sectionKey,
  toggleServiceState,
  writeCategoryFeatures,
} from './sectionStore.js';

export const SERVICE_STATES_KEY = (clientId) => `client:${clientId}:services`;

async function listClientBrands(kv, clientId) {
  if (!kv || typeof kv.list !== 'function') return [];
  try {
    const listed = await kv.list({ prefix: `brand:${clientId}:`, limit: 200 });
    const names = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
    const records = await Promise.all(names.map((name) => readKvJson(kv, name, null)));
    return records.filter(Boolean);
  } catch {
    return [];
  }
}

function brandView(record) {
  return {
    id: String(record?.id || record?.brand_id || '').trim(),
    name: String(record?.name || record?.brand_name || '').trim(),
    brand_unique_code: String(record?.brand_unique_code || '').trim(),
    status: String(record?.status || 'on').toLowerCase() === 'off' ? 'off' : 'on',
    website_url: String(record?.website_url || '').trim(),
    logo_url: String(record?.logo_url || '').trim(),
    created_at: String(record?.created_at || '').trim(),
  };
}

async function readMergedServices(env, clientId) {
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const brandKv = env?.BRAND_KV;
  const rawKey = SERVICE_STATES_KEY(clientId);
  const lowerKey = SERVICE_STATES_KEY(String(clientId || '').trim().toLowerCase());
  const readBilling = async (kv) => {
    if (!kv) return {};
    const exact = await readKvJson(kv, rawKey, null);
    if (exact) return normalizeServiceStates(exact).services;
    if (lowerKey !== rawKey) {
      const lowered = await readKvJson(kv, lowerKey, null);
      if (lowered) return normalizeServiceStates(lowered).services;
    }
    return {};
  };
  const [brandBilling, serviceBilling, overlayDoc] = await Promise.all([
    readBilling(brandKv),
    readBilling(serviceKv),
    readKvJson(serviceKv, sectionKey('my', clientId, 'services'), {}),
  ]);
  const overlay = normalizeServiceStates(overlayDoc || {});
  return { services: { ...brandBilling, ...serviceBilling, ...overlay.services } };
}

async function readProfile(env, clientId, email) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const stored = await readSettings(kv, sectionKey('my', clientId, 'profile'), {});
  const contact = await readClientContact(env?.BRAND_KV, clientId);
  return {
    ...normalizeProfilePreferences({ email, ...contact, ...stored }),
    email: email || String(contact.email || '').toLowerCase(),
    telegram_chat_id: String(contact.telegram_chat_id || ''),
    alert_telegram_connected: Boolean(contact.alert_telegram_chat_id),
  };
}

export const MY_READ_ROUTES = [
  {
    method: 'GET',
    path: '/profile',
    handler: async ({ env, clientId, email, query }) => {
      const tenantError = assertTenant({ clientId }, { clientId: query.client_id || '' });
      if (tenantError) return tenantError;
      return { ok: true, profile: await readProfile(env, clientId, email) };
    },
  },
  {
    method: 'GET',
    path: '/settings',
    handler: async ({ env, clientId }) => {
      const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const settings = await readSettings(kv, sectionKey('my', clientId, 'settings'), {});
      const contact = await readClientContact(env?.BRAND_KV, clientId);
      return {
        ok: true,
        settings: normalizeWebhookSettings(settings),
        alert_target: {
          telegram_connected: Boolean(contact.alert_telegram_chat_id),
          telegram_username: String(contact.alert_telegram_username || ''),
          email: String(contact.email || '').toLowerCase(),
        },
      };
    },
  },
  {
    method: 'GET',
    path: '/services',
    handler: async ({ env, clientId }) => {
      const merged = await readMergedServices(env, clientId);
      return {
        ok: true,
        services: merged.services,
        on: Object.keys(merged.services).filter((id) => merged.services[id].status === 'on'),
        off: Object.keys(merged.services).filter((id) => merged.services[id].status === 'off'),
      };
    },
  },
  {
    method: 'GET',
    path: '/brands',
    handler: async ({ env, clientId }) => {
      const records = await listClientBrands(env?.BRAND_KV, clientId);
      const brands = records.map(brandView).filter((brand) => brand.id);
      const devices = [];
      for (const brand of brands.slice(0, 10)) {
        const status = await callCheckout(env, '/internal/section/mfs/status', {
          body: { client_id: clientId, brand_id: brand.id },
        });
        if (!status.ok) continue;
        for (const device of status.data?.brand?.devices || []) {
          devices.push({
            brand_id: brand.id,
            brand_name: brand.name,
            device_id: device.device_id,
            online: device.online === true,
            last_heartbeat_at: Number(device.last_heartbeat_at) || 0,
            numbers: (device.numbers || []).map((entry) => entry.number).filter(Boolean),
          });
        }
      }
      return {
        ok: true,
        brands,
        devices,
        totals: {
          brands: brands.length,
          brands_on: brands.filter((brand) => brand.status === 'on').length,
          devices: devices.length,
          devices_online: devices.filter((device) => device.online).length,
        },
      };
    },
  },
];


export const MY_SUMMARY_ROUTE = {
  method: 'GET',
  path: '/summary',
  handler: async ({ env, clientId, email }) => {
    const records = await listClientBrands(env?.BRAND_KV, clientId);
    const brands = records.map(brandView).filter((brand) => brand.id);
    const merged = await readMergedServices(env, clientId);

    let pending = 0;
    let paid = 0;
    let total = 0;
    let devicesOnline = 0;
    let devicesTotal = 0;
    for (const brand of brands.slice(0, 10)) {
      const [invoices, status] = await Promise.all([
        callCheckout(env, '/internal/section/invoices/list', { body: { client_id: clientId, brand_id: brand.id, limit: 200 } }),
        callCheckout(env, '/internal/section/mfs/status', { body: { client_id: clientId, brand_id: brand.id } }),
      ]);
      if (invoices.ok) {
        const rows = Array.isArray(invoices.data?.rows) ? invoices.data.rows : [];
        total += rows.length;
        pending += rows.filter((row) => String(row.status || '').toLowerCase() === 'pending').length;
        paid += rows.filter((row) => ['paid', 'confirmed', 'completed', 'verified'].includes(String(row.status || '').toLowerCase())).length;
      }
      if (status.ok) {
        for (const device of status.data?.brand?.devices || []) {
          devicesTotal += 1;
          if (device.online === true) devicesOnline += 1;
        }
      }
    }

    const categoryFeatures = await readCategoryFeatures(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
    return {
      ok: true,
      summary: {
        client_id: clientId,
        email,
        brands: { total: brands.length, on: brands.filter((brand) => brand.status === 'on').length },
        devices: { total: devicesTotal, online: devicesOnline },
        invoices: { total, pending, paid },
        services: {
          total: Object.keys(merged.services).length,
          on: Object.keys(merged.services).filter((id) => merged.services[id].status === 'on').length,
        },
        category_features: Object.keys(categoryFeatures),
        generated_at: new Date().toISOString(),
      },
    };
  },
};

MY_READ_ROUTES.push(MY_SUMMARY_ROUTE);


export const MY_WRITE_ROUTES = [
  {
    method: 'POST',
    path: '/profile',
    handler: async ({ env, clientId, email, body }) => {
      const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const profile = normalizeProfilePreferences({ ...body, email });
      const ok = await writeKvJson(kv, sectionKey('my', clientId, 'profile'), profile);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The profile could not be saved.');
      await updateClientContact(env?.BRAND_KV, clientId, {
        display_name: profile.display_name,
        phone: profile.phone,
        country: profile.country,
      });
      return { ok: true, profile };
    },
  },
  {
    method: 'POST',
    path: '/settings',
    handler: async ({ env, clientId, body }) => {
      const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const settings = normalizeWebhookSettings({ ...body, updated_at: new Date().toISOString() });
      const ok = await writeKvJson(kv, sectionKey('my', clientId, 'settings'), settings);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The webhook/alert settings could not be saved.');
      return { ok: true, settings };
    },
  },
  {
    method: 'POST',
    path: '/services',
    handler: async ({ env, clientId, body }) => {
      const serviceId = String(body?.service_id || body?.id || '').trim();
      const status = String(body?.status || '').toLowerCase() === 'off' ? 'off' : 'on';
      if (!serviceId) return jsonError(400, 'missing_service_id', 'A service id is required.');
      const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const current = await readKvJson(kv, SERVICE_STATES_KEY(clientId), {});
      const result = toggleServiceState(current, serviceId, status);
      if (!result.ok) return jsonError(400, result.error, 'This service id is not valid.');
      const ok = await writeKvJson(kv, SERVICE_STATES_KEY(clientId), result.state);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The service state could not be saved.');
      return { ok: true, service_id: serviceId, service: result.service, services: result.state.services };
    },
  },
  {
    method: 'POST',
    path: '/category-features',
    handler: async ({ env, email, body }) => {
      const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const result = await writeCategoryFeatures(kv, { ...body, updated_by: email });
      if (!result.ok) return jsonError(503, 'kv_write_failed', 'The category features could not be saved.');
      return { ok: true, features: result.features, updated_by: email };
    },
  },
];

export default { MY_READ_ROUTES, MY_WRITE_ROUTES, MY_SUMMARY_ROUTE, SERVICE_STATES_KEY };

