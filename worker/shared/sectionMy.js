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
import { currentTimestamp, hmacSha256Hex } from './checkoutSignature.js';
import {
  MAX_WEBHOOK_SECRET_LENGTH,
  MIN_WEBHOOK_SECRET_LENGTH,
  brandWebhookByCodeKey,
  brandWebhookKey,
  generateWebhookSecret,
  publicBrandWebhook,
  readBrandWebhook,
  secretHint,
  validateWebhookUrl,
} from './webhookUrl.js';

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

async function findOwnedBrand(env, clientId, brandId) {
  const id = String(brandId || '').trim();
  if (!id) return null;
  const direct = await readKvJson(env?.BRAND_KV, `brand:${clientId}:${id}`, null);
  if (direct) return direct;
  const records = await listClientBrands(env?.BRAND_KV, clientId);
  return records.find((record) => String(record?.id || record?.brand_id || '').trim() === id) || null;
}

async function deleteKvKey(kv, key) {
  if (!kv || !key || typeof kv.delete !== 'function') return;
  try {
    await kv.delete(key);
  } catch {
    // Ignore KV delete failures on secondary mirrors
  }
}

const TEST_WEBHOOK_TIMEOUT_MS = 5000;

async function dispatchTestWebhook(targetUrl, secret, brand) {
  const ts = currentTimestamp();
  const brandCode = String(brand?.brand_unique_code || '').trim();
  const payload = {
    event: 'checkout.test',
    test: true,
    invoice_no: `TEST-${ts}`,
    order_id: `TEST-${ts}`,
    status: 'test',
    amount: 0,
    ref: 'webhook-test',
    currency: String(brand?.currency || 'BDT').trim().toUpperCase(),
    brand_unique_code: brandCode,
    paid_at: new Date().toISOString(),
  };
  const signingText = `${payload.invoice_no}|${payload.status}|${payload.amount}|${payload.ref}|${ts}`;
  const signature = await hmacSha256Hex(secret, signingText);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(targetUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        'x-sa-signature': signature,
        'x-sa-timestamp': ts,
        'x-sa-event': 'checkout.test',
      },
      body: JSON.stringify({ ...payload, signature, timestamp: ts }),
      signal: controller.signal,
    });
    return {
      ok: response.ok,
      status: response.status,
      event: 'checkout.test',
      timestamp: ts,
      error: response.ok ? '' : `http_${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      event: 'checkout.test',
      timestamp: ts,
      error: String(error?.message || 'network_error').slice(0, 120),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function applyServiceExpiry(services, now = Date.now()) {
  const out = {};
  const source = services && typeof services === 'object' ? services : {};
  for (const [id, entry] of Object.entries(source)) {
    if (!entry || typeof entry !== 'object') continue;
    const isOn = String(entry.status || '').toLowerCase() === 'on';
    const expiresAt = String(entry.expires_at || '').trim();
    const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
    if (isOn && (!Number.isFinite(expiresMs) || expiresMs <= now)) {
      out[id] = { ...entry, status: 'off', expired: true };
    } else {
      out[id] = entry;
    }
  }
  return out;
}

async function readMergedServices(env, clientId, now = Date.now()) {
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
  const merged = applyServiceExpiry({ ...brandBilling, ...serviceBilling, ...overlay.services }, now);
  return { services: merged };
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
  {
    method: 'GET',
    path: '/webhooks',
    handler: async ({ env, clientId }) => {
      const records = await listClientBrands(env?.BRAND_KV, clientId);
      const webhooks = [];
      for (const record of records) {
        const brand = brandView(record);
        if (!brand.id) continue;
        const stored = await readBrandWebhook(env, {
          clientId,
          brandId: brand.id,
          brandCode: brand.brand_unique_code,
        });
        if (!stored) continue;
        webhooks.push(publicBrandWebhook({ ...stored, brand_name: stored.brand_name || brand.name }));
      }
      return { ok: true, webhooks };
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
    path: '/webhooks',
    handler: async ({ env, clientId, body }) => {
      const op = String(body?.op || 'save').trim().toLowerCase();
      const brandId = String(body?.brand_id || '').trim();
      if (!brandId) return jsonError(400, 'missing_brand_id', 'Please select a brand.');

      const brand = await findOwnedBrand(env, clientId, brandId);
      if (!brand) return jsonError(404, 'brand_not_found', 'This brand does not exist for your account.');

      const brandCode = String(brand.brand_unique_code || '').trim();
      const brandName = String(brand.name || brand.brand_name || 'Brand').trim();
      const canonicalKey = brandWebhookKey(clientId, brandId);
      const codeKey = brandWebhookByCodeKey(brandCode);
      const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
      const brandKv = env?.BRAND_KV;

      if (op === 'delete') {
        await Promise.all([
          deleteKvKey(serviceKv, canonicalKey),
          deleteKvKey(brandKv, canonicalKey),
          deleteKvKey(serviceKv, codeKey),
          deleteKvKey(brandKv, codeKey),
        ]);
        return { ok: true, deleted: true, brand_id: brandId };
      }

      if (op === 'test') {
        const stored = await readBrandWebhook(env, { clientId, brandId, brandCode });
        if (!stored || !stored.payload_url) {
          return jsonError(404, 'webhook_not_found', 'Save a webhook endpoint for this brand before testing.');
        }
        const checkedUrl = validateWebhookUrl(stored.payload_url);
        if (!checkedUrl.ok) {
          return jsonError(400, checkedUrl.error, checkedUrl.message);
        }
        const secret = String(stored.webhook_secret || brand.webhook_secret || env?.HMAC_SECRET || '').trim();
        if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
          return jsonError(400, 'webhook_secret_missing', `Webhook signing secret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} characters.`);
        }
        const result = await dispatchTestWebhook(checkedUrl.url, secret, brand);
        const now = new Date().toISOString();
        const updated = {
          ...stored,
          last_test_at: now,
          last_test_status: result.status,
          last_test_ok: result.ok,
          updated_at: stored.updated_at || now,
        };
        await writeKvJson(serviceKv, canonicalKey, updated);
        if (codeKey) await writeKvJson(serviceKv, codeKey, updated);
        if (codeKey && brandKv) await writeKvJson(brandKv, codeKey, updated);
        return {
          ok: result.ok,
          status: result.status,
          event: result.event,
          timestamp: result.timestamp,
          error: result.error || undefined,
          webhook: publicBrandWebhook(updated),
        };
      }

      // op === 'save'
      const checkedUrl = validateWebhookUrl(body?.payload_url ?? body?.webhook_url);
      if (!checkedUrl.ok) {
        return jsonError(400, checkedUrl.error, checkedUrl.message);
      }
      const existing = await readBrandWebhook(env, { clientId, brandId, brandCode });
      const suppliedSecret = typeof body?.webhook_secret === 'string' ? body.webhook_secret.trim() : '';
      let secret = '';
      if (suppliedSecret) {
        if (suppliedSecret.length < MIN_WEBHOOK_SECRET_LENGTH || suppliedSecret.length > MAX_WEBHOOK_SECRET_LENGTH) {
          return jsonError(
            400,
            'invalid_webhook_secret',
            `Webhook secret must be between ${MIN_WEBHOOK_SECRET_LENGTH} and ${MAX_WEBHOOK_SECRET_LENGTH} characters.`,
          );
        }
        secret = suppliedSecret;
      } else if (existing?.webhook_secret && String(existing.webhook_secret).length >= MIN_WEBHOOK_SECRET_LENGTH) {
        secret = String(existing.webhook_secret);
      } else if (brand.webhook_secret && String(brand.webhook_secret).length >= MIN_WEBHOOK_SECRET_LENGTH) {
        secret = String(brand.webhook_secret);
      } else {
        secret = generateWebhookSecret(32);
      }

      const now = new Date().toISOString();
      const record = {
        id: String(existing?.id || `wh_${brandId}`).slice(0, 128),
        brand_id: brandId,
        brand_unique_code: brandCode,
        brand_name: brandName,
        client_id: clientId,
        payload_url: checkedUrl.url,
        webhook_secret: secret,
        has_secret: true,
        secret_hint: secretHint(secret),
        enabled: body?.enabled !== false,
        created_at: existing?.created_at || now,
        updated_at: now,
        last_test_at: existing?.last_test_at || '',
        last_test_status: existing?.last_test_status ?? null,
        last_test_ok: typeof existing?.last_test_ok === 'boolean' ? existing.last_test_ok : null,
      };
      const savedOk = await writeKvJson(serviceKv, canonicalKey, record);
      if (!savedOk) return jsonError(503, 'kv_write_failed', 'The webhook endpoint could not be saved.');
      if (codeKey) await writeKvJson(serviceKv, codeKey, record);
      if (codeKey && brandKv) await writeKvJson(brandKv, codeKey, record);
      return { ok: true, webhook: publicBrandWebhook(record) };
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

