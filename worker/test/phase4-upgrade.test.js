import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  LOCAL_GATEWAY_PROVIDERS,
  buildLocalGatewayCallbackUrls,
  getLocalGatewayMeta,
  getLocalGatewaySvgMarkup,
} from '../shared/localGatewayMarks.js';
import {
  initiateLocalGatewayPayment,
  verifyLocalGatewayCallback,
} from '../checkout-worker/src/local-gateways.js';
import { invoiceKey, readInvoice, saveInvoice } from '../checkout-worker/src/invoice.js';
import { renderStep2Page } from '../checkout-worker/src/pages.js';
import {
  LIVE_TOPUP_MAX_MINUTES,
  checkServiceRequirements,
  computeLiveTopupPrice,
} from '../billing-worker/src/pricing-core.js';
import { normalizeEdtechQuota } from '../middle-worker/src/edtech.js';
import { buildCatalogLink } from '../ai-worker/src/engine.js';

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function makeBrand(brandCode, merchantConfig) {
  return {
    brand_id: 'brand_test',
    brand_unique_code: brandCode,
    client_id: 'client_test',
    name: 'Test BD Shop',
    currency: 'BDT',
    raw: {
      brand_id: 'brand_test',
      brand_unique_code: brandCode,
      client_id: 'client_test',
      name: 'Test BD Shop',
      currency: 'BDT',
      merchant_config: merchantConfig,
    },
  };
}

function makeInvoice(brandCode, invoiceNo, overrides = {}) {
  return {
    invoice_no: invoiceNo,
    brand_unique_code: brandCode,
    brand_id: 'brand_test',
    client_id: 'client_test',
    status: 'pending',
    requires_payment: true,
    currency: 'BDT',
    product_type: 'digital',
    product_name: 'Physics Course',
    payable_amount: 1500,
    cod_due: 0,
    customer_name: 'Karim',
    customer_email: 'karim@example.com',
    customer_phone: '01711111111',
    customer_address: 'Dhaka',
    recipient_city: 'Dhaka',
    ...overrides,
  };
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('localGatewayMarks exports faithful SVG marks and callback URLs for all 3 BD gateways', () => {
  assert.deepEqual([...LOCAL_GATEWAY_PROVIDERS], ['sslcommerz', 'shurjopay', 'aamarpay']);
  for (const id of LOCAL_GATEWAY_PROVIDERS) {
    const meta = getLocalGatewayMeta(id);
    assert.ok(meta);
    assert.match(meta.payLabel, /^Pay with /);
    const svg = getLocalGatewaySvgMarkup(id);
    assert.match(svg, /^<svg\s/);
    assert.match(svg, /<\/svg>$/);
    const urls = buildLocalGatewayCallbackUrls('https://checkout.socialagent.site', id, 'BRDBD1');
    assert.equal(urls.callback_url, `https://checkout.socialagent.site/api/gateway/${id}/callback?brand=BRDBD1`);
    assert.equal(urls.ipn_url, `https://checkout.socialagent.site/api/gateway/${id}/ipn?brand=BRDBD1`);
  }
  assert.match(getLocalGatewaySvgMarkup('sslcommerz'), /#1D5AA8/);
  assert.match(getLocalGatewaySvgMarkup('shurjopay'), /#3B3276/);
  assert.match(getLocalGatewaySvgMarkup('shurjopay'), /#24964B/);
  assert.match(getLocalGatewaySvgMarkup('aamarpay'), /#F3921B/);
  assert.match(getLocalGatewaySvgMarkup('aamarpay'), /empowering your business/);
});

test('checkout renderStep2Page renders BD local SVG badges without auth and suppresses international group', () => {
  const inv = makeInvoice('BRDBD1', 'PL-20270101-TEST0001');
  const html = renderStep2Page({
    invoice: { public: inv },
    brand: {
      public: {
        brand_unique_code: 'BRDBD1',
        name: 'BD Store',
        currency: 'BDT',
        badge_enabled: true,
        active_gateways: [
          { id: 'sslcommerz', name: 'SSLCommerz', category: 'local_merchant', online: true },
          { id: 'shurjopay', name: 'shurjoPay', category: 'local_merchant', online: true },
          { id: 'aamarpay', name: 'aamarPay', category: 'local_merchant', online: true },
          { id: 'stripe', name: 'Stripe', category: 'international', online: true },
        ],
      },
    },
    mfs: { bkash: '', nagad: '', rocket: '' },
    webUrl: 'https://checkout.socialagent.site/web',
    socialUrl: 'https://checkout.socialagent.site/social',
    initialStep: 'pay',
    assetsBase: 'https://checkout.socialagent.site',
  });
  assert.match(html, /class="gw-logo-badge"/);
  assert.match(html, /Pay with SSLCommerz/);
  assert.match(html, /Pay with shurjoPay/);
  assert.match(html, /Pay with aamarPay/);
  assert.doesNotMatch(html, /data-category="international"/);
  assert.doesNotMatch(html, /data-gw="stripe"/);
  assert.doesNotMatch(html, /data-gw="paypal"/);
});

test('SSLCommerz init persists canonical fields; verify fails closed on spoofed/mismatch and is idempotent', async () => {
  const brandCode = 'BRDSSL1';
  const invoiceNo = 'PL-20270101-SSL00001';
  const kv = makeKv();
  const brand = makeBrand(brandCode, {
    sslcommerz: { enabled: true, sandbox: true, store_id: 'testbox', store_passwd: 'qwerty' },
  });
  await kv.put(`brand:${brandCode}`, JSON.stringify(brand.raw));
  const env = { BRAND_KV: kv, CHECKOUT_HOST: 'checkout.socialagent.site' };
  const inv = makeInvoice(brandCode, invoiceNo, { payable_amount: 1500 });
  await saveInvoice(env, inv, { sync: false });

  const initRes = await initiateLocalGatewayPayment(env, {
    provider: 'sslcommerz',
    invoice: inv,
    brand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: async () => jsonResp({
      status: 'SUCCESS',
      sessionkey: 'sess_123',
      GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/test123',
    }),
  });
  assert.equal(initRes.ok, true);
  const stored = await readInvoice(env, brandCode, invoiceNo);
  assert.equal(stored.gateway_provider, 'sslcommerz');
  assert.equal(stored.tran_id, invoiceNo);
  assert.equal(stored.gateway_currency, 'BDT');
  assert.equal(stored.gateway_expected_amount, 1500);

  // Spoofed redirect with no val_id
  const noVal = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: {},
    fetchImpl: async () => { throw new Error('must not call'); },
  });
  assert.equal(noVal.ok, false);
  assert.equal(noVal.error, 'missing_val_id');

  // Wrong gateway provider callback
  const wrongGw = await verifyLocalGatewayCallback(env, {
    provider: 'aamarpay',
    brandCode,
    invoiceNo,
    payload: {},
    fetchImpl: async () => { throw new Error('must not call'); },
  });
  assert.equal(wrongGw.ok, false);
  assert.equal(wrongGw.error, 'gateway_provider_mismatch');

  // Amount mismatch from server validation API
  const badAmt = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: { val_id: 'VAL1' },
    fetchImpl: async () => jsonResp({ status: 'VALID', tran_id: invoiceNo, currency_type: 'BDT', amount: '1499.00' }),
  });
  assert.equal(badAmt.ok, false);
  assert.equal(badAmt.error, 'amount_mismatch');

  // Currency mismatch
  const badCur = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: { val_id: 'VAL1' },
    fetchImpl: async () => jsonResp({ status: 'VALID', tran_id: invoiceNo, currency_type: 'USD', amount: '1500.00' }),
  });
  assert.equal(badCur.ok, false);
  assert.equal(badCur.error, 'currency_mismatch');

  // tran_id mismatch
  const badTran = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: { val_id: 'VAL1' },
    fetchImpl: async () => jsonResp({ status: 'VALID', tran_id: 'OTHER-INV', currency_type: 'BDT', amount: '1500.00' }),
  });
  assert.equal(badTran.ok, false);
  assert.equal(badTran.error, 'tran_id_mismatch');

  // Valid server-side confirmation
  const paid = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: { val_id: 'VAL_OK' },
    fetchImpl: async () => jsonResp({
      status: 'VALID',
      tran_id: invoiceNo,
      currency_type: 'BDT',
      amount: '1500.00',
      bank_tran_id: 'BANK123',
    }),
  });
  assert.equal(paid.ok, true);
  assert.equal(paid.already, false);
  assert.equal(paid.invoice.status, 'paid');

  // Replay / duplicate IPN is idempotent
  const replay = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode,
    invoiceNo,
    payload: { val_id: 'VAL_OK' },
    fetchImpl: async () => { throw new Error('must not re-verify paid invoice'); },
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.already, true);
});

test('shurjoPay & aamarPay init persist canonical fields and verify server-side', async () => {
  // shurjoPay
  const spCode = 'BRDSP1';
  const spInvNo = 'PL-20270101-SP000001';
  const spKv = makeKv();
  const spBrand = makeBrand(spCode, {
    shurjopay: { enabled: true, sandbox: true, username: 'sp_u', password: 'sp_p', prefix: 'TST' },
  });
  await spKv.put(`brand:${spCode}`, JSON.stringify(spBrand.raw));
  const spEnv = { BRAND_KV: spKv, CHECKOUT_HOST: 'checkout.socialagent.site' };
  const spInv = makeInvoice(spCode, spInvNo, { payable_amount: 2000 });
  await saveInvoice(spEnv, spInv, { sync: false });

  const spInit = await initiateLocalGatewayPayment(spEnv, {
    provider: 'shurjopay',
    invoice: spInv,
    brand: spBrand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: async (url) => {
      if (String(url).includes('get_token')) return jsonResp({ token: 'tok_sp', store_id: '1001' });
      return jsonResp({ checkout_url: 'https://sandbox.shurjopayment.com/pay/abc', sp_order_id: 'SP_ORD_1' });
    },
  });
  assert.equal(spInit.ok, true);
  const spStored = await readInvoice(spEnv, spCode, spInvNo);
  assert.equal(spStored.gateway_provider, 'shurjopay');
  assert.equal(spStored.gateway_currency, 'BDT');
  assert.equal(spStored.gateway_expected_amount, 2000);

  const spVerify = await verifyLocalGatewayCallback(spEnv, {
    provider: 'shurjopay',
    brandCode: spCode,
    invoiceNo: spInvNo,
    payload: { order_id: 'SP_ORD_1' },
    fetchImpl: async (url) => {
      if (String(url).includes('get_token')) return jsonResp({ token: 'tok_sp' });
      return jsonResp([{ sp_code: 1000, customer_order_id: spInvNo, order_id: 'SP_ORD_1', currency: 'BDT', payable_amount: 2000, bank_trx_id: 'SPTRX1' }]);
    },
  });
  assert.equal(spVerify.ok, true);
  assert.equal(spVerify.invoice.status, 'paid');

  // aamarPay
  const apCode = 'BRDAP1';
  const apInvNo = 'PL-20270101-AP000001';
  const apKv = makeKv();
  const apBrand = makeBrand(apCode, {
    aamarpay: { enabled: true, sandbox: true, store_id: 'ap_s', signature_key: 'ap_k' },
  });
  await apKv.put(`brand:${apCode}`, JSON.stringify(apBrand.raw));
  const apEnv = { BRAND_KV: apKv, CHECKOUT_HOST: 'checkout.socialagent.site' };
  const apInv = makeInvoice(apCode, apInvNo, { payable_amount: 750 });
  await saveInvoice(apEnv, apInv, { sync: false });

  const apInit = await initiateLocalGatewayPayment(apEnv, {
    provider: 'aamarpay',
    invoice: apInv,
    brand: apBrand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: async () => jsonResp({ result: true, payment_url: 'https://sandbox.aamarpay.com/paynow.php?track=1' }),
  });
  assert.equal(apInit.ok, true);
  assert.ok(apKv.store.has(invoiceKey(apCode, apInvNo)));
  const apStored = await readInvoice(apEnv, apCode, apInvNo);
  assert.equal(apStored.gateway_provider, 'aamarpay');
  assert.equal(apStored.tran_id, apInvNo);
  assert.equal(apStored.gateway_currency, 'BDT');
  assert.equal(apStored.gateway_expected_amount, 750);

  const apVerify = await verifyLocalGatewayCallback(apEnv, {
    provider: 'aamarpay',
    brandCode: apCode,
    invoiceNo: apInvNo,
    payload: {},
    fetchImpl: async () => jsonResp({ pay_status: 'Successful', mer_txnid: apInvNo, currency: 'BDT', amount: '750.00', pg_txnid: 'APTRX1' }),
  });
  assert.equal(apVerify.ok, true);
  assert.equal(apVerify.invoice.status, 'paid');
});

test('Zero active service allows R2 storage invoices & Live Class supports up to 1,000,000 min', () => {
  for (const id of ['edtech_r2_storage_10gb', 'edtech_r2_storage_50gb', 'edtech_r2_storage_100gb']) {
    const res = checkServiceRequirements([id], []);
    assert.equal(res.ok, true, `${id} should not require an active base plan`);
  }
  assert.equal(LIVE_TOPUP_MAX_MINUTES, 1000000);

  const cases = [
    [600, 165, 1.32],
    [3000, 825, 6.6],
    [6000, 1650, 13.2],
    [60000, 16500, 132],
    [300000, 82500, 660],
    [600000, 165000, 1320],
  ];
  for (const [mins, expectedBdt, expectedUsd] of cases) {
    const priced = computeLiveTopupPrice(mins);
    assert.equal(priced.minutes, mins);
    assert.equal(priced.price_bdt, expectedBdt);
    assert.equal(priced.price_usd, expectedUsd);
  }

  // All 4 canonical pricing catalogs match $0.0022 / ৳0.275
  const seed = JSON.parse(fs.readFileSync(new URL('../docs/platform-pricing.seed.json', import.meta.url), 'utf8'));
  const accessPricing = fs.readFileSync(new URL('../accessmaintainworker/src/pricing.js', import.meta.url), 'utf8');
  const uiCatalog = fs.readFileSync(new URL('../../src/lib/pricingCatalog.js', import.meta.url), 'utf8');
  assert.equal(seed.live_class_rate.usd_per_participant_min, 0.0022);
  assert.equal(seed.live_class_rate.bdt_per_participant_min, 0.275);
  assert.match(accessPricing, /usd_per_participant_min:\s*0\.0022/);
  assert.match(accessPricing, /bdt_per_participant_min:\s*0\.275/);
  assert.match(uiCatalog, /usdPerParticipantMin:\s*0\.0022/);
  assert.match(uiCatalog, /bdtPerParticipantMin:\s*0\.275/);

  const normalized = normalizeEdtechQuota({ live_total: 1500000, live_used: 300000 });
  assert.equal(normalized.live_total, 1500000);
  assert.equal(normalized.live_used, 300000);
});

test('Social AI buildCatalogLink enforces product_url > No-Code canonical URL > signed hosted payment_link', async () => {
  const brandKv = makeKv();
  await brandKv.put('paylink:BRD1:lnk_1', JSON.stringify({ payable_amount: 990 }));
  const env = {
    BRAND_KV: brandKv,
    HMAC_SECRET: 'test-hmac-secret-for-ai-link-precedence-123456',
    CHECKOUT_HOST: 'checkout.socialagent.site',
  };

  // 1. Custom website product_url wins over everything
  const url1 = await buildCatalogLink(env, {
    brandCode: 'BRD1',
    hostname: 'shop.example.com',
    item: {
      product_url: 'https://custom.example.com/product/panjabi',
      course_id: 'course-1',
      slug: 'panjabi',
      category: 'men',
      link_id: 'lnk_1',
      price: 990,
    },
  });
  assert.equal(url1, 'https://custom.example.com/product/panjabi');

  // 2. No-Code canonical URL wins over payment_link when product_url absent
  const url2 = await buildCatalogLink(env, {
    brandCode: 'BRD1',
    hostname: 'rsgedu.online',
    item: { course_id: 'math-101', link_id: 'lnk_1', price: 990 },
  });
  assert.equal(url2, 'https://rsgedu.online/course/math-101');

  // 3. Hosted signed payment_link fallback when no website/hostname
  const url3 = await buildCatalogLink(env, {
    brandCode: 'BRD1',
    hostname: '',
    item: { link_id: 'lnk_1', price: 990 },
  });
  assert.match(url3, /^https:\/\/checkout\.socialagent\.site\/pay\/BRD1\/lnk_1\?s=1&sig=[0-9a-f]+&ts=\d+$/);
});

test('UI cleanup checks: ServiceBillingTab duplicate pill removed, EdTechMediaPricing formats 4 decimals w/o preset packs, BrandTab drops International button', () => {
  const billingSrc = fs.readFileSync(new URL('../../src/components/my-section/ServiceBillingTab.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(billingSrc, /id === ['"]order_mode_payment_link['"] &&[\s\S]{0,400}Custom Website API Calls Supported/);
  assert.match(billingSrc, /item\.description/);

  const edtechSrc = fs.readFileSync(new URL('../../src/components/EdTechMediaPricing.jsx', import.meta.url), 'utf8');
  assert.match(edtechSrc, /\.toFixed\(4\)/);
  assert.doesNotMatch(edtechSrc, /DEFAULT_LIVE_TOPUP_PACKAGES/);
  assert.doesNotMatch(edtechSrc, /topupMode\s*===\s*'pack'/);

  const brandTabSrc = fs.readFileSync(new URL('../../src/components/my-section/BrandTab.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(brandTabSrc, /International Gateway/);
});
