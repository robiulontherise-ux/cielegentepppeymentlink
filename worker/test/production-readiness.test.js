import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import apiWorker from '../api-worker/src/index.js';
import { validateCheckoutPayload } from '../api-worker/src/checkout.js';
import { readBrandCatalog } from '../ai-worker/src/catalog-store.js';
import { buildCatalogLink } from '../ai-worker/src/engine.js';
import { buildCourierParcel } from '../checkout-worker/src/courier-auto.js';
import {
  CANONICAL_FIELD_KEYS,
  extractCanonicalOrderFields,
  normalizeExternalCatalogProduct,
  normalizeFieldDefinitions,
  validateSafeCatalogUrl,
} from '../shared/canonicalSchema.js';
import { consumeNotificationCredit } from '../shared/orderNotification.js';
import { WORDPRESS_PLUGIN_PHP_CODE, WORDPRESS_PLUGIN_README } from '../../src/lib/wordpressPluginSource.js';

const BRAND_CODE = '12-000123';
const API_KEY = 'mp_live_test_secret_12345';
const HMAC = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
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
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function makeCreditsDo(initialBalance = 2) {
  let balance = initialBalance;
  return {
    idFromName(name) {
      return name;
    },
    get() {
      return {
        async fetch() {
          if (balance <= 0) {
            return new Response(JSON.stringify({ ok: false, error: 'insufficient_credits', view: { credits: 0 } }), {
              status: 402,
              headers: { 'content-type': 'application/json' },
            });
          }
          balance -= 1;
          return new Response(JSON.stringify({ ok: true, view: { credits: balance } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      };
    },
    balance() {
      return balance;
    },
  };
}

// ---------------------------------------------------------------------------
// Phase 1: Cross-worker AI_CREDITS_DO binding & fail-closed enforcement
// ---------------------------------------------------------------------------

test('Phase 1: checkout-worker and pay-write-worker both bind cross-worker AI_CREDITS_DO', () => {
  const checkoutToml = readFileSync('worker/checkout-worker/wrangler.toml', 'utf8');
  const payWriteToml = readFileSync('worker/pay-write-worker/wrangler.toml', 'utf8');

  for (const [name, content] of [['checkout-worker', checkoutToml], ['pay-write-worker', payWriteToml]]) {
    assert.match(content, /name\s*=\s*"AI_CREDITS_DO"/, `${name} must bind AI_CREDITS_DO`);
    assert.match(content, /class_name\s*=\s*"AiCreditObject"/, `${name} must target AiCreditObject`);
    assert.match(content, /script_name\s*=\s*"socialagent-ai-worker"/, `${name} must target socialagent-ai-worker`);
  }
});

test('Phase 1: consumeNotificationCredit fails closed when missing or 0 credits; email stays free', async () => {
  const missingEnv = {};
  for (const ch of ['whatsapp', 'telegram', 'messenger', 'instagram']) {
    const res = await consumeNotificationCredit(missingEnv, BRAND_CODE, ch);
    assert.equal(res.ok, false, `${ch} must fail closed when AI_CREDITS_DO is missing`);
    assert.equal(res.error, 'credits_unavailable');
  }

  const emailRes = await consumeNotificationCredit(missingEnv, BRAND_CODE, 'email');
  assert.equal(emailRes.ok, true);
  assert.equal(emailRes.charged, false);

  const zeroEnv = { AI_CREDITS_DO: makeCreditsDo(0) };
  for (const ch of ['whatsapp', 'telegram', 'messenger', 'instagram']) {
    const res = await consumeNotificationCredit(zeroEnv, BRAND_CODE, ch);
    assert.equal(res.ok, false, `${ch} must block when credits === 0`);
    assert.equal(res.error, 'insufficient_credits');
  }

  const fundedDo = makeCreditsDo(2);
  const fundedEnv = { AI_CREDITS_DO: fundedDo };
  const okRes = await consumeNotificationCredit(fundedEnv, BRAND_CODE, 'whatsapp');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.charged, true);
  assert.equal(fundedDo.balance(), 1);
});

// ---------------------------------------------------------------------------
// Phase 2: One Canonical Field Schema (BN labels -> fixed keys, extra_fields isolation)
// ---------------------------------------------------------------------------

test('Phase 2: Bangla labels stay separate from fixed internal keys and map deterministically', () => {
  assert.equal(CANONICAL_FIELD_KEYS.length, 16);
  const defs = normalizeFieldDefinitions([
    { key: 'recipient_address', label: 'পূর্ণ ঠিকানা', type: 'textarea', required: true },
    { key: 'recipient_phone', label: 'মোবাইল নম্বর', type: 'tel', required: true },
    { key: 'gift_message', label: 'উপহারের বার্তা', type: 'text', required: false },
  ]);
  assert.equal(defs[0].key, 'recipient_address');
  assert.equal(defs[0].label, 'পূর্ণ ঠিকানা');
  assert.equal(defs[0].is_core, true);
  assert.equal(defs[1].key, 'recipient_phone');
  assert.equal(defs[1].label, 'মোবাইল নম্বর');
  assert.equal(defs[2].key, 'gift_message');
  assert.equal(defs[2].is_core, false);

  const extracted = extractCanonicalOrderFields({
    product_type: 'physical_advance',
    fields: [
      { key: 'recipient_name', label: 'পূর্ণ নাম', value: 'Rahim Uddin' },
      { key: 'recipient_phone', label: 'মোবাইল নম্বর', value: '01711223344' },
      { key: 'recipient_address', label: 'পূর্ণ ঠিকানা', value: 'House 12, Road 4, Dhanmondi' },
      { key: 'gift_message', label: 'উপহারের বার্তা', value: 'Happy Birthday' },
    ],
    extra_fields: {
      recipient_address: 'ATTACK_OVERWRITE',
      shirt_size: 'XL',
    },
    weight_grams: 750,
    city: 'Dhaka',
    postal_code: '1209',
    country: 'bd',
    currency: 'bdt',
  });

  assert.equal(extracted.is_digital, false);
  assert.equal(extracted.canonical.recipient_address, 'House 12, Road 4, Dhanmondi');
  assert.equal(extracted.canonical.recipient_phone, '01711223344');
  assert.equal(extracted.canonical.weight_grams, 750);
  assert.equal(extracted.canonical.country, 'BD');
  assert.equal(extracted.canonical.currency, 'BDT');
  assert.equal(extracted.extra_fields.gift_message, 'Happy Birthday');
  assert.equal(extracted.extra_fields.shirt_size, 'XL');
  assert.equal(extracted.extra_fields.recipient_address, undefined);

  const validated = validateCheckoutPayload({
    order_id: 'ORD-BN-1',
    product_type: 'physical_advance',
    product_name: 'Cotton Panjabi',
    product_price: 1200,
    courier_charge: 80,
    advance_amount: 150,
    currency: 'BDT',
    fields: [
      { key: 'recipient_name', label: 'পূর্ণ নাম', value: 'Rahim Uddin' },
      { key: 'recipient_phone', label: 'মোবাইল নম্বর', value: '01711223344' },
      { key: 'recipient_address', label: 'পূর্ণ ঠিকানা', value: 'House 12, Road 4, Dhanmondi' },
      { key: 'gift_message', label: 'উপহারের বার্তা', value: 'Eid Mubarak' },
    ],
    weight_grams: 650,
    city: 'Dhaka',
    postal_code: '1209',
    country: 'BD',
  }, { currency: 'BDT' });

  assert.equal(validated.ok, true);
  assert.equal(validated.invoice.recipient_address, 'House 12, Road 4, Dhanmondi');
  assert.equal(validated.invoice.recipient_phone, '01711223344');
  assert.equal(validated.invoice.extra_fields.gift_message, 'Eid Mubarak');

  const parcel = buildCourierParcel({ ...validated.invoice, invoice_no: 'INV-1001' });
  assert.equal(parcel.recipient_address, 'House 12, Road 4, Dhanmondi');
  assert.equal(parcel.recipient_phone, '01711223344');
  assert.equal(parcel.weight_grams, 650);
  assert.equal(parcel.city, 'Dhaka');
  assert.equal(parcel.postal_code, '1209');
  assert.equal(parcel.country, 'BD');
  assert.match(parcel.note, /Eid Mubarak/);
});

test('Phase 2: Digital / Course orders omit courier fields', () => {
  const validated = validateCheckoutPayload({
    order_id: 'ORD-DIG-1',
    product_type: 'digital',
    product_name: 'AI Course',
    product_price: 990,
    currency: 'BDT',
    customer_name: 'Karim',
    customer_email: 'karim@example.com',
    recipient_address: 'Should Not Store',
    weight_grams: 500,
    success_url: 'https://shop.example.com/thanks',
  }, { currency: 'BDT' });

  assert.equal(validated.ok, true);
  assert.equal(validated.invoice.customer_address, '');
  assert.equal(validated.invoice.recipient_address, undefined);
  assert.equal(validated.invoice.weight_grams, undefined);
});

// ---------------------------------------------------------------------------
// Phase 3 & Phase 4: Catalog sync, SSRF guard, WP plugin v2.9.0, strict AI URLs
// ---------------------------------------------------------------------------

test('Phase 4: validateSafeCatalogUrl blocks non-HTTPS, localhost, and private/metadata hosts', () => {
  assert.equal(validateSafeCatalogUrl('https://shop.example.com/product/shoe'), 'https://shop.example.com/product/shoe');
  assert.equal(validateSafeCatalogUrl('http://shop.example.com/product/shoe'), '');
  assert.equal(validateSafeCatalogUrl('https://localhost/product/shoe'), '');
  assert.equal(validateSafeCatalogUrl('https://127.0.0.1/product/shoe'), '');
  assert.equal(validateSafeCatalogUrl('https://169.254.169.254/latest/meta-data/'), '');
  assert.equal(validateSafeCatalogUrl('https://192.168.1.1/admin'), '');
  assert.equal(validateSafeCatalogUrl('https://user:pass@shop.example.com/p'), '');
  assert.equal(normalizeExternalCatalogProduct({ id: '1', title: 'Bad', product_url: 'http://127.0.0.1/x' }), null);
});

test('Phase 4: POST /v1/catalog/sync enforces Bearer auth, rejects unsafe URLs, and persists valid catalog', async () => {
  const brandKv = makeKv({
    [`brand:${BRAND_CODE}`]: {
      brand_unique_code: BRAND_CODE,
      api_key: API_KEY,
      currency: 'BDT',
      registered: true,
    },
  });
  const env = { BRAND_KV: brandKv, HMAC_SECRET: HMAC };

  // Unauthorized
  const unauthRes = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/catalog/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND_CODE, products: [] }),
  }), env);
  assert.equal(unauthRes.status, 401);

  // Authorized sync with 1 valid HTTPS product and 1 rejected unsafe URL
  const syncRes = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/catalog/sync', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${API_KEY}`,
      'x-brand-code': BRAND_CODE,
    },
    body: JSON.stringify({
      brand_unique_code: BRAND_CODE,
      source: 'custom',
      products: [
        {
          id: 'SKU-1',
          title: 'Leather Wallet',
          price: 850,
          currency: 'BDT',
          stock_status: 'instock',
          category: 'accessories',
          product_url: 'https://brand.example.com/products/leather-wallet',
        },
        {
          id: 'SKU-BAD',
          title: 'Bad Link',
          price: 500,
          product_url: 'https://169.254.169.254/latest/meta-data',
        },
      ],
    }),
  }), env);

  assert.equal(syncRes.status, 200);
  const body = await syncRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.synced_count, 1);
  assert.equal(body.rejected_count, 1);
  assert.equal(body.total_catalog_count, 1);

  // Verify readBrandCatalog merges external_catalog + No-Code courses with requires_login
  const siteKv = makeKv({
    'section:site:client1:brand1:catalog': {
      rows: [
        { id: 'course1', row_type: 'course', title: 'Physics Live Batch', price: 1500, currency: 'BDT' },
      ],
    },
  });
  const catalog = await readBrandCatalog(
    { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv },
    { brandCode: BRAND_CODE, clientId: 'client1', brandId: 'brand1', hostname: 'rsgedu.online' },
  );
  const wallet = catalog.find((item) => item.id === 'SKU-1');
  const course = catalog.find((item) => item.id === 'course1');
  assert.equal(wallet?.product_url, 'https://brand.example.com/products/leather-wallet');
  assert.equal(course?.product_url, 'https://rsgedu.online/course/course1');
  assert.equal(course?.requires_login, true);
});

test('Phase 3 & 4: Strict Social AI URL selection (product_url > paylink > empty)', async () => {
  const brandKv = makeKv({
    [`paylink:${BRAND_CODE}:pl_99`]: { link_id: 'pl_99', payable_amount: 500 },
  });
  const env = { BRAND_KV: brandKv, HMAC_SECRET: HMAC, CHECKOUT_HOST: 'checkout.socialagent.site' };

  // Website brand item with synced product_url returns EXACT product_url (even if link_id exists)
  const webLink = await buildCatalogLink(env, {
    brandCode: BRAND_CODE,
    item: { id: 'p1', product_url: 'https://woo.example.com/product/bag/', link_id: 'pl_99' },
  });
  assert.equal(webLink, 'https://woo.example.com/product/bag/');

  // No-Code course returns canonical /course/{id}
  const courseLink = await buildCatalogLink(env, {
    brandCode: BRAND_CODE,
    hostname: 'rsgedu.online',
    item: { id: 'c1', course_id: 'math-101' },
  });
  assert.equal(courseLink, 'https://rsgedu.online/course/math-101');

  // Link-only / F-Commerce brand returns signed payment_link
  const payLink = await buildCatalogLink(env, {
    brandCode: BRAND_CODE,
    item: { id: 'f1', link_id: 'pl_99' },
  });
  assert.match(payLink, /^https:\/\/checkout\.socialagent\.site\/pay\/12-000123\/pl_99\?s=1&sig=/);

  // Unmapped item returns empty string (never fabricates URL)
  const emptyLink = await buildCatalogLink(env, {
    brandCode: BRAND_CODE,
    item: { id: 'ghost' },
  });
  assert.equal(emptyLink, '');
});

test('Phase 4: WooCommerce plugin v2.9.0 includes safe authenticated catalog endpoint', () => {
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /Version:\s*2\.9\.0/);
  assert.match(WORDPRESS_PLUGIN_README, /Stable tag:\s*2\.9\.0/);
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /register_rest_route\('socialagent\/v1',\s*'\/products'/);
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /hash_equals\(/);
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /wc_get_products\(/);
  assert.doesNotMatch(WORDPRESS_PLUGIN_PHP_CODE, /\$wpdb->query\s*\(/);
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /'recipient_address'/);
  assert.match(WORDPRESS_PLUGIN_PHP_CODE, /'weight_grams'/);

  // Balanced braces check for PHP source sanity
  const opens = (WORDPRESS_PLUGIN_PHP_CODE.match(/\{/g) || []).length;
  const closes = (WORDPRESS_PLUGIN_PHP_CODE.match(/\}/g) || []).length;
  assert.equal(opens, closes, 'PHP braces must be balanced');
});
