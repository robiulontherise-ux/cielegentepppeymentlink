import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { PLATFORM_SERVICES, SERVICE_REQUIREMENTS as FRONTEND_REQS } from '../../src/lib/pricingCatalog.js';
import { DEFAULT_SERVICES as ACCESS_SERVICES } from '../accessmaintainworker/src/pricing.js';
import {
  UNIFIED_PLATFORM_SERVICES as BILLING_SERVICES,
  SERVICE_REQUIREMENTS as BILLING_REQS,
  PAUSABLE_WITH_BASE_IDS,
} from '../billing-worker/src/pricing-core.js';
import { readAllowedSocialChannels, enforceSocialChannelLimit } from '../api-worker/src/social.js';
import {
  applyTopup,
  consumeCredit,
  consumeCredits,
  creditState,
  creditView,
  renewMonthlyCycle,
  CREDIT_REASONS,
} from '../shared/aiCredits.js';
import { handleCreditOp } from '../ai-worker/src/credit-core.js';

const seedJson = JSON.parse(
  fs.readFileSync(new URL('../docs/platform-pricing.seed.json', import.meta.url), 'utf8'),
);

function mapById(list) {
  return new Map(list.map((s) => [s.id, s]));
}

function makeMemoryStorage() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : undefined; },
    async put(key, value) { store.set(key, value); },
  };
}

test('all 4 canonical pricing catalogs are in exact sync with monthly credits, top-up packs, and hidden legacy extra_channel', () => {
  const fe = mapById(PLATFORM_SERVICES);
  const acc = mapById(ACCESS_SERVICES);
  const bill = mapById(BILLING_SERVICES);
  const seed = mapById(seedJson.services);

  assert.equal(fe.size, acc.size);
  assert.equal(fe.size, bill.size);
  assert.equal(fe.size, seed.size);

  for (const [id, f] of fe.entries()) {
    const a = acc.get(id);
    const b = bill.get(id);
    const s = seed.get(id);
    assert.ok(a && b && s, `service ${id} must exist in all 4 catalogs`);

    assert.equal(a.price, f.price, `${id} price mismatch in accessmaintainworker`);
    assert.equal(b.price, f.price, `${id} price mismatch in billing-worker`);
    assert.equal(s.price, f.price, `${id} price mismatch in seed json`);

    assert.equal(f.price % 5, 0, `${id} BDT price must be plain multiple of 5`);
    assert.equal(a.price_usd, f.priceUsd, `${id} priceUsd mismatch in accessmaintainworker`);
    assert.equal(b.price_usd, f.priceUsd, `${id} priceUsd mismatch in billing-worker`);
    assert.equal(s.price_usd, f.priceUsd, `${id} priceUsd mismatch in seed json`);

    assert.equal(a.visible !== false, f.visible !== false, `${id} visibility mismatch in accessmaintainworker`);
    assert.equal(b.visible !== false, f.visible !== false, `${id} visibility mismatch in billing-worker`);
    assert.equal(s.visible !== false, f.visible !== false, `${id} visibility mismatch in seed json`);

    if (f.includedCredits !== undefined) {
      assert.equal(a.included_credits, f.includedCredits, `${id} included_credits mismatch in accessmaintainworker`);
      assert.equal(b.included_credits, f.includedCredits, `${id} included_credits mismatch in billing-worker`);
      assert.equal(s.included_credits, f.includedCredits, `${id} included_credits mismatch in seed json`);
    }
  }

  // extra_channel is legacy/hidden everywhere and removed from requirements/pausable lists.
  assert.equal(fe.get('extra_channel').visible, false);
  assert.equal(acc.get('extra_channel').visible, false);
  assert.equal(bill.get('extra_channel').visible, false);
  assert.equal(seed.get('extra_channel').visible, false);
  assert.equal(FRONTEND_REQS.extra_channel, undefined);
  assert.equal(BILLING_REQS.extra_channel, undefined);
  assert.equal(PAUSABLE_WITH_BASE_IDS.includes('extra_channel'), false);

  // Credit-based monthly plans + top-up packs exist.
  for (const id of ['notifications', 'courier', 'social_bot_base', 'digital_social_base', 'social_capi', 'site_capi']) {
    assert.equal(fe.get(id).billingUnit, 'monthly_credits', `${id} must be monthly_credits`);
    assert.equal(fe.get(id).unlimitedChannels, true, `${id} must allow unlimited channels`);
  }
  assert.equal(fe.get('extra_ai_credits_3k').price, 200);
  assert.equal(fe.get('extra_notify_credits_1k').price, 150);
  assert.equal(fe.get('extra_courier_credits_500').price, 200);
  assert.equal(fe.get('extra_capi_events_100k').price, 300);
});

test('Social Bot / Web Chatbot allows unlimited connected channels without extra_channel gating', async () => {
  const prev = { channels: { messenger: { page_id: '1', page_access_token: 'enc', meta_app_secret: 'enc' } } };
  const next = {
    channels: {
      messenger: { page_id: '1', page_access_token: 'enc', meta_app_secret: 'enc' },
      instagram: { account_id: '2', page_access_token: 'enc', meta_app_secret: 'enc' },
      telegram: { bot_token: 'enc', bot_username: 'shop_bot' },
    },
  };
  assert.equal(await readAllowedSocialChannels({}, 'client-unlimited'), null);
  const res = await enforceSocialChannelLimit({}, 'client-unlimited', prev, next);
  assert.equal(res.ok, true);
  assert.equal(res.unlimited, true);
  assert.equal(res.active_count, 3);
  assert.equal(res.allowed_count, null);
});

test('credit metering, 30-day cycle expiry, renewal, and allowlisted top-up packs work end-to-end', async () => {
  const t0 = '2027-01-01T00:00:00.000Z';
  const tDay10 = '2027-01-11T00:00:00.000Z';
  const tDay31 = '2027-02-01T00:00:00.000Z';

  // Start a 30-day cycle with 1,000 credits.
  const started = renewMonthlyCycle(null, { includedCredits: 1000, days: 30, now: t0 });
  assert.equal(started.ok, true);
  assert.equal(started.record.credits, 1000);
  assert.equal(started.cycle_expires_at, '2027-01-31T00:00:00.000Z');

  // Consume credits within the active cycle.
  const c1 = consumeCredit(started.record, tDay10);
  assert.equal(c1.ok, true);
  assert.equal(c1.record.credits, 999);

  // Top-up packs add exact credits and reject forged amounts/credits.
  const notifyTopup = applyTopup(c1.record, { packId: 'extra_notify_credits_1k', amountBdt: 150, credits: 1000, now: tDay10 });
  assert.equal(notifyTopup.ok, true);
  assert.equal(notifyTopup.added_credits, 1000);
  assert.equal(notifyTopup.record.credits, 1999);

  const courierTopup = applyTopup(notifyTopup.record, { packId: 'extra_courier_credits_500', amountBdt: 200, credits: 500, now: tDay10 });
  assert.equal(courierTopup.ok, true);
  assert.equal(courierTopup.added_credits, 500);
  assert.equal(courierTopup.record.credits, 2499);

  assert.equal(applyTopup(courierTopup.record, { packId: 'extra_notify_credits_1k', amountBdt: 10, credits: 1000, now: tDay10 }).error, 'invalid_amount');
  assert.equal(applyTopup(courierTopup.record, { packId: 'extra_courier_credits_500', amountBdt: 200, credits: 99999, now: tDay10 }).error, 'invalid_credits');

  // Unused credits expire after 30 days.
  assert.equal(creditState(courierTopup.record, tDay31), CREDIT_REASONS.CYCLE_EXPIRED);
  assert.equal(creditView(courierTopup.record, tDay31).credits, 0);
  const blocked = consumeCredits(courierTopup.record, 1, tDay31);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, CREDIT_REASONS.CYCLE_EXPIRED);
  assert.equal(blocked.expired_credits, 2499);
  assert.equal(blocked.record.credits, 0);

  // Renewing starts a fresh 30-day cycle via the DO credit handler.
  const storage = makeMemoryStorage();
  await storage.put('record', blocked.record);
  const renewed = await handleCreditOp(storage, 'renew-cycle', { included_credits: 500, days: 30 }, 'BRAND-X', tDay31);
  assert.equal(renewed.status, 200);
  assert.equal(renewed.body.ok, true);
  assert.equal(renewed.body.record.credits, 500);
  assert.equal(renewed.body.view.cycle_expired, false);
});

test('purchasing is centralized in Service & Billing (ServiceSubscriptionStrip has zero direct checkout calls)', () => {
  const strip = fs.readFileSync(new URL('../../src/components/payment-hub/ServiceSubscriptionStrip.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(strip, /createServiceInvoice/);
  assert.doesNotMatch(strip, /Pay Monthly \/ Renew Now/);
  assert.match(strip, /Manage in Service &amp; Billing/);
  assert.match(strip, /\/dashboard\?section=my&tab=billing/);

  const emailLogin = fs.readFileSync(new URL('../../src/pages/EmailLogin.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(emailLogin, /Free Email receipts stay active/i);
  assert.doesNotMatch(emailLogin, /Additional Social Channel/);
  assert.match(emailLogin, /Unlimited Social Channels/);

  const billingTab = fs.readFileSync(new URL('../../src/components/my-section/ServiceBillingTab.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(billingTab, /free Email receipts stay active/i);
  assert.match(billingTab, /extra_notify_credits_1k/);
  assert.match(billingTab, /extra_courier_credits_500/);
});
