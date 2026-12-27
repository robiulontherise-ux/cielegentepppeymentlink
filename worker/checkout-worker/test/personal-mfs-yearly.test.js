// Personal MFS vs Business Bangla QR — the exact rules the checkout, the dashboard and
// the Durable Object rely on:
//
//   * 7 MFS providers ON with their exact limits (see mfs-limits.test.js)
//   * Personal + Business Bangla QR both ON at once, ONE SMS forwarder
//   * the same sender number can never sit in `personal` and `business_qr` together
//   * Sender Number 10-minute live lock + Backup TrxID verification (both QR types)
//   * `business_qr` is Unlimited and NEVER counted in yearly_personal_mfs_total
//   * `personal` >= ৳3,00,000 -> one warning; >= ৳4,00,000 -> permanently disabled
//   * after the ৳4,00,000 lock only `personal` stops matching; business_qr keeps working
//   * service expiry / pause is `expires_at + expiry_extension_ms` from KV + DO (no Neon)
//
//   cd worker && node --test checkout-worker/test/personal-mfs-yearly.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PERSONAL_MFS_WARNING_LIMIT,
  PERSONAL_MFS_YEARLY_LIMIT,
  acquireQrLock,
  addPendingInvoice,
  consumeSms,
  createClientMfsState,
  personalMfsView,
  recordPersonalMfsPayment,
  releaseQrLock,
} from '../src/client-mfs-core.js';
import {
  methodGroupForQrType,
  normalizeBanglaQrConfig,
  publicBanglaQrConfig,
} from '../../shared/banglaQr.js';
import { applyExpiryExtension } from '../../shared/brandPause.js';
import { brandServiceView } from '../../shared/brandService.js';

const BRAND = '12-000012';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const MINUTE = 60 * 1000;

function brandOf(state) {
  return state.brands[BRAND];
}

function withPhoneInvoice(state, overrides = {}) {
  return addPendingInvoice(state, {
    brand_id: BRAND,
    invoice_no: 'PL-2026-0001',
    payable_amount: 100,
    created_at: NOW,
    verify_phone: true,
    provider: 'bkash',
    sender_phone: '01700000001',
    method_group: 'personal',
    ...overrides,
  }, NOW);
}

function withTrxInvoice(state, overrides = {}) {
  return addPendingInvoice(state, {
    brand_id: BRAND,
    invoice_no: 'PL-2026-0002',
    payable_amount: 100,
    created_at: NOW,
    verify_trx_id: true,
    method_group: 'personal',
    ...overrides,
  }, NOW);
}

// ---------- 1) method groups + both QR types ON together ----------

test('Personal + Business Bangla QR are two method groups and can both be ON', () => {
  assert.equal(methodGroupForQrType('personal_bangla_qr'), 'personal');
  assert.equal(methodGroupForQrType('business_bangla_qr'), 'business_qr');
  assert.equal(methodGroupForQrType('nope'), '');

  const config = normalizeBanglaQrConfig({
    personal_bangla_qr: { enabled: true, qr_image_url: 'https://cdn/p.png', limit_source: 'nagad' },
    business_bangla_qr: { enabled: true, qr_image_url: 'https://cdn/b.png', disclaimer_accepted: true },
  });
  assert.equal(config.personal_bangla_qr.enabled, true);
  assert.equal(config.personal_bangla_qr.method_group, 'personal');
  assert.equal(config.business_bangla_qr.enabled, true);
  assert.equal(config.business_bangla_qr.method_group, 'business_qr');
  // Business needs NO Trade License — only the disclaimer flag.
  assert.equal(config.business_bangla_qr.disclaimer_accepted, true);

  const view = publicBanglaQrConfig({
    personal_bangla_qr: { enabled: true, qr_image_url: 'https://cdn/p.png' },
    business_bangla_qr: { enabled: true, qr_image_url: 'https://cdn/b.png', disclaimer_accepted: true },
  });
  const business = view.types.find((entry) => entry.type === 'business_bangla_qr');
  assert.equal(business.method_group, 'business_qr');
  assert.equal(business.disclaimer_required, true);
  assert.equal(business.copy_address, false);
  assert.equal(business.download_qr, true);
  assert.equal(business.limits.unlimited, true);
});

// ---------- 2) duplicate number across the two groups ----------

test('the same sender number cannot be locked in personal AND business_qr at once', () => {
  let state = createClientMfsState();
  const personal = acquireQrLock(state, {
    brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001', amount: 100, now: NOW,
  });
  assert.equal(personal.ok, true);
  state = personal.state;

  const blocked = acquireQrLock(state, {
    brandId: BRAND, qrType: 'business_bangla_qr', senderNumber: '01700000001', amount: 100, now: NOW + MINUTE,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'number_in_other_group');
  assert.equal(blocked.duplicate, true);

  // A different number is fine in the other group at the same time.
  const otherNumber = acquireQrLock(state, {
    brandId: BRAND, qrType: 'business_bangla_qr', senderNumber: '01700000002', amount: 100, now: NOW + MINUTE,
  });
  assert.equal(otherNumber.ok, true);

  // Releasing the personal lock frees the number for business_qr.
  const released = releaseQrLock(state, {
    brandId: BRAND, qrType: 'personal_bangla_qr', senderNumber: '01700000001',
  });
  assert.equal(released.ok, true);
  const nowBusiness = acquireQrLock(released.state, {
    brandId: BRAND, qrType: 'business_bangla_qr', senderNumber: '01700000001', amount: 100, now: NOW + 2 * MINUTE,
  });
  assert.equal(nowBusiness.ok, true);
});

// ---------- 3) Sender Number 10-min lock + Backup TrxID (personal & business) ----------

test('primary: sender_number + amount auto-matches inside the 10-minute live window', () => {
  const created = withPhoneInvoice(createClientMfsState());
  assert.equal(created.ok, true);

  const matched = consumeSms(created.state, {
    brandId: BRAND,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 100, trx_id: 'TXN1001' },
  }, NOW + 5 * MINUTE);
  assert.equal(matched.matched, true);
  assert.equal(matched.verify_mode, 'verify_phone');
  assert.equal(matched.invoice_no, 'PL-2026-0001');
});

test('primary lock expires after 10 minutes -> the same SMS no longer matches by phone', () => {
  const created = withPhoneInvoice(createClientMfsState());
  const late = consumeSms(created.state, {
    brandId: BRAND,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 100, trx_id: 'TXN1002' },
  }, NOW + 11 * MINUTE);
  assert.equal(late.matched, false);
  assert.equal(late.reason, 'no_matching_invoice');
});

test('backup: trx_id + amount still verifies a payment (personal and business_qr)', () => {
  for (const group of ['personal', 'business_qr']) {
    const created = withTrxInvoice(createClientMfsState(), {
      invoice_no: `PL-2026-1000-${group === 'personal' ? 'P' : 'B'}`,
      method_group: group,
    });
    const matched = consumeSms(created.state, {
      brandId: BRAND,
      sms: { provider: 'bkash', sender_phone: '01799999999', amount: 150, trx_id: 'TXN2001' },
    }, NOW + 20 * MINUTE);
    assert.equal(matched.matched, true, `${group} TrxID backup must match`);
    assert.equal(matched.verify_mode, 'verify_trx_id');
  }
});

// ---------- 4) yearly Personal MFS ledger ----------

test('business_qr never counts; personal ৳3,00,000 warns once and ৳4,00,000 permanently locks', () => {
  assert.equal(PERSONAL_MFS_WARNING_LIMIT, 300000);
  assert.equal(PERSONAL_MFS_YEARLY_LIMIT, 400000);

  let state = createClientMfsState();

  // Business Bangla QR (Unlimited) is NOT part of the yearly personal total.
  const business = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3000', amount: 900000, methodGroup: 'business_qr', now: NOW,
  });
  assert.equal(business.ok, true);
  assert.equal(business.counted, false);
  assert.equal(business.personal_mfs.yearly_personal_mfs_total, 0);
  state = business.state;

  // ৳1,50,000 personal -> no warning yet.
  let step = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3001', amount: 150000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(step.counted, true);
  assert.equal(step.warning, false);
  assert.equal(step.personal_mfs.yearly_personal_mfs_total, 150000);
  state = step.state;

  // Another ৳1,50,000 -> ৳3,00,000 exactly: ONE warning.
  step = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3002', amount: 150000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(step.warning, true);
  assert.equal(step.personal_mfs.warning, true);
  assert.equal(step.personal_mfs.yearly_personal_mfs_total, 300000);
  state = step.state;

  // A later personal payment never re-sends the alert.
  step = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3003', amount: 1000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(step.warning, false);
  state = step.state;

  // Crossing ৳4,00,000 permanently disables ONLY the personal method group.
  step = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3004', amount: 100000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(step.disabled, true);
  assert.equal(step.personal_mfs.permanently_disabled, true);
  assert.ok(step.personal_mfs.disabled_at);
  state = step.state;

  // Idempotent: the same invoice can never be counted twice.
  const again = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-3004', amount: 100000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(again.counted, false);
  assert.equal(again.personal_mfs.yearly_personal_mfs_total, 401000);

  // A new Dhaka year resets the total but NOT the permanent lock.
  const nextYear = Date.parse('2027-02-01T00:00:00.000Z');
  const view = personalMfsView(brandOf(again.state), nextYear);
  assert.equal(view.yearly_personal_mfs_total, 0);
  assert.equal(view.permanently_disabled, true);
  assert.equal(view.personal_disabled, true);
});

test('after ৳4,00,000 only personal invoices stop matching; business_qr keeps working', () => {
  let state = createClientMfsState();
  const locked = recordPersonalMfsPayment(state, {
    brandId: BRAND, invoiceNo: 'PL-2026-4000', amount: 400000, methodGroup: 'personal', now: NOW,
  });
  assert.equal(locked.disabled, true);
  state = locked.state;

  // A pending personal invoice is ignored.
  const personal = withPhoneInvoice(state, { invoice_no: 'PL-2026-4001', method_group: 'personal' });
  const personalSms = consumeSms(personal.state, {
    brandId: BRAND,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 100, trx_id: 'TXN4001' },
  }, NOW + MINUTE);
  assert.equal(personalSms.matched, false);
  assert.equal(personalSms.reason, 'no_matching_invoice');

  // A business_qr invoice on the SAME forwarder still matches.
  const business = withPhoneInvoice(state, {
    invoice_no: 'PL-2026-4002',
    method_group: 'business_qr',
    sender_phone: '01700000002',
  });
  const businessSms = consumeSms(business.state, {
    brandId: BRAND,
    sms: { provider: 'bkash', sender_phone: '01700000002', amount: 100, trx_id: 'TXN4002' },
  }, NOW + MINUTE);
  assert.equal(businessSms.matched, true);
  assert.equal(businessSms.invoice_no, 'PL-2026-4002');
});


// ---------- 5) KV + DO effective expiry (never Neon) ----------

test('effective service expiry = expires_at + expiry_extension_ms from KV + DO only', () => {
  const expiry = '2027-01-01T00:00:00.000Z';
  const extension = 3 * 60 * MINUTE; // a 3-hour Pause/Unpause window
  assert.equal(
    applyExpiryExtension(expiry, extension),
    new Date(Date.parse(expiry) + extension).toISOString(),
  );

  const view = brandServiceView({
    brandId: BRAND,
    brand: {
      brand_unique_code: BRAND,
      status: 'on',
      website_service_expires_at: expiry,
    },
    pause: { payment_paused: false, expiry_extension_ms: extension },
    now: Date.parse('2026-12-24T00:00:00.000Z'),
  });
  assert.equal(view.expires_at, expiry);
  assert.equal(view.expiry_extension_ms, extension);
  assert.equal(view.effective_expires_at, new Date(Date.parse(expiry) + extension).toISOString());
  assert.equal(view.service_on, true);
  assert.equal(view.expired, false);
  assert.equal(view.payment_paused, false);

  // A paused brand is surfaced from the same KV record (no Neon read anywhere).
  const paused = brandServiceView({
    brandId: BRAND,
    brand: { brand_unique_code: BRAND, status: 'on', website_service_expires_at: expiry },
    pause: { payment_paused: true, paused_at: '2026-12-24T00:00:00.000Z', expiry_extension_ms: 0 },
    now: Date.parse('2026-12-24T01:00:00.000Z'),
  });
  assert.equal(paused.payment_paused, true);
  assert.equal(paused.paused_at, '2026-12-24T00:00:00.000Z');

  // status 'off' -> service_on false, and an expired effective date is reported.
  const off = brandServiceView({
    brandId: BRAND,
    brand: { brand_unique_code: BRAND, status: 'off', website_service_expires_at: '2026-01-01T00:00:00.000Z' },
    now: Date.parse('2026-12-24T00:00:00.000Z'),
  });
  assert.equal(off.service_on, false);
  assert.equal(off.expired, true);
});

