import test from 'node:test';
import assert from 'node:assert/strict';

import { applyServiceExpiry } from '../shared/sectionMy.js';
import {
  activeServiceIds,
  publicServiceList,
  enablePurchasedServices,
  createBillingState,
  SERVICE_PERIOD_DAYS,
} from '../billing-worker/src/pricing-core.js';
import {
  readCapiQuotaStatus,
  readCapiServiceEntitlement,
  dispatchPurchaseCapi,
} from '../shared/capi.js';
import {
  readAllowedSocialChannels,
  enforceSocialChannelLimit,
} from '../api-worker/src/social.js';
import {
  resolveR2PlanBytesFromServices,
  R2_STORAGE_PLAN_BYTES,
} from '../middle-worker/src/edtech.js';
import {
  DEFAULT_SERVICES as ADMIN_DEFAULT_SERVICES,
  setServicePrice,
} from '../accessmaintainworker/src/pricing.js';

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
  };
}

test('enablePurchasedServices stamps +30 day expires_at on all paid services', () => {
  const now = Date.UTC(2026, 11, 1);
  const serviceIds = [
    'nocode_website',
    'site_payment',
    'social_capi',
    'site_capi',
    'extra_capi_events_100k',
    'extra_channel',
    'extra_ai_credits_3k',
    'edtech_r2_storage_10gb',
  ];
  const invoice = {
    invoice_no: 'BIL-20261201-AAAA',
    items: serviceIds.map((id) => ({ service_id: id, days: SERVICE_PERIOD_DAYS })),
  };
  const { state } = enablePurchasedServices(createBillingState(), invoice, now);
  const expected = new Date(now + 30 * 86400 * 1000).toISOString();
  for (const id of serviceIds) {
    assert.equal(state.services[id].status, 'on', `${id} must turn on`);
    assert.equal(state.services[id].expires_at, expected, `${id} must save +30d expires_at`);
  }
});

test('nocode_website expires immediately when expires_at is in the past or missing', () => {
  const now = Date.UTC(2026, 11, 15);
  const past = new Date(now - 1000).toISOString();
  const future = new Date(now + 10 * 86400 * 1000).toISOString();

  // sectionMy read layer
  const expiredMerged = applyServiceExpiry({
    nocode_website: { status: 'on', expires_at: past },
    site_payment: { status: 'on', expires_at: '' },
    social_bot_base: { status: 'on', expires_at: future },
  }, now);
  assert.equal(expiredMerged.nocode_website.status, 'off');
  assert.equal(expiredMerged.nocode_website.expired, true);
  assert.equal(expiredMerged.site_payment.status, 'off');
  assert.equal(expiredMerged.social_bot_base.status, 'on');

  // billing-worker publicServiceList & activeServiceIds
  const activeIds = activeServiceIds({
    nocode_website: { status: 'on', expires_at: past },
    site_payment: { status: 'on', expires_at: '' },
    cname_edge_cache: { status: 'on', expires_at: future },
  }, now);
  assert.deepEqual(activeIds, ['cname_edge_cache']);

  const list = publicServiceList({
    services: {
      nocode_website: { status: 'on', expires_at: past, invoice_no: 'INV-1' },
      cname_edge_cache: { status: 'on', expires_at: future, invoice_no: 'INV-2' },
    },
  }, null, now);
  assert.equal(list.find((s) => s.service_id === 'nocode_website').status, 'off');
  assert.equal(list.find((s) => s.service_id === 'cname_edge_cache').status, 'on');
});

test('social_capi and extra_capi_events_100k block access immediately when expired', async () => {
  const now = Date.UTC(2026, 11, 15);
  const past = new Date(now - 1000).toISOString();
  const future = new Date(now + 15 * 86400 * 1000).toISOString();

  // Expired social_capi + expired extra pack
  const expiredKv = makeKv({
    'client:c1:services': JSON.stringify({
      services: {
        social_capi: { status: 'on', expires_at: past },
        extra_capi_events_100k: { status: 'on', qty: 2, expires_at: past },
      },
    }),
  });
  const expiredStatus = await readCapiQuotaStatus(
    { SOCIAL_AGENT_WEBSITE_SERVICE_KV: expiredKv },
    'shop-a',
    { clientId: 'c1', now },
  );
  assert.equal(expiredStatus.service_active, false);
  assert.equal(expiredStatus.service_expired, true);
  assert.equal(expiredStatus.extra_packs, 0);
  assert.equal(expiredStatus.limit, 100000);

  const skipped = await dispatchPurchaseCapi(
    { SOCIAL_AGENT_WEBSITE_SERVICE_KV: expiredKv },
    {
      clientId: 'c1',
      brandId: 'shop-a',
      invoiceNo: 'INV-99',
      value: 500,
      currency: 'BDT',
      config: { meta_pixel_id: '123', meta_access_token: 'tok' },
      now,
    },
  );
  assert.equal(skipped.ok, false);
  assert.equal(skipped.error, 'capi_subscription_expired');

  // Unexpired social_capi + unexpired extra pack
  const activeKv = makeKv({
    'client:c1:services': JSON.stringify({
      services: {
        social_capi: { status: 'on', expires_at: future },
        extra_capi_events_100k: { status: 'on', qty: 1, expires_at: future },
      },
    }),
  });
  const activeStatus = await readCapiQuotaStatus(
    { SOCIAL_AGENT_WEBSITE_SERVICE_KV: activeKv },
    'shop-a',
    { clientId: 'c1', now },
  );
  assert.equal(activeStatus.service_active, true);
  assert.equal(activeStatus.service_expired, false);
  assert.equal(activeStatus.extra_packs, 1);
  assert.equal(activeStatus.limit, 200000);

  // Missing expires_at on social_capi is treated as expired
  const missingExpiry = readCapiServiceEntitlement({
    services: { social_capi: { status: 'on' } },
  }, ['social_capi'], now);
  assert.equal(missingExpiry.allowed, false);
  assert.equal(missingExpiry.expired, true);
});

test('extra_channel strictly rejects past and missing expires_at while allowing future expires_at', async () => {
  const now = Date.UTC(2026, 11, 15);
  const past = new Date(now - 5000).toISOString();
  const future = new Date(now + 10 * 86400 * 1000).toISOString();

  const one = { channels: { messenger: { page_id: '123', page_access_token: 'enc', meta_app_secret: 'enc' } } };
  const two = {
    channels: {
      messenger: { page_id: '123', page_access_token: 'enc', meta_app_secret: 'enc' },
      instagram: { account_id: '456', page_access_token: 'enc', meta_app_secret: 'enc' },
    },
  };

  for (const entry of [
    { status: 'on', expires_at: past },
    { status: 'on', expires_at: '' },
    { status: 'on' },
  ]) {
    const kv = makeKv({ 'client:c2:services': JSON.stringify({ services: { extra_channel: entry } }) });
    const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };
    assert.equal(await readAllowedSocialChannels(env, 'c2', now), 1);
    const res = await enforceSocialChannelLimit(env, 'c2', one, two, now);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'extra_channel_required');
  }

  const activeKv = makeKv({
    'client:c2:services': JSON.stringify({ services: { extra_channel: { status: 'on', expires_at: future } } }),
  });
  assert.equal(await readAllowedSocialChannels({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: activeKv }, 'c2', now), 2);
});

test('edtech_r2_storage_* accepts billing-worker status on, enforces expires_at, and survives Admin pricing edits', () => {
  const now = Date.UTC(2026, 11, 15);
  const past = new Date(now - 1000).toISOString();
  const future = new Date(now + 30 * 86400 * 1000).toISOString();

  assert.equal(
    resolveR2PlanBytesFromServices({ services: { edtech_r2_storage_50gb: { status: 'on', expires_at: future } } }, now),
    R2_STORAGE_PLAN_BYTES.edtech_r2_storage_50gb,
  );
  assert.equal(
    resolveR2PlanBytesFromServices({ services: { edtech_r2_storage_50gb: { status: 'on', expires_at: past } } }, now),
    0,
  );
  assert.equal(
    resolveR2PlanBytesFromServices({ services: { edtech_r2_storage_10gb: { status: 'on' } } }, now),
    0,
  );

  // Admin pricing catalogue must include all three R2 storage tiers so edits never strip them.
  for (const id of ['edtech_r2_storage_10gb', 'edtech_r2_storage_50gb', 'edtech_r2_storage_100gb']) {
    assert.ok(ADMIN_DEFAULT_SERVICES.some((s) => s.id === id), `missing ${id} in accessmaintainworker pricing`);
  }
  const updated = setServicePrice({ services: ADMIN_DEFAULT_SERVICES }, 'edtech_r2_storage_50gb', 400);
  assert.equal(updated.ok, true);
  assert.equal(updated.pricing.services.find((s) => s.id === 'edtech_r2_storage_50gb').price, 400);
  assert.ok(updated.pricing.services.some((s) => s.id === 'edtech_r2_storage_100gb'));
});
