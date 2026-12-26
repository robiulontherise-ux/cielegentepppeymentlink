// Personal MFS device bridge: `ClientMfsObject` max-2-per-brand enforcement plus the
// HMAC-signed `/internal/mfs/*` routes authworker uses through the CHECKOUT_WORKER binding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';
import {
  createClientMfsState,
  registerDevice,
  removeDevice,
  MAX_DEVICES_PER_BRAND,
} from '../src/client-mfs-core.js';
import { mfsDeviceSignatureText } from '../../shared/mfsDevice.js';

const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const BRAND_ID = '22222222-2222-4222-8222-222222222222';

function stamp(offsetSeconds = 0) {
  return String(Math.floor(Date.now() / 1000) + offsetSeconds);
}

function sign(action, deviceId, ts) {
  return createHmac('sha256', HMAC_SECRET)
    .update(mfsDeviceSignatureText(action, CLIENT_ID, BRAND_ID, deviceId, ts))
    .digest('hex');
}

function makeEnv(result = {}) {
  const calls = [];
  const stub = {
    async registerDeviceTrusted(payload) {
      calls.push({ method: 'registerDeviceTrusted', payload });
      return { ok: true, device_id: payload.deviceId, numbers: 0, max_devices: MAX_DEVICES_PER_BRAND, ...result.register };
    },
    async deactivateDevice(payload) {
      calls.push({ method: 'deactivateDevice', payload });
      return { ok: true, device_id: payload.deviceId, removed: true, max_devices: MAX_DEVICES_PER_BRAND, ...result.deactivate };
    },
    async status(payload) {
      calls.push({ method: 'status', payload });
      return {
        ok: true,
        online: true,
        last_heartbeat_at: 1700000000000,
        devices: [{ device_id: 'Phone-1', online: true, last_heartbeat_at: 1700000000000, numbers: [] }],
        pending_invoices: 0,
        max_devices: MAX_DEVICES_PER_BRAND,
        ...result.status,
      };
    },
  };
  return {
    calls,
    env: {
      HMAC_SECRET,
      CLIENT_MFS_OBJECT: {
        idFromName: (name) => {
          assert.equal(name, CLIENT_ID);
          return name;
        },
        get: () => stub,
      },
    },
  };
}

test('ClientMfsObject keeps a hard limit of 2 devices per brand', () => {
  assert.equal(MAX_DEVICES_PER_BRAND, 2);
  let state = createClientMfsState();
  for (const deviceId of ['Phone-1', 'Phone-2']) {
    const result = registerDevice(state, { brandId: BRAND_ID, deviceId }, Date.now());
    assert.equal(result.ok, true);
    state = result.state;
  }
  const third = registerDevice(state, { brandId: BRAND_ID, deviceId: 'Phone-3' }, Date.now());
  assert.equal(third.ok, false);
  assert.equal(third.error, 'device_limit_reached');

  // A different brand has its own two slots.
  const otherBrand = registerDevice(state, { brandId: 'brand-two', deviceId: 'Phone-3' }, Date.now());
  assert.equal(otherBrand.ok, true);
});

test('removeDevice frees a slot and is idempotent', () => {
  let state = createClientMfsState();
  for (const deviceId of ['Phone-1', 'Phone-2']) {
    state = registerDevice(state, { brandId: BRAND_ID, deviceId }, Date.now()).state;
  }
  const removed = removeDevice(state, { brandId: BRAND_ID, deviceId: 'Phone-1' }, Date.now());
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  assert.deepEqual(Object.keys(removed.state.brands[BRAND_ID].devices), ['Phone-2']);

  const again = removeDevice(removed.state, { brandId: BRAND_ID, deviceId: 'Phone-1' }, Date.now());
  assert.equal(again.ok, true);
  assert.equal(again.removed, false);

  const reused = registerDevice(removed.state, { brandId: BRAND_ID, deviceId: 'Phone-3' }, Date.now());
  assert.equal(reused.ok, true);
});


test('/internal/mfs/device rejects an unsigned request', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/mfs/device', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'register', client_id: CLIENT_ID, brand_id: BRAND_ID, device_id: 'Phone-1' }),
    }),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_signature');
});

test('/internal/mfs/device rejects an expired signature', async () => {
  const { env } = makeEnv();
  const old = stamp(-1000);
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/mfs/device', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-access-ts': old,
        'x-access-signature': sign('register', 'Phone-1', old),
      },
      body: JSON.stringify({ action: 'register', client_id: CLIENT_ID, brand_id: BRAND_ID, device_id: 'Phone-1' }),
    }),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'expired_signature');
});

test('a signed register reaches ClientMfsObject.registerDeviceTrusted', async () => {
  const { env, calls } = makeEnv();
  const ts = stamp();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/mfs/device', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-access-ts': ts,
        'x-access-signature': sign('register', 'Phone-1', ts),
      },
      body: JSON.stringify({
        action: 'register',
        client_id: CLIENT_ID,
        brand_id: BRAND_ID,
        device_id: 'Phone-1',
        numbers: [{ number: '01700000000', provider: 'bkash' }],
      }),
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.max_devices, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'registerDeviceTrusted');
  assert.equal(calls[0].payload.deviceId, 'Phone-1');
  assert.equal(calls[0].payload.numbers.length, 1);
  assert.equal(calls[0].payload.numbers[0].number, '01700000000');
  assert.equal(calls[0].payload.numbers[0].provider, 'bkash');
});

test('a device_limit_reached result answers 409', async () => {
  const { env } = makeEnv({ register: { ok: false, error: 'device_limit_reached' } });
  const ts = stamp();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/mfs/device', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-access-ts': ts,
        'x-access-signature': sign('register', 'Phone-3', ts),
      },
      body: JSON.stringify({ action: 'register', client_id: CLIENT_ID, brand_id: BRAND_ID, device_id: 'Phone-3' }),
    }),
    env,
  );
  assert.equal(response.status, 409);
  const json = await response.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, 'device_limit_reached');
});

test('a signed status GET returns the live heartbeat devices', async () => {
  const { env, calls } = makeEnv();
  const ts = stamp();
  const query = new URLSearchParams({ client_id: CLIENT_ID, brand_id: BRAND_ID }).toString();
  const response = await handleRequest(
    new Request(`https://checkout.socialagent.site/internal/mfs/status?${query}`, {
      headers: { 'x-access-ts': ts, 'x-access-signature': sign('status', '', ts) },
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.max_devices, 2);
  assert.equal(json.devices[0].device_id, 'Phone-1');
  assert.equal(json.online, true);
  assert.equal(calls[0].method, 'status');
  assert.equal(calls[0].payload.brandId, BRAND_ID);
});

test('a signed deactivate removes the device', async () => {
  const { env, calls } = makeEnv();
  const ts = stamp();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/mfs/device', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-access-ts': ts,
        'x-access-signature': sign('deactivate', 'Phone-1', ts),
      },
      body: JSON.stringify({ action: 'deactivate', client_id: CLIENT_ID, brand_id: BRAND_ID, device_id: 'Phone-1' }),
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.removed, true);
  assert.equal(calls[0].method, 'deactivateDevice');
});

