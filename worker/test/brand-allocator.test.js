import test from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';

// Stub Workers-only and optional DB imports so the real Durable Object classes
// from worker/src/index.js can be exercised directly under Node 22.
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { url: 'virtual:cloudflare-workers', shortCircuit: true };
    }
    if (specifier === 'pg') {
      return { url: 'virtual:pg-stub', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:cloudflare-workers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
      };
    }
    if (url === 'virtual:pg-stub') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export class Client {} export class Pool {} export default { Client, Pool };',
      };
    }
    return nextLoad(url, context);
  },
});

const { AuthVerifyObject, BrandAllocatorObject } = await import('../src/index.js');
const { getQueue, handleBrandRoutes } = await import('../src/brand.js');

function makeDoCtx(initial = {}) {
  const store = new Map(Object.entries(initial));
  const storage = {
    get: async (key) => store.get(key),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => store.delete(key),
    transaction: async (fn) => {
      const txn = {
        get: async (key) => store.get(key),
        put: async (key, value) => { store.set(key, value); },
        delete: async (key) => store.delete(key),
      };
      return fn(txn);
    },
    transactionSync() {
      throw new Error('transactionSync must not be called with async DO storage methods');
    },
  };
  return { ctx: { storage }, store };
}

test('BrandAllocatorObject.allocateBrand allocates 1-000001 then 2-000002 via async transaction', async () => {
  const { ctx, store } = makeDoCtx();
  const allocator = new BrandAllocatorObject(ctx, {});

  const first = await allocator.allocateBrand();
  assert.deepEqual(first, { serial: 1, brand_code: '000001', brand_unique_code: '1-000001' });
  assert.equal(store.get('brandSerialCounter'), 1);
  assert.equal(store.get('brandCodeCounter'), 1);

  const second = await allocator.allocateBrand();
  assert.deepEqual(second, { serial: 2, brand_code: '000002', brand_unique_code: '2-000002' });
  assert.equal(store.get('brandSerialCounter'), 2);
  assert.equal(store.get('brandCodeCounter'), 2);
});

test('BrandAllocatorObject.allocateBrand recovers cleanly from corrupted NaN / null counters', async () => {
  const nanCase = makeDoCtx({ brandSerialCounter: Number.NaN, brandCodeCounter: Number.NaN });
  const allocNan = new BrandAllocatorObject(nanCase.ctx, {});
  assert.deepEqual(await allocNan.allocateBrand(), {
    serial: 1,
    brand_code: '000001',
    brand_unique_code: '1-000001',
  });

  const nullCase = makeDoCtx({ brandSerialCounter: null, brandCodeCounter: 'NaN' });
  const allocNull = new BrandAllocatorObject(nullCase.ctx, {});
  assert.deepEqual(await allocNull.allocateBrand(), {
    serial: 1,
    brand_code: '000001',
    brand_unique_code: '1-000001',
  });
});

test('AuthVerifyObject.kvTake and consumeRateLimit use async transaction safely', async () => {
  const { ctx } = makeDoCtx({ 'tok:1': { ok: true } });
  const authObj = new AuthVerifyObject(ctx, {});

  assert.deepEqual(await authObj.kvTake('tok:1'), { ok: true });
  assert.equal(await authObj.kvTake('tok:1'), null);

  const r1 = await authObj.consumeRateLimit('rl:ip', 2, 60_000);
  const r2 = await authObj.consumeRateLimit('rl:ip', 2, 60_000);
  const r3 = await authObj.consumeRateLimit('rl:ip', 2, 60_000);
  assert.equal(r1.allowed, true);
  assert.equal(r1.count, 1);
  assert.equal(r2.allowed, true);
  assert.equal(r2.count, 2);
  assert.equal(r3.allowed, false);
  assert.equal(r3.count, 2);
});

test('getQueue rejects NaN/invalid serials and returns BRAND_QUEUE_00 for serial 1', () => {
  const queue00 = { send: async () => {} };
  const queue01 = { send: async () => {} };
  const env = { BRAND_QUEUE_00: queue00, BRAND_QUEUE_01: queue01 };

  assert.equal(getQueue(env, Number.NaN), null);
  assert.equal(getQueue(env, 'NaN'), null);
  assert.equal(getQueue(env, 0), null);
  assert.equal(getQueue(env, -1), null);
  assert.equal(getQueue(env, 1.5), null);
  assert.equal(getQueue(env, undefined), null);
  assert.equal(getQueue(env, 1), queue00);
  assert.equal(getQueue(env, 2), queue01);
  assert.equal(getQueue(env, 11), queue00);
});

test('createBrand rejects malformed NaN allocation before writing to BRAND_KV', async () => {
  const clientId = '00000000-0000-4000-8000-000000000001';
  const writes = [];
  const env = {
    BRAND_KV: {
      list: async () => ({ keys: [], list_complete: true }),
      get: async () => null,
      put: async (k, v) => writes.push({ k, v }),
    },
    BRAND_LOGOS: { put: async () => {} },
    BRAND_ALLOCATOR: {
      idFromName: (n) => n,
      get: () => ({
        allocateBrand: async () => ({
          serial: Number.NaN,
          brand_code: '000NaN',
          brand_unique_code: 'NaN-000NaN',
        }),
      }),
    },
  };
  const request = new Request('https://socialagent.site/api/brands', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Test Brand' }),
  });

  const response = await handleBrandRoutes(request, env, { payload: { client_id: clientId } });
  assert.equal(response.status, 503);
  assert.equal(writes.length, 0);
});
