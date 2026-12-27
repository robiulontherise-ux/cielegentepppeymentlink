// `/api/app/*` — App Bootstrap + Android device management (JWT required).
//
//   GET    /api/app/bootstrap          brands + devices + sms_rules + message_code/message
//   GET    /api/app/devices?brand_id=  devices of one brand (max 2), DO + Neon
//   POST   /api/app/devices            { brand_id, device_id, country } -> ClientMfsObject
//                                      register + Neon `sms_forwarder_settings` /
//                                      `device_status` rule copy
//   DELETE /api/app/devices/:device_id?brand_id=   deactivate (DO + Neon is_active=false)
//   GET    /api/app/device-config?brand_id=&device_id=
//                                      { sender_number, text_filter, headers, payload,
//                                        webhook_url, ws_url, heartbeat_ws_url,
//                                        hmac_secret }
//
// Authorization is always re-derived on the server: the caller's JWT gives the
// `client_id`, and only brands/devices of that client are ever returned. A request for
// another client's device answers 403 and the `hmac_secret` is never logged.

import { readSmsRules, smsRuleForCountry } from '../../shared/smsRules.js';
import { publicMfsProviders, readMfsProviders } from '../../shared/mfsProviders.js';
import { readBrandRecord } from '../../shared/brandStore.js';
import { readBrandPause } from '../../shared/brandPause.js';
import { brandServiceView } from '../../shared/brandService.js';
import {
  MFS_DEVICE_MAX_PER_BRAND,
  normalizeDeviceBrandId,
  normalizeDeviceCountry,
  normalizeDeviceId,
} from '../../shared/mfsDevice.js';
import { buildBootstrapPayload } from './bootstrap.js';
import { authorizeDeviceConfig, buildDeviceConfigPayload } from './device-config.js';
import * as defaultDeviceService from './devices.js';
import { clientEndpoints } from '../mother-client/endpoints.js';
import { isHmacSecret } from '../mother-client/secret.js';

export const DEVICE_LIMIT_MESSAGE = 'একটি ব্র্যান্ডে সর্বোচ্চ ২টি ডিভাইস যোগ করা যাবে। নতুন ডিভাইস যোগ করতে আগের একটি ডিভাইস ডিলিট করুন।';
export const DEVICE_NOT_FOUND_MESSAGE = 'এই ডিভাইসটি খুঁজে পাওয়া যায়নি। আগে ডিভাইস অ্যাড করুন।';

function clientIdOf(auth) {
  return String(auth?.payload?.client_id || '').trim();
}

function brandKey(brand) {
  return String(brand?.id || brand?.brand_unique_code || '').trim();
}

function errorCode(deviceService, error) {
  return typeof deviceService?.deviceDbError === 'function'
    ? deviceService.deviceDbError(error)
    : 'db_error';
}

export async function handleAppRoutes(request, env, deps) {
  const {
    json,
    readJson,
    getAuthenticatedSession,
    listBrands,
  } = deps;
  const deviceService = deps.deviceService || defaultDeviceService;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.', code: 'unauthorized' }, 401);
  const clientId = clientIdOf(auth);
  const email = String(auth?.payload?.sub || '').trim().toLowerCase();

  // A cookie-authenticated mutation must come from our own dashboard origin.
  if (method !== 'GET' && typeof deps.extractToken === 'function') {
    const { fromCookie } = deps.extractToken(request);
    if (fromCookie && !deps.isSameOriginOrCustomHeader(request, env)) {
      return json({ message: 'Forbidden.', code: 'forbidden' }, 403);
    }
  }

  let brands = [];
  try {
    brands = await listBrands(env, clientId);
  } catch {
    brands = [];
  }
  const ownedBrands = new Set((Array.isArray(brands) ? brands : []).map(brandKey).filter(Boolean));
  const ownsBrand = (brandId) => ownedBrands.has(String(brandId || '').trim());
  const sms = await readSmsRules(env);

  if (method === 'GET' && path === '/api/app/bootstrap') {
    let devices = [];
    try {
      devices = await deviceService.listDevices(env, { clientId, brands });
    } catch {
      devices = [];
    }
    const mfs = await readMfsProviders(env);
    // Brand-wise live service state: the yearly Personal MFS total comes from
    // ClientMfsObject, and the service expiry / ON-OFF / pause state comes from
    // BRAND_KV only. Neither path ever reads Neon.
    const brandIds = (Array.isArray(brands) ? brands : []).map(brandKey);
    let statuses = {};
    try {
      statuses = await deviceService.readBrandStatuses(env, { clientId, brandIds });
    } catch {
      statuses = {};
    }
    const brandServices = await Promise.all((Array.isArray(brands) ? brands : []).map(async (brand) => {
      const code = String(brand?.brand_unique_code || '').trim();
      const id = brandKey(brand);
      if (!id) return null;
      let record = null;
      let pause = null;
      if (code) {
        record = await readBrandRecord(env, code).catch(() => null);
        pause = await readBrandPause(env, code).catch(() => null);
      }
      const service = brandServiceView({
        brandId: id,
        brand: {
          ...(record?.raw && typeof record.raw === 'object' ? record.raw : {}),
          brand_unique_code: code,
          status: record?.status || brand?.status,
        },
        pause,
      });
      return {
        brand_id: id,
        personal_mfs: statuses?.[id]?.personal_mfs || null,
        service,
      };
    }));
    return json(buildBootstrapPayload({
      brands,
      devices,
      smsRules: sms.rules,
      mfsProviders: publicMfsProviders(mfs.providers),
      brandServices: brandServices.filter(Boolean),
    }));
  }

  if (method === 'GET' && path === '/api/app/devices') {
    const brandId = String(url.searchParams.get('brand_id') || '').trim();
    if (brandId && !ownsBrand(brandId)) {
      return json({ message: 'This brand does not belong to this account.', code: 'brand_not_allowed' }, 403);
    }
    let devices = [];
    try {
      devices = await deviceService.listDevices(env, { clientId, brands, brandId });
    } catch (error) {
      return json({ message: 'Unable to read devices.', code: errorCode(deviceService, error) }, 503);
    }
    return json({ ok: true, brand_id: brandId, max_devices: MFS_DEVICE_MAX_PER_BRAND, devices });
  }

  if (method === 'POST' && path === '/api/app/devices') {
    const body = await readJson(request);
    const brandId = normalizeDeviceBrandId(body.brand_id);
    const deviceId = normalizeDeviceId(body.device_id || body.device_name);
    const country = normalizeDeviceCountry(body.country);
    if (!brandId) return json({ message: 'Choose a valid Brand.', code: 'invalid_brand_id' }, 400);
    if (!deviceId) {
      return json({ message: 'ডিভাইসের নাম দিন (A-Z, 0-9, space, - , _)।', code: 'invalid_device_id' }, 400);
    }
    if (!country) return json({ message: 'Choose a valid country.', code: 'invalid_country' }, 400);
    if (!ownsBrand(brandId)) {
      return json({ message: 'This brand does not belong to this account.', code: 'brand_not_allowed' }, 403);
    }
    const rule = smsRuleForCountry(sms.rules, country);
    if (!rule) {
      return json({ message: `No SMS rule is configured for ${country} yet.`, code: 'sms_rule_not_found' }, 400);
    }

    // Neon is the readable list; ClientMfsObject enforces the same 2-device limit.
    let existing = [];
    try {
      existing = await deviceService.listDeviceRules(env, clientId);
    } catch (error) {
      return json({ message: 'Unable to read the device list.', code: errorCode(deviceService, error) }, 503);
    }
    const siblings = (Array.isArray(existing) ? existing : []).filter(
      (row) => String(row?.brand_id || '') === brandId && String(row?.device_name || '') !== deviceId,
    );
    if (siblings.length >= MFS_DEVICE_MAX_PER_BRAND) {
      return json({
        message: DEVICE_LIMIT_MESSAGE,
        code: 'device_limit_reached',
        max_devices: MFS_DEVICE_MAX_PER_BRAND,
      }, 409);
    }

    const hmacSecret = await deviceService.ensureClientHmacSecret({
      env,
      record: auth.record,
      email,
      clientId,
      telegramChatId: String(auth?.payload?.telegram_chat_id || ''),
    });

    const registered = await deviceService.registerClientDevice(env, { clientId, brandId, deviceId });
    if (!registered.ok) {
      if (registered.error === 'device_limit_reached') {
        return json({
          message: DEVICE_LIMIT_MESSAGE,
          code: 'device_limit_reached',
          max_devices: MFS_DEVICE_MAX_PER_BRAND,
        }, 409);
      }
      return json({
        message: 'Unable to register the device right now.',
        code: registered.error || 'device_register_failed',
      }, registered.status === 503 ? 503 : 502);
    }

    try {
      await deviceService.upsertDeviceRule(env, { userId: clientId, brandId, deviceId, country, rule });
    } catch (error) {
      // Keep the Durable Object and Neon in step: a device without a rule is not usable.
      await deviceService.deactivateClientDevice(env, { clientId, brandId, deviceId }).catch(() => {});
      return json({ message: 'The device rule could not be saved.', code: errorCode(deviceService, error) }, 503);
    }

    const status = await deviceService.readBrandDeviceStatus(env, { clientId, brandId }).catch(() => null);
    return json({
      ok: true,
      device: {
        brand_id: brandId,
        device_id: deviceId,
        country,
        online: status?.online === true,
        last_heartbeat_at: 0,
        numbers: [],
      },
      max_devices: deviceService.maxDevicesFromStatus(status),
      hmac_secret_ready: Boolean(hmacSecret),
    }, 201);
  }

  if (method === 'DELETE' && path.startsWith('/api/app/devices/')) {
    const deviceId = normalizeDeviceId(decodeURIComponent(path.slice('/api/app/devices/'.length)));
    const brandId = normalizeDeviceBrandId(url.searchParams.get('brand_id'));
    if (!deviceId) return json({ message: 'Choose a valid device.', code: 'invalid_device_id' }, 400);
    if (!brandId) return json({ message: 'brand_id is required.', code: 'missing_brand_id' }, 400);
    if (!ownsBrand(brandId)) {
      return json({ message: 'This brand does not belong to this account.', code: 'brand_not_allowed' }, 403);
    }
    const deactivated = await deviceService.deactivateClientDevice(env, { clientId, brandId, deviceId });
    let removed = false;
    try {
      const result = await deviceService.deactivateDeviceRule(env, { userId: clientId, brandId, deviceId });
      removed = result?.removed === true;
    } catch (error) {
      return json({ message: 'The device could not be deactivated.', code: errorCode(deviceService, error) }, 503);
    }
    return json({
      ok: true,
      device_id: deviceId,
      brand_id: brandId,
      removed,
      deactivated: deactivated.ok === true,
    });
  }

  if (method === 'GET' && path === '/api/app/device-config') {
    const brandId = normalizeDeviceBrandId(url.searchParams.get('brand_id'));
    const deviceId = normalizeDeviceId(url.searchParams.get('device_id'));
    if (!brandId) return json({ message: 'brand_id is required.', code: 'missing_brand_id' }, 400);
    if (!deviceId) return json({ message: 'device_id is required.', code: 'missing_device_id' }, 400);
    const brandOwned = ownsBrand(brandId);
    let row = null;
    let foreign = false;
    if (brandOwned) {
      try {
        row = await deviceService.findDeviceRule(env, { userId: clientId, brandId, deviceId });
      } catch (error) {
        return json({ message: 'Unable to read the device rule.', code: errorCode(deviceService, error) }, 503);
      }
      if (row && String(row.user_id || '').toLowerCase() !== clientId.toLowerCase()) {
        foreign = true;
        row = null;
      }
    }
    const access = authorizeDeviceConfig({ auth, brandOwned, row, foreign });
    if (!access.ok) {
      const message = access.error === 'device_not_owned'
        ? 'This device belongs to another client.'
        : (access.error === 'device_not_found' ? DEVICE_NOT_FOUND_MESSAGE : 'You do not have access to this brand.');
      return json({ message, code: access.error }, access.status);
    }

    const user = await auth.record.getUser();
    const hmacSecret = isHmacSecret(user?.hmacSecret)
      ? user.hmacSecret
      : await deviceService.ensureClientHmacSecret({
        env,
        record: auth.record,
        email,
        clientId,
        telegramChatId: String(auth?.payload?.telegram_chat_id || ''),
      });

    return json(buildDeviceConfigPayload({
      row,
      rule: smsRuleForCountry(sms.rules, row.country) || {},
      endpoints: clientEndpoints(env),
      hmacSecret,
    }));
  }

  return json({ message: 'Not found.', code: 'not_found' }, 404);
}

export default { handleAppRoutes };

