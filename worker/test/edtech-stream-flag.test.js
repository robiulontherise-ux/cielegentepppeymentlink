import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleAdminEdtechQuota,
  handleAdminStreamDirectUpload,
} from '../middle-worker/src/index.js';
import {
  EDTECH_STREAM_FLAG_KV_KEY,
  readEdtechStreamEnabled,
  saveEdtechStreamEnabled,
} from '../middle-worker/src/edtech.js';

const JWT_SECRET = 'stream-flag-test-jwt-secret-0123456789abcdef';
const BRAND = '12-000999';
const CLIENT_ID = 'client-flag-1';
const OWNER_EMAIL = 'owner@flagtest.example';

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: 'social-agent',
    email: payload.sub,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...payload,
  }));
  const sig = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv(flagKvInitial = {}) {
  const siteRecord = {
    brand_unique_code: BRAND,
    client_id: CLIENT_ID,
    owner_email: OWNER_EMAIL,
    site_type: 'edtech',
    status: 'active',
  };
  return {
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET: 'stream-flag-test-hmac-secret',
    STREAM_ACCOUNT_ID: 'acc-flag-1',
    STREAM_API_TOKEN: 'tok-flag-1',
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(flagKvInitial),
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: siteRecord,
    }),
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: siteRecord,
    }),
  };
}

function adminHeaders() {
  const token = signJwt({ sub: OWNER_EMAIL, client_id: CLIENT_ID, brand_unique_code: BRAND });
  return {
    authorization: `Bearer ${token}`,
    'x-brand-code': BRAND,
    'x-requested-with': 'nc-admin',
    'content-type': 'application/json',
  };
}

test('feature:edtech_stream_enabled defaults OFF and blocks Stream direct-upload with 403 stream_feature_disabled', async () => {
  const env = makeEnv();
  assert.equal(await readEdtechStreamEnabled(env), false);

  const quotaRes = await handleAdminEdtechQuota(new Request('https://nc.example/api/nc/v1/admin/edtech/quota', {
    method: 'GET',
    headers: adminHeaders(),
  }), env);
  assert.equal(quotaRes.status, 200);
  const quotaJson = await quotaRes.json();
  assert.equal(quotaJson.edtech_stream_enabled, false);
  assert.equal(quotaJson.integrations.stream.feature_enabled, false);
  assert.equal(quotaJson.integrations.stream.state, 'coming_soon');

  const blockedRes = await handleAdminStreamDirectUpload(new Request('https://nc.example/api/nc/v1/admin/stream/direct-upload', {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({ course_id: 'physics', name: 'Blocked Lesson' }),
  }), env);
  assert.equal(blockedRes.status, 403);
  const blockedJson = await blockedRes.json();
  assert.equal(blockedJson.ok, false);
  assert.equal(blockedJson.error, 'stream_feature_disabled');
  assert.equal(blockedJson.message, 'Adaptive Streaming is coming soon. Please use Standard / Direct Upload.');
});

test('feature:edtech_stream_enabled ON unlocks Stream direct-upload and preserves quota checks', async () => {
  const env = makeEnv();
  const saved = await saveEdtechStreamEnabled(env, true);
  assert.equal(saved.ok, true);
  assert.equal(await readEdtechStreamEnabled(env), true);
  assert.equal(JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(EDTECH_STREAM_FLAG_KV_KEY)).enabled, true);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/stream/direct_upload')) {
      return new Response(JSON.stringify({
        success: true,
        result: { uid: 'uid-flag-ok', uploadURL: 'https://upload.videodelivery.net/direct/flag-ok' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const quotaRes = await handleAdminEdtechQuota(new Request('https://nc.example/api/nc/v1/admin/edtech/quota', {
      method: 'GET',
      headers: adminHeaders(),
    }), env);
    const quotaJson = await quotaRes.json();
    assert.equal(quotaJson.edtech_stream_enabled, true);
    assert.equal(quotaJson.integrations.stream.feature_enabled, true);
    assert.equal(quotaJson.integrations.stream.state, 'ready');

    const allowedRes = await handleAdminStreamDirectUpload(new Request('https://nc.example/api/nc/v1/admin/stream/direct-upload', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ course_id: 'physics', name: 'Allowed Lesson' }),
    }), env);
    assert.equal(allowedRes.status, 201);
    const allowedJson = await allowedRes.json();
    assert.equal(allowedJson.ok, true);
    assert.equal(allowedJson.uid, 'uid-flag-ok');
  } finally {
    globalThis.fetch = origFetch;
  }
});
