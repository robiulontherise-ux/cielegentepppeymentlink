import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';
import { invoicePage } from '../src/pages.js';
import { createBillingState, markBillingInvoicePaid, upsertBillingInvoice } from '../src/pricing-core.js';
import { couponRedeemText, couponValidateText, signCouponRequest } from '../../shared/couponSignature.js';
import { PAY_METHODS_KV_KEY } from '../../shared/payMethods.js';

const BASE = 'https://billing.socialagent.site';
const CLIENT_ID = 'client-1';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authToken() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: 'owner@example.com', client_id: CLIENT_ID, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-1' });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function makeEnv() {
  const redeemCalls = [];
  const kv = makeKv({
    'platform:pricing': JSON.stringify({
      currency: 'BDT',
      services: [
        { id: 'social_bot_base', name: 'Social Bot Base', price: 1000, available: true, visible: true },
        { id: 'hidden_service', name: 'Hidden', price: 500, available: true, visible: false },
      ],
      combos: [{ id: 'ecom_recommended', name: 'E-Com Recommended', price: 2595, includes: ['social_bot_base'] }],
    }),
    [PAY_METHODS_KV_KEY]: JSON.stringify({
      methods: {
        nagad: { label: 'Nagad', qr_image_url: 'https://site-assets.socialagent.site/pay-methods/nagad/qr.png', address: '01700000000' },
        rizon: { label: 'Rizon', qr_image_url: 'https://site-assets.socialagent.site/pay-methods/rizon/qr.png', address: 'rizon@socialagent.site' },
      },
    }),
  });
  let state = createBillingState();
  state.client_id = CLIENT_ID;
  const stub = {
    state: () => state,
    async createInvoice(invoice) {
      const result = upsertBillingInvoice(state, invoice);
      state = result.state;
      return { ok: true, invoice: result.invoice };
    },
    async markPaid({ invoice_no }) {
      const result = markBillingInvoicePaid(state, invoice_no);
      state = result.state;
      return { ok: true, invoice: result.invoice, enabled: result.enabled };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async getServices() { return { ok: true, services: state.services }; },
    async listInvoices() { return { ok: true, invoices: [] }; },
    async cancelInvoice({ invoice_no }) { return { ok: true, invoice: state.invoices[invoice_no] }; },
  };
  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: makeKv(),
    CLIENT_BILLING_OBJECT: { idFromName: (name) => name, get: () => stub },
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BILLING_HOST: 'billing.socialagent.site',
    ACCESS_WORKER: {
      fetch: async (request) => {
        const url = new URL(request.url);
        const body = await request.json();
        if (url.pathname === '/internal/coupons/validate') {
          const expected = await signCouponRequest(HMAC_SECRET, couponValidateText(body));
          if (expected !== body.signature) return json({ ok: false, error: 'invalid_signature' }, 401);
          if (String(body.code).toUpperCase() !== 'SAVE10') {
            return json({ ok: true, valid: false, error: 'coupon_not_found' });
          }
          const discount = Math.round(Number(body.amount) * 10) / 100;
          return json({
            ok: true,
            valid: true,
            code: 'SAVE10',
            discount_pct: 10,
            commission_pct: 40,
            discount_amount: discount,
            payable_amount: Number(body.amount) - discount,
            max_uses: 10,
            used_count: 1,
            remaining_uses: 9,
          });
        }
        if (url.pathname === '/internal/coupons/redeem') {
          const expected = await signCouponRequest(HMAC_SECRET, couponRedeemText(body));
          if (expected !== body.signature) return json({ ok: false, error: 'invalid_signature' }, 401);
          redeemCalls.push(body);
          return json({ ok: true, already: false, code: body.code, commission_amount: Math.round(Number(body.net_paid_amount) * 40) / 100 });
        }
        return json({ ok: false, error: 'not_found' }, 404);
      },
    },
  };
  return { env, kv, redeemCalls };
}

function post(path, { token = '', body = {} } = {}) {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

test('GET /api/pricing hides Frontend Show OFF services and returns combos', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`${BASE}/api/pricing`), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.services.map((service) => service.id), ['social_bot_base']);
  assert.equal(body.combos[0].id, 'ecom_recommended');
});

test('a hidden service cannot be bought', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(post('/api/invoices', { token: authToken(), body: { service_ids: ['hidden_service'] } }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'service_unavailable');
});

test('a 10% coupon is validated server-side and applied to the invoice total', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['social_bot_base'], coupon_code: 'save10', amount: 1, total: 1 },
  }), env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.invoice.amount, 900);
  assert.equal(body.coupon.code, 'SAVE10');
  assert.equal(body.coupon.discount_amount, 100);
  assert.equal(body.invoice.meta.coupon.gross_amount, 1000);
});

test('an invalid coupon is rejected and no invoice is created', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['social_bot_base'], coupon_code: 'NOPE' },
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'coupon_not_found');
});

test('PAID via verified SMS redeems the coupon once with a 40% commission payload (direct /pay returns 402)', async () => {
  const { env, redeemCalls } = makeEnv();
  const created = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: ['social_bot_base'], coupon_code: 'SAVE10' },
  }), env);
  assert.equal(created.status, 201);
  const createdJson = await created.json();
  const invoiceNo = createdJson.invoice.invoice_no;

  const blocked = await handleRequest(
    post(`/api/invoices/${encodeURIComponent(invoiceNo)}/pay?sig=${createdJson.sig}&ts=${createdJson.ts}`),
    env,
  );
  assert.equal(blocked.status, 402);
  assert.equal((await blocked.json()).error, 'payment_verification_required');

  const sessionRes = await handleRequest(post('/api/pay/sessions', {
    body: {
      invoice_no: invoiceNo,
      sig: createdJson.sig,
      ts: createdJson.ts,
      method: 'nagad',
      sender_phone: '01700000088',
    },
  }), env);
  assert.equal(sessionRes.status, 201);
  const exactAmount = (await sessionRes.json()).session.amount;

  const ts = String(Math.floor(Date.now() / 1000));
  const { createHmac } = await import('node:crypto');
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`pay-sms|nagad|01700000088|${exactAmount}|TRXSAVE10|${ts}`)
    .digest('hex');
  const paid = await handleRequest(post('/internal/pay/sms', {
    body: {
      provider: 'nagad',
      sender_phone: '01700000088',
      amount: exactAmount,
      trx_id: 'TRXSAVE10',
      ts,
      signature,
    },
  }), env);
  assert.equal(paid.status, 200);
  const paidJson = await paid.json();
  assert.equal(paidJson.matched, true);
  assert.equal(paidJson.paid, true);
  assert.equal(redeemCalls.length, 1);
  assert.equal(redeemCalls[0].gross_amount, 1000);
  assert.equal(redeemCalls[0].net_paid_amount, 900);
  assert.equal(redeemCalls[0].discount_amount, 100);
  assert.equal(redeemCalls[0].code, 'SAVE10');
});

test('GET /api/pay-methods exposes QR images but never an address copy for Nagad', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`${BASE}/api/pay-methods`), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  const nagad = body.methods.find((method) => method.method === 'nagad');
  const rizon = body.methods.find((method) => method.method === 'rizon');
  assert.equal(nagad.qr_image_url.includes('nagad/qr.png'), true);
  assert.equal(nagad.copy_address, false);
  assert.equal(nagad.address, '');
  assert.equal(rizon.copy_address, true);
  assert.equal(rizon.address, 'rizon@socialagent.site');
});

test('the redesigned invoice page renders 3 method cards, dynamic Rizon copy, RedotPay/Bangla QR download, no Nagad copy, text-only coupon, and gates Download Invoice', () => {
  const unpaidHtml = invoicePage({
    invoice: {
      invoice_no: 'BIL-1',
      status: 'pending',
      currency: 'BDT',
      amount: 900,
      items: [{ service_id: 'social_bot_base', name: 'Social Bot Base', price: 1000 }],
      meta: { coupon: { code: 'SAVE10', discount_pct: 10, discount_amount: 100, gross_amount: 1000 } },
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600000).toISOString(),
    },
    payMethods: [
      { method: 'nagad', label: 'Nagad', qr_image_url: 'https://site-assets.socialagent.site/pay-methods/nagad/qr.png', address: '', copy_address: false },
      { method: 'rizon', label: 'Rizon', qr_image_url: 'https://site-assets.socialagent.site/pay-methods/rizon/qr.png', address: 'custom-rizon@example.org', copy_address: true },
      { method: 'redotpay', label: 'RedotPay', qr_image_url: 'https://site-assets.socialagent.site/pay-methods/redotpay/qr.png', address: '', copy_address: false },
    ],
    payUrl: '/api/invoices/BIL-1/pay',
    cancelUrl: '/api/invoices/BIL-1/cancel',
  });
  assert.match(unpaidHtml, /Start 10-Minute Live Session/);
  assert.match(unpaidHtml, /custom-rizon@example\.org/);
  assert.match(unpaidHtml, /Copy Address/);
  assert.match(unpaidHtml, /Download QR/);
  assert.equal(unpaidHtml.includes('rizon@socialagent.site'), false);
  assert.equal(unpaidHtml.includes('nagadCopyAddress'), false);
  assert.equal(unpaidHtml.includes('Download Invoice'), false);
  assert.match(unpaidHtml, /SAVE10/);
  assert.match(unpaidHtml, /৳900 \/ \$7\.20/);
  assert.match(unpaidHtml, /Pay in BDT · ৳900/);
  assert.match(unpaidHtml, /Pay in USD · \$7\.20/);
  assert.match(unpaidHtml, /id="nagadBackupBox"[^>]*hidden/);

  const paidHtml = invoicePage({
    invoice: {
      invoice_no: 'BIL-1',
      status: 'paid',
      currency: 'BDT',
      amount: 900,
      items: [{ service_id: 'social_bot_base', name: 'Social Bot Base', price: 1000 }],
      created_at: new Date().toISOString(),
      paid_at: new Date().toISOString(),
    },
    payMethods: [],
    payUrl: '/api/invoices/BIL-1/pay',
    cancelUrl: '/api/invoices/BIL-1/cancel',
    receiptUrl: '/api/invoices/BIL-1/receipt',
  });
  assert.match(paidHtml, /Download Invoice/);
  assert.match(paidHtml, /saDownloadInvoicePdf/);
});
