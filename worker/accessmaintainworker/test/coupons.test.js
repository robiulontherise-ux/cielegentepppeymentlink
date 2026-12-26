import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commissionAmount,
  couponRecordView,
  discountAmount,
  influencerTotals,
  payableAmount,
  validateCouponCode,
  validateCouponRecord,
} from '../src/coupons.js';

function coupon(overrides = {}) {
  return {
    id: 'coupon-1',
    code: 'SAVE10',
    influencer_email: 'inf@example.com',
    discount_pct: 10,
    commission_pct: 40,
    max_uses: 10,
    used_count: 2,
    status: 'active',
    valid_from: new Date(Date.now() - 86400000).toISOString(),
    valid_until: '',
    ...overrides,
  };
}

test('coupon codes are uppercase alphanumeric/hyphen only', () => {
  assert.deepEqual(validateCouponCode(' save-10 '), { ok: true, error: '', code: 'SAVE-10' });
  assert.equal(validateCouponCode('ab').error, 'invalid_code');
  assert.equal(validateCouponCode('bad code').error, 'invalid_code');
  assert.equal(validateCouponCode('').error, 'invalid_code');
});

test('10% buyer discount and 40% influencer commission are computed server-side', () => {
  assert.equal(discountAmount(1000, 10), 100);
  assert.equal(payableAmount(1000, 10), 900);
  assert.equal(commissionAmount(900, 40), 360);
  // Money is rounded to 2 decimals, never more.
  assert.equal(discountAmount(999.99, 10), 100);
  assert.equal(commissionAmount(899.99, 40), 360);
});

test('a NULL max_uses blocks the coupon until an admin sets a quota', () => {
  const result = validateCouponRecord(coupon({ max_uses: null }), { amount: 1000 });
  assert.equal(result.valid, false);
  assert.equal(result.error, 'quota_not_set');
  assert.equal(couponRecordView(coupon({ max_uses: null })).remaining_uses, 0);
});

test('exhausted, paused, expired and zero-quota coupons are rejected', () => {
  assert.equal(validateCouponRecord(coupon({ used_count: 10 }), { amount: 1000 }).error, 'coupon_exhausted');
  assert.equal(validateCouponRecord(coupon({ status: 'paused' }), { amount: 1000 }).error, 'coupon_inactive');
  assert.equal(validateCouponRecord(coupon({ max_uses: 0 }), { amount: 1000 }).error, 'coupon_blocked');
  assert.equal(
    validateCouponRecord(coupon({ valid_until: new Date(Date.now() - 1000).toISOString() }), { amount: 1000 }).error,
    'coupon_expired',
  );
  assert.equal(validateCouponRecord(null, { amount: 1000 }).error, 'coupon_not_found');
});

test('a valid coupon returns the discount, payable amount and commission percent', () => {
  const result = validateCouponRecord(coupon(), { amount: 2000 });
  assert.equal(result.ok, true);
  assert.equal(result.valid, true);
  assert.equal(result.discount_amount, 200);
  assert.equal(result.payable_amount, 1800);
  assert.equal(result.commission_pct, 40);
  assert.equal(result.coupon.remaining_uses, 8);
});

test('influencer totals aggregate buyers, sales and commission', () => {
  const totals = influencerTotals(
    [coupon({ used_count: 3 }), coupon({ id: 'coupon-2', code: 'SAVE20', max_uses: 5, used_count: 1 })],
    [
      { gross_amount: 1000, net_paid_amount: 900, commission_amount: 360 },
      { gross_amount: 500, net_paid_amount: 450, commission_amount: 180 },
    ],
  );
  assert.equal(totals.buyers, 2);
  assert.equal(totals.gross_sales, 1500);
  assert.equal(totals.net_sales, 1350);
  assert.equal(totals.commission_earned, 540);
  assert.equal(totals.used_count, 4);
  assert.equal(totals.remaining_uses, 11);
});
