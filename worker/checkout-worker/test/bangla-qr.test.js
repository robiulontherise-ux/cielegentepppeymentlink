// Personal / Business Bangla QR: CellFin limits, Unlimited business QR and the
// before-scan 10-minute number lock (duplicate blocked, expired after 10 minutes).
//
//   cd worker && node --test checkout-worker/test/bangla-qr.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import { handleRequest } from '../src/index.js';
import {
  acquireQrLock,
  createClientMfsState,
  readQrLock,
  releaseQrLock,
} from '../src/client-mfs-core.js';
import {
  BANGLA_QR_LOCK_MS,
  publicBanglaQrConfig,
  resolveQrLimits,
} from '../../shared/banglaQr.js';
import { BASE, BRAND, makeEnv } from './fixtures.js';

function qrConfigDoc(overrides = {}) {
  return {
    personal_bangla_qr: {
      enabled: true,
      qr_image_url: 'https://site-assets.socialagent.site/bangla-qr/personal.png',
      limit_source: 'cellfin',
      ...(overrides.personal_bangla_qr || {}),
    },
    business_bangla_qr: {
      enabled: true,
      qr_image_url: 'https://site-assets.socialagent.site/bangla-qr/business.png',
      ...(overrides.business_bangla_qr || {}),
    },
  };
}

function makeLockStub() {
  let state = createClientMfsState();
  const calls = { lock: [], release: [] };
  return {
    calls,
    state: () => state,
    async lockQrNumber(args) {
      calls.lock.push(args);
      const result = acquireQrLock(state, args);
      if (result.ok) state = result.state;
      return { ok: result.ok, error: result.error || '', duplicate: result.duplicate === true, lock: result.lock || null };
    },
    async releaseQrNumber(args) {
      calls.release.push(args);
      const result = releaseQrLock(state, args);
      if (result.ok) state = result.state;
      return { ok: result.ok, error: result.error || '' };
    },
    async qrLockStatus(args) {
      const lock = readQrLock(state, args, Date.now());
      return { ok: true, locked: Boolean(lock), lock };
    },
  };
}

test('CellFin personal limits are 30,000/20 daily and 100,000/50 monthly; business is Unlimited', () => {
  const cellfin = resolveQrLimits({ qrType: 'personal_bangla_qr', limitSource: 'cellfin' });
  assert.deepEqual(cellfin, {
    unlimited: false,
    limit_source: 'cellfin',
    daily_amount_limit: 30000,
    daily_count_limit: 20,
    monthly_amount_limit: 100000,
    monthly_count_limit: 50,
  });
  const nagad = resolveQrLimits({ qrType: 'personal_bangla_qr', limitSource: 'nagad' });
  assert.equal(nagad.daily_amount_limit, 50000);
  assert.equal(nagad.monthly_count_limit, 250);

  const business = resolveQrLimits({ qrType: 'business_bangla_qr' });
  assert.equal(business.unlimited, true);
  assert.equal(business.daily_amount_limit, 0);
  assert.equal(business.monthly_amount_limit, 0);

  const custom = resolveQrLimits({
    qrType: 'personal_bangla_qr', limitSource: 'custom',
    custom: { daily_amount_limit: 1234, daily_count_limit: 5, monthly_amount_limit: 9999, monthly_count_limit: 9 },
  });
  assert.equal(custom.daily_amount_limit, 1234);
  assert.equal(custom.monthly_count_limit, 9);
});

test('the 10-minute lock blocks a duplicate, expires after 10 minutes and can be cancelled', () => {
  let state = createClientMfsState();
  const start = Date.now();
  const first = acquireQrLock(state, {
    brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001', amount: 100, now: start,
  });
  assert.equal(first.ok, true);
  assert.equal(first.lock.locked_until - first.lock.created_at, BANGLA_QR_LOCK_MS);
  state = first.state;

  const duplicate = acquireQrLock(state, {
    brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001', amount: 100, now: start + 60 * 1000,
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error, 'number_locked');
  assert.equal(duplicate.duplicate, true);

  const expired = acquireQrLock(state, {
    brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001', amount: 100, now: start + 10 * 60 * 1000 + 1,
  });
  assert.equal(expired.ok, true);
  assert.equal(expired.lock.amount, 100);

  const released = releaseQrLock(state, { brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001' });
  assert.equal(released.ok, true);
  assert.equal(readQrLock(released.state, { brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001' }, start), null);
});

test('GET /api/bangla-qr/config exposes only enabled types and enabled MFS logos', async () => {
  const env = makeEnv({ records: { [`bangla_qr:${BRAND}`]: qrConfigDoc() } });
  const response = await handleRequest(new Request(`${BASE}/api/bangla-qr/config?brand=${BRAND}`), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  const personal = body.types.find((entry) => entry.type === 'personal_bangla_qr');
  const business = body.types.find((entry) => entry.type === 'business_bangla_qr');
  assert.equal(personal.enabled, true);
  assert.equal(personal.limits.daily_amount_limit, 30000);
  assert.equal(personal.limits.daily_count_limit, 20);
  assert.equal(personal.copy_address, false);
  assert.equal(personal.download_qr, true);
  assert.equal(business.limits.unlimited, true);
  assert.equal(business.limits.daily_amount_limit, 0);
  // The QR screen shows the client's enabled wallet logos (7 first-phase wallets ON).
  assert.equal(body.mfs_providers.length, 7);
  assert.ok(body.mfs_providers.every((entry) => entry.provider));
  assert.equal(body.lock_minutes, 10);
});

test('publicBanglaQrConfig hides a type with no uploaded QR', () => {
  const publicView = publicBanglaQrConfig(qrConfigDoc({ business_bangla_qr: { qr_image_url: '' } }));
  const business = publicView.types.find((entry) => entry.type === 'business_bangla_qr');
  assert.equal(business.enabled, false);
});

test('POST /api/bangla-qr/lock locks the sender number; a duplicate is 409; release frees it', async () => {
  const mfs = makeLockStub();
  const env = makeEnv({ records: { [`bangla_qr:${BRAND}`]: qrConfigDoc() }, mfs });
  const payload = {
    brand_unique_code: BRAND,
    qr_type: 'personal_bangla_qr',
    sender_number: '01700000001',
    amount: 250,
  };
  const first = await handleRequest(new Request(`${BASE}/api/bangla-qr/lock`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  }), env);
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.qr_image_url, qrConfigDoc().personal_bangla_qr.qr_image_url);
  assert.equal(firstBody.limits.daily_amount_limit, 30000);

  const duplicate = await handleRequest(new Request(`${BASE}/api/bangla-qr/lock`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  }), env);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, 'number_locked');

  const released = await handleRequest(new Request(`${BASE}/api/bangla-qr/release`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  }), env);
  assert.equal(released.status, 200);

  const again = await handleRequest(new Request(`${BASE}/api/bangla-qr/lock`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  }), env);
  assert.equal(again.status, 201);
  assert.equal(mfs.calls.lock.length, 3);
});

test('a disabled QR type cannot be locked (404 qr_type_disabled)', async () => {
  const mfs = makeLockStub();
  const env = makeEnv({
    records: { [`bangla_qr:${BRAND}`]: qrConfigDoc({ business_bangla_qr: { enabled: false } }) },
    mfs,
  });
  const response = await handleRequest(new Request(`${BASE}/api/bangla-qr/lock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND, qr_type: 'business_bangla_qr', sender_number: '01700000002', amount: 100 }),
  }), env);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'qr_type_disabled');
});

