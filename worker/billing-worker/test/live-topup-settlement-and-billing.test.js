import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handleRequest } from '../src/index.js';
import {
  DEFAULT_TOPUP_PACKAGES,
  SERVICE_KV_TARGETS,
  applyServiceStateToKvs,
  computeLiveTopupPrice,
  normalizeTopupPackages,
} from '../src/pricing-core.js';
import { hmacSha256Hex, currentTimestamp } from '../../shared/checkoutSignature.js';
import { BASE, CLIENT_ID, HMAC_SECRET, authToken, makeEnv } from './payment-helpers.js';
import {
  handleInternalEdtechTopupCredit,
  handleInternalExamWalletCredit,
} from '../../middle-worker/src/index.js';

const readText = (relPath) => fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');

test('Live Class top-up packs and custom minutes compute strictly from canonical rate (no stale $4/$15 packs)', async () => {
  // Default packs match $0.0022/min and ৳0.275/min exactly.
  assert.equal(DEFAULT_TOPUP_PACKAGES.live.length, 3);
  for (const pack of DEFAULT_TOPUP_PACKAGES.live) {
    assert.equal(pack.price, Math.round(pack.minutes * 0.0022 * 100) / 100);
    assert.equal(pack.price_bdt, Math.round(pack.minutes * 0.275 * 100) / 100);
  }
  assert.equal(DEFAULT_TOPUP_PACKAGES.live[0].id, 'live-600');
  assert.equal(DEFAULT_TOPUP_PACKAGES.live[0].price, 1.32);
  assert.equal(DEFAULT_TOPUP_PACKAGES.live[0].price_bdt, 165);

  // Even a custom SuperAdmin live_class_rate updates pack pricing authoritatively.
  const customRate = { usd_per_participant_min: 0.006, bdt_per_participant_min: 0.75 };
  const customPacks = normalizeTopupPackages(null, customRate);
  assert.equal(customPacks.live[0].price, 3.6);
  assert.equal(customPacks.live[0].price_bdt, 450);

  // Server computes custom exact minutes from canonical rate and ignores any spoofed client price.
  const { env, serviceKv } = makeEnv();
  serviceKv.store.set('platform:pricing', JSON.stringify({
    currency: 'BDT',
    live_class_rate: customRate,
    services: [],
  }));

  const belowMin = await handleRequest(new Request(`${BASE}/api/invoices/live-topup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ minutes: 50, brand_code: 'BRAND-EDTECH-1' }),
  }), env);
  assert.equal(belowMin.status, 400);
  assert.equal((await belowMin.json()).error, 'invalid_minutes');

  const res = await handleRequest(new Request(`${BASE}/api/invoices/live-topup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ minutes: 900, amount: 0.01, price: 0.01, brand_code: 'BRAND-EDTECH-1' }),
  }), env);
  assert.equal(res.status, 201);
  const data = await res.json();
  const expected = computeLiveTopupPrice(900, customRate);
  assert.equal(data.invoice.status, 'pending');
  assert.equal(data.minutes, 900);
  assert.equal(data.amount, expected.price_usd);
  assert.equal(data.amount_bdt, expected.price_bdt);
  assert.equal(data.amount, 5.4);
  assert.equal(data.amount_bdt, 675);
});

test('EdTech credit settlement: Video Storage activates in service KV without pre-existing course; Live Minutes & Exam Wallet credit idempotently', async () => {
  // 1. Video Storage targets SOCIAL_AGENT_WEBSITE_SERVICE_KV directly (no course required)
  for (const planId of ['edtech_r2_storage_10gb', 'edtech_r2_storage_50gb', 'edtech_r2_storage_100gb']) {
    assert.equal(SERVICE_KV_TARGETS[planId], 'service');
  }
  const { env, serviceKv, brandKv } = makeEnv();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const storageRes = await applyServiceStateToKvs(env, CLIENT_ID, [
    { service_id: 'edtech_r2_storage_50gb', status: 'on', expires_at: expiresAt, invoice_no: 'INV-R2-50' },
  ]);
  assert.equal(storageRes.ok, true);
  const savedServices = JSON.parse(serviceKv.store.get(`client:${CLIENT_ID}:services`));
  assert.equal(savedServices.services.edtech_r2_storage_50gb.status, 'on');

  // 2. Live Class Minutes credit is HMAC-verified & strictly idempotent per invoice_no
  const midEnv = {
    HMAC_SECRET,
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
  };
  const brand = 'BRAND-EDTECH-1';
  const ts1 = currentTimestamp();
  const sig1 = await hmacSha256Hex(HMAC_SECRET, `topup-credit|${brand}|live|600|INV-LIVE-1|${ts1}`);
  const makeLiveReq = () => new Request('https://nc-middle.socialagent.site/api/nc/v1/internal/edtech/topup/credit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: brand, kind: 'live', minutes: 600, invoice_no: 'INV-LIVE-1', ts: ts1, signature: sig1 }),
  });

  const liveFirst = await handleInternalEdtechTopupCredit(makeLiveReq(), midEnv);
  assert.equal(liveFirst.status, 200);
  const liveFirstJson = await liveFirst.json();
  assert.equal(liveFirstJson.ok, true);
  assert.equal(liveFirstJson.already, false);
  const totalAfterFirst = liveFirstJson.quota.live_total;
  assert.ok(totalAfterFirst >= 600);

  const liveRetry = await handleInternalEdtechTopupCredit(makeLiveReq(), midEnv);
  const liveRetryJson = await liveRetry.json();
  assert.equal(liveRetryJson.ok, true);
  assert.equal(liveRetryJson.already, true);
  assert.equal(liveRetryJson.quota.live_total, totalAfterFirst);

  // 3. Exam Wallet credit is HMAC-verified & strictly idempotent per reference (invoice_no)
  const ts2 = currentTimestamp();
  const sig2 = await hmacSha256Hex(HMAC_SECRET, `exam-wallet-credit|${brand}|10.00|INV-EXAM-1|${ts2}`);
  const makeExamReq = () => new Request('https://nc-middle.socialagent.site/api/nc/v1/internal/edtech/exam-wallet/credit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: brand, amount_usd: 10, reference: 'INV-EXAM-1', ts: ts2, signature: sig2 }),
  });

  const examFirst = await handleInternalExamWalletCredit(makeExamReq(), midEnv);
  assert.equal(examFirst.status, 200);
  const examFirstJson = await examFirst.json();
  assert.equal(examFirstJson.ok, true);
  assert.equal(examFirstJson.already, false);
  assert.equal(examFirstJson.wallet.balance_usd, 10);

  const examRetry = await handleInternalExamWalletCredit(makeExamReq(), midEnv);
  const examRetryJson = await examRetry.json();
  assert.equal(examRetryJson.ok, true);
  assert.equal(examRetryJson.already, true);
  assert.equal(examRetryJson.wallet.balance_usd, 10);
});

test('ServiceBillingTab does NOT auto-select Social Bot Base or Order Mode, and UI carries Custom Website API note', () => {
  const billingUi = readText('../../../src/components/my-section/ServiceBillingTab.jsx');
  const paymentLinksUi = readText('../../../src/components/payment-hub/PaymentLinks.jsx');
  const pricingCatalog = readText('../../../src/lib/pricingCatalog.js');
  const mediaUi = readText('../../../src/components/EdTechMediaPricing.jsx');

  // Social Bot Base & Order Mode must NOT be auto-selected on open/switch
  assert.ok(!billingUi.includes('const ids = [activeCategoryConfig.baseId]'));
  assert.ok(!billingUi.includes("useState('order_mode_full_cod')"));
  assert.ok(!billingUi.includes("defaultOrderMode: 'order_mode_full_cod'"));
  assert.match(billingUi, /const \[orderModeId, setOrderModeId\] = useState\(''\);/);
  assert.match(billingUi, /selectedAddonIds\.includes\(activeCategoryConfig\.baseId\)/);

  // Payment Link note appears in ServiceBillingTab, PaymentLinks, and pricingCatalog
  for (const [name, src] of [
    ['ServiceBillingTab.jsx', billingUi],
    ['PaymentLinks.jsx', paymentLinksUi],
    ['pricingCatalog.js', pricingCatalog],
  ]) {
    assert.match(src, /Custom Website API Calls Supported/, `${name} must mention Custom Website API Calls Supported`);
  }

  // EdTechMediaPricing wires slider dynamically to Top Up Exact Amount and stays white-labeled
  assert.match(mediaUi, /Top Up Exact Amount/);
  assert.match(mediaUi, /customMinutesInput/);
  assert.ok(!mediaUi.includes('Cloudflare') && !mediaUi.includes('RealtimeKit'));
  assert.ok(!mediaUi.includes('live-120') && !mediaUi.includes('live-600\': 15'));
});
