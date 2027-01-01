import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PLATFORM_PRICING,
  applyManualServiceAction,
  computeInvoiceTotals,
  serviceExpiryState,
  summarizeServiceStates,
} from '../src/pricing-core.js';
import { paymentEmailSecurityStatus } from '../src/payment-core.js';
import {
  DEFAULT_SERVICES,
  setServiceGlobalEnabled,
} from '../../accessmaintainworker/src/pricing.js';
import { PLATFORM_SERVICES } from '../../../src/lib/pricingCatalog.js';
import { applyBrandGrantDiscount } from '../../shared/influencerCoupons.js';
import {
  classifyServiceExpiry,
  checkServiceActive,
  PRICING_KV_KEY,
  serviceStateKey,
} from '../../shared/serviceAccess.js';
import { maybeAutoBookCourier, PENDING_COURIER } from '../../checkout-worker/src/courier-auto.js';
import { sendOrderNotification } from '../../shared/orderNotification.js';

function memoryKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, val) {
      store.set(key, String(val));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

test('Phase 2: single-source pricing catalog parity across billing, access, and frontend', () => {
  const requiredIds = [
    'nocode_website',
    'courier',
    'notifications',
    'edtech_mcq_extra_exam',
    'edtech_omr_page',
    'edtech_cq_page',
  ];

  for (const id of requiredIds) {
    const billing = DEFAULT_PLATFORM_PRICING.services.find((s) => s.id === id);
    const access = DEFAULT_SERVICES.find((s) => s.id === id);
    const frontend = PLATFORM_SERVICES.find((s) => s.id === id);
    assert.ok(billing, `billing missing ${id}`);
    assert.ok(access, `access missing ${id}`);
    assert.ok(frontend, `frontend missing ${id}`);
    assert.equal(billing.price, access.price, `billing vs access price mismatch for ${id}`);
    assert.equal(billing.price, frontend.price, `billing vs frontend price mismatch for ${id}`);
    assert.equal(billing.price % 5, 0, `${id} BDT price must be plain multiple of 5`);
  }

  const mcq = DEFAULT_PLATFORM_PRICING.services.find((s) => s.id === 'edtech_mcq_extra_exam');
  const omr = DEFAULT_PLATFORM_PRICING.services.find((s) => s.id === 'edtech_omr_page');
  const cq = DEFAULT_PLATFORM_PRICING.services.find((s) => s.id === 'edtech_cq_page');
  assert.equal(mcq.free_quota, 10);
  assert.equal(mcq.price_usd, 1);
  assert.equal(omr.price_usd, 0.02);
  assert.equal(cq.price_usd, 0.05);
});

test('Phase 2: global_enabled toggle returns service_disabled separately from visible:false', () => {
  const basePricing = structuredClone(DEFAULT_PLATFORM_PRICING);
  const disabledPricing = {
    ...basePricing,
    services: basePricing.services.map((s) => (s.id === 'courier' ? { ...s, global_enabled: false } : s)),
  };
  const blocked = computeInvoiceTotals({ serviceIds: ['courier'], pricing: disabledPricing });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'service_disabled');
  assert.equal(blocked.service_id, 'courier');

  const hiddenPricing = {
    ...basePricing,
    services: basePricing.services.map((s) => (s.id === 'courier' ? { ...s, visible: false } : s)),
  };
  const hidden = computeInvoiceTotals({ serviceIds: ['courier'], pricing: hiddenPricing });
  assert.equal(hidden.ok, false);
  assert.equal(hidden.error, 'service_unavailable');

  const toggledAccess = setServiceGlobalEnabled({ services: structuredClone(DEFAULT_SERVICES) }, 'notifications', false);
  assert.equal(toggledAccess.ok, true);
  const toggledEntry = toggledAccess.pricing.services.find((s) => s.id === 'notifications');
  assert.equal(toggledEntry.global_enabled, false);
  assert.equal(toggledEntry.visible, true);
});

test('Phase 2: brand grant discount math supports 100% Free and custom percentages', () => {
  const free = applyBrandGrantDiscount({ active: true, is_free: true, discount_pct: 100 }, 500);
  assert.equal(free.applied, true);
  assert.equal(free.payable_amount, 0);
  assert.equal(free.discount_amount, 500);
  assert.equal(free.discount_pct, 100);

  const partial = applyBrandGrantDiscount({ active: true, is_free: false, discount_pct: 30 }, 500);
  assert.equal(partial.applied, true);
  assert.equal(partial.payable_amount, 350);
  assert.equal(partial.discount_amount, 150);
  assert.equal(partial.discount_pct, 30);

  const inactive = applyBrandGrantDiscount({ active: false, is_free: true, discount_pct: 100 }, 500);
  assert.equal(inactive.applied, false);
  assert.equal(inactive.payable_amount, 500);

  const none = applyBrandGrantDiscount(null, 500);
  assert.equal(none.payable_amount, 500);
  assert.equal(none.discount_amount, 0);
});

test('Phase 2: expiry classifier, summary counts, and renewal extension from future expires_at', () => {
  const now = Date.parse('2027-01-10T00:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;

  assert.equal(classifyServiceExpiry({ status: 'on', expires_at: new Date(now + 20 * day).toISOString() }, { now }).state, 'active');
  assert.equal(classifyServiceExpiry({ status: 'on', expires_at: new Date(now + 5 * day).toISOString() }, { now }).state, 'expiring_soon');
  assert.equal(classifyServiceExpiry({ status: 'on', expires_at: new Date(now - 2 * day).toISOString() }, { now }).state, 'expired');
  assert.equal(classifyServiceExpiry({ status: 'on', lifetime: true }, { now }).state, 'lifetime');
  assert.equal(classifyServiceExpiry({ status: 'on', expires_at: new Date(now + 20 * day).toISOString() }, { globalEnabled: false, now }).state, 'disabled');

  const futureExpiry = new Date(now + 10 * day).toISOString();
  const renewed = applyManualServiceAction(
    { services: { courier: { status: 'on', expires_at: futureExpiry } } },
    { serviceId: 'courier', action: 'extend', days: 30, now },
  );
  assert.equal(renewed.ok, true);
  const deltaDays = Math.round((Date.parse(renewed.entry.expires_at) - now) / day);
  assert.equal(deltaDays, 40, 'renewing an active service must extend from future expires_at');

  const expiredNow = applyManualServiceAction(renewed.state, { serviceId: 'courier', action: 'expire', now });
  assert.equal(serviceExpiryState(expiredNow.entry, now).state, 'expired');

  const lifetime = applyManualServiceAction(expiredNow.state, { serviceId: 'courier', action: 'lifetime', now });
  assert.equal(serviceExpiryState(lifetime.entry, now).state, 'lifetime');

  const summary = summarizeServiceStates([
    { id: 'a', state: 'active' },
    { id: 'b', state: 'expiring_soon' },
    { id: 'c', state: 'expired' },
    { id: 'd', state: 'lifetime' },
    { id: 'e', state: 'disabled' },
  ]);
  assert.equal(summary.active, 1);
  assert.equal(summary.expiring_soon, 1);
  assert.equal(summary.expired, 1);
  assert.equal(summary.lifetime, 1);
  assert.equal(summary.disabled, 1);
  assert.equal(summary.total, 5);
});

test('Phase 2: paymentEmailSecurityStatus returns safe booleans/modes with zero raw secrets', () => {
  const secretEmail = 'private-admin-secret@example.com';
  const statusOn = paymentEmailSecurityStatus({
    ADMIN_PAYMENT_TEST_EMAIL: secretEmail,
    REQUIRE_EMAIL_AUTH: 'true',
  });
  assert.equal(statusOn.admin_payment_test_email_active, true);
  assert.equal(statusOn.admin_payment_test_email_mode, 'active');
  assert.equal(statusOn.require_email_auth, true);
  assert.equal(statusOn.require_email_auth_mode, 'enabled');
  assert.equal(JSON.stringify(statusOn).includes(secretEmail), false);

  const statusOff = paymentEmailSecurityStatus({
    ADMIN_PAYMENT_TEST_EMAIL: '',
    REQUIRE_EMAIL_AUTH: 'false',
  });
  assert.equal(statusOff.admin_payment_test_email_active, false);
  assert.equal(statusOff.admin_payment_test_email_mode, 'off');
  assert.equal(statusOff.require_email_auth, false);
  assert.equal(statusOff.require_email_auth_mode, 'disabled');
});

test('Phase 2: courier enforcement skips digital/course and pauses auto-booking when OFF or expired', async () => {
  const disabledKv = memoryKv({
    [PRICING_KV_KEY]: { services: [{ id: 'courier', global_enabled: false }] },
  });
  const expiredKv = memoryKv({
    [serviceStateKey('cli-1')]: {
      services: { courier: { status: 'on', expires_at: '2020-01-01T00:00:00.000Z' } },
    },
  });

  // Digital & course orders are ALWAYS skipped identically (never enter Courier).
  const digitalRes = await maybeAutoBookCourier({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: disabledKv }, {
    invoice_no: 'INV-DIG-1',
    client_id: 'cli-1',
    product_type: 'digital',
    courier_auto: { prepaid: true },
  });
  assert.equal(digitalRes.skipped, true);
  assert.equal(digitalRes.reason, 'product_type_not_shippable');

  const courseRes = await maybeAutoBookCourier({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: expiredKv }, {
    invoice_no: 'INV-CRS-1',
    client_id: 'cli-1',
    product_type: 'course',
    courier_auto: { prepaid: true },
  });
  assert.equal(courseRes.skipped, true);

  // Physical order when Global OFF -> pending_courier with 403 service_disabled.
  const globalOffRes = await maybeAutoBookCourier({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: disabledKv }, {
    invoice_no: 'INV-PHY-1',
    client_id: 'cli-1',
    product_type: 'physical_cod',
    courier_auto: { full_cod: true },
  });
  assert.equal(globalOffRes.status, PENDING_COURIER);
  assert.equal(globalOffRes.reason, 'service_disabled');
  assert.equal(globalOffRes.http_status, 403);

  // Physical order when Expired -> pending_courier with 402 subscription_expired.
  const expiredRes = await maybeAutoBookCourier({ BRAND_KV: expiredKv }, {
    invoice_no: 'INV-PHY-2',
    client_id: 'cli-1',
    product_type: 'physical_cod',
    courier_auto: { full_cod: true },
  });
  assert.equal(expiredRes.status, PENDING_COURIER);
  assert.equal(expiredRes.reason, 'subscription_expired');
  assert.equal(expiredRes.http_status, 402);

  // Verify checkServiceActive directly returns 403/402.
  const check = await checkServiceActive({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: disabledKv }, { serviceId: 'courier', clientId: 'cli-1' });
  assert.equal(check.http_status, 403);
  assert.equal(check.reason, 'service_disabled');
});

test('Phase 2: notifications enforcement blocks paid WhatsApp/Telegram when expired while free Email receipt succeeds', async () => {
  const emailCalls = [];
  const expiredBrandKv = memoryKv({
    [serviceStateKey('cli-n1')]: {
      services: { notifications: { status: 'on', expires_at: '2020-01-01T00:00:00.000Z' } },
    },
  });
  const env = {
    BRAND_KV: expiredBrandKv,
    EMAIL: {
      async send(msg) {
        emailCalls.push(msg);
      },
    },
  };
  const result = await sendOrderNotification(env, {
    invoice: {
      invoice_no: 'INV-NOTIF-1',
      brand_unique_code: '2-000002',
      product_type: 'physical_cod',
      customer_name: 'Buyer',
      customer_phone: '01711223344',
      customer_email: 'buyer@example.com',
      customer_telegram_chat_id: '123456',
      total_amount: 500,
    },
    brand: {
      name: 'Demo Shop',
      clientId: 'cli-n1',
      brandUniqueCode: '2-000002',
    },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_telegram: true,
      order_notification_email: true,
      routing_strategy: 'send_all',
    },
  });

  assert.equal(result.notifications_blocked, true);
  assert.equal(result.notifications_reason, 'subscription_expired');
  assert.equal(result.notifications_http_status, 402);
  assert.equal(result.whatsapp.skipped, true);
  assert.equal(result.telegram.skipped, true);
  assert.equal(result.email.ok, true);
  assert.equal(emailCalls.length, 1);
  assert.equal(emailCalls[0].to, 'buyer@example.com');
});
