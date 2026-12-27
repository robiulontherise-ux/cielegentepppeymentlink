// Influencer coupon KV mirror + global coupon-box switch (`platform:billing-settings`).
// Pure helpers + fake KV — no Cloudflare runtime, no Neon.
//
//   node --test test/influencer-coupons.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BILLING_SETTINGS_KV_KEY,
  couponMirrorKey,
  incrementCouponMirrorUsage,
  normalizeBillingSettings,
  readBillingSettings,
  readCouponMirror,
  saveBillingSettings,
  validateCouponTerms,
  validateMirrorCoupon,
  writeCouponMirror,
} from '../shared/influencerCoupons.js';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv(seed = {}) {
  return { SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(seed) };
}

const COUPON = {
  code: 'SAVE10',
  influencer_email: 'Affiliate@Example.com',
  discount_pct: 10,
  commission_pct: 40,
  max_uses: 5,
  used_count: 1,
  status: 'active',
};

test('coupon:{CODE} mirror key is uppercase and rejects a bad code', () => {
  assert.equal(couponMirrorKey(' save10 '), 'coupon:SAVE10');
  assert.equal(couponMirrorKey('no'), '');
  assert.equal(couponMirrorKey('<script>'), '');
});

test('writeCouponMirror stores a normalized record and readCouponMirror reads it back', async () => {
  const env = makeEnv();
  const written = await writeCouponMirror(env, COUPON);
  assert.equal(written.ok, true);
  assert.equal(written.coupon.influencer_email, 'affiliate@example.com');

  const stored = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get('coupon:SAVE10'));
  assert.equal(stored.discount_pct, 10);
  assert.equal(stored.commission_pct, 40);
  assert.equal(stored.max_uses, 5);
  assert.equal(stored.used_count, 1);

  const read = await readCouponMirror(env, 'save10');
  assert.equal(read.code, 'SAVE10');
  assert.equal(read.remaining_uses, undefined); // raw record, the validator adds it
});

test('incrementCouponMirrorUsage bumps used_count once and keeps conversions', async () => {
  const env = makeEnv();
  await writeCouponMirror(env, COUPON);
  const first = await incrementCouponMirrorUsage(env, 'SAVE10', { conversions: 2 });
  assert.equal(first.ok, true);
  assert.equal(first.coupon.used_count, 2);
  assert.equal(first.coupon.conversions, 2);

  const missing = await incrementCouponMirrorUsage(env, 'NOPE99');
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'coupon_not_found');
});

test('validateMirrorCoupon enforces status, expiry, quota and amount', async () => {
  const now = Date.parse('2026-12-27T00:00:00.000Z');
  const base = { ...COUPON, used_count: 0 };

  const ok = validateMirrorCoupon(base, { amount: 1000, now });
  assert.equal(ok.valid, true);
  assert.equal(ok.discount_amount, 100);
  assert.equal(ok.payable_amount, 900);
  assert.equal(ok.remaining_uses, 5);

  assert.equal(validateMirrorCoupon({ ...base, status: 'paused' }, { amount: 1000, now }).error, 'coupon_inactive');
  assert.equal(
    validateMirrorCoupon({ ...base, expires_at: '2026-01-01T00:00:00.000Z' }, { amount: 1000, now }).error,
    'coupon_expired',
  );
  assert.equal(validateMirrorCoupon({ ...base, used_count: 5 }, { amount: 1000, now }).error, 'coupon_exhausted');
  assert.equal(validateMirrorCoupon({ ...base, max_uses: null }, { amount: 1000, now }).error, 'quota_not_set');
  assert.equal(validateMirrorCoupon({ ...base, max_uses: 0 }, { amount: 1000, now }).error, 'coupon_blocked');
  assert.equal(validateMirrorCoupon(base, { amount: 0, now }).error, 'invalid_amount');
  assert.equal(validateMirrorCoupon(null, { amount: 10, now }).error, 'coupon_not_found');
});

test('validateCouponTerms rejects discount_pct + commission_pct above 100', () => {
  assert.equal(validateCouponTerms({ discount_pct: 10, commission_pct: 40 }).ok, true);
  assert.equal(validateCouponTerms({ discount_pct: 60, commission_pct: 40 }).ok, true);

  const over = validateCouponTerms({ discount_pct: 60, commission_pct: 41 });
  assert.equal(over.ok, false);
  assert.equal(over.error, 'pct_total_exceeds_100');

  assert.equal(validateCouponTerms({ discount_pct: -1, commission_pct: 10 }).error, 'invalid_discount_pct');
  assert.equal(validateCouponTerms({ discount_pct: 10, commission_pct: 'x' }).error, 'invalid_commission_pct');
  assert.equal(validateCouponTerms({ discount_pct: 10, commission_pct: 40, max_uses: 3 }).max_uses, 3);
  assert.equal(validateCouponTerms({ discount_pct: 10, commission_pct: 40, max_uses: null }).max_uses, null);
});

test('platform:billing-settings defaults ON and the toggle is persisted', async () => {
  const env = makeEnv();
  const fallback = await readBillingSettings(env);
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.settings.show_coupon_box, true);

  const off = await saveBillingSettings(env, { show_coupon_box: false });
  assert.equal(off.ok, true);
  assert.equal(off.settings.show_coupon_box, false);
  assert.ok(JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(BILLING_SETTINGS_KV_KEY)).show_coupon_box === false);

  const stored = await readBillingSettings(env);
  assert.equal(stored.source, 'kv');
  assert.equal(stored.settings.show_coupon_box, false);

  assert.equal(normalizeBillingSettings({ show_coupon_box: 'false' }).show_coupon_box, true);
  assert.equal(normalizeBillingSettings({ show_coupon_box: false }).show_coupon_box, false);
});
