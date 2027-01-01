import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildChannelRequest,
  connectedCapiChannels,
  dispatchPurchaseCapi,
  flatTrackingToCapiConfig,
  readBrandTrackingConfig,
  readCapiConfig,
} from '../shared/capi.js';
import { trackingGatewayView } from '../shared/sectionStore.js';
import { SITE_BUILDER_READ_ROUTES, SITE_BUILDER_WRITE_ROUTES } from '../shared/sectionSite.js';

function createMemoryKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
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
    async list({ prefix = '' } = {}) {
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function getRoute(routes, method, routePath) {
  const found = routes.find((r) => r.method === method && r.path === routePath);
  assert.ok(found, `Route ${method} ${routePath} should exist`);
  return found.handler;
}

function mockFetch(impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => {
    globalThis.fetch = original;
  };
}

test('flat tracking_settings (no custom domain) converts to nested CAPI config and preserves test_event_code', async () => {
  const flat = {
    meta_enabled: true,
    meta_pixel_id: '1234567890',
    meta_access_token: 'meta-secret-token',
    meta_test_code: 'TEST987',
    ga4_enabled: true,
    ga4_measurement_id: 'G-ABCDEF',
    ga4_api_secret: 'ga4-secret',
    tiktok_enabled: false,
    tiktok_pixel_id: 'TT123',
    tiktok_access_token: 'tt-secret',
  };
  const cfg = flatTrackingToCapiConfig(flat);
  assert.deepEqual(connectedCapiChannels(cfg), ['meta', 'ga4']);
  assert.equal(cfg.meta.test_event_code, 'TEST987');
  assert.equal(cfg.tiktok, undefined);

  const read = readCapiConfig(flat);
  assert.equal(read.meta.pixel_id, '1234567890');
  assert.equal(read.meta.test_event_code, 'TEST987');

  const req = await buildChannelRequest('meta', {
    pixel_id: '1234567890',
    access_token: 'meta-secret-token',
    test_code: 'LEGACY123',
  }, {
    event_name: 'Purchase',
    event_id: 'INV-1',
    event_time: 1700000000,
    event_source_url: 'https://socialagent.site/pay/1',
    value: 500,
    currency: 'BDT',
  });
  assert.equal(JSON.parse(req.init.body).test_event_code, 'LEGACY123');
});

test('trackingGatewayView emits canonical test_event_code for Meta', () => {
  const view = trackingGatewayView({
    meta_enabled: true,
    meta_pixel_id: '999888',
    meta_access_token: 'tok-meta',
    meta_test_code: 'TEST_CODE_42',
  });
  assert.equal(view.meta.test_event_code, 'TEST_CODE_42');
});

test('Social CAPI brand without custom domain dispatches Purchase from flat tracking_settings and aligns quota to brandCode', async () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const future = '2027-01-30T00:00:00Z';
  const kv = createMemoryKv({
    'section:site:client-1:brand-1:tracking_settings': {
      brand_id: 'brand-1',
      client_id: 'client-1',
      domain: 'default',
      track_purchase: true,
      meta_enabled: true,
      meta_pixel_id: '555111222',
      meta_access_token: 'super-secret-meta-tok',
      meta_test_code: 'TEST_LIVE_1',
    },
    'client:client-1:services': {
      services: {
        social_capi: { status: 'on', expires_at: future },
      },
    },
  });

  const calls = [];
  const restore = mockFetch(async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
  });

  try {
    const resolved = await readBrandTrackingConfig(
      { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv },
      { hostname: '', clientId: 'client-1', brandId: 'brand-1', now },
    );
    assert.equal(resolved.meta.pixel_id, '555111222');

    const result = await dispatchPurchaseCapi(
      { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv },
      {
        hostname: '',
        clientId: 'client-1',
        brandId: 'brand-1',
        brandCode: '2-000099',
        invoiceNo: 'INV-SOCIAL-1',
        value: 1200,
        currency: 'BDT',
        eventSourceUrl: 'https://checkout.socialagent.site/INV-SOCIAL-1',
        now,
      },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /graph\.facebook\.com\/v19\.0\/555111222\/events/);
    assert.equal(calls[0].body.test_event_code, 'TEST_LIVE_1');
    assert.equal(calls[0].body.data[0].event_name, 'Purchase');
    assert.equal(calls[0].body.data[0].event_id, 'INV-SOCIAL-1');
    assert.equal(result.quota.key, 'capi_usage:2-000099:2026-12');
    assert.equal(result.quota.used, 1);
    assert.equal(result.quota.service_id, 'social_capi');
  } finally {
    restore();
  }
});

test('dispatchPurchaseCapi skips cleanly when track_purchase is false', async () => {
  const kv = createMemoryKv({
    'section:site:client-1:brand-1:tracking_settings': {
      brand_id: 'brand-1',
      client_id: 'client-1',
      domain: 'default',
      track_purchase: false,
      meta_enabled: true,
      meta_pixel_id: '555111222',
      meta_access_token: 'tok',
    },
  });
  const result = await dispatchPurchaseCapi(
    { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv },
    {
      clientId: 'client-1',
      brandId: 'brand-1',
      invoiceNo: 'INV-SKIP-1',
      value: 500,
      currency: 'BDT',
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.error, 'event_disabled');
});

test('GET/POST /tracking-settings and POST /capi-test handle Social CAPI without domain and never leak tokens', async () => {
  const future = '2028-01-30T00:00:00Z';
  const siteKv = createMemoryKv({
    'client:client-a:services': {
      services: {
        social_capi: { status: 'on', expires_at: future },
      },
    },
  });
  const brandKv = createMemoryKv({
    'brand:client-a:brand-a': {
      brand_id: 'brand-a',
      brand_unique_code: '2-000123',
      name: 'Social Shop',
    },
  });
  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    BRAND_KV: brandKv,
  };

  const saveHandler = getRoute(SITE_BUILDER_WRITE_ROUTES, 'POST', '/tracking-settings');
  const getHandler = getRoute(SITE_BUILDER_READ_ROUTES, 'GET', '/tracking-settings');
  const testHandler = getRoute(SITE_BUILDER_WRITE_ROUTES, 'POST', '/capi-test');

  const secretToken = 'EAAB_NEVER_LEAK_ME_12345';
  const saved = await saveHandler({
    env,
    clientId: 'client-a',
    body: {
      brand_id: 'brand-a',
      domain: 'default',
      meta_enabled: true,
      meta_pixel_id: '11223344',
      meta_access_token: secretToken,
      meta_test_code: 'TEST_PING_7',
    },
  });

  assert.equal(saved.ok, true);
  assert.equal(saved.edge_synced, false);
  assert.equal(saved.social_capi_ready, true);
  assert.deepEqual(saved.connected_channels, ['meta']);
  assert.equal(saved.settings.capi, undefined);

  const storedDoc = JSON.parse(await siteKv.get('section:site:client-a:brand-a:tracking_settings'));
  assert.equal(storedDoc.capi.meta.pixel_id, '11223344');
  assert.equal(storedDoc.capi.meta.test_event_code, 'TEST_PING_7');

  const fetched = await getHandler({
    env,
    clientId: 'client-a',
    query: { brand_id: 'brand-a' },
  });
  assert.equal(fetched.ok, true);
  assert.equal(fetched.social_capi_ready, true);
  assert.deepEqual(fetched.connected_channels, ['meta']);
  assert.equal(fetched.quota.service_active, true);
  assert.equal(JSON.stringify(fetched.connected_channels).includes(secretToken), false);
  assert.equal(JSON.stringify(fetched.quota).includes(secretToken), false);

  const restore = mockFetch(async () => new Response('{"events_received":1}', { status: 200 }));
  try {
    const testRes = await testHandler({
      env,
      clientId: 'client-a',
      body: { brand_id: 'brand-a', event_name: 'Purchase', test_event_code: 'TEST_PING_7' },
    });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.event_name, 'Purchase');
    assert.deepEqual(testRes.results, [{ channel: 'meta', ok: true, status: 200 }]);
    assert.equal(testRes.quota.used, 1);
    assert.equal(JSON.stringify(testRes).includes(secretToken), false);
  } finally {
    restore();
  }
});

test('MySiteWorkspace separates Social CAPI mode from Site CAPI mode', () => {
  const workspaceSrc = fs.readFileSync(
    new URL('../../src/components/my-site/MySiteWorkspace.jsx', import.meta.url),
    'utf8',
  );
  assert.match(workspaceSrc, /mode=\{activeSubSection === 'Social CAPI' \? 'social' : 'site'\}/);
});
