import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getLocalGatewayEndpoints,
  isAllowedCallbackUrl,
  isAllowedGatewayRedirectUrl,
  publicMerchantConfigSummary,
  sanitizeMerchantConfigWrite,
} from '../shared/localGateways.js';
import { PAY_READ_ROUTES, PAY_WRITE_ROUTES, gatewayList } from '../shared/sectionPay.js';
import { normalizeGateways, normalizeBrandRecord } from '../shared/brandStore.js';
import { initiateLocalGatewayPayment, verifyLocalGatewayCallback } from '../checkout-worker/src/local-gateways.js';
import { renderStep2Page } from '../checkout-worker/src/pages.js';
import { publicInvoice, saveInvoice, readInvoice } from '../checkout-worker/src/invoice.js';
import { handleRequest } from '../checkout-worker/src/index.js';
import { buildWebUrl, currentTimestamp } from '../checkout-worker/src/signature.js';

function makeKv() {
  const store = new Map();
  return {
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
      const keys = [];
      for (const name of store.keys()) {
        if (!prefix || name.startsWith(prefix)) keys.push({ name });
      }
      return { keys, list_complete: true, cursor: '' };
    },
    _dump() {
      return store;
    },
  };
}

function makeEnv() {
  return {
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    HMAC_SECRET: 'phase4-test-hmac-secret-at-least-32-chars-long',
    JWT_Secret: 'phase4-test-jwt-secret-at-least-32-chars-long',
    CHECKOUT_HOST: 'checkout.socialagent.site',
  };
}

async function seedBrandAndInvoice(env, {
  brandCode = 'PH4BRAND',
  clientId = 'client_ph4',
  brandId = 'brand_ph4',
  merchantConfig = {},
  productType = 'physical_prepaid',
  payableAmount = 1200,
  codDue = 0,
  invoiceNo = 'PL-20261230-PH4001',
} = {}) {
  const brandRecord = {
    id: brandId,
    brand_id: brandId,
    brand_unique_code: brandCode,
    client_id: clientId,
    name: 'Phase 4 Shop',
    hostname: 'shop.example.com',
    currency: 'BDT',
    status: 'on',
    merchant_api: Object.keys(merchantConfig).length > 0,
    merchant_config: merchantConfig,
  };
  await env.BRAND_KV.put(`brand:${brandCode}`, JSON.stringify(brandRecord));
  await env.BRAND_KV.put(`brand:${clientId}:${brandId}`, JSON.stringify(brandRecord));
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put(
    `section:brand:${clientId}:brands`,
    JSON.stringify({ rows: [{ id: brandId, ...brandRecord }] }),
  );
  const ts = currentTimestamp();
  const invoice = {
    invoice_no: invoiceNo,
    order_id: invoiceNo,
    brand_unique_code: brandCode,
    channel: 'web',
    status: 'pending',
    requires_payment: true,
    product_category: 'ecommerce',
    product_type: productType,
    product_name: 'Oxford Shirt',
    currency: 'BDT',
    product_price: productType === 'physical_advance' ? 1200 : payableAmount,
    delivery_fee: 0,
    delivery_charge: 0,
    total_amount: productType === 'physical_advance' ? 1200 : payableAmount,
    payable_amount: payableAmount,
    cod_due: codDue,
    customer_name: 'Rahim Uddin',
    customer_email: 'rahim@example.com',
    customer_phone: '01711223344',
    customer_address: 'Dhanmondi, Dhaka',
    web_ts: ts,
    social_ts: ts,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await saveInvoice(env, invoice, { sync: false });
  return { brandRecord, brand: normalizeBrandRecord(brandRecord, brandCode), invoice };
}

test('Phase 4 (1): credential masking on GET /gateways and write-only preservation on POST /brand-settings', async () => {
  const env = makeEnv();
  const clientId = 'client_ph4';
  const brandId = 'brand_ph4';
  const { brandRecord } = await seedBrandAndInvoice(env, { clientId, brandId });
  await env.BRAND_KV.put(`brand:${clientId}:${brandId}`, JSON.stringify(brandRecord));

  const saveRoute = PAY_WRITE_ROUTES.find((r) => r.path === '/brand-settings');
  const getGatewaysRoute = PAY_READ_ROUTES.find((r) => r.path === '/gateways');
  const auth = { clientId, profileId: clientId, email: 'owner@example.com' };

  const saved = await saveRoute.handler({
    env,
    auth,
    clientId,
    body: {
      brand_id: brandId,
      merchant_provider: 'sslcommerz',
      merchant_config: {
        sslcommerz: {
          store_id: 'mystorelive99',
          store_passwd: 'SUPER_SECRET_SSL_PASS',
          sandbox: true,
          active: true,
        },
      },
    },
  });
  assert.equal(saved.ok, true);
  const serializedSave = JSON.stringify(saved);
  assert.equal(serializedSave.includes('SUPER_SECRET_SSL_PASS'), false, 'save response must never expose raw password');
  assert.equal(saved.merchant_summary.sslcommerz.configured, true);
  assert.equal(saved.merchant_summary.sslcommerz.sandbox, true);
  assert.match(saved.merchant_summary.sslcommerz.identifier, /••••/);

  // Re-save with blank password to toggle sandbox -> live; secret must be preserved!
  const updated = await saveRoute.handler({
    env,
    auth,
    clientId,
    body: {
      brand_id: brandId,
      merchant_provider: 'sslcommerz',
      merchant_config: {
        sslcommerz: { store_id: '', store_passwd: '', sandbox: false, active: true },
      },
    },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.merchant_summary.sslcommerz.sandbox, false);
  const storedRaw = JSON.parse(await env.BRAND_KV.get(`brand:${clientId}:${brandId}`));
  assert.equal(storedRaw.merchant_config.sslcommerz.store_passwd, 'SUPER_SECRET_SSL_PASS');
  assert.equal(storedRaw.merchant_config.sslcommerz.store_id, 'mystorelive99');

  // GET /gateways must return masked summary only, zero raw secrets!
  const readRes = await getGatewaysRoute.handler({ env, auth, clientId, query: { brand_id: brandId } });
  assert.equal(readRes.ok, true);
  const serializedGet = JSON.stringify(readRes);
  assert.equal(serializedGet.includes('SUPER_SECRET_SSL_PASS'), false);
  assert.equal(serializedGet.includes('mystorelive99'), false);
  assert.ok(readRes.gateways.some((g) => g.category === 'local_merchant' && g.id === 'sslcommerz'));

  // Remove provider cleanly
  const removed = await saveRoute.handler({
    env,
    auth,
    clientId,
    body: { brand_id: brandId, remove_merchant_provider: 'sslcommerz' },
  });
  assert.equal(removed.merchant_summary.sslcommerz.configured, false);
  assert.equal(removed.gateways.some((g) => g.id === 'sslcommerz'), false);

  // sanitizeMerchantConfigWrite preserves siblings
  const merged = sanitizeMerchantConfigWrite(
    { aamarpay: { store_id: 'ap_store', signature_key: 'ap_sig', sandbox: true, active: true } },
    { shurjopay: { username: 'sp_u', password: 'sp_p', prefix: 'NOK', sandbox: false, active: true } },
  );
  assert.equal(merged.shurjopay.password, 'sp_p');
  assert.equal(merged.aamarpay.signature_key, 'ap_sig');
  const summary = publicMerchantConfigSummary(merged);
  assert.equal(JSON.stringify(summary).includes('sp_p'), false);
  assert.equal(JSON.stringify(summary).includes('ap_sig'), false);
});

test('Phase 4 (2): live vs sandbox official endpoints and callback/redirect host allowlists', () => {
  assert.equal(
    getLocalGatewayEndpoints('sslcommerz', false).init,
    'https://securepay.sslcommerz.com/gwprocess/v4/api.php',
  );
  assert.equal(
    getLocalGatewayEndpoints('sslcommerz', true).init,
    'https://sandbox.sslcommerz.com/gwprocess/v4/api.php',
  );
  assert.equal(
    getLocalGatewayEndpoints('shurjopay', false).base,
    'https://engine.shurjopayment.com',
  );
  assert.equal(
    getLocalGatewayEndpoints('shurjopay', true).base,
    'https://sandbox.shurjopayment.com',
  );
  assert.equal(
    getLocalGatewayEndpoints('aamarpay', false).init,
    'https://secure.aamarpay.com/jsonpost.php',
  );
  assert.equal(
    getLocalGatewayEndpoints('aamarpay', true).init,
    'https://sandbox.aamarpay.com/jsonpost.php',
  );

  assert.equal(isAllowedGatewayRedirectUrl('https://securepay.sslcommerz.com/EasyCheckOut/abc', 'sslcommerz', false), true);
  assert.equal(isAllowedGatewayRedirectUrl('https://evil.example.com/pay', 'sslcommerz', false), false);
  assert.equal(isAllowedGatewayRedirectUrl('http://sandbox.sslcommerz.com/pay', 'sslcommerz', true), false);
  assert.equal(isAllowedGatewayRedirectUrl('https://sandbox.shurjopayment.com/pay/123', 'shurjopay', true), true);
  assert.equal(isAllowedGatewayRedirectUrl('https://secure.aamarpay.com/paynow.php?track=1', 'aamarpay', false), true);

  assert.equal(isAllowedCallbackUrl('https://checkout.socialagent.site/api/gateway/sslcommerz/callback'), true);
  assert.equal(isAllowedCallbackUrl('https://evil.example.com/api/gateway/sslcommerz/callback'), false);
});

test('Phase 4 (3): SSLCommerz init + server-side validation pass/fail, tampered amount rejection, and idempotency', async () => {
  const env = makeEnv();
  const { brand, invoice } = await seedBrandAndInvoice(env, {
    merchantConfig: {
      sslcommerz: { store_id: 'ssl_id', store_passwd: 'ssl_pw', sandbox: true, active: true },
    },
    payableAmount: 1500,
    codDue: 0,
  });

  const calledUrls = [];
  const initFetch = async (url) => {
    calledUrls.push(String(url));
    return new Response(JSON.stringify({
      status: 'SUCCESS',
      sessionkey: 'SES123',
      GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/SES123',
    }), { status: 200 });
  };

  const init = await initiateLocalGatewayPayment(env, {
    provider: 'sslcommerz',
    invoice,
    brand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: initFetch,
  });
  assert.equal(init.ok, true);
  assert.equal(calledUrls[0], 'https://sandbox.sslcommerz.com/gwprocess/v4/api.php');
  assert.equal(init.redirect_url, 'https://sandbox.sslcommerz.com/EasyCheckOut/SES123');

  // Tampered amount MUST be rejected and invoice must remain pending
  const badAmount = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { val_id: 'VAL_1' },
    fetchImpl: async () => new Response(JSON.stringify({
      status: 'VALID',
      tran_id: invoice.invoice_no,
      currency: 'BDT',
      amount: '50.00',
    }), { status: 200 }),
  });
  assert.equal(badAmount.ok, false);
  assert.equal(badAmount.error, 'amount_mismatch');
  assert.equal((await readInvoice(env, brand.brandUniqueCode, invoice.invoice_no)).status, 'pending');

  // Wrong currency rejected
  const badCurr = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { val_id: 'VAL_1' },
    fetchImpl: async () => new Response(JSON.stringify({
      status: 'VALID',
      tran_id: invoice.invoice_no,
      currency: 'USD',
      amount: '1500.00',
    }), { status: 200 }),
  });
  assert.equal(badCurr.ok, false);
  assert.equal(badCurr.error, 'currency_mismatch');

  // Valid confirmation marks paid with cod_due === 0
  let verifyCalls = 0;
  const good = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { val_id: 'VAL_OK' },
    fetchImpl: async (url) => {
      verifyCalls += 1;
      assert.match(String(url), /^https:\/\/sandbox\.sslcommerz\.com\/validator\/api\/validationserverAPI\.php\?/);
      return new Response(JSON.stringify({
        status: 'VALIDATED',
        tran_id: invoice.invoice_no,
        bank_tran_id: 'BANK_SSL_99',
        currency: 'BDT',
        amount: '1500.00',
      }), { status: 200 });
    },
  });
  assert.equal(good.ok, true);
  assert.equal(good.already, false);
  assert.equal(good.invoice.status, 'paid');
  assert.equal(good.invoice.cod_due, 0);
  assert.equal(good.invoice.gateway_trx_id, 'BANK_SSL_99');
  assert.equal(verifyCalls, 1);

  // Duplicate callback is strictly idempotent — never calls verification or fulfillment again!
  const dup = await verifyLocalGatewayCallback(env, {
    provider: 'sslcommerz',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { val_id: 'VAL_OK' },
    fetchImpl: async () => {
      throw new Error('duplicate callback must not re-call gateway');
    },
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.already, true);
});

test('Phase 4 (4): ShurjoPay auth + secret-pay + verification (sp_code 1000 & advance COD preserved)', async () => {
  const env = makeEnv();
  const { brand, invoice } = await seedBrandAndInvoice(env, {
    invoiceNo: 'PL-20261230-SP001',
    productType: 'physical_advance',
    payableAmount: 200,
    codDue: 1000,
    merchantConfig: {
      shurjopay: { username: 'sp_user', password: 'sp_password', prefix: 'NOK', sandbox: false, active: true },
    },
  });

  const hits = [];
  const initRes = await initiateLocalGatewayPayment(env, {
    provider: 'shurjopay',
    invoice,
    brand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: async (url) => {
      hits.push(String(url));
      if (String(url).endsWith('/api/get_token')) {
        return new Response(JSON.stringify({ token: 'sp_tok_123', store_id: 987 }), { status: 200 });
      }
      return new Response(JSON.stringify({
        checkout_url: 'https://engine.shurjopayment.com/pay/SP999',
        sp_order_id: 'SP999',
      }), { status: 200 });
    },
  });
  assert.equal(initRes.ok, true);
  assert.deepEqual(hits, [
    'https://engine.shurjopayment.com/api/get_token',
    'https://engine.shurjopayment.com/api/secret-pay',
  ]);

  // Verify wrong sp_code rejected
  const failed = await verifyLocalGatewayCallback(env, {
    provider: 'shurjopay',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { order_id: 'SP999' },
    fetchImpl: async (url) => {
      if (String(url).endsWith('/api/get_token')) {
        return new Response(JSON.stringify({ token: 'sp_tok_123' }), { status: 200 });
      }
      return new Response(JSON.stringify([{
        sp_code: 1001,
        customer_order_id: invoice.invoice_no,
        order_id: 'SP999',
        currency: 'BDT',
        payable_amount: 200,
      }]), { status: 200 });
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'shurjopay_not_paid');

  // Valid verification preserves exact remaining COD due (1000) on advance order
  const ok = await verifyLocalGatewayCallback(env, {
    provider: 'shurjopay',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: { order_id: 'SP999' },
    fetchImpl: async (url) => {
      if (String(url).endsWith('/api/get_token')) {
        return new Response(JSON.stringify({ token: 'sp_tok_456' }), { status: 200 });
      }
      assert.equal(String(url), 'https://engine.shurjopayment.com/api/verification');
      return new Response(JSON.stringify([{
        sp_code: 1000,
        customer_order_id: invoice.invoice_no,
        order_id: 'SP999',
        bank_trx_id: 'SP_BANK_1',
        currency: 'BDT',
        payable_amount: 200,
      }]), { status: 200 });
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.invoice.status, 'paid');
  assert.equal(ok.invoice.paid_amount, 200);
  assert.equal(ok.invoice.cod_due, 1000);
});

test('Phase 4 (5): AamarPay init + trxcheck verification & browser callback never trusts redirect query alone', async () => {
  const env = makeEnv();
  const { brand, invoice } = await seedBrandAndInvoice(env, {
    invoiceNo: 'PL-20261230-AP001',
    payableAmount: 850,
    codDue: 0,
    merchantConfig: {
      aamarpay: { store_id: 'ap_store', signature_key: 'ap_sig', sandbox: true, active: true },
    },
  });

  const initRes = await initiateLocalGatewayPayment(env, {
    provider: 'aamarpay',
    invoice,
    brand,
    checkoutOrigin: 'https://checkout.socialagent.site',
    fetchImpl: async (url) => {
      assert.equal(String(url), 'https://sandbox.aamarpay.com/jsonpost.php');
      return new Response(JSON.stringify({
        result: 'true',
        payment_url: 'https://sandbox.aamarpay.com/paynow.php?track=AP123',
      }), { status: 200 });
    },
  });
  assert.equal(initRes.ok, true);

  // Even if browser query says pay_status=Successful, server check failure blocks paid transition!
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/sandbox\.aamarpay\.com\/api\/v1\/trxcheck\/request\.php\?/);
    return new Response(JSON.stringify({
      pay_status: 'Failed',
      mer_txnid: invoice.invoice_no,
      amount: '850.00',
    }), { status: 200 });
  };
  try {
    const forgedReq = new Request(
      `https://checkout.socialagent.site/api/gateway/aamarpay/callback?brand=${brand.brandUniqueCode}&invoice_no=${invoice.invoice_no}&outcome=success&pay_status=Successful&amount=850`,
      { method: 'GET' },
    );
    const res = await handleRequest(forgedReq, env);
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /gw_error=aamarpay_not_paid/);
    assert.equal((await readInvoice(env, brand.brandUniqueCode, invoice.invoice_no)).status, 'pending');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Now server confirms Successful + matching mer_txnid + exact amount
  const verified = await verifyLocalGatewayCallback(env, {
    provider: 'aamarpay',
    brandCode: brand.brandUniqueCode,
    invoiceNo: invoice.invoice_no,
    payload: {},
    fetchImpl: async () => new Response(JSON.stringify({
      pay_status: 'Successful',
      mer_txnid: invoice.invoice_no,
      pg_txnid: 'AP_PG_777',
      currency: 'BDT',
      amount: '850.00',
    }), { status: 200 }),
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.invoice.status, 'paid');
  assert.equal(verified.invoice.gateway_trx_id, 'AP_PG_777');
  assert.equal(verified.invoice.cod_due, 0);
});

test('Phase 4 (6): Checkout page shows only configured & enabled local gateways', async () => {
  const env = makeEnv();
  const brandRecord = {
    brand_unique_code: 'PH4GATE',
    name: 'Gate Brand',
    currency: 'BDT',
    merchant_api: false,
    merchant_config: {
      sslcommerz: { store_id: 's', store_passwd: 'p', sandbox: true, active: true },
      shurjopay: { username: 'u', password: 'pw', prefix: 'SP', sandbox: true, active: false }, // disabled!
      aamarpay: { store_id: 'only_id', signature_key: '', sandbox: true, active: true }, // incomplete!
    },
  };
  const gws = normalizeGateways(brandRecord);
  const ids = gws.map((g) => g.id);
  assert.deepEqual(ids, ['sslcommerz']);
  assert.deepEqual(gatewayList(brandRecord).map((g) => g.id), ['sslcommerz']);

  const signed = await buildWebUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: 'PH4GATE',
    invoiceNo: 'PL-20261230-GT1',
    payableAmount: 500,
    ts: currentTimestamp(),
  });
  const html = renderStep2Page({
    invoice: {
      public: publicInvoice({
        invoice_no: 'PL-20261230-GT1',
        brand_unique_code: 'PH4GATE',
        status: 'pending',
        product_type: 'physical_prepaid',
        product_name: 'Shirt',
        currency: 'BDT',
        product_price: 500,
        total_amount: 500,
        payable_amount: 500,
        cod_due: 0,
      }),
    },
    brand: {
      public: {
        brand_unique_code: 'PH4GATE',
        name: 'Gate Brand',
        active_gateways: gws,
      },
    },
    mfs: { online: false, devices: [] },
    webUrl: signed.url,
    socialUrl: signed.url,
    initialStep: 'gateways',
    assetsBase: 'https://socialagent.site',
  });
  assert.match(html, /data-gw="sslcommerz"/);
  assert.doesNotMatch(html, /data-gw="shurjopay"/);
  assert.doesNotMatch(html, /data-gw="aamarpay"/);
  assert.doesNotMatch(html, /store_passwd/);
});
