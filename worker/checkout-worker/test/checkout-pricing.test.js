import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { markInvoicePaid } from '../src/invoice.js';
import {
  BASE,
  BRAND,
  INVOICE_NO,
  LINK_ID,
  getRequest,
  jsonRequest,
  makeEnv,
  makeInvoice,
  makePageEnv,
  signLink,
} from './fixtures.js';

const WEB_PATH = `/web/${BRAND}/${INVOICE_NO}`;
const QUOTE_PATH = `/api/invoices/${BRAND}/${INVOICE_NO}/quote`;
const CANCEL_PATH = `/api/invoices/${BRAND}/${INVOICE_NO}/cancel`;

function couponRecord(overrides = {}) {
  return {
    code: 'SAVE10',
    type: 'percent',
    value: 10,
    min_total: 0,
    max_discount: 0,
    max_uses: 100,
    used_count: 0,
    status: 'active',
    expires_at: '',
    ...overrides,
  };
}

test('ecommerce invoice applies the delivery zone + coupon on the SERVER', async () => {
  const now = new Date().toISOString();
  const env = makePageEnv({
    paylink: {
      product_category: 'ecommerce',
      product_type: 'physical_full_payment',
      payable_amount: 1000,
      delivery_fees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
    },
    invoice: {
      created_at: now,
      product_category: 'ecommerce',
      product_type: 'physical_full_payment',
      product_price: 1000,
      payable_amount: 1000,
      total_amount: 1000,
      delivery_fees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
    },
  });
  await env.BRAND_KV.put(`coupon:${BRAND}:SAVE10`, JSON.stringify(couponRecord()));
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 1000 });
  const response = await handleRequest(jsonRequest('/api/invoices', {
    body: {
      brand_unique_code: BRAND,
      link_id: LINK_ID,
      sig,
      ts,
      delivery_zone: 'inside_dhaka',
      coupon_code: 'SAVE10',
      fields: { customer_phone: '01700000000' },
    },
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.product_category, 'ecommerce');
  assert.equal(json.delivery_zone, 'inside_dhaka');
  assert.equal(json.delivery_fee, 60);
  assert.equal(json.coupon_code, 'SAVE10');
  assert.equal(json.coupon_discount, 106);
  assert.equal(json.payable_amount, 954);
  assert.equal(json.cod_due, 0);
  const stored = JSON.parse(await env.BRAND_KV.get(`invoice:${BRAND}:${json.invoice_no}`));
  assert.equal(stored.breakdown_lines.some((line) => line.key === 'delivery_fee'), true);
  assert.equal(stored.breakdown_lines.some((line) => line.key === 'coupon_discount'), true);
});

test('a digital product hides the delivery fee even when a zone is sent', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(jsonRequest('/api/invoices', {
    body: {
      brand_unique_code: BRAND,
      link_id: LINK_ID,
      sig,
      ts,
      delivery_zone: 'outside_dhaka',
      fields: { customer_phone: '01700000000' },
    },
  }), env);
  const json = await response.json();
  assert.equal(json.delivery_fee, 0);
  assert.equal(json.payable_amount, 150);
  const stored = JSON.parse(await env.BRAND_KV.get(`invoice:${BRAND}:${json.invoice_no}`));
  assert.equal(stored.delivery_hidden, true);
  assert.equal(stored.breakdown_lines.some((line) => line.key === 'delivery_fee'), false);
});

test('an invalid coupon is rejected and no invoice is created', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(jsonRequest('/api/invoices', {
    body: {
      brand_unique_code: BRAND,
      link_id: LINK_ID,
      sig,
      ts,
      coupon_code: 'NOPE',
      fields: { customer_phone: '01700000000' },
    },
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'coupon_not_found');
});

test('the signed quote endpoint re-prices a pending invoice (zone + coupon)', async () => {
  const now = new Date().toISOString();
  const env = makePageEnv({
    invoice: {
      created_at: now,
      product_category: 'ecommerce',
      product_type: 'physical_full_payment',
      product_price: 500,
      payable_amount: 500,
      total_amount: 500,
      delivery_fees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
    },
  });
  await env.BRAND_KV.put(`coupon:${BRAND}:SAVE10`, JSON.stringify(couponRecord()));
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 500 });
  const response = await handleRequest(jsonRequest(QUOTE_PATH, {
    body: { channel: 'web', sig, ts, delivery_zone: 'inside_dhaka', coupon_code: 'SAVE10' },
  }), env);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.breakdown.delivery_fee, 60);
  assert.equal(json.breakdown.coupon_discount, 56);
  assert.equal(json.breakdown.payable_amount, 504);
  assert.ok(json.web_url.startsWith(`${BASE}${WEB_PATH}?sig=`));
  const stored = JSON.parse(await env.BRAND_KV.get(`invoice:${BRAND}:${INVOICE_NO}`));
  assert.equal(stored.payable_amount, 504);
  assert.equal(stored.delivery_zone, 'inside_dhaka');
});

test('the 15-minute cancel endpoint closes a pending invoice and the page shows it', async () => {
  const now = new Date().toISOString();
  const env = makePageEnv({ invoice: { created_at: now } });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(jsonRequest(CANCEL_PATH, {
    body: { channel: 'web', sig, ts },
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'cancelled');
  const page = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-invoice-status'), 'cancelled');
  assert.match(await page.text(), /Invoice cancelled/);
});

test('cancel is refused after the 15-minute window', async () => {
  const env = makePageEnv({ invoice: { created_at: '2026-12-24T00:00:00.000Z' } });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(jsonRequest(CANCEL_PATH, { body: { channel: 'web', sig, ts } }), env);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'cancel_window_closed');
});

test('marking an invoice paid increments the coupon used_count exactly once', async () => {
  const env = makeEnv({
    records: {
      [`invoice:${BRAND}:${INVOICE_NO}`]: makeInvoice({ coupon_code: 'SAVE10', coupon_discount: 15 }),
      [`coupon:${BRAND}:SAVE10`]: couponRecord(),
    },
  });
  const first = await markInvoicePaid(env, BRAND, INVOICE_NO);
  assert.equal(first.ok, true);
  const second = await markInvoicePaid(env, BRAND, INVOICE_NO);
  assert.equal(second.already, true);
  const coupon = JSON.parse(await env.BRAND_KV.get(`coupon:${BRAND}:SAVE10`));
  assert.equal(coupon.used_count, 1);
});

test('Step 2 renders the breakdown, delivery zone and coupon controls (hidden for digital)', async () => {
  const now = new Date().toISOString();
  const ecommerce = makePageEnv({
    invoice: {
      created_at: now,
      product_category: 'ecommerce',
      product_type: 'physical_full_payment',
      product_price: 500,
      payable_amount: 560,
      total_amount: 560,
      delivery_zone: 'inside_dhaka',
      delivery_fee: 60,
      delivery_hidden: false,
      delivery_fees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
    },
  });
  const signed = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 560 });
  const page = await handleRequest(getRequest(`${WEB_PATH}?sig=${signed.sig}&ts=${signed.ts}`), ecommerce);
  const html = await page.text();
  assert.match(html, /id="sa-breakdown"/);
  assert.match(html, /Payable now/);
  assert.match(html, /id="sa-zone"/);
  assert.match(html, /id="sa-coupon"/);
  assert.match(html, /Delivery fee/);

  const digital = makePageEnv();
  const digitalSigned = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const digitalPage = await handleRequest(getRequest(`${WEB_PATH}?sig=${digitalSigned.sig}&ts=${digitalSigned.ts}`), digital);
  const digitalHtml = await digitalPage.text();
  assert.equal(digitalHtml.includes('id="sa-zone"'), false);
  assert.match(digitalHtml, /id="sa-coupon"/);
});

test('the Complete page shows the invoice id, green Complete badge, PDF button and course redirect', async () => {
  const env = makePageEnv({
    invoice: {
      status: 'paid',
      paid_at: '2026-12-24T10:00:00.000Z',
      product_category: 'edtech',
      course_id: 'math-101',
      product_price: 900,
      payable_amount: 900,
    },
  });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 900 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /Complete/);
  assert.match(body, /Invoice ID/);
  assert.match(body, /Download Invoice \(PDF\)/);
  assert.match(body, /saDownloadInvoicePdf/);
  assert.match(body, /https:\/\/shop\.example\.com\/account\/course\/math-101/);
  assert.match(body, /window\.location\.replace/);
});

