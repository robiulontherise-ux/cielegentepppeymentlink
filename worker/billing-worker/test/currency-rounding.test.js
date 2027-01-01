import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_PLATFORM_PRICING,
  LEGACY_PLATFORM_SERVICES,
  SERVICE_KV_TARGETS,
  UNIFIED_PLATFORM_SERVICES,
  USD_TO_BDT,
  bdtToUsd,
  computeInvoiceTotals,
  normalizePricing,
  publicServiceList,
  roundPlainBdt,
  usdToBdt,
} from '../src/pricing-core.js';
import {
  EDTECH_R2_STORAGE_PLANS,
  NOCODE_WEBSITE_FEATURES,
  PLATFORM_COMBOS as FE_COMBOS,
  PLATFORM_SERVICES as FE_SERVICES,
  SOCIAL_AGENT_PLANS,
  USD_TO_BDT as FE_USD_TO_BDT,
  bdtToUsd as feBdtToUsd,
  roundPlainBdt as feRoundPlainBdt,
  usdToBdt as feUsdToBdt,
} from '../../../src/lib/pricingCatalog.js';
import { DEFAULT_SERVICES as ACCESS_DEFAULT_SERVICES, SERVICE_IDS as ACCESS_SERVICE_IDS } from '../../accessmaintainworker/src/pricing.js';
import { invoicePage } from '../src/pages.js';
import { handleRequest } from '../src/index.js';
import { authToken, makeEnv } from './payment-helpers.js';

test('USD_TO_BDT is 125 and roundPlainBdt enforces clean multiples of 5 (never *99 or decimals)', () => {
  assert.equal(USD_TO_BDT, 125);
  assert.equal(FE_USD_TO_BDT, 125);

  const cases = [
    [0, 0],
    [-10, 0],
    [NaN, 0],
    [Infinity, 0],
    [499, 500],
    [399, 400],
    [299, 300],
    [599, 600],
    [799, 800],
    [125.4, 130],
    [125, 125],
    [250, 250],
    [375, 375],
    [500, 500],
    [1000, 1000],
    [4.0 * 125, 500],
    [6.4 * 125, 800],
    [4.8 * 125, 600],
    [3.2 * 125, 400],
    [2.4 * 125, 300],
    [1.6 * 125, 200],
  ];
  for (const [input, expected] of cases) {
    assert.equal(roundPlainBdt(input), expected, `backend roundPlainBdt(${input})`);
    assert.equal(feRoundPlainBdt(input), expected, `frontend roundPlainBdt(${input})`);
  }

  assert.equal(usdToBdt(5), 625);
  assert.equal(usdToBdt(2), 250);
  assert.equal(usdToBdt(3), 375);
  assert.equal(usdToBdt(1), 125);
  assert.equal(feUsdToBdt(5), 625);
  assert.equal(feUsdToBdt(2), 250);
  assert.equal(bdtToUsd(500), 4);
  assert.equal(feBdtToUsd(800), 6.4);
});

test('unified catalogue has no *99 BDT defaults on frontend or backend', () => {
  for (const svc of [...UNIFIED_PLATFORM_SERVICES, ...FE_SERVICES]) {
    assert.equal(svc.price % 5, 0, `${svc.id} price ${svc.price} must be a multiple of 5`);
    assert.notEqual(svc.price % 100, 99, `${svc.id} price ${svc.price} must never end in 99`);
  }
  for (const combo of FE_COMBOS) {
    assert.equal(combo.price % 5, 0, `${combo.id} price ${combo.price} must be a multiple of 5`);
    assert.notEqual(combo.price % 100, 99, `${combo.id} price ${combo.price} must never end in 99`);
  }
});

test('LEGACY_PLATFORM_SERVICES keep explicit USD currency and convert $5->625 / $2->250 in BDT', () => {
  const site = LEGACY_PLATFORM_SERVICES.find((s) => s.id === 'no-code-website');
  const capi = LEGACY_PLATFORM_SERVICES.find((s) => s.id === 'capi');
  assert.equal(site.currency, 'USD');
  assert.equal(site.price, 5);
  assert.equal(capi.currency, 'USD');
  assert.equal(capi.price, 2);

  const normalized = normalizePricing(null);
  assert.equal(normalized.currency, 'BDT');
  const nSite = normalized.services.find((s) => s.id === 'no-code-website');
  const nCapi = normalized.services.find((s) => s.id === 'capi');
  assert.equal(nSite.price, 625);
  assert.equal(nSite.price_bdt, 625);
  assert.equal(nSite.price_usd, 5);
  assert.equal(nSite.base_currency, 'USD');
  assert.equal(nCapi.price, 250);
  assert.equal(nCapi.price_bdt, 250);
  assert.equal(nCapi.price_usd, 2);

  const totals = computeInvoiceTotals({
    serviceIds: ['no-code-website', 'capi'],
    pricing: DEFAULT_PLATFORM_PRICING,
  });
  assert.equal(totals.ok, true);
  assert.equal(totals.currency, 'BDT');
  assert.equal(totals.total, 875);
  assert.equal(totals.total_usd, 7);
  assert.equal(totals.total_bdt, 875);

  const list = publicServiceList(
    {
      client_id: 'c1',
      invoices: {},
      services: {
        'no-code-website': { status: 'on', expires_at: new Date(Date.now() + 86400000).toISOString(), invoice_no: 'BIL-1' },
      },
      reminders: {},
    },
    { currency: 'BDT', services: [{ id: 'social_bot_base', name: 'Social Bot Base', price: 499 }] },
  );
  const legacyRow = list.find((r) => r.service_id === 'no-code-website');
  assert.equal(legacyRow.price, 625);
  assert.equal(legacyRow.price_usd, 5);
  assert.equal(legacyRow.price_bdt, 625);
});

test('Super Admin BDT override 499 normalizes cleanly to 500', () => {
  const normalized = normalizePricing({
    currency: 'BDT',
    services: [
      { id: 'social_bot_base', name: 'Social Bot Base', price: 499, available: true, visible: true },
      { id: 'order_mode_payment_link', name: 'Payment Link', price: 399, available: true, visible: true },
      { id: 'cname_edge_cache', name: 'CNAME', price: 299, available: true, visible: true },
      { id: 'social_capi', name: 'Social CAPI', price: 599, available: true, visible: true },
      { id: 'digital_social_base', name: 'Digital Base', price: 799, available: true, visible: true },
      { id: 'order_mode_full_cod', name: 'Full COD', price: 0, available: true, visible: true },
    ],
  });
  const byId = Object.fromEntries(normalized.services.map((s) => [s.id, s]));
  assert.equal(byId.social_bot_base.price, 500);
  assert.equal(byId.social_bot_base.price_usd, 4);
  assert.equal(byId.order_mode_payment_link.price, 400);
  assert.equal(byId.cname_edge_cache.price, 300);
  assert.equal(byId.social_capi.price, 600);
  assert.equal(byId.digital_social_base.price, 800);
  assert.equal(byId.order_mode_full_cod.price, 0);
});

test('order_mode_full_cod (0 BDT) creates, renders Activate Free Service, and activates cleanly', async () => {
  const { env, brandKv } = makeEnv();
  env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.set(
    'platform:pricing',
    JSON.stringify({
      currency: 'BDT',
      services: [{ id: 'order_mode_full_cod', name: 'Full COD Order Mode', price: 0, available: true, visible: true }],
    }),
  );

  const createdRes = await handleRequest(new Request('https://billing.socialagent.site/api/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ service_ids: ['order_mode_full_cod'] }),
  }), env);
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.equal(created.invoice.amount, 0);

  // Invoice HTML hides direct QR/email boxes and shows Activate Free Service
  const html = invoicePage({
    invoice: created.invoice,
    payMethods: [{ method: 'nagad', label: 'Nagad', enabled: true }],
    payUrl: created.pay_url,
    cancelUrl: created.cancel_url,
    sig: created.sig,
    ts: created.ts,
  });
  assert.match(html, /Activate Free Service/);
  assert.equal(html.includes('id="nagadStart"'), false);

  // Direct payment session rejects 0 amount safely
  const sessionRes = await handleRequest(new Request('https://billing.socialagent.site/api/pay/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoice_no: created.invoice.invoice_no, method: 'nagad', sender_phone: '01712345678', sig: created.sig, ts: created.ts }),
  }), env);
  assert.equal(sessionRes.status, 400);
  assert.equal((await sessionRes.json()).error, 'invalid_amount');

  // Direct free confirmation endpoint activates the service for 30 days
  const payRes = await handleRequest(new Request(
    `https://billing.socialagent.site/api/invoices/${encodeURIComponent(created.invoice.invoice_no)}/pay?sig=${created.sig}&ts=${created.ts}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
  ), env);
  assert.equal(payRes.status, 200);
  const paid = await payRes.json();
  assert.equal(paid.ok, true);
  assert.equal(paid.invoice.status, 'paid');
  const brandState = JSON.parse(await brandKv.get('client:client-1:services'));
  assert.equal(brandState.services.order_mode_full_cod.status, 'on');
});

test('edtech_r2_storage GB plans match USD/BDT rules, have no student limit, and honor rounded overrides', () => {
  const expected = [
    ['edtech_r2_storage_10gb', 10, 16.0, 2000],
    ['edtech_r2_storage_50gb', 50, 80.0, 10000],
    ['edtech_r2_storage_100gb', 100, 160.0, 20000],
  ];

  for (const [id, gb, usd, bdt] of expected) {
    const plan = EDTECH_R2_STORAGE_PLANS.find((p) => p.id === id);
    assert.ok(plan, `Missing frontend plan ${id}`);
    assert.equal(plan.storageGb, gb);
    assert.equal(plan.priceUsd, usd);
    assert.equal(plan.priceBdt, bdt);
    assert.equal(plan.studentLimit, null);

    const feSvc = FE_SERVICES.find((s) => s.id === id);
    assert.ok(feSvc, `Missing PLATFORM_SERVICES entry ${id}`);
    assert.equal(feSvc.price, bdt);
    assert.equal(feSvc.priceUsd, usd);

    const beSvc = UNIFIED_PLATFORM_SERVICES.find((s) => s.id === id);
    assert.ok(beSvc, `Missing UNIFIED_PLATFORM_SERVICES entry ${id}`);
    assert.equal(beSvc.price, bdt);
    assert.equal(beSvc.price_usd, usd);
    assert.equal(beSvc.price_bdt, bdt);
    assert.equal(beSvc.currency, 'BDT');
  }

  const overridden = normalizePricing({
    currency: 'BDT',
    services: [
      { id: 'edtech_r2_storage_10gb', price: 1998 },
      { id: 'edtech_r2_storage_50gb', price_bdt: 9997 },
      { id: 'edtech_r2_storage_100gb', currency: 'USD', price_usd: 160.5 },
    ],
  });
  const byId = Object.fromEntries(overridden.services.map((s) => [s.id, s]));
  assert.equal(byId.edtech_r2_storage_10gb.price, 2000);
  assert.equal(byId.edtech_r2_storage_10gb.price_bdt, 2000);
  assert.equal(byId.edtech_r2_storage_50gb.price, 10000);
  assert.equal(byId.edtech_r2_storage_50gb.price_bdt, 10000);
  assert.equal(byId.edtech_r2_storage_100gb.price, 20065);
  assert.equal(byId.edtech_r2_storage_100gb.price_usd, 160.5);
});

test('nocode_website ($4.00 / ৳500) is synced across pricingCatalog, accessmaintainworker, seed JSON, and billing-worker', () => {
  const feSvc = FE_SERVICES.find((s) => s.id === 'nocode_website');
  assert.ok(feSvc);
  assert.equal(feSvc.name, 'No-Code Website');
  assert.equal(feSvc.price, 500);
  assert.equal(feSvc.priceUsd, 4.0);
  assert.equal(feSvc.visible, true);
  assert.equal(NOCODE_WEBSITE_FEATURES.length, 5);
  assert.deepEqual(feSvc.features, [...NOCODE_WEBSITE_FEATURES]);

  for (const catKey of ['ecommerce', 'digital']) {
    const plan = SOCIAL_AGENT_PLANS[catKey];
    const siteOptions = plan.options.slice(1, -1);
    const nocodeOpt = siteOptions.find(([key]) => key === 'nocodeWebsite');
    assert.ok(nocodeOpt, `${catKey} Site Section must include nocodeWebsite`);
    assert.equal(nocodeOpt[1], 'No-Code Website');
    assert.equal(nocodeOpt[3], 4.0);
    const siteSectionMeta = plan.sections.find(([title]) => title === 'Site Section');
    assert.match(siteSectionMeta[1], /No-Code Website/);
  }

  assert.ok(ACCESS_SERVICE_IDS.includes('nocode_website'));
  const accessSvc = ACCESS_DEFAULT_SERVICES.find((s) => s.id === 'nocode_website');
  assert.ok(accessSvc);
  assert.equal(accessSvc.price, 500);
  assert.equal(accessSvc.available, true);
  assert.equal(accessSvc.visible, true);

  const seedRaw = JSON.parse(fs.readFileSync(new URL('../../docs/platform-pricing.seed.json', import.meta.url), 'utf8'));
  const seedSvc = seedRaw.services.find((s) => s.id === 'nocode_website');
  assert.ok(seedSvc);
  assert.equal(seedSvc.price, 500);
  assert.equal(seedSvc.available, true);
  assert.equal(seedSvc.visible, true);

  assert.equal(SERVICE_KV_TARGETS.nocode_website, 'service');
  assert.equal(SERVICE_KV_TARGETS['no-code-website'], 'service');
  const beSvc = UNIFIED_PLATFORM_SERVICES.find((s) => s.id === 'nocode_website');
  assert.ok(beSvc);
  assert.equal(beSvc.price, 500);
  assert.equal(beSvc.price_bdt, 500);
  assert.equal(beSvc.price_usd, 4.0);
  assert.equal(beSvc.currency, 'BDT');
});

