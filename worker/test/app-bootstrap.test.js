// `/api/app/*` — App Bootstrap messages, the 2-device limit and device-config authorization.
//
// The Neon / Durable Object bridge is injected, so these tests exercise the real router
// (auth gate, ownership checks, validation, status codes) without a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAppRoutes } from '../src/app/routes.js';
import {
  NO_BRAND_MESSAGE,
  NO_DEVICE_MESSAGE,
  buildBootstrapMessage,
  buildBootstrapPayload,
  mergeDevices,
} from '../src/app/bootstrap.js';

const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const BRAND_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CLIENT_ID = '33333333-3333-4333-8333-333333333333';
const HMAC_SECRET = 'whsec_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('the bootstrap payload carries the live MFS provider config + amount/count numbers', () => {
  const devices = mergeDevices(
    [{ brand_id: BRAND_ID, device_id: 'Walton-Primo', country: 'Bangladesh' }],
    {
      [BRAND_ID]: {
        devices: [{
          device_id: 'Walton-Primo',
          online: true,
          last_heartbeat_at: 1,
          numbers: [{
            number: '01700000001',
            provider: 'bkash',
            slot: 1,
            active: true,
            limit_reached: false,
            daily_amount_limit: 50000,
            daily_count_limit: 100,
            monthly_amount_limit: 300000,
            monthly_count_limit: 250,
            daily_amount_used: 1250,
            daily_count_used: 3,
            monthly_amount_used: 9000,
            monthly_count_used: 12,
          }],
        }],
      },
    },
  );
  const payload = buildBootstrapPayload({
    brands: [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }],
    devices,
    mfsProviders: { providers: [{ provider: 'bkash', enabled: true }], enabled_ids: ['bkash'] },
  });
  assert.equal(payload.mfs_providers.enabled_ids[0], 'bkash');
  const number = payload.devices[0].numbers[0];
  assert.equal(number.number, '01700000001');
  assert.equal(number.active, true);
  assert.equal(number.slot, 1);
  assert.equal(number.daily_amount_used, 1250);
  assert.equal(number.daily_count_used, 3);
  assert.equal(number.monthly_count_limit, 250);
  // Legacy mirrors stay available for the Android app.
  assert.equal(number.daily_limit, 100);
  assert.equal(number.daily_used, 3);
});

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function makeDeps({ auth = null, brands = [], deviceService } = {}) {
  return {
    json: jsonResponse,
    readJson: async (request) => {
      try {
        return await request.json();
      } catch {
        return {};
      }
    },
    getAuthenticatedSession: async () => auth,
    listBrands: async () => brands,
    deviceService,
  };
}

function makeAuth(clientId = CLIENT_ID) {
  return {
    payload: { client_id: clientId, sub: 'owner@example.com', telegram_chat_id: '' },
    record: {
      async getUser() {
        return { hmacSecret: HMAC_SECRET, profileId: clientId };
      },
    },
  };
}

function makeDeviceService({
  rows = [],
  statuses = {},
  register = { ok: true, status: 200 },
  rule = null,
} = {}) {
  const calls = [];
  return {
    calls,
    async listDeviceRules() {
      return rows;
    },
    async listDevices() {
      return mergeDevices(rows.map((row) => ({ ...row, device_id: row.device_name })), statuses);
    },
    async ensureClientHmacSecret() {
      return HMAC_SECRET;
    },
    async registerClientDevice(env, payload) {
      calls.push({ method: 'register', payload });
      return register;
    },
    async deactivateClientDevice(env, payload) {
      calls.push({ method: 'deactivate', payload });
      return { ok: true, status: 200 };
    },
    async upsertDeviceRule(env, payload) {
      calls.push({ method: 'upsert', payload });
      return { rule: {}, status: {} };
    },
    async deactivateDeviceRule() {
      return { removed: true };
    },
    async findDeviceRule() {
      return rule;
    },
    async readBrandDeviceStatus() {
      return null;
    },
    maxDevicesFromStatus: () => 2,
    deviceDbError: () => 'db_error',
  };
}

function request(path, { method = 'GET', body = null } = {}) {
  return new Request(`https://socialagent.site${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
}

const ENV = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: { async get() { return null; } } };

test('bootstrap messages: no_brand, then no_device, then ok', () => {
  assert.deepEqual(buildBootstrapMessage({ brandCount: 0, deviceCount: 0 }), {
    message_code: 'no_brand',
    message: NO_BRAND_MESSAGE,
  });
  assert.deepEqual(buildBootstrapMessage({ brandCount: 1, deviceCount: 0 }), {
    message_code: 'no_device',
    message: NO_DEVICE_MESSAGE,
  });
  assert.deepEqual(buildBootstrapMessage({ brandCount: 1, deviceCount: 2 }), {
    message_code: 'ok',
    message: '',
  });
  assert.match(NO_BRAND_MESSAGE, /ব্র্যান্ড তৈরি করেননি/);
  assert.match(NO_DEVICE_MESSAGE, /ডিভাইস অ্যাড করেননি/);
});

test('bootstrap answers 401 without a session', async () => {
  const response = await handleAppRoutes(
    request('/api/app/bootstrap'),
    ENV,
    makeDeps({ auth: null, deviceService: makeDeviceService() }),
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'unauthorized');
});

test('bootstrap returns no_brand when the client has no Brand yet', async () => {
  const response = await handleAppRoutes(
    request('/api/app/bootstrap'),
    ENV,
    makeDeps({ auth: makeAuth(), brands: [], deviceService: makeDeviceService() }),
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.deepEqual(json.brands, []);
  assert.deepEqual(json.devices, []);
  assert.equal(json.message_code, 'no_brand');
  assert.equal(json.message, NO_BRAND_MESSAGE);
  assert.equal(json.sms_rules.countries.Bangladesh.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
});

test('bootstrap returns no_device when a Brand exists but no device is registered', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const response = await handleAppRoutes(
    request('/api/app/bootstrap'),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService() }),
  );
  const json = await response.json();
  assert.equal(json.brands.length, 1);
  assert.equal(json.brands[0].brand_unique_code, '1-000001');
  assert.equal(json.devices.length, 0);
  assert.equal(json.message_code, 'no_device');
});

test('bootstrap lists every device of every brand with its live heartbeat state', async () => {
  const brands = [
    { id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' },
    { id: 'brand-two', name: 'Second Brand', brand_unique_code: '2-000002' },
  ];
  const rows = [
    { brand_id: BRAND_ID, device_name: 'Phone-1', country: 'Bangladesh' },
    { brand_id: BRAND_ID, device_name: 'Phone-2', country: 'Bangladesh' },
  ];
  const statuses = {
    [BRAND_ID]: {
      devices: [
        { device_id: 'Phone-1', online: true, last_heartbeat_at: 1700000000000, numbers: [{ number: '01700000000', provider: 'bkash' }] },
        { device_id: 'Phone-2', online: false, last_heartbeat_at: 0, numbers: [] },
      ],
    },
  };
  const response = await handleAppRoutes(
    request('/api/app/bootstrap'),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService({ rows, statuses }) }),
  );
  const json = await response.json();
  assert.equal(json.brands.length, 2);
  assert.equal(json.devices.length, 2);
  assert.equal(json.message_code, 'ok');
  assert.equal(json.devices[0].device_id, 'Phone-1');
  assert.equal(json.devices[0].online, true);
  assert.equal(json.devices[0].last_heartbeat_at, 1700000000000);
  assert.equal(json.devices[0].numbers[0].number, '01700000000');
  assert.equal(json.devices[1].online, false);
});

test('a third device on the same brand answers 409 device_limit_reached', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const rows = [
    { brand_id: BRAND_ID, device_name: 'Phone-1' },
    { brand_id: BRAND_ID, device_name: 'Phone-2' },
  ];
  const deviceService = makeDeviceService({ rows });
  const response = await handleAppRoutes(
    request('/api/app/devices', {
      method: 'POST',
      body: { brand_id: BRAND_ID, device_id: 'Phone-3', country: 'Bangladesh' },
    }),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService }),
  );
  assert.equal(response.status, 409);
  const json = await response.json();
  assert.equal(json.code, 'device_limit_reached');
  assert.match(json.message, /সর্বোচ্চ ২টি/);
  assert.equal(deviceService.calls.length, 0);
});

test('registering a device copies the Bangladesh rule into Neon and the Durable Object', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const deviceService = makeDeviceService({ rows: [] });
  const response = await handleAppRoutes(
    request('/api/app/devices', {
      method: 'POST',
      body: { brand_id: BRAND_ID, device_id: 'Walton Primo', country: 'Bangladesh' },
    }),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService }),
  );
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.device.device_id, 'Walton-Primo');
  assert.equal(json.device.country, 'Bangladesh');
  assert.equal(json.max_devices, 2);

  const register = deviceService.calls.find((call) => call.method === 'register');
  assert.equal(register.payload.deviceId, 'Walton-Primo');
  const upsert = deviceService.calls.find((call) => call.method === 'upsert');
  assert.equal(upsert.payload.userId, CLIENT_ID);
  assert.equal(upsert.payload.brandId, BRAND_ID);
  assert.equal(upsert.payload.country, 'Bangladesh');
  assert.equal(upsert.payload.rule.sender_number, 'bKash | NAGAD | 16216 | upay | Rocket');
  assert.equal(upsert.payload.rule.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
  assert.equal(upsert.payload.rule.anon_key, '');
});

test('a device of a brand the client does not own answers 403', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const response = await handleAppRoutes(
    request('/api/app/devices', {
      method: 'POST',
      body: { brand_id: 'not-my-brand', device_id: 'Phone-1', country: 'Bangladesh' },
    }),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService() }),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'brand_not_allowed');
});

test('device-config answers 401 without a JWT', async () => {
  const response = await handleAppRoutes(
    request(`/api/app/device-config?brand_id=${BRAND_ID}&device_id=Phone-1`),
    ENV,
    makeDeps({ auth: null, brands: [{ id: BRAND_ID, name: 'Demo Brand' }], deviceService: makeDeviceService() }),
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'unauthorized');
});

test('device-config answers 403 for another client\'s device', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const rule = { user_id: OTHER_CLIENT_ID, device_name: 'Phone-1', brand_id: BRAND_ID, country: 'Bangladesh' };
  const response = await handleAppRoutes(
    request(`/api/app/device-config?brand_id=${BRAND_ID}&device_id=Phone-1`),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService({ rule }) }),
  );
  assert.equal(response.status, 403);
  const json = await response.json();
  assert.equal(json.code, 'device_not_owned');
  assert.equal(JSON.stringify(json).includes(HMAC_SECRET), false);
});

test('device-config answers 404 for a device that is not registered yet', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const response = await handleAppRoutes(
    request(`/api/app/device-config?brand_id=${BRAND_ID}&device_id=Phone-9`),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService({ rule: null }) }),
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'device_not_found');
});

test('device-config returns the caller\'s own rule + hmac_secret on the live webhook', async () => {
  const brands = [{ id: BRAND_ID, name: 'Demo Brand', brand_unique_code: '1-000001' }];
  const rule = {
    user_id: CLIENT_ID,
    device_name: 'Phone-1',
    brand_id: BRAND_ID,
    country: 'Bangladesh',
    sender_number: 'bKash | NAGAD',
    text_filter: '(?i)(?:TrxID|TxnID)\\s*[:\\s]\\s*([A-Z0-9]+)',
    headers: '{"Content-Type":"application/json"}',
    json_payload_template: '{"from":"%from%"}',
    webhook_url: 'https://checkout.socialagent.site/api/sms-forwarder',
    webhook_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder',
    heartbeat_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat',
  };
  const response = await handleAppRoutes(
    request(`/api/app/device-config?brand_id=${BRAND_ID}&device_id=Phone-1`),
    ENV,
    makeDeps({ auth: makeAuth(), brands, deviceService: makeDeviceService({ rule }) }),
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.device_id, 'Phone-1');
  assert.equal(json.brand_id, BRAND_ID);
  assert.equal(json.country, 'Bangladesh');
  assert.equal(json.webhook_url, 'https://checkout.socialagent.site/api/sms-forwarder');
  assert.equal(json.heartbeat_ws_url, 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat');
  assert.equal(json.ws_url, 'wss://checkout.socialagent.site/ws/mfs');
  assert.equal(json.hmac_secret, HMAC_SECRET);
});

