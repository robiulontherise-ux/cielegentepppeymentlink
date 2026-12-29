import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DEVICES_PER_BRAND,
  MFS_ONLINE_WINDOW_MS,
  PHONE_VERIFY_WINDOW_MS,
  addPendingInvoice,
  consumeSms,
  createClientMfsState,
  isMfsOnline,
  normalizeAmountValue,
  normalizePhone,
  normalizeTrxId,
  publicBrandStatus,
  recordHeartbeat,
  registerDevice,
  sanitizeClientMfsState,
} from '../src/client-mfs-core.js';

const BRAND = '12-000012';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

test('isMfsOnline: heartbeat younger than 90s is ONLINE, older is OFFLINE', () => {
  assert.equal(isMfsOnline(NOW - 1000, NOW), true);
  assert.equal(isMfsOnline(NOW - (MFS_ONLINE_WINDOW_MS - 1000), NOW), true);
  assert.equal(isMfsOnline(NOW - MFS_ONLINE_WINDOW_MS, NOW), false);
  assert.equal(isMfsOnline(0, NOW), false);
});

test('normalisers keep trx ids, amounts and phone numbers canonical', () => {
  assert.equal(normalizeTrxId(' txn 998877 '), 'TXN998877');
  assert.equal(normalizeTrxId('ab'), '');
  assert.equal(normalizeAmountValue('1,250.50'), 1250.5);
  assert.equal(normalizeAmountValue(-5), null);
  assert.equal(normalizePhone('+880 1700-000000'), '8801700000000');
  assert.equal(normalizePhone('12'), '');
});

test('max 2 devices per brand and max 2 numbers per device', () => {
  let state = createClientMfsState();
  const first = registerDevice(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    numbers: [
      { number: '01700000001', provider: 'bkash', daily_limit: 5, monthly_limit: 50 },
      { number: '01700000002', provider: 'nagad', daily_limit: 5, monthly_limit: 50 },
      { number: '01700000003', provider: 'upay', daily_limit: 5, monthly_limit: 50 },
    ],
  }, NOW);
  assert.equal(first.ok, true);
  state = first.state;
  assert.equal(first.numbers, 2, 'third number is dropped');

  const second = registerDevice(state, { brandId: BRAND, deviceId: 'device-2', numbers: [] }, NOW);
  assert.equal(second.ok, true);
  state = second.state;

  const third = registerDevice(state, { brandId: BRAND, deviceId: 'device-3', numbers: [] }, NOW);
  assert.equal(third.ok, false);
  assert.equal(third.error, 'device_limit_reached');
  assert.equal(Object.keys(third.state.brands[BRAND].devices).length, MAX_DEVICES_PER_BRAND);
});

test('heartbeat makes a device ONLINE for 90 seconds only', () => {
  const beat = recordHeartbeat(createClientMfsState(), { brandId: BRAND, deviceId: 'device-1' }, NOW);
  assert.equal(beat.ok, true);

  const online = publicBrandStatus(beat.state, { brandId: BRAND, now: NOW + 30_000 });
  assert.equal(online.online, true);
  assert.equal(online.devices[0].device_id, 'device-1');

  const offline = publicBrandStatus(beat.state, { brandId: BRAND, now: NOW + 120_000 });
  assert.equal(offline.online, false);
  assert.equal(sanitizeClientMfsState(null).brands[BRAND], undefined);
});

test('verify_phone matches (brand, provider, sender_phone, amount >= payable) inside 10 minutes', () => {
  let state = registerDevice(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'device-1',
    numbers: [{ number: '01700000001', provider: 'bkash', daily_limit: 10, monthly_limit: 100 }],
  }, NOW).state;

  const pending = addPendingInvoice(state, {
    brand_id: BRAND,
    invoice_no: 'PL-1',
    payable_amount: 150,
    created_at: NOW,
    verify_phone: true,
    provider: 'bkash',
    sender_phone: '01700000001',
  }, NOW);
  assert.equal(pending.ok, true);
  assert.equal(pending.matched, null);
  state = pending.state;

  const wrongProvider = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { provider: 'nagad', sender_phone: '01700000001', amount: 150, trx_id: 'TXN0001' },
  }, NOW + 60_000);
  assert.equal(wrongProvider.matched, false);
  state = wrongProvider.state;

  const matched = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 150, trx_id: 'TXN0002' },
  }, NOW + 60_000);
  assert.equal(matched.matched, true);
  assert.equal(matched.invoice_no, 'PL-1');
  assert.equal(matched.verify_mode, 'verify_phone');
  assert.deepEqual(matched.state.brands[BRAND].used_trx, ['TXN0002']);

  const duplicate = consumeSms(matched.state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 150, trx_id: 'TXN0002' },
  }, NOW + 61_000);
  assert.equal(duplicate.matched, false);
  assert.equal(duplicate.reason, 'duplicate_trx');
});

test('verify_phone locks the same tuple for 10 minutes to block duplicate collisions', () => {
  const state = createClientMfsState();
  const base = {
    brand_id: BRAND,
    payable_amount: 100,
    created_at: NOW,
    verify_phone: true,
    provider: 'bkash',
    sender_phone: '01700000009',
  };
  const first = addPendingInvoice(state, { ...base, invoice_no: 'PL-A' }, NOW);
  assert.equal(first.ok, true);

  const collision = addPendingInvoice(first.state, { ...base, invoice_no: 'PL-B' }, NOW + 1000);
  assert.equal(collision.ok, false);
  assert.equal(collision.error, 'phone_verify_collision');

  const afterWindow = addPendingInvoice(first.state, { ...base, invoice_no: 'PL-C' }, NOW + PHONE_VERIFY_WINDOW_MS + 1);
  assert.equal(afterWindow.ok, true);
});

test('verify_phone does not match an SMS older than 10 minutes', () => {
  const state = addPendingInvoice(createClientMfsState(), {
    brand_id: BRAND,
    invoice_no: 'PL-OLD',
    payable_amount: 100,
    created_at: NOW,
    verify_phone: true,
    provider: 'bkash',
    sender_phone: '01700000001',
  }, NOW).state;

  const late = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 100, trx_id: 'TXN0009' },
  }, NOW + PHONE_VERIFY_WINDOW_MS + 1);
  assert.equal(late.matched, false);
  assert.equal(late.reason, 'no_matching_invoice');
});


test('verify_trx_id matches once by TrxID + amount >= payable inside 24 hours', () => {
  let state = addPendingInvoice(createClientMfsState(), {
    brand_id: BRAND,
    invoice_no: 'PL-TRX',
    payable_amount: 200,
    created_at: NOW,
    verify_trx_id: true,
  }, NOW).state;

  const low = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { amount: 150, trx_id: 'TXN1000' },
  }, NOW + 60_000);
  assert.equal(low.matched, false, 'amount below payable is buffered, not matched');
  state = low.state;

  const high = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { amount: 220, trx_id: 'TXN1001' },
  }, NOW + 120_000);
  assert.equal(high.matched, true);
  assert.equal(high.invoice_no, 'PL-TRX');
  assert.equal(high.verify_mode, 'verify_trx_id');
  state = high.state;

  const expired = addPendingInvoice(state, {
    brand_id: BRAND,
    invoice_no: 'PL-LATE',
    payable_amount: 50,
    created_at: NOW,
    verify_trx_id: true,
  }, NOW).state;
  const tooLate = consumeSms(expired, {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { amount: 50, trx_id: 'TXN1002' },
  }, NOW + 24 * 60 * 60 * 1000 + 1);
  assert.equal(tooLate.matched, false);
  assert.equal(tooLate.reason, 'no_matching_invoice');
});

test('an SMS that arrives before the invoice still pays it (24-hour buffer)', () => {
  const smsFirst = consumeSms(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'device-1',
    sms: { amount: 300, trx_id: 'TXN2000' },
  }, NOW);
  assert.equal(smsFirst.matched, false);
  assert.equal(smsFirst.state.brands[BRAND].sms_buffer.length, 1);

  const pending = addPendingInvoice(smsFirst.state, {
    brand_id: BRAND,
    invoice_no: 'PL-AFTER',
    payable_amount: 250,
    created_at: NOW + 1000,
    verify_trx_id: true,
  }, NOW + 1000);
  assert.equal(pending.ok, true);
  assert.equal(pending.matched.matched, true);
  assert.equal(pending.matched.invoice_no, 'PL-AFTER');
  assert.deepEqual(pending.state.brands[BRAND].used_trx, ['TXN2000']);
});

test('daily and monthly limits reset automatically when the date / month changes', () => {
  const providers = {
    providers: {
      bkash: { enabled: true, daily_count_limit: 5, monthly_count_limit: 2, daily_amount_limit: 0, monthly_amount_limit: 0 },
    },
  };
  let state = registerDevice(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'device-1',
    numbers: [{ number: '01700000001', provider: 'bkash', daily_limit: 99, monthly_limit: 99 }],
  }, NOW).state;

  const first = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 10, trx_id: 'TXN3000' },
  }, NOW);
  assert.equal(first.matched, false);
  assert.equal(first.reason, 'no_matching_invoice');
  state = first.state;

  const second = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 10, trx_id: 'TXN3001' },
  }, NOW + 60_000);
  assert.equal(second.reason, 'no_matching_invoice');
  state = second.state;

  const monthlyBlocked = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 10, trx_id: 'TXN3002' },
  }, NOW + 120_000);
  assert.equal(monthlyBlocked.matched, false);
  assert.equal(monthlyBlocked.reason, 'monthly_limit_exceeded');

  // Next Asia/Dhaka month: both counters reset.
  const nextMonth = Date.parse('2027-01-02T00:00:00.000Z');
  const monthlyReset = consumeSms(monthlyBlocked.state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'bkash', sender_phone: '01700000001', amount: 10, trx_id: 'TXN3003' },
  }, nextMonth);
  assert.equal(monthlyReset.reason, 'no_matching_invoice');
  const resetNumber = monthlyReset.state.brands[BRAND].devices['device-1'].numbers['01700000001'];
  assert.equal(resetNumber.daily_used, 1);
  assert.equal(resetNumber.monthly_used, 1);
});

test('the daily counter resets on the next Asia/Dhaka day', () => {
  const providers = {
    providers: {
      nagad: { enabled: true, daily_count_limit: 1, monthly_count_limit: 100, daily_amount_limit: 0, monthly_amount_limit: 0 },
    },
  };
  let state = registerDevice(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'device-1',
    numbers: [{ number: '01700000002', provider: 'nagad', daily_limit: 99, monthly_limit: 999 }],
  }, NOW).state;

  const first = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'nagad', sender_phone: '01700000002', amount: 10, trx_id: 'TXN4000' },
  }, NOW);
  assert.equal(first.reason, 'no_matching_invoice');
  state = first.state;

  const blocked = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'nagad', sender_phone: '01700000002', amount: 10, trx_id: 'TXN4001' },
  }, NOW + 60_000);
  assert.equal(blocked.reason, 'daily_limit_exceeded');

  const nextDay = NOW + 24 * 60 * 60 * 1000;
  const afterReset = consumeSms(blocked.state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'nagad', sender_phone: '01700000002', amount: 10, trx_id: 'TXN4002' },
  }, nextDay);
  assert.equal(afterReset.reason, 'no_matching_invoice');
  const number = afterReset.state.brands[BRAND].devices['device-1'].numbers['01700000002'];
  assert.equal(number.daily_used, 1);
  assert.equal(number.monthly_used, 2);
});

