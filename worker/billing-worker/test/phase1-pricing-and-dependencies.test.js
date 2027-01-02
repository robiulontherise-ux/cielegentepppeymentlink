import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handleRequest } from '../src/index.js';
import {
  DEFAULT_LIVE_CLASS_RATE,
  UNIFIED_PLATFORM_SERVICES,
  buildPendingInvoice,
  checkServiceRequirements,
  enablePurchasedServices,
  expireDueServices,
  normalizePricing,
  publicServiceList,
} from '../src/pricing-core.js';
import { buildPaymentSession } from '../src/payment-core.js';
import { startPaymentSession } from '../src/payment-store.js';
import { BASE, CLIENT_ID, authToken, makeEnv } from './payment-helpers.js';

const readText = (relPath) => fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');

test('storage plans are ৳2,000 / ৳10,000 / ৳20,000 with unlimited views & students', () => {
  const pricing = readText('../../../src/lib/pricingCatalog.js');
  const byId = Object.fromEntries(UNIFIED_PLATFORM_SERVICES.map((s) => [s.id, s]));
  assert.equal(byId.edtech_r2_storage_10gb.price_bdt, 2000);
  assert.equal(byId.edtech_r2_storage_10gb.price_usd, 16);
  assert.equal(byId.edtech_r2_storage_50gb.price_bdt, 10000);
  assert.equal(byId.edtech_r2_storage_50gb.price_usd, 80);
  assert.equal(byId.edtech_r2_storage_100gb.price_bdt, 20000);
  assert.equal(byId.edtech_r2_storage_100gb.price_usd, 160);
  assert.match(pricing, /Unlimited Students · Unlimited Views · No View Limit/);

  assert.equal(DEFAULT_LIVE_CLASS_RATE.usd_per_participant_min, 0.0022);
  assert.equal(DEFAULT_LIVE_CLASS_RATE.bdt_per_participant_min, 0.275);
  assert.equal(DEFAULT_LIVE_CLASS_RATE.max_viewers, 5000);
  assert.equal(DEFAULT_LIVE_CLASS_RATE.max_speakers, 20);
});

test('client EdTechMediaPricing & ServiceBillingTab leak zero cost/profit/CF strings and reorder Site above Social', () => {
  const mediaUi = readText('../../../src/components/EdTechMediaPricing.jsx');
  const billingUi = readText('../../../src/components/my-section/ServiceBillingTab.jsx');

  // Zero wholesale/profit/vendor leaks in client UI
  for (const forbidden of [
    'মাসিক খরচ ও মুনাফার হিসাব',
    'Estimated Profit',
    'Base Media Cost',
    'Suggested Profit Margin',
    'CF Cost',
    'CF:',
    'Cloudflare',
    'RealtimeKit',
  ]) {
    assert.ok(!mediaUi.includes(forbidden), `EdTechMediaPricing.jsx must not expose "${forbidden}"`);
  }

  // Unified Live Class rate & 5,000 viewer scale
  assert.match(mediaUi, /Pay \/ Activate/);
  assert.match(mediaUi, /Top Up Live Credits/);
  assert.match(mediaUi, /Adaptive Streaming/);
  assert.match(mediaUi, /Coming Soon/);
  assert.ok(mediaUi.indexOf('1. TOP — Recorded Video Upload Storage') < mediaUi.indexOf('2. MIDDLE'));
  assert.ok(mediaUi.indexOf('2. MIDDLE') < mediaUi.indexOf('3. BOTTOM — Adaptive Streaming'));

  // Site Section rendered ABOVE Social Section
  assert.ok(
    billingUi.indexOf('Site Section') < billingUi.indexOf('Social Section'),
    'ServiceBillingTab must render Site Section ABOVE Social Section',
  );

  // Social CAPI must not show 100K event limit
  const socialCapiBlock = billingUi.slice(billingUi.indexOf('social_capi: {'), billingUi.indexOf('extra_channel: {'));
  assert.ok(!socialCapiBlock.includes('100,000') && !socialCapiBlock.includes('100K'));
  assert.match(socialCapiBlock, /Requires active Social Bot Automation/);
  assert.match(socialCapiBlock, /AI reply credits/);
});

test('Extra Channel and Social CAPI enforce 403 base_plan_required and pause/resume preserves remaining days', async () => {
  assert.equal(checkServiceRequirements(['extra_channel'], []).error, 'base_plan_required');
  assert.equal(checkServiceRequirements(['social_capi'], []).error, 'base_plan_required');
  assert.equal(checkServiceRequirements(['extra_channel'], ['social_bot_base']).ok, true);
  assert.equal(checkServiceRequirements(['extra_channel'], ['digital_social_base']).ok, true);
  assert.equal(checkServiceRequirements(['extra_channel', 'social_bot_base'], []).ok, true);

  const { env, serviceKv } = makeEnv();
  serviceKv.store.set('platform:pricing', JSON.stringify({
    currency: 'BDT',
    services: [
      { id: 'social_bot_base', name: 'Social Bot Base', price: 500, available: true },
      { id: 'extra_channel', name: 'Extra Channel', price: 200, available: true },
      { id: 'social_capi', name: 'Social CAPI', price: 0, available: true },
    ],
  }));
  const blocked = await handleRequest(new Request(`${BASE}/api/invoices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ service_ids: ['extra_channel'] }),
  }), env);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, 'base_plan_required');

  const now = Date.parse('2027-02-01T00:00:00.000Z');
  const dayMs = 24 * 60 * 60 * 1000;
  const initialState = {
    client_id: CLIENT_ID,
    invoices: {},
    reminders: {},
    services: {
      social_bot_base: { status: 'on', expires_at: new Date(now - 1000).toISOString(), invoice_no: 'INV-BASE-1' },
      extra_channel: { status: 'on', expires_at: new Date(now + 12 * dayMs).toISOString(), invoice_no: 'INV-EXT-1' },
    },
  };

  // Base expiry pauses Extra Channel and preserves exact 12 remaining days
  const expired = expireDueServices(initialState, now);
  assert.equal(expired.state.services.social_bot_base.status, 'off');
  assert.equal(expired.state.services.extra_channel.status, 'paused');
  assert.equal(expired.state.services.extra_channel.remaining_ms, 12 * dayMs);

  const rows = publicServiceList(expired.state, normalizePricing(null), now);
  const extRow = rows.find((r) => r.service_id === 'extra_channel');
  assert.equal(extRow.state, 'paused');
  assert.equal(extRow.days_left, 12);

  // Renewing Base Plan automatically resumes Extra Channel with the preserved 12 days
  const later = now + 5 * dayMs;
  const renewInvoice = buildPendingInvoice({
    clientId: CLIENT_ID,
    kind: 'services',
    items: [{ service_id: 'social_bot_base', name: 'Social Bot Base', price: 500, days: 30 }],
    amount: 500,
    currency: 'BDT',
    now: later,
  });
  const resumed = enablePurchasedServices(expired.state, renewInvoice, later);
  assert.equal(resumed.state.services.extra_channel.status, 'on');
  assert.equal(Date.parse(resumed.state.services.extra_channel.expires_at), later + 12 * dayMs);
  assert.ok(resumed.enabled.some((e) => e.service_id === 'extra_channel' && e.resumed === true));
});

test('POST /api/invoices/exam-wallet-topup creates unpaid exam_wallet_topup invoice wired to settlement', async () => {
  const { env } = makeEnv();
  const res = await handleRequest(new Request(`${BASE}/api/invoices/exam-wallet-topup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ amount_usd: 10, brand_code: 'BRAND-EDTECH-1' }),
  }), env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.invoice.kind, 'exam_wallet_topup');
  assert.equal(data.invoice.status, 'pending');
  assert.equal(data.invoice.amount, 10);
  assert.equal(data.invoice.currency, 'USD');
  assert.equal(data.invoice.meta.exam_wallet, true);
  assert.equal(data.invoice.meta.brand_unique_code, 'BRAND-EDTECH-1');
  assert.match(data.pay_url, /^\/invoice\/BIL-/);

  // Payment session preserves exam_wallet_topup kind & uses 4-decimal micro-offset
  const built = buildPaymentSession({ invoice: data.invoice, method: 'rizon', microOffset: 42, microDecimals: 4 });
  assert.equal(built.ok, true);
  assert.equal(built.session.kind, 'exam_wallet_topup');
  assert.equal(built.session.amount, 10.0042);
  assert.equal(built.session.amount_bdt, 1250);
  assert.equal(built.session.amount_usd, 10);
});

test('POST /api/invoices/live-topup creates unpaid live credit invoice from exact server rate packages', async () => {
  const { env } = makeEnv();
  const res = await handleRequest(new Request(`${BASE}/api/invoices/live-topup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ package_id: 'live-600', brand_code: 'BRAND-EDTECH-1' }),
  }), env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.invoice.kind, 'edtech_topup');
  assert.equal(data.invoice.status, 'pending');
  assert.equal(data.invoice.meta.kind, 'live');
  assert.equal(data.minutes, 600);
  assert.equal(data.amount, 1.32);
  assert.equal(data.amount_usd, 1.32);
  assert.equal(data.amount_bdt, 165);
  assert.equal(data.invoice.amount_bdt, 165);
  assert.equal(data.invoice.amount_usd, 1.32);
});

test('POST /api/invoices allows standalone Video Storage (10/50/100 GB) with zero active services and stale KV pricing', async () => {
  const { env, serviceKv } = makeEnv();
  // Simulate legacy KV snapshot missing edtech_r2_storage_* entries
  serviceKv.store.set('platform:pricing', JSON.stringify({
    currency: 'BDT',
    services: [
      { id: 'social_bot_base', name: 'Social Bot Base', price: 500, available: true },
    ],
  }));
  for (const [id, expectedBdt, expectedUsd] of [
    ['edtech_r2_storage_10gb', 2000, 16],
    ['edtech_r2_storage_50gb', 10000, 80],
    ['edtech_r2_storage_100gb', 20000, 160],
  ]) {
    const res = await handleRequest(new Request(`${BASE}/api/invoices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
      body: JSON.stringify({ service_ids: [id] }),
    }), env);
    assert.equal(res.status, 201, `${id} must create a pending invoice even with zero active services`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.invoice.status, 'pending');
    assert.equal(data.invoice.amount_bdt, expectedBdt);
    assert.equal(data.invoice.amount_usd, expectedUsd);
    assert.match(data.pay_url, /^\/invoice\/BIL-/);
  }
});

test('Rizon/RedotPay concurrent unique fractional cent collision is prevented by optimistic lock verification', async () => {
  const { serviceKv: kv } = makeEnv();
  const now = Date.now();
  const invA = buildPendingInvoice({ clientId: 'c1', kind: 'services', amount: 10, currency: 'USD', now });
  const invB = buildPendingInvoice({ clientId: 'c2', kind: 'services', amount: 10, currency: 'USD', now });

  const sesA = buildPaymentSession({ invoice: invA, method: 'rizon', microOffset: 37, microDecimals: 4, now }).session;
  const sesB = buildPaymentSession({ invoice: invB, method: 'redotpay', microOffset: 37, microDecimals: 4, now }).session;

  const first = await startPaymentSession(kv, sesA, now);
  assert.equal(first.ok, true);

  // Same method + same amount must collide
  const sesC = buildPaymentSession({ invoice: invB, method: 'rizon', microOffset: 37, microDecimals: 4, now }).session;
  const collision = await startPaymentSession(kv, sesC, now);
  assert.equal(collision.ok, false);
  assert.equal(collision.error, 'amount_collision');

  // Different rail keeps independent lock
  const otherRail = await startPaymentSession(kv, sesB, now);
  assert.equal(otherRail.ok, true);

  // Simulate post-write race where another writer won the amount lock
  const raceKv = {
    store: new Map(kv.store),
    async get(k) { return this.store.get(k) ?? null; },
    async put(k, v) {
      if (k.startsWith('pay_lock:amount:rizon:10.00550')) {
        this.store.set(k, JSON.stringify({ session_id: 'ffffffffffffffffffffffffffffffff', invoice_no: 'WINNER' }));
        return;
      }
      this.store.set(k, v);
    },
    async delete(k) { this.store.delete(k); },
  };
  const invRace = buildPendingInvoice({ clientId: 'c3', kind: 'services', amount: 10, currency: 'USD', now });
  const sesRace = buildPaymentSession({ invoice: invRace, method: 'rizon', microOffset: 55, microDecimals: 4, now }).session;
  const raceResult = await startPaymentSession(raceKv, sesRace, now);
  assert.equal(raceResult.ok, false);
  assert.equal(raceResult.error, 'amount_collision');
  assert.equal(raceKv.store.has(`pay_session:${sesRace.session_id}`), false);
});
