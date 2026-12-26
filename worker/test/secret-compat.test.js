import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { withSecretCompat } from '../shared/secretCompat.js';
import worker from '../middle-worker/src/index.js';

const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const BRAND = 'shop-1';

function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key) => (store.has(key) ? store.get(key) : null),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

function sign(text) {
  return createHmac('sha256', HMAC_SECRET).update(text).digest('hex');
}

test('the secret shim exposes lowercase hmac_secret as HMAC_SECRET', () => {
  const env = { hmac_secret: 'lower-case-secret', JWT_Secret: 'jwt' };
  const patched = withSecretCompat(env);
  assert.equal(patched.HMAC_SECRET, 'lower-case-secret');
  assert.equal(patched.hmac_secret, 'lower-case-secret');
  assert.equal(patched.JWT_Secret, 'jwt');
  // The caller's env object is never mutated.
  assert.equal(env.HMAC_SECRET, undefined);
});

test('the secret shim keeps HMAC_SECRET when both spellings exist', () => {
  assert.equal(withSecretCompat({ HMAC_SECRET: 'upper', hmac_secret: 'lower' }).HMAC_SECRET, 'upper');
  const kv = { get: async () => null };
  const untouched = { HMAC_SECRET: 'upper', BRAND_KV: kv };
  assert.equal(withSecretCompat(untouched), untouched);
  assert.equal(withSecretCompat(untouched).BRAND_KV, kv);
  assert.deepEqual(withSecretCompat(), {});
});

test('nocode-middle-worker accepts hmac_secret (lowercase) for the top-up credit callback', async () => {
  const ts = String(Math.floor(Date.now() / 1000));
  const text = `topup-credit|${BRAND}|video|30|INV-1|${ts}`;
  const request = () => new Request('https://nc-middle.example/api/nc/v1/internal/edtech/topup/credit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      brand_unique_code: BRAND,
      kind: 'video',
      minutes: 30,
      invoice_no: 'INV-1',
      ts,
      signature: sign(text),
    }),
  });

  const baseEnv = () => ({
    NC_POOL_STATE_KV: makeKv(),
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    JWT_Secret: 'unit-test-jwt-secret-with-at-least-32-chars',
  });

  const lower = await worker.fetch(request(), { ...baseEnv(), hmac_secret: HMAC_SECRET });
  assert.equal(lower.status, 200);
  const lowerJson = await lower.json();
  assert.equal(lowerJson.ok, true);

  // Same request signed with the uppercase name still works (no regression).
  const upper = await worker.fetch(request(), { ...baseEnv(), HMAC_SECRET });
  assert.equal(upper.status, 200);

  // No secret at all keeps the documented rejection (never a 503 on the shim path).
  const missing = await worker.fetch(request(), baseEnv());
  assert.equal(missing.status, 400);
});
