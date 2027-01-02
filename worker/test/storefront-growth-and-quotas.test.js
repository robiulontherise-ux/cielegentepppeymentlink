import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  isBotOrPrefetch,
  postViewsKey,
  postSummary,
  wishlistKey,
  handleWorkerRecordView,
} from '../middle-worker/src/index.js';
import {
  CAPI_BASE_MONTHLY_QUOTA,
  CAPI_EXTRA_PACK_EVENTS,
  CAPI_PERIOD_DAYS,
  capiMonthBucket,
  capiUsageKey,
  readCapiQuotaStatus,
  consumeCapiQuota,
} from '../shared/capi.js';
import {
  BASE_SOCIAL_CHANNELS,
  countConfiguredSocialChannels,
  readAllowedSocialChannels,
  enforceSocialChannelLimit,
} from '../api-worker/src/social.js';
import { PLATFORM_SERVICES } from '../../src/lib/pricingCatalog.js';
import { DEFAULT_SERVICES } from '../accessmaintainworker/src/pricing.js';
import { UNIFIED_PLATFORM_SERVICES } from '../billing-worker/src/pricing-core.js';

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

// (a) Storefront views counter, bot/prefetch filtering, debounce, and show_views toggle
test('views counter: bot and prefetch detection filters automated requests', () => {
  const makeReq = (ua, headers = {}, method = 'GET') => ({
    method,
    headers: {
      get: (name) => {
        const k = String(name || '').toLowerCase();
        if (k === 'user-agent') return ua;
        return headers[k] || '';
      },
    },
  });

  assert.equal(isBotOrPrefetch(makeReq('Googlebot/2.1 (+http://www.google.com/bot.html)')), true);
  assert.equal(isBotOrPrefetch(makeReq('Mozilla/5.0 Chrome/126.0', { 'sec-purpose': 'prefetch' })), true);
  assert.equal(isBotOrPrefetch(makeReq('curl/8.4.0')), true);
  assert.equal(isBotOrPrefetch(makeReq('Mozilla/5.0 Chrome/126.0', {}, 'HEAD')), true);
  assert.equal(isBotOrPrefetch(makeReq('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1')), false);
});

test('views counter: postSummary defaults show_views to true and preserves false', () => {
  const defaultSummary = postSummary({ slug: 'shoe', title: 'Shoe', category: 'fashion', views_count: 42 }, 1);
  assert.equal(defaultSummary.show_views, true);
  assert.equal(defaultSummary.views_count, 42);

  const hiddenSummary = postSummary({ slug: 'hat', title: 'Hat', category: 'fashion', show_views: false }, 2);
  assert.equal(hiddenSummary.show_views, false);
});

test('views counter: KV increments once per IP debounce window and ignores bots', async () => {
  const brandCode = 'BR_TEST_1';
  const workerKey = 'w'.repeat(32);
  const keyHashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(workerKey));
  const workerKeyHash = Array.from(new Uint8Array(keyHashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');

  const poolKv = makeKv({
    [`nc:pool:site:${brandCode}`]: JSON.stringify({
      brand_unique_code: brandCode,
      worker_key_hash: workerKeyHash,
      site_type: 'ecommerce',
    }),
  });
  const brandKv = makeKv();
  const env = { NC_POOL_STATE_KV: poolKv, BRAND_KV: brandKv };

  const makePostReq = (body, ua) => new Request('https://middle.test/api/nc/v1/views', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-brand-code': brandCode,
      'x-worker-key': workerKey,
      'x-sa-viewer-ip': '203.0.113.10',
      'x-sa-viewer-ua': ua,
    },
    body: JSON.stringify(body),
  });

  // 1) Bot is ignored
  const botRes = await handleWorkerRecordView(makePostReq({ slug: 'sneakers' }, 'Googlebot/2.1'), env);
  const botJson = await botRes.json();
  assert.equal(botRes.status, 200);
  assert.equal(botJson.counted, false);
  assert.equal(botJson.views_count, 0);

  // 2) Real visitor counted
  const realRes = await handleWorkerRecordView(makePostReq({ slug: 'sneakers' }, 'Mozilla/5.0 Chrome/126.0'), env);
  const realJson = await realRes.json();
  assert.equal(realJson.counted, true);
  assert.equal(realJson.views_count, 1);
  assert.equal(await brandKv.get(postViewsKey(brandCode, 'sneakers')), '1');

  // 3) Same IP refresh within debounce window is not double-counted
  const repeatRes = await handleWorkerRecordView(makePostReq({ slug: 'sneakers' }, 'Mozilla/5.0 Chrome/126.0'), env);
  const repeatJson = await repeatRes.json();
  assert.equal(repeatJson.counted, false);
  assert.equal(repeatJson.reason, 'debounced');
  assert.equal(repeatJson.views_count, 1);

  assert.equal(wishlistKey(brandCode, 'Alice@Example.com'), `wishlist:${brandCode}:alice@example.com`);
});

// (b) Wishlist strictly ecommerce-only & (c) Multi-item stepper + server-side checkout contract
test('generated storefront worker: wishlist is ecommerce-only and multi-item stepper never submits client prices', () => {
  const generated = fs.readFileSync(new URL('../nocode-client-worker/src/index.js', import.meta.url), 'utf8');

  // Check ACCOUNT_BUTTONS split: ecommerce includes wishlist, edtech does NOT
  const acctMatch = generated.match(/const ACCOUNT_BUTTONS = (\{[\s\S]*?\n\});/);
  assert.ok(acctMatch, 'ACCOUNT_BUTTONS must exist in generated client worker');
  const acctBlock = acctMatch[1];
  const ecomSection = acctBlock.split('edtech:')[0];
  const edtechSection = acctBlock.split('edtech:')[1];
  assert.match(ecomSection, /id:\s*'wishlist'/, 'ecommerce nav must include Wishlist');
  assert.doesNotMatch(edtechSection, /wishlist/i, 'edtech nav must NOT include Wishlist');

  // Route & proxy enforce ecommerce-only
  assert.match(generated, /url\.pathname === '\/account\/wishlist'[\s\S]{0,120}siteType !== 'ecommerce'/);
  assert.match(generated, /url\.pathname === '\/__sa_wishlist'[\s\S]{0,200}currentSiteType !== 'ecommerce'/);
  assert.match(generated, /const wishlistBtnHtml = siteType === 'ecommerce'/);

  // Views counter badge & beacon present
  assert.match(generated, /function viewsBadge\(/);
  assert.match(generated, /fetch\("\/__sa_views"/);

  // Multi-item checkboxes + inline steppers + Add to Cart / Order Now
  assert.match(generated, /sa-vx-multi-box/);
  assert.match(generated, /vx-inline-step/);
  assert.match(generated, /Item Subtotal/);
  assert.match(generated, /COD Due/);

  // Checkout payload only forwards variant_id, size, qty (no client-submitted price!)
  const checkoutMapMatch = generated.match(/var items=effectiveItems\(\)\.map\(function\(it\)\{return (\{[^}]+\});\}\);/);
  assert.ok(checkoutMapMatch, 'checkout item sanitizer must exist');
  assert.doesNotMatch(checkoutMapMatch[1], /price/i, 'client checkout payload must never include unit_price/price');
  assert.match(checkoutMapMatch[1], /variant_id/);
  assert.match(checkoutMapMatch[1], /size/);
  assert.match(checkoutMapMatch[1], /qty/);
});

// (d) CAPI 30-day monthly plan + KV quota tracking
test('CAPI 30-day monthly plan and KV usage quota enforce 100K base + extra pack', async () => {
  assert.equal(CAPI_PERIOD_DAYS, 30);
  assert.equal(CAPI_BASE_MONTHLY_QUOTA, 100000);
  assert.equal(CAPI_EXTRA_PACK_EVENTS, 100000);

  const now = Date.UTC(2026, 11, 15);
  assert.equal(capiMonthBucket(now), '2026-12');
  assert.equal(capiUsageKey('Shop-A', now), 'capi_usage:shop-a:2026-12');

  const kv = makeKv({
    'capi_usage:shop-a:2026-12': '99999',
  });
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };

  const before = await readCapiQuotaStatus(env, 'Shop-A', { clientId: 'c1', now });
  assert.equal(before.used, 99999);
  assert.equal(before.limit, 100000);
  assert.equal(before.exceeded, false);

  const after = await consumeCapiQuota(env, 'Shop-A', 1, { clientId: 'c1', now });
  assert.equal(after.used, 100000);
  assert.equal(after.exceeded, true);

  // Activating an unexpired extra_capi_events_100k pack unlocks +100,000 events
  await kv.put('client:c1:services', JSON.stringify({
    services: {
      extra_capi_events_100k: {
        status: 'on',
        qty: 1,
        expires_at: new Date(now + 10 * 86400 * 1000).toISOString(),
      },
    },
  }));
  const upgraded = await readCapiQuotaStatus(env, 'Shop-A', { clientId: 'c1', now });
  assert.equal(upgraded.limit, 200000);
  assert.equal(upgraded.exceeded, false);

  // Catalogues stay aligned across frontend, accessmaintainworker, and billing-worker
  for (const list of [PLATFORM_SERVICES, DEFAULT_SERVICES, UNIFIED_PLATFORM_SERVICES]) {
    const socialCapi = list.find((s) => s.id === 'social_capi');
    const siteCapi = list.find((s) => s.id === 'site_capi');
    const extraCapi = list.find((s) => s.id === 'extra_capi_events_100k');
    assert.ok(socialCapi && /requires active social bot automation/i.test(socialCapi.name));
    assert.doesNotMatch(socialCapi.name, /100K|unlimited/i);
    assert.ok(siteCapi && /100K events \/ 30 days/i.test(siteCapi.name));
    assert.ok(extraCapi && extraCapi.price === 300);
  }
});

// (e) Social agent 1 base channel limit enforced authoritatively from KV
test('social agent blocks 2nd channel without active extra_channel entitlement in KV', async () => {
  assert.equal(BASE_SOCIAL_CHANNELS, 1);
  const now = Date.UTC(2026, 11, 15);
  const oneChannel = {
    channels: {
      messenger: { page_id: '123', page_access_token: 'enc', meta_app_secret: 'enc' },
      instagram: { account_id: '', page_access_token: '', meta_app_secret: '' },
      telegram: { bot_token: '' },
    },
  };
  const twoChannels = {
    channels: {
      messenger: { page_id: '123', page_access_token: 'enc', meta_app_secret: 'enc' },
      instagram: { account_id: '456', page_access_token: 'enc', meta_app_secret: 'enc' },
      telegram: { bot_token: '' },
    },
  };

  assert.equal(countConfiguredSocialChannels(oneChannel), 1);
  assert.equal(countConfiguredSocialChannels(twoChannels), 2);

  const kv = makeKv();
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };

  assert.equal(await readAllowedSocialChannels(env, 'cli-1', now), 1);
  const blocked = await enforceSocialChannelLimit(env, 'cli-1', oneChannel, twoChannels, now);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'extra_channel_required');
  assert.match(blocked.upgrade_url, /addon=extra_channel/);

  // Expired extra_channel must still block
  await kv.put('client:cli-1:services', JSON.stringify({
    services: {
      extra_channel: { status: 'on', qty: 1, expires_at: new Date(now - 1000).toISOString() },
    },
  }));
  const stillBlocked = await enforceSocialChannelLimit(env, 'cli-1', oneChannel, twoChannels, now);
  assert.equal(stillBlocked.ok, false);

  // Active unexpired extra_channel unlocks 2nd channel
  await kv.put('client:cli-1:services', JSON.stringify({
    services: {
      extra_channel: { status: 'on', qty: 1, expires_at: new Date(now + 10 * 86400 * 1000).toISOString() },
    },
  }));
  assert.equal(await readAllowedSocialChannels(env, 'cli-1', now), 2);
  const allowed = await enforceSocialChannelLimit(env, 'cli-1', oneChannel, twoChannels, now);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.allowed_count, 2);
});

// (f) Clean Profile Service Location and Social Channel copy
test('profile location says Bangladesh Only (Dhaka & Chattogram) and social copy removes confusing free/ban-risk text', () => {
  const dashboard = fs.readFileSync(new URL('../../src/pages/Dashboard.jsx', import.meta.url), 'utf8');
  assert.match(dashboard, /Bangladesh Only/);
  assert.match(dashboard, /Dhaka &amp; Chattogram \(Bangladesh\)/);
  assert.match(dashboard, /10–15 ms/);
  assert.doesNotMatch(dashboard, /Worldwide \(Global Edge Network\)/);

  const pricing = fs.readFileSync(new URL('../../src/lib/pricingCatalog.js', import.meta.url), 'utf8');
  assert.doesNotMatch(pricing, /free channel/i);

  const billing = fs.readFileSync(new URL('../../src/components/my-section/ServiceBillingTab.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(billing, /free channel/i);

  const socialUi = fs.readFileSync(new URL('../../src/components/my-site/SocialCustomAgent.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(socialUi, /FREE \(Unofficial\)/i);
  assert.doesNotMatch(socialUi, /Ban Risk/i);
  assert.doesNotMatch(socialUi, /ban বা logout/i);
  assert.doesNotMatch(socialUi, /badge:\s*'FREE'/);
  assert.match(socialUi, /extra_channel_required/);
  assert.match(socialUi, /Add Extra Channel \(৳200\)/);
});

test('Rizon Address editor is always editable in SuperAdmin, renders with Copy Address, and Bangla QR has NO address box', () => {
  const adminSrc = fs.readFileSync(new URL('../../src/components/payment-hub/SuperAdminPanel.jsx', import.meta.url), 'utf8');
  const pagesSrc = fs.readFileSync(new URL('../billing-worker/src/pages.js', import.meta.url), 'utf8');

  // SuperAdmin editor checks method === 'rizon' || method === 'redotpay' (NOT method.copy_address catch-22).
  assert.match(adminSrc, /const supportsAddress = method\.method === 'rizon' \|\| method\.method === 'redotpay'/);
  assert.match(adminSrc, /Rizon Address \/ Wallet \/ Pay ID/);
  assert.doesNotMatch(adminSrc, /\{method\.copy_address && \(/);

  // Payment page: Rizon shows QR + Address + Copy Address (Copied! fallback), NO Download QR.
  const rizonPanel = pagesSrc.slice(pagesSrc.indexOf('id="panelRizon"'), pagesSrc.indexOf('id="panelRedot"'));
  assert.match(rizonPanel, /id="rizonQr"/);
  assert.match(rizonPanel, /id="rizonAddress"/);
  assert.match(rizonPanel, /id="rizonCopyAddress"/);
  assert.doesNotMatch(rizonPanel, /Download QR/i);
  assert.match(pagesSrc, /button\.textContent = 'Copied!'/);
  assert.match(pagesSrc, /document\.execCommand\('copy'\)/);

  // Payment page: Bangla QR (Nagad) shows QR + Download QR, NO address / Copy Address.
  const nagadPanel = pagesSrc.slice(pagesSrc.indexOf('id="panelNagad"'), pagesSrc.indexOf('</div>\n         <div id="nagadBackupBox"') !== -1 ? pagesSrc.indexOf('id="nagadBackupBox"') : pagesSrc.indexOf('</section>', pagesSrc.indexOf('id="panelNagad"')));
  assert.match(nagadPanel, /id="nagadQr"/);
  assert.match(nagadPanel, /id="nagadDownload"/);
  assert.doesNotMatch(nagadPanel, /address|Copy Address/i);
});

test('SuperAdmin Pricing & PDF export group ALL 24 canonical services across Common, E-commerce, and EdTech', () => {
  const adminSrc = fs.readFileSync(new URL('../../src/components/payment-hub/SuperAdminPanel.jsx', import.meta.url), 'utf8');
  const seed = JSON.parse(fs.readFileSync(new URL('../docs/platform-pricing.seed.json', import.meta.url), 'utf8'));

  assert.match(adminSrc, /Common \(Both E-commerce & EdTech\)/);
  assert.match(adminSrc, /Print \/ Export PDF Pricing/);
  assert.match(adminSrc, /Live Class Rate/);
  assert.match(adminSrc, /BDT \(৳\)/);
  assert.match(adminSrc, /USD \(\$\)/);

  const validCategories = new Set(['common', 'ecommerce', 'edtech']);
  assert.equal(PLATFORM_SERVICES.length, 24);
  assert.equal(DEFAULT_SERVICES.length, 24);
  assert.equal(UNIFIED_PLATFORM_SERVICES.length, 24);
  assert.equal(seed.services.length, 24);

  for (const svc of PLATFORM_SERVICES) {
    assert.ok(validCategories.has(svc.category), `Invalid category for ${svc.id}: ${svc.category}`);
    const access = DEFAULT_SERVICES.find((s) => s.id === svc.id);
    const billing = UNIFIED_PLATFORM_SERVICES.find((s) => s.id === svc.id);
    const seeded = seed.services.find((s) => s.id === svc.id);
    assert.ok(access && billing && seeded, `Missing ${svc.id} in one of the canonical catalogs`);
    assert.equal(access.category, svc.category, `Category mismatch (access) for ${svc.id}`);
    assert.equal(billing.category, svc.category, `Category mismatch (billing) for ${svc.id}`);
    assert.equal(seeded.category, svc.category, `Category mismatch (seed) for ${svc.id}`);
  }
});
