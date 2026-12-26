import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { resetBrandIndexCache } from '../../shared/brandStore.js';

const BASE = 'https://api.socialagent.site';
const BRAND = '12-000012';
const API_KEY = 'pk_live_test_key_for_coupon_tests';
const HMAC_SECRET = 'hmac-secret-with-at-least-32-characters-long';

function makeKv(records = {}) {
  const store = new Map(Object.entries(records).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async list({ limit = 1000 } = {}) {
      return { keys: [...store.keys()].slice(0, limit).map((name) => ({ name })), list_complete: true, cursor: '' };
    },
  };
}

function coupon() {
  return {
    code: 'SAVE10',
    type: 'percent',
    value: 10,
    min_total: 0,
    max_discount: 0,
    max_uses: 50,
    used_count: 0,
    status: 'active',
    expires_at: '',
  };
}

function makeEnv() {
  const env = {
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: {
        brand_unique_code: BRAND,
        api_key: API_KEY,
        name: 'Demo Brand',
        currency: 'BDT',
        status: 'on',
      },
      [`coupon:${BRAND}:SAVE10`]: coupon(),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, status: 'on', hostname: 'shop.example.com' },
    }),
    HMAC_SECRET,
    DEFAULT_CURRENCY: 'BDT',
    CHECKOUT_HOST: 'checkout.socialagent.site',
    INVOICE_TTL_SECONDS: '3600',
    ALLOWED_ORIGINS: 'https://socialagent.site',
  };
  resetBrandIndexCache(env.BRAND_KV);
  resetBrandIndexCache(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
  return env;
}

function post(body) {
  return new Request(`${BASE}/v1/create-checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify(body),
  });
}

test('ecommerce delivery zone + coupon are priced server-side', async () => {
  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'ORDER-COUPON-1',
    product_category: 'ecommerce',
    product_type: 'physical_full_payment',
    product_price: 1000,
    delivery_zone: 'inside_dhaka',
    delivery_fees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
    coupon_code: 'SAVE10',
  }), makeEnv());
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.product_category, 'ecommerce');
  assert.equal(json.delivery_fee, 60);
  assert.equal(json.coupon_discount, 106);
  assert.equal(json.payable_amount, 954);
  assert.equal(json.cod_due, 0);
});

test('an edtech site can still sell an ecommerce product', async () => {
  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'ORDER-COUPON-2',
    product_category: 'edtech',
    product_type: 'physical_full_payment',
    product_price: 300,
    delivery_zone: 'outside_dhaka',
    delivery_fees: { outside_dhaka: 150 },
  }), makeEnv());
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.product_category, 'edtech');
  assert.equal(json.delivery_fee, 150);
  assert.equal(json.payable_amount, 450);
});

test('a digital product hides the delivery fee and applies the coupon', async () => {
  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'ORDER-COUPON-3',
    product_category: 'edtech',
    product_type: 'digital',
    amount: 50,
    delivery_zone: 'inside_dhaka',
    coupon_code: 'SAVE10',
  }), makeEnv());
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.delivery_fee, 0);
  assert.equal(json.coupon_discount, 5);
  assert.equal(json.payable_amount, 45);
});

test('an unknown coupon is rejected before the invoice is created', async () => {
  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'ORDER-COUPON-4',
    product_type: 'digital',
    amount: 50,
    coupon_code: 'NOPE',
  }), makeEnv());
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'coupon_not_found');
});
