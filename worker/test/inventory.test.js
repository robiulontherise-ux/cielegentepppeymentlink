import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  applyStockDecrement,
  inventorySignatureText,
  normalizeStock,
  stockView,
} from '../shared/inventory.js';
import {
  handleAdminInventoryStock,
  handleInternalInventoryOrderPaid,
} from '../middle-worker/src/index.js';

const SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const OWNER = 'owner@example.com';
const BRAND = '12-000800';

function hmac(text) {
  return createHmac('sha256', SECRET).update(text).digest('hex');
}

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: OWNER, email: OWNER, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-1' });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return { keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

function makeEnv() {
  return {
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER,
        status: 'on',
        subdomain: 'shop.socialagent.site',
        custom_domains: [],
      }),
    }),
    BRAND_KV: makeKv({
      [`posts_cats:${BRAND}`]: JSON.stringify(['general']),
      [`posts_index:${BRAND}:general`]: JSON.stringify([{ slug: 'tee', title: 'Tee', serial: 1 }]),
      [`post:${BRAND}:general:tee`]: JSON.stringify({ slug: 'tee', title: 'Tee', category: 'general', stock: 5, stock_auto_decrement: true, stock_block_when_zero: true }),
    }),
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET: SECRET,
  };
}

function adminRequest(body) {
  return new Request('https://nc-middle.example/api/nc/v1/admin/inventory/stock', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': BRAND,
    },
    body: JSON.stringify(body),
  });
}

test('stock helpers: -1 unlimited, auto-off, decrement and block at zero', () => {
  assert.equal(normalizeStock(-1), -1);
  assert.equal(normalizeStock('7'), 7);
  assert.equal(normalizeStock('bad'), -1);

  const unlimited = applyStockDecrement({ stock: -1 }, 2);
  assert.equal(unlimited.changed, false);
  assert.equal(unlimited.reason, 'unlimited');

  const off = applyStockDecrement({ stock: 5, stock_auto_decrement: false }, 2);
  assert.equal(off.changed, false);
  assert.equal(off.reason, 'auto_decrement_off');

  const decremented = applyStockDecrement({ stock: 5 }, 2);
  assert.equal(decremented.record.stock, 3);
  assert.equal(decremented.blocked, false);

  const blocked = applyStockDecrement({ stock: 1 }, 3);
  assert.equal(blocked.record.stock, 0);
  assert.equal(blocked.record.stock_blocked, true);
  assert.equal(stockView(blocked.record).blocked, true);
  assert.equal(stockView(blocked.record).unlimited, false);
});

test('the manual stock click writes the same fields the automation hook uses', async () => {
  const env = makeEnv();
  const response = await handleAdminInventoryStock(adminRequest({
    slug: 'tee',
    category: 'general',
    stock: 9,
    stock_auto_decrement: true,
    stock_block_when_zero: true,
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.post.stock, 9);
  const record = JSON.parse(await env.BRAND_KV.get(`post:${BRAND}:general:tee`));
  assert.equal(record.stock, 9);
  assert.equal(record.stock_auto_decrement, true);

test('order-paid hook decrements the stock, blocks at zero and rejects a bad signature', async () => {
  const env = makeEnv();
  const ts = String(Math.floor(Date.now() / 1000));
  const items = [{ slug: 'tee', category: 'general', qty: 2 }];
  const signature = hmac(inventorySignatureText({ brand: BRAND, orderId: 'INV-1', items, ts }));
  const first = await handleInternalInventoryOrderPaid(new Request('https://nc-middle.example/api/nc/v1/internal/inventory/order-paid', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND, order_id: 'INV-1', items, ts, signature }),
  }), env);
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.updated[0].stock, 3);
  assert.equal(firstBody.updated[0].changed, true);

  const secondItems = [{ slug: 'tee', category: 'general', qty: 3 }];
  const secondSig = hmac(inventorySignatureText({ brand: BRAND, orderId: 'INV-2', items: secondItems, ts }));
  const second = await handleInternalInventoryOrderPaid(new Request('https://nc-middle.example/api/nc/v1/internal/inventory/order-paid', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND, order_id: 'INV-2', items: secondItems, ts, signature: secondSig }),
  }), env);
  const secondBody = await second.json();
  assert.equal(secondBody.updated[0].stock, 0);
  assert.equal(secondBody.updated[0].blocked, true);

  const bad = await handleInternalInventoryOrderPaid(new Request('https://nc-middle.example/api/nc/v1/internal/inventory/order-paid', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brand_unique_code: BRAND, order_id: 'INV-3', items, ts, signature: 'f'.repeat(64) }),
  }), env);
  assert.equal(bad.status, 401);
});

});
