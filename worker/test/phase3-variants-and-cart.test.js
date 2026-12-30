import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_VARIANT_DELIVERY_ZONES,
  formatOrderItemsNote,
  normalizeVariantConfig,
  resolveVariantUnitPrice,
  validateOrderItems,
} from '../shared/productVariants.js';
import { validatePaylinkPayload, publicPaylink } from '../checkout-worker/src/paylink.js';
import { handleRequest as handleCheckoutRequest } from '../checkout-worker/src/index.js';
import { buildPayUrl, currentTimestamp } from '../checkout-worker/src/signature.js';
import { publicInvoice } from '../checkout-worker/src/invoice.js';
import { summarizeBrandInvoice } from '../checkout-worker/src/brand-invoice-core.js';
import { buildCustomerOrderPayload } from '../checkout-worker/src/customer-order.js';
import { buildCourierParcel } from '../checkout-worker/src/courier-auto.js';
import { renderPaidPage, renderStep2Page } from '../checkout-worker/src/pages.js';
import { buildClientWorkerSource } from '../middle-worker/src/clientTemplate.js';
import { handleAdminCreatePost } from '../middle-worker/src/index.js';

function memoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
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

function makeJwtPayload(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function signTestJwt(payload, secret) {
  const header = makeJwtPayload({ alg: 'HS256', typ: 'JWT' });
  const body = makeJwtPayload(payload);
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(new Uint8Array(sig)).toString('base64url')}`;
}

async function loadClientWorkerModule(source) {
  const encoded = `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
  return import(encoded);
}

const SAMPLE_VARIANTS = [
  {
    id: 'navy-blue',
    label: 'Navy Blue',
    image_url: 'https://assets.example.com/shirts/navy.jpg',
    // Identical pricing: falls back to base post price (1200)
    sizes: [{ size: 'M' }, { size: 'L' }, { size: 'XL' }],
  },
  {
    id: 'olive-green',
    label: 'Olive Green',
    image_url: 'https://assets.example.com/shirts/olive.jpg',
    price: 1350, // Per-variant override
    sizes: [
      { size: 'M' },
      { size: 'XL', price_override: 1450 }, // Per-size override
      { size: 'XXL', stock: 0 }, // Out of stock size
    ],
  },
];

test('Phase 3 (a): variants with identical & per-size/variant prices serialize cleanly with 1 main link_id', async () => {
  const secret = 'test-jwt-secret-phase3-0123456789';
  const brandCode = 'oxford01';
  const site = {
    brand_unique_code: brandCode,
    owner_email: 'owner@oxford.test',
    client_id: 'cli_1',
    brand_id: 'br_1',
    site_type: 'ecommerce',
    site_url: 'https://oxford.socialagent.site',
    design_config: { siteName: 'Oxford Hub' },
  };
  const poolKv = memoryKv({
    [`nc:pool:site:${brandCode}`]: JSON.stringify(site),
  });
  const brandKv = memoryKv({
    [`brand:${brandCode}`]: JSON.stringify({
      brand_unique_code: brandCode,
      client_id: 'cli_1',
      currency: 'BDT',
      status: 'on',
    }),
  });
  const serviceKv = memoryKv();

  let capturedPaylinkBody = null;
  const checkoutMock = {
    async fetch(req) {
      capturedPaylinkBody = await req.json();
      const linkId = capturedPaylinkBody.paylink.link_id;
      return new Response(JSON.stringify({
        ok: true,
        link_id: linkId,
        pay_url: `https://checkout.socialagent.site/pay/${brandCode}/${linkId}?sig=abc123&ts=1700000000`,
        sig: 'abc123',
        ts: '1700000000',
      }), { status: 201, headers: { 'content-type': 'application/json' } });
    },
  };

  const env = {
    JWT_Secret: secret,
    HMAC_SECRET: 'hmac-secret-phase3-0123456789abcdef',
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    CHECKOUT_WORKER: checkoutMock,
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signTestJwt({
    sub: 'owner@oxford.test',
    email: 'owner@oxford.test',
    iss: 'social-agent',
    iat: nowSec,
    exp: nowSec + 3600,
    jti: 'jti-p3',
    brand_unique_code: brandCode,
  }, secret);
  const req = new Request('https://middle.local/api/nc/v1/admin/posts', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-brand-code': brandCode,
    },
    body: JSON.stringify({
      slug: 'oxford-shirt',
      title: 'Premium Oxford Shirt',
      category: 'shirts',
      body: 'Breathable cotton Oxford shirt.',
      price: 1200,
      product_type: 'physical_advance',
      advance_amount: 200,
      slider_interval_ms: 2000,
      sold_badge: 'Sold 50+',
      stock_status: 'in_stock',
      show_trust_accordion: true,
      product_details: '100% Cotton, 180 GSM',
      trust_points: ['Cash on delivery', '7-day exchange'],
      order_instructions: 'Pick color & size before checkout',
      order_video_url: 'https://assets.example.com/guide.mp4',
      delivery_zones: { inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120 },
      variants: SAMPLE_VARIANTS,
      customer_fields: [
        { name: 'customer_name', label: 'Full Name', type: 'text', required: true },
        { name: 'customer_phone', label: 'Mobile', type: 'tel', required: true },
        { name: 'customer_address', label: 'Address', type: 'textarea', required: true },
      ],
    }),
  });

  const res = await handleAdminCreatePost(req, env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.post.link_id, 'nc_oxford-shirt');
  assert.equal(data.post.variants.length, 2);
  assert.equal(resolveVariantUnitPrice(data.post.variants[0], 'M', data.post.price), 1200);
  assert.equal(resolveVariantUnitPrice(data.post.variants[1], 'M', data.post.price), 1350);
  assert.equal(resolveVariantUnitPrice(data.post.variants[1], 'XL', data.post.price), 1450);
  assert.deepEqual(data.post.delivery_zones, DEFAULT_VARIANT_DELIVERY_ZONES);
  assert.equal(capturedPaylinkBody.paylink.link_id, 'nc_oxford-shirt');
  assert.equal(capturedPaylinkBody.paylink.variants.length, 2);
  assert.equal(capturedPaylinkBody.paylink.delivery_fees.inside_dhaka, 70);
  assert.equal(capturedPaylinkBody.paylink.delivery_fees.outside_dhaka, 120);
  assert.equal(capturedPaylinkBody.paylink.advance_amount, 200);

  // Verify paylink validation rejects non-https URLs & keeps 1 main link_id
  const validated = validatePaylinkPayload({
    ...capturedPaylinkBody.paylink,
    order_video_url: 'javascript:alert(1)',
    variants: [
      ...SAMPLE_VARIANTS,
      { id: 'bad-img', label: 'Bad', image_url: 'javascript:alert(2)', sizes: ['S'] },
    ],
  }, { brandUniqueCode: brandCode, currency: 'BDT' });
  assert.equal(validated.ok, true);
  assert.equal(validated.paylink.order_video_url, '');
  assert.equal(validated.paylink.variants[2].image_url, '');
  assert.equal(publicPaylink(validated.paylink).link_id, 'nc_oxford-shirt');
});

test('Phase 3 (b): storefront slider, selectors, mini-cart, and accordions render safely (XSS escaped, CSP-safe)', async () => {
  const source = buildClientWorkerSource({
    siteId: 'oxford01',
    brandCode: 'oxford01',
    workerToken: 'tok_test',
    middleOrigin: 'https://middle.local',
  });
  const mod = await loadClientWorkerModule(source);

  const xssPost = {
    slug: 'oxford-shirt',
    category: 'shirts',
    title: 'Oxford <script>alert(1)</script>',
    body: 'Nice shirt',
    price: 1200,
    status: 'published',
    show_on_home: true,
    product_type: 'physical_advance',
    advance_amount: 200,
    slider_interval_ms: 3000,
    sold_badge: 'Sold <b>50+</b>',
    stock_status: 'in_stock',
    show_trust_accordion: true,
    product_details: 'Details <img src=x onerror=alert(1)>',
    trust_points: ['Fast BD delivery', '<script>bad()</script>'],
    order_instructions: 'Tap Add to add more colors',
    order_video_url: 'javascript:alert(9)',
    delivery_zones: { inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120 },
    link_id: 'nc_oxford-shirt',
    pay_url: 'https://checkout.socialagent.site/pay/oxford01/nc_oxford-shirt?sig=abc&ts=1700000000',
    variants: [
      {
        id: 'navy-blue',
        label: 'Navy <script>x</script>',
        image_url: 'https://assets.example.com/navy.jpg',
        price: 1200,
        sizes: [{ size: 'M' }, { size: 'XL', price_override: 1450 }],
      },
      {
        id: 'bad-url',
        label: 'White',
        image_url: 'javascript:alert(1)',
        price: 1200,
        sizes: [{ size: 'L' }],
      },
    ],
  };

  const origFetch = globalThis.fetch;
  const origCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match() { return null; },
      async put() {},
      async delete() { return false; },
    },
  };
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/api/nc/v1/brand') {
      return new Response(JSON.stringify({ ok: true, brand: { brand_unique_code: 'oxford01', name: 'Oxford Hub' }, design: { siteName: 'Oxford Hub' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.pathname === '/api/nc/v1/posts/shirts/oxford-shirt') {
      return new Response(JSON.stringify({ ok: true, post: xssPost }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, posts: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  let res;
  try {
    res = await mod.default.fetch(
      new Request('https://oxford.socialagent.site/category/shirts/oxford-shirt'),
      {
        MIDDLE_WORKER_URL: 'https://middle.local',
        BRAND_UNIQUE_CODE: 'oxford01',
        WORKER_API_KEY: 'tok_test',
      },
      { waitUntil() {} },
    );
  } finally {
    globalThis.fetch = origFetch;
    globalThis.caches = origCaches;
  }
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('id="sa-vx-root"'));
  assert.ok(html.includes('id="sa-variant-data"'));
  assert.ok(html.includes('+ Add Another Product / Color'));
  assert.ok(html.includes('Inside Dhaka'));
  assert.ok(html.includes('Sub-Dhaka'));
  assert.ok(html.includes('Outside Dhaka'));
  assert.ok(html.includes('Remaining COD Due'));
  assert.ok(html.includes('Product Details'));
  assert.ok(html.includes('Why Trust Us'));
  assert.ok(html.includes('Order Instructions'));
  // javascript: URLs must be stripped
  assert.ok(!html.includes('javascript:alert'));
  // Raw unescaped <script> tags from user data must not appear
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(!html.includes('<script>bad()</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  // Video accordion skipped because URL was invalid javascript:
  assert.ok(!html.includes('Watch Order Video'));
  // JSON payload properly escapes <
  assert.ok(html.includes('\\u003cscript\\u003ex\\u003c/script\\u003e'));
});

test('Phase 3 (c): server-side checkout recomputes totals + BD delivery charges and rejects tampered prices', async () => {
  const brandCode = 'oxbrand1';
  const linkId = 'nc_oxford-shirt';
  const hmacSecret = 'hmac-secret-checkout-phase3-0123456789abcdef';
  const kv = memoryKv({
    [`brand:${brandCode}`]: JSON.stringify({
      brand_unique_code: brandCode,
      name: 'Oxford Store',
      hostname: 'oxford.socialagent.site',
      currency: 'BDT',
      status: 'on',
      verify_phone: true,
    }),
    [`paylink:${brandCode}:${linkId}`]: JSON.stringify({
      link_id: linkId,
      brand_unique_code: brandCode,
      title: 'Oxford Shirt',
      payable_amount: 1200,
      advance_amount: 200,
      currency: 'BDT',
      product_category: 'ecommerce',
      product_type: 'physical_advance',
      delivery_fees: { inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120, free: 0 },
      delivery_zones: { inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120 },
      variants: SAMPLE_VARIANTS,
      fields: [
        { name: 'customer_name', label: 'Name', type: 'text', required: true },
        { name: 'customer_phone', label: 'Phone', type: 'tel', required: true },
        { name: 'customer_address', label: 'Address', type: 'textarea', required: true },
      ],
      status: 'active',
    }),
  });

  const env = {
    HMAC_SECRET: hmacSecret,
    BRAND_KV: kv,
    CHECKOUT_HOST: 'checkout.socialagent.site',
  };

  const signed = await buildPayUrl(env, hmacSecret, {
    brandUniqueCode: brandCode,
    linkId,
    payableAmount: 1200,
    ts: currentTimestamp(),
  });

  // 1. Tampered unit_price must be rejected with 400 price_mismatch
  const tamperedRes = await handleCheckoutRequest(new Request('https://checkout.socialagent.site/api/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://oxford.socialagent.site' },
    body: JSON.stringify({
      brand_unique_code: brandCode,
      link_id: linkId,
      sig: signed.sig,
      ts: signed.ts,
      delivery_zone: 'outside_dhaka',
      order_items: [{ variant_id: 'olive-green', size: 'XL', qty: 1, unit_price: 50 }],
      fields: { customer_name: 'Karim', customer_phone: '01711111111', customer_address: 'Sylhet' },
    }),
  }), env);
  assert.equal(tamperedRes.status, 400);
  const tamperedJson = await tamperedRes.json();
  assert.equal(tamperedJson.error, 'price_mismatch');

  // 2. Out-of-stock size rejected
  const oosRes = await handleCheckoutRequest(new Request('https://checkout.socialagent.site/api/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      brand_unique_code: brandCode,
      link_id: linkId,
      sig: signed.sig,
      ts: signed.ts,
      delivery_zone: 'inside_dhaka',
      order_items: [{ variant_id: 'olive-green', size: 'XXL', qty: 1 }],
      fields: { customer_name: 'Karim', customer_phone: '01711111111', customer_address: 'Dhaka' },
    }),
  }), env);
  assert.equal(oosRes.status, 400);
  assert.equal((await oosRes.json()).error, 'variant_out_of_stock');

  // 3. Valid multi-item cart recomputes: Navy Blue M (1200 x 1) + Olive Green XL (1450 x 2) = 4100 + Outside Dhaka (120) = 4220; Advance 200 -> COD Due 4020
  const okRes = await handleCheckoutRequest(new Request('https://checkout.socialagent.site/api/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://oxford.socialagent.site' },
    body: JSON.stringify({
      brand_unique_code: brandCode,
      link_id: linkId,
      sig: signed.sig,
      ts: signed.ts,
      delivery_zone: 'outside_dhaka',
      delivery_charge: 0, // ignored — server always recomputes!
      total_amount: 1, // ignored — server always recomputes!
      order_items: [
        { variant_id: 'navy-blue', size: 'M', qty: 1 },
        { variant_id: 'olive-green', size: 'XL', qty: 2 },
      ],
      fields: { customer_name: 'Rahim', customer_phone: '01822222222', customer_address: 'Chattogram' },
    }),
  }), env);
  assert.equal(okRes.status, 201);
  assert.equal(okRes.headers.get('access-control-allow-origin'), 'https://oxford.socialagent.site');
  const okJson = await okRes.json();
  assert.equal(okJson.product_price, 4100);
  assert.equal(okJson.delivery_zone, 'outside_dhaka');
  assert.equal(okJson.delivery_charge, 120);
  assert.equal(okJson.total_amount, 4220);
  assert.equal(okJson.payable_amount, 200);
  assert.equal(okJson.cod_due, 4020);
  assert.equal(okJson.order_items.length, 2);
  assert.equal(okJson.order_items[1].image_url, 'https://assets.example.com/shirts/olive.jpg');
  assert.equal(okJson.order_items[1].size, 'XL');
  assert.equal(okJson.order_items[1].qty, 2);
  assert.equal(okJson.order_items[1].unit_price, 1450);
});

test('Phase 3 (d): invoice, summary, customer order, courier parcel & HTML slip preserve variants and cod_due === 0 on prepaid', () => {
  const orderItems = [
    {
      variant_id: 'navy-blue',
      variant_label: 'Navy Blue',
      image_url: 'https://assets.example.com/shirts/navy.jpg',
      size: 'L',
      qty: 2,
      unit_price: 1200,
      line_total: 2400,
    },
  ];
  const prepaidInvoice = {
    invoice_no: 'PL-20261230-PREPAID1',
    order_id: 'PL-20261230-PREPAID1',
    brand_unique_code: 'oxbrand1',
    status: 'paid',
    product_category: 'ecommerce',
    product_type: 'physical_full_payment',
    product_name: 'Oxford Shirt',
    currency: 'BDT',
    product_price: 2400,
    delivery_zone: 'inside_dhaka',
    delivery_fee: 70,
    delivery_charge: 70,
    total_amount: 2470,
    payable_amount: 2470,
    paid_amount: 2470,
    advance_amount: 0,
    cod_due: 0,
    order_items: orderItems,
    customer_name: 'Nadia',
    customer_phone: '01933333333',
    customer_address: 'Banani, Dhaka',
    paid_at: '2026-12-30T10:00:00.000Z',
    created_at: '2026-12-30T09:55:00.000Z',
  };

  const pub = publicInvoice(prepaidInvoice);
  assert.equal(pub.cod_due, 0);
  assert.equal(pub.order_items[0].image_url, 'https://assets.example.com/shirts/navy.jpg');
  assert.equal(pub.order_items[0].size, 'L');
  assert.equal(pub.order_items[0].qty, 2);

  const summary = summarizeBrandInvoice(prepaidInvoice);
  assert.equal(summary.cod_due, 0);
  assert.equal(summary.delivery_zone, 'inside_dhaka');
  assert.equal(summary.delivery_charge, 70);
  assert.equal(summary.order_items[0].variant_label, 'Navy Blue');

  const custPayload = buildCustomerOrderPayload(prepaidInvoice);
  assert.equal(custPayload.cod_due, 0);
  assert.equal(custPayload.order_items.length, 1);

  const parcel = buildCourierParcel(prepaidInvoice);
  assert.equal(parcel.cod_amount, 0);
  assert.equal(parcel.delivery_zone, 'inside_dhaka');
  assert.equal(parcel.delivery_charge, 70);
  assert.equal(parcel.order_items[0].image_url, 'https://assets.example.com/shirts/navy.jpg');
  assert.ok(parcel.note.includes('Navy Blue (L) x2'));
  assert.equal(formatOrderItemsNote(orderItems), 'Navy Blue (L) x2');

  const step2Html = renderStep2Page({
    invoice: { ...prepaidInvoice, public: pub },
    brand: { public: { name: 'Oxford', brand_unique_code: 'oxbrand1', active_gateways: [] } },
    mfs: { online: false, devices: [] },
    assetsBase: 'https://socialagent.site',
  });
  assert.ok(step2Html.includes('https://assets.example.com/shirts/navy.jpg'));
  assert.ok(step2Html.includes('Navy Blue'));
  assert.ok(step2Html.includes('Size L'));

  const paidHtml = renderPaidPage({
    invoice: { ...prepaidInvoice, public: pub },
    brand: { public: { name: 'Oxford', brand_unique_code: 'oxbrand1' } },
  });
  assert.ok(paidHtml.includes('Courier Slip / Shipping Label'));
  assert.ok(paidHtml.includes('PREPAID — COD DUE: BDT 0'));
  assert.ok(paidHtml.includes('Print Courier Slip'));
  assert.ok(paidHtml.includes('https://assets.example.com/shirts/navy.jpg'));
});

test('Phase 3 helper sanity: normalizeVariantConfig sanitizes bad inputs and defaults BD delivery charges', () => {
  const cfg = normalizeVariantConfig({
    slider_interval_ms: 99999,
    stock_status: 'unknown',
    order_video_url: 'http://insecure.example.com/v.mp4',
    variants: [{ label: 'Sky Blue', image_url: 'https://cdn.example.com/sky.png', sizes: ['S', 'M'] }],
  }, 1100);
  assert.equal(cfg.slider_interval_ms, 3000);
  assert.equal(cfg.stock_status, 'in_stock');
  assert.equal(cfg.order_video_url, '');
  assert.deepEqual(cfg.delivery_zones, { inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120 });
  assert.equal(cfg.variants[0].price, 1100);
  assert.equal(cfg.customer_fields.length, 3);
});
