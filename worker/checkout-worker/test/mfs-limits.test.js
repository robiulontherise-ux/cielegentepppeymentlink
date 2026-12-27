// MFS provider limits, Asia/Dhaka reset and 1st -> 2nd number auto-failover.
//
// These tests pin the exact behaviour the Super Admin panel and the checkout page rely on:
//   * `platform:mfs-providers` decides enabled/disabled + the four limits per provider
//   * every verified payment increments BOTH count and amount for that number
//   * a full 1st number automatically hands the checkout to the 2nd number
//   * both numbers full -> `limit_reached`
//   * the daily/monthly counters roll over on Asia/Dhaka midnight (UTC+6), not UTC
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DHAKA_OFFSET_MINUTES,
  consumeSms,
  createClientMfsState,
  dayKey,
  monthKey,
  numberLimitStatus,
  publicBrandStatus,
  registerDevice,
  selectProviderNumber,
  timezoneDayKey,
  timezoneMonthKey,
} from '../src/client-mfs-core.js';
import {
  BIG4_PROVIDER_IDS,
  DEFAULT_MFS_PROVIDER_CONFIG,
  FIRST_PHASE_PROVIDER_IDS,
  MFS_PROVIDER_IDS,
  enabledMfsProviderIds,
  isMfsProviderEnabled,
  mergeMfsProviders,
  normalizeMfsProviders,
  publicMfsProviders,
} from '../../shared/mfsProviders.js';

const BRAND = '12-000012';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

function providersDoc(overrides = {}) {
  return normalizeMfsProviders({ providers: overrides });
}

function twoNumberState(limits = {}) {
  const state = registerDevice(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'device-1',
    numbers: [
      { number: '01700000001', provider: 'bkash', ...limits },
      { number: '01700000002', provider: 'bkash', ...limits },
    ],
  }, NOW);
  assert.equal(state.ok, true);
  return state.state;
}

function pay(state, phone, amount, trxId, now = NOW, providers = null) {
  return consumeSms(state, {
    brandId: BRAND,
    deviceId: 'device-1',
    providers,
    sms: { provider: 'bkash', sender_phone: phone, amount, trx_id: trxId },
  }, now);
}

test('platform defaults: exactly the 7 first-phase wallets are ON with their exact limits', () => {
  const doc = publicMfsProviders(null);
  assert.deepEqual(doc.enabled_ids, [...FIRST_PHASE_PROVIDER_IDS]);
  assert.deepEqual([...FIRST_PHASE_PROVIDER_IDS], [...BIG4_PROVIDER_IDS]);
  assert.equal(doc.providers.length, MFS_PROVIDER_IDS.length);
  assert.deepEqual(
    doc.providers.filter((entry) => entry.enabled).map((entry) => [
      entry.provider,
      entry.daily_amount_limit,
      entry.daily_count_limit,
      entry.monthly_amount_limit,
      entry.monthly_count_limit,
    ]),
    [
      ['bkash', 50000, 100, 300000, 250],
      ['nagad', 50000, 50, 300000, 250],
      ['upay', 50000, 50, 300000, 1000],
      ['rocket', 50000, 50, 300000, 100],
      ['tap', 50000, 1000, 300000, 6000],
      ['mcash', 50000, 25, 200000, 50],
      ['cellfin', 30000, 20, 100000, 50],
    ],
  );
  for (const id of ['pathao_pay', 'ok_wallet', 'islamic_wallet']) {
    assert.equal(DEFAULT_MFS_PROVIDER_CONFIG[id].enabled, false);
    assert.equal(isMfsProviderEnabled(null, id), false);
  }
});

test('an admin PUT can change limits and toggle providers without a deploy', () => {
  const merged = mergeMfsProviders(null, {
    providers: { tap: { daily_count_limit: 7 }, pathao_pay: { enabled: true } },
  });
  assert.equal(merged.ok, true);
  assert.deepEqual(enabledMfsProviderIds(merged.providers), [...FIRST_PHASE_PROVIDER_IDS, 'pathao_pay']);
  assert.equal(merged.providers.providers.tap.daily_count_limit, 7);
  // mCash amounts stay editable; untouched values fall back to the platform default.
  assert.equal(merged.providers.providers.mcash.daily_amount_limit, 50000);
  assert.equal(merged.providers.providers.tap.monthly_amount_limit, 300000);
  assert.equal(mergeMfsProviders(null, { provider: 'not_a_wallet' }).ok, false);
});

test('a count limit crossed on the 1st number switches the checkout to the 2nd', () => {
  const providers = providersDoc({ bkash: { enabled: true, daily_count_limit: 2, monthly_count_limit: 100 } });
  let state = twoNumberState();

  // Two verified payments on the 1st number fill its daily count (2/2).
  for (const trx of ['TXN5001', 'TXN5002']) {
    const result = pay(state, '01700000001', 100, trx, NOW, providers);
    assert.equal(result.matched, false);
    assert.equal(result.reason, 'no_matching_invoice');
    state = result.state;
  }
  const first = numberLimitStatus(state.brands[BRAND].devices['device-1'].numbers['01700000001'], providers, NOW);
  assert.equal(first.used.daily_count_used, 2);
  assert.equal(first.used.daily_amount_used, 200);
  assert.equal(first.limit_reached, true);
  assert.equal(first.reason, 'daily_limit_exceeded');

  const selected = selectProviderNumber(state.brands[BRAND], 'bkash', { now: NOW, providers });
  assert.equal(selected.provider_enabled, true);
  assert.equal(selected.active_number, '01700000002');
  assert.equal(selected.active_slot, 2);
  assert.equal(selected.limit_reached, false);

  // The 1st number no longer accepts a payment; the 2nd still does.
  const blocked = pay(state, '01700000001', 100, 'TXN5003', NOW, providers);
  assert.equal(blocked.matched, false);
  assert.equal(blocked.reason, 'daily_limit_exceeded');
  const second = pay(blocked.state, '01700000002', 100, 'TXN5004', NOW, providers);
  assert.equal(second.reason, 'no_matching_invoice');
});

test('an amount limit crossed on the 1st number switches the checkout to the 2nd', () => {
  const providers = providersDoc({ bkash: { enabled: true, daily_amount_limit: 1000, monthly_amount_limit: 100000 } });
  let state = twoNumberState();

  const result = pay(state, '01700000001', 1000, 'TXN6001', NOW, providers);
  state = result.state;
  const first = numberLimitStatus(state.brands[BRAND].devices['device-1'].numbers['01700000001'], providers, NOW);
  assert.equal(first.used.daily_amount_used, 1000);
  assert.equal(first.reason, 'daily_amount_limit_exceeded');

  const selected = selectProviderNumber(state.brands[BRAND], 'bkash', { now: NOW, providers });
  assert.equal(selected.active_number, '01700000002');
  assert.equal(selected.active_slot, 2);
});

test('both numbers full -> limit_reached and no active number', () => {
  const providers = providersDoc({ bkash: { enabled: true, daily_count_limit: 1, monthly_count_limit: 100 } });
  let state = twoNumberState();
  state = pay(state, '01700000001', 100, 'TXN7001', NOW, providers).state;
  state = pay(state, '01700000002', 100, 'TXN7002', NOW, providers).state;

  const selected = selectProviderNumber(state.brands[BRAND], 'bkash', { now: NOW, providers });
  assert.equal(selected.active_number, '');
  assert.equal(selected.limit_reached, true);
  assert.equal(selected.reason, 'limit_reached');

  const status = publicBrandStatus(state, { brandId: BRAND, now: NOW, providers });
  assert.equal(status.limit_reached, true);
  assert.deepEqual(status.providers.map((entry) => entry.provider), ['bkash']);
  assert.equal(status.providers[0].total_numbers, 2);
});

test('the 1st number stays active until a limit is actually reached', () => {
  const providers = providersDoc({ bkash: { enabled: true, daily_count_limit: 5, monthly_count_limit: 100 } });
  const state = pay(twoNumberState(), '01700000001', 100, 'TXN8001', NOW, providers).state;
  const selected = selectProviderNumber(state.brands[BRAND], 'bkash', { now: NOW, providers });
  assert.equal(selected.active_number, '01700000001');
  assert.equal(selected.active_slot, 1);
  assert.equal(selected.limit_reached, false);
});

test('Asia/Dhaka daily + monthly counters reset at Dhaka midnight, not UTC', () => {
  assert.equal(DHAKA_OFFSET_MINUTES, 360);
  // 17:59Z is 23:59 in Dhaka on the same calendar day; 18:01Z is 00:01 the NEXT Dhaka day.
  assert.equal(dayKey(Date.parse('2026-12-31T17:59:00.000Z')), '2026-12-31');
  assert.equal(dayKey(Date.parse('2026-12-31T18:01:00.000Z')), '2027-01-01');
  assert.equal(timezoneDayKey(Date.parse('2026-12-31T18:01:00.000Z'), 0), '2026-12-31');
  assert.equal(monthKey(Date.parse('2027-01-31T18:01:00.000Z')), '2027-02');
  assert.equal(timezoneMonthKey(Date.parse('2027-01-31T18:01:00.000Z'), 0), '2027-01');

  const providers = providersDoc({ bkash: { enabled: true, daily_count_limit: 1, monthly_count_limit: 100 } });
  const beforeMidnight = Date.parse('2026-12-10T17:00:00.000Z'); // 23:00 Dhaka, Dec 10
  const afterMidnight = Date.parse('2026-12-10T18:30:00.000Z'); // 00:30 Dhaka, Dec 11

  const state = pay(twoNumberState(), '01700000001', 100, 'TXN9001', beforeMidnight, providers).state;
  let first = numberLimitStatus(state.brands[BRAND].devices['device-1'].numbers['01700000001'], providers, beforeMidnight);
  assert.equal(first.limit_reached, true, 'the only daily transaction is used up');

  const blocked = pay(state, '01700000001', 100, 'TXN9002', beforeMidnight, providers);
  assert.equal(blocked.reason, 'daily_limit_exceeded');

  // Same UTC day, new Dhaka day -> the counter is reset and the 1st number is back.
  const afterReset = pay(blocked.state, '01700000001', 100, 'TXN9003', afterMidnight, providers);
  assert.equal(afterReset.reason, 'no_matching_invoice');
  first = numberLimitStatus(afterReset.state.brands[BRAND].devices['device-1'].numbers['01700000001'], providers, afterMidnight);
  assert.equal(first.used.daily_count_used, 1);
  assert.equal(first.used.monthly_count_used, 2);
});

test('a disabled provider is hidden and can never receive a payment', () => {
  const providers = providersDoc({ bkash: { enabled: false } });
  const state = twoNumberState();

  const selected = selectProviderNumber(state.brands[BRAND], 'bkash', { now: NOW, providers });
  assert.equal(selected.provider_enabled, false);
  assert.equal(selected.active_number, '');
  assert.equal(selected.reason, 'provider_disabled');

  const blocked = pay(state, '01700000001', 100, 'TXN1101', NOW, providers);
  assert.equal(blocked.matched, false);
  assert.equal(blocked.reason, 'provider_disabled');

  const status = publicBrandStatus(state, { brandId: BRAND, now: NOW, providers });
  assert.equal(status.providers[0].provider_enabled, false);
  assert.equal(status.devices[0].numbers.every((entry) => entry.provider_enabled === false), true);
});

test('publicBrandStatus exposes live used/limit (amount + count) and the active slot', () => {
  const providers = providersDoc({ bkash: { enabled: true } });
  const state = pay(twoNumberState(), '01700000001', 250, 'TXN1201', NOW, providers).state;
  const status = publicBrandStatus(state, { brandId: BRAND, now: NOW, providers });
  const numbers = status.devices[0].numbers;

  assert.equal(numbers.length, 2);
  assert.equal(numbers[0].number, '01700000001');
  assert.equal(numbers[0].slot, 1);
  assert.equal(numbers[0].active, true);
  assert.equal(numbers[0].daily_count_used, 1);
  assert.equal(numbers[0].daily_amount_used, 250);
  assert.equal(numbers[0].daily_count_limit, 100);
  assert.equal(numbers[0].daily_amount_limit, 50000);
  assert.equal(numbers[0].monthly_count_limit, 250);
  assert.equal(numbers[0].monthly_amount_limit, 300000);
  assert.equal(numbers[0].limit_reached, false);
  assert.equal(numbers[1].slot, 2);
  assert.equal(numbers[1].active, false);
  // Legacy mirrors stay in sync for older dashboards / the Android app.
  assert.equal(numbers[0].daily_used, 1);
  assert.equal(numbers[0].monthly_used, 1);
  assert.equal(numbers[0].daily_limit, 100);
});
