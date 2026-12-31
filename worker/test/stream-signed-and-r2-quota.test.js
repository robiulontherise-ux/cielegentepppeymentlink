import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  handleAccountCourse,
  handleAdminDeleteCourse,
  handleAdminEdtechMediaDelete,
  handleAdminEdtechMediaUpload,
  handleAdminEdtechQuota,
  handleAdminStreamDirectUpload,
  maybeSendEdtechQuotaAlert,
} from '../middle-worker/src/index.js';
import {
  addR2Bytes,
  buildStreamDirectUploadRequest,
  DEFAULT_R2_FREE_BYTES,
  integrationState,
  isStreamSigningConfigured,
  mintStreamPlaybackToken,
  normalizeEdtechQuota,
  quotaView,
  resolveR2PlanBytesFromServices,
  subtractR2Bytes,
} from '../middle-worker/src/edtech.js';

const BRAND = '12-000888';
const JWT_SECRET = 'unit-test-jwt-secret-for-stream-and-r2-tests-012345';
const OWNER_EMAIL = 'teacher@example.com';
const STUDENT_EMAIL = 'student@example.com';

function b64url(input) {
  const raw = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  return raw.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeJwt(email, secret = JWT_SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: 'social-agent',
    sub: email,
    email,
    brand_unique_code: BRAND,
    exp: Math.floor(Date.now() / 1000) + 3600,
  }));
  const sig = b64url(createHmac('sha256', secret).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, typeof value === 'string' ? value : JSON.stringify(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function makeR2() {
  const objects = new Map();
  let putCalls = 0;
  let deleteCalls = 0;
  return {
    objects,
    get putCalls() { return putCalls; },
    get deleteCalls() { return deleteCalls; },
    async put(key, value, options = {}) {
      putCalls += 1;
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new TextEncoder().encode(String(value)));
      objects.set(key, {
        body: bytes.slice(),
        size: bytes.byteLength,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
    },
    async head(key) {
      const item = objects.get(key);
      if (!item) return null;
      return { size: item.size, httpMetadata: item.httpMetadata, customMetadata: item.customMetadata };
    },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return { ...item, body: item.body };
    },
    async delete(key) {
      deleteCalls += 1;
      objects.delete(key);
    },
  };
}

async function generateEphemeralRsaPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { pair, privateJwk, privateJwkJson: JSON.stringify(privateJwk) };
}

function makeEnv({
  extraEnv = {},
  serviceRecords = {},
  brandRecords = {},
  site = {
    brand_unique_code: BRAND,
    client_id: 'client-r2-1',
    owner_email: OWNER_EMAIL,
    site_type: 'edtech',
    status: 'active',
  },
} = {}) {
  return {
    JWT_Secret: JWT_SECRET,
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: site,
    }),
    BRAND_KV: makeKv(brandRecords),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(serviceRecords),
    EDTECH_MEDIA: makeR2(),
    ...extraEnv,
  };
}

function adminHeaders() {
  return {
    authorization: `Bearer ${makeJwt(OWNER_EMAIL)}`,
    'x-brand-code': BRAND,
    'x-requested-with': 'nc-admin',
  };
}

function studentHeaders() {
  return {
    authorization: `Bearer ${makeJwt(STUDENT_EMAIL)}`,
    'x-brand-code': BRAND,
  };
}

test('Cloudflare Stream RS256 signed playback token generation & verification', async () => {
  const { pair, privateJwkJson } = await generateEphemeralRsaPair();

  // Missing or malformed signing config fails safely without throwing.
  assert.equal(isStreamSigningConfigured({}), false);
  assert.equal(isStreamSigningConfigured({ STREAM_SIGNING_KEY_ID: 'kid-1', STREAM_SIGNING_JWK: 'not-json' }), false);
  const missing = await mintStreamPlaybackToken({ uid: 'vid-123' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'signing_not_configured');

  // Default request builder uses requireSignedURLs: false unless explicitly enabled.
  const unsignedReq = buildStreamDirectUploadRequest({ accountId: 'acc', token: 'tok', name: 'Legacy' });
  assert.equal(unsignedReq.body.requireSignedURLs, false);
  const signedReq = buildStreamDirectUploadRequest({ accountId: 'acc', token: 'tok', name: 'Protected', requireSignedURLs: true });
  assert.equal(signedReq.body.requireSignedURLs, true);

  // Valid RS256 JWT minting & cryptographic verification against public key.
  const nowSec = 1767000000;
  const minted = await mintStreamPlaybackToken({
    uid: 'stream-uid-abc',
    keyId: 'cf-key-001',
    jwkJson: privateJwkJson,
    ttlSeconds: 3600,
    nowSec,
  });
  assert.equal(minted.ok, true);
  assert.equal(minted.expires_at, nowSec + 3600);
  const parts = minted.token.split('.');
  assert.equal(parts.length, 3);

  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'RS256');
  assert.equal(header.kid, 'cf-key-001');
  assert.equal(payload.sub, 'stream-uid-abc');
  assert.equal(payload.kid, 'cf-key-001');
  assert.equal(payload.exp, nowSec + 3600);
  assert.equal(payload.nbf, nowSec - 30);

  const verified = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    pair.publicKey,
    Buffer.from(parts[2], 'base64url'),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  assert.equal(verified, true);
});

test('Stream direct-upload and course playback honor signing secret presence and keep legacy videos working', async () => {
  const { privateJwkJson } = await generateEphemeralRsaPair();
  const capturedBodies = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/stream/direct_upload')) {
      capturedBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        success: true,
        result: { uid: 'uid-new-signed', uploadURL: 'https://upload.videodelivery.net/direct/123' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    // 1. Without signing secrets -> graceful fallback (requireSignedURLs: false, no crash).
    const envUnsigned = makeEnv({
      extraEnv: { STREAM_ACCOUNT_ID: 'acc-1', STREAM_API_TOKEN: 'tok-1' },
      brandRecords: {
        [`course:${BRAND}:physics`]: {
          course_id: 'physics',
          title: 'Physics',
          state: 'active',
          subjects: [{
            id: 's1',
            name: 'Unit 1',
            serial: 1,
            lessons: [
              { id: 'l-legacy', title: 'Legacy Unsigned', serial: 1, type: 'video', video_uid: 'legacy-uid', video_signed: false },
            ],
          }],
        },
        [`access:${BRAND}:${STUDENT_EMAIL}:physics`]: { status: 'active', email: STUDENT_EMAIL, course_id: 'physics' },
      },
    });
    await envUnsigned.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('feature:edtech_stream_enabled', JSON.stringify({ enabled: true }));
    assert.equal(integrationState(envUnsigned).stream.signed_playback, false);
    const unsignedUploadRes = await handleAdminStreamDirectUpload(new Request('https://nc.example/api/nc/v1/admin/stream/direct-upload', {
      method: 'POST',
      headers: { ...adminHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ course_id: 'physics', name: 'Class 1' }),
    }), envUnsigned);
    assert.equal(unsignedUploadRes.status, 201);
    const unsignedUploadJson = await unsignedUploadRes.json();
    assert.equal(unsignedUploadJson.signed_playback, false);
    assert.equal(capturedBodies[0].requireSignedURLs, false);

    // 2. With signing secrets -> requireSignedURLs: true and short-lived token minted for signed lessons only.
    const envSigned = makeEnv({
      extraEnv: {
        STREAM_ACCOUNT_ID: 'acc-1',
        STREAM_API_TOKEN: 'tok-1',
        STREAM_SIGNING_KEY_ID: 'key-prod-1',
        STREAM_SIGNING_JWK: privateJwkJson,
      },
      brandRecords: {
        [`course:${BRAND}:physics`]: {
          course_id: 'physics',
          title: 'Physics',
          state: 'active',
          subjects: [{
            id: 's1',
            name: 'Unit 1',
            serial: 1,
            lessons: [
              { id: 'l-signed', title: 'Protected', serial: 1, type: 'video', video_uid: 'signed-uid', video_signed: true },
              { id: 'l-legacy', title: 'Legacy', serial: 2, type: 'video', video_uid: 'legacy-uid', video_signed: false },
            ],
          }],
        },
        [`access:${BRAND}:${STUDENT_EMAIL}:physics`]: { status: 'active', email: STUDENT_EMAIL, course_id: 'physics' },
      },
    });
    await envSigned.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('feature:edtech_stream_enabled', JSON.stringify({ enabled: true }));
    assert.equal(integrationState(envSigned).stream.signed_playback, true);
    const signedUploadRes = await handleAdminStreamDirectUpload(new Request('https://nc.example/api/nc/v1/admin/stream/direct-upload', {
      method: 'POST',
      headers: { ...adminHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ course_id: 'physics', name: 'Class 2' }),
    }), envSigned);
    assert.equal(signedUploadRes.status, 201);
    const signedUploadJson = await signedUploadRes.json();
    assert.equal(signedUploadJson.signed_playback, true);
    assert.equal(capturedBodies[1].requireSignedURLs, true);

    const studentCourseRes = await handleAccountCourse(new Request('https://nc.example/api/nc/v1/account/course/physics', {
      method: 'GET',
      headers: studentHeaders(),
    }), envSigned, 'physics');
    assert.equal(studentCourseRes.status, 200);
    const studentCourseJson = await studentCourseRes.json();
    assert.equal(studentCourseJson.course.stream_signing_configured, true);
    const lessons = studentCourseJson.course.subjects[0].lessons;
    assert.ok(lessons[0].video_playback_token && lessons[0].video_playback_token.split('.').length === 3);
    assert.ok(lessons[0].video_playback_expires_at > Math.floor(Date.now() / 1000));
    assert.equal(lessons[1].video_playback_token, undefined);
    assert.equal(lessons[1].video_uid, 'legacy-uid');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('R2 storage quota helpers: defaults, active plan resolution, increment/decrement/clamping', () => {
  const base = normalizeEdtechQuota(null);
  assert.equal(base.r2_bytes_total, DEFAULT_R2_FREE_BYTES);
  assert.equal(base.r2_bytes_used, 0);

  const plus = addR2Bytes(base, 512 * 1024 * 1024);
  assert.equal(plus.r2_bytes_used, 512 * 1024 * 1024);
  assert.equal(quotaView(plus).r2_gb_used, 0.5);
  assert.equal(quotaView(plus).r2_percent, 50);

  const clamped = subtractR2Bytes(plus, 2 * 1024 * 1024 * 1024);
  assert.equal(clamped.r2_bytes_used, 0);

  const now = Date.parse('2026-12-31T00:00:00.000Z');
  assert.equal(resolveR2PlanBytesFromServices({ services: {} }, now), 0);
  assert.equal(
    resolveR2PlanBytesFromServices({
      services: {
        edtech_r2_storage_10gb: { status: 'active', expires_at: '2027-01-31T00:00:00.000Z' },
        edtech_r2_storage_100gb: { status: 'active', expires_at: '2025-01-01T00:00:00.000Z' }, // expired
      },
    }, now),
    10 * 1024 * 1024 * 1024,
  );
  assert.equal(
    resolveR2PlanBytesFromServices({
      services: {
        edtech_r2_storage_10gb: { status: 'on', expires_at: '2027-01-31T00:00:00.000Z' },
        edtech_r2_storage_50gb: { status: 'active', expires_at: '2027-01-31T00:00:00.000Z' },
      },
    }, now),
    50 * 1024 * 1024 * 1024,
  );
  // Missing expires_at must be treated as expired (0 bytes).
  assert.equal(
    resolveR2PlanBytesFromServices({
      services: {
        edtech_r2_storage_10gb: { status: 'on' },
        edtech_r2_storage_50gb: { status: 'active' },
      },
    }, now),
    0,
  );
});

test('R2 upload tracks bytes, rejects over-quota with HTTP 402, deletes free bytes cleanly, and alerts once at 80%', async () => {
  const env = makeEnv({
    brandRecords: {
      [`edtech_quota:${BRAND}`]: {
        video_total: 60,
        video_used: 0,
        live_total: 60,
        live_used: 0,
        r2_bytes_total: 1000,
        r2_bytes_used: 0,
      },
      [`course:${BRAND}:math`]: {
        course_id: 'math',
        title: 'Math',
        subjects: [],
      },
      [`courses_index:${BRAND}`]: ['math'],
    },
  });

  // Upload a 600-byte PDF -> succeeds and increments r2_bytes_used to 600.
  const form1 = new FormData();
  form1.append('course_id', 'math');
  form1.append('lesson_id', 'l1');
  form1.append('notes', new File([new Uint8Array(600)], 'sheet1.pdf', { type: 'application/pdf' }));
  const res1 = await handleAdminEdtechMediaUpload(new Request('https://nc.example/api/nc/v1/admin/edtech/media-upload', {
    method: 'POST',
    headers: adminHeaders(),
    body: form1,
  }), env);
  assert.equal(res1.status, 201);
  const body1 = await res1.json();
  assert.equal(body1.bytes_uploaded, 600);
  assert.equal(body1.quota.r2_bytes_used, 600);
  assert.equal(env.EDTECH_MEDIA.putCalls, 1);

  // Try uploading another 500 bytes (600 + 500 > 1000) -> HTTP 402 r2_quota_exhausted, no R2 put!
  const form2 = new FormData();
  form2.append('course_id', 'math');
  form2.append('lesson_id', 'l2');
  form2.append('notes', new File([new Uint8Array(500)], 'sheet2.pdf', { type: 'application/pdf' }));
  const res2 = await handleAdminEdtechMediaUpload(new Request('https://nc.example/api/nc/v1/admin/edtech/media-upload', {
    method: 'POST',
    headers: adminHeaders(),
    body: form2,
  }), env);
  assert.equal(res2.status, 402);
  const body2 = await res2.json();
  assert.equal(body2.ok, false);
  assert.equal(body2.error, 'r2_quota_exhausted');
  assert.equal(env.EDTECH_MEDIA.putCalls, 1);

  // Delete the uploaded PDF -> frees 600 bytes and clamps back to 0.
  const delRes = await handleAdminEdtechMediaDelete(
    new Request(`https://nc.example/api/nc/v1/admin/edtech/media?key=${encodeURIComponent(body1.notes_key)}`, {
      method: 'DELETE',
      headers: adminHeaders(),
    }),
    env,
    new URL(`https://nc.example/api/nc/v1/admin/edtech/media?key=${encodeURIComponent(body1.notes_key)}`),
  );
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, true);
  assert.equal(delBody.freed_bytes, 600);
  assert.equal(delBody.quota.r2_bytes_used, 0);

  // Quota endpoint honors active unexpired edtech_r2_storage_10gb plan from SOCIAL_AGENT_WEBSITE_SERVICE_KV.
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('client:client-r2-1:services', JSON.stringify({
    services: {
      edtech_r2_storage_10gb: {
        status: 'on',
        expires_at: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
      },
    },
  }));
  const quotaRes = await handleAdminEdtechQuota(new Request('https://nc.example/api/nc/v1/admin/edtech/quota', {
    method: 'GET',
    headers: adminHeaders(),
  }), env);
  const quotaJson = await quotaRes.json();
  assert.equal(quotaJson.quota.r2_bytes_total, 10 * 1024 * 1024 * 1024);
  assert.equal(quotaJson.quota.r2_gb_total, 10);

  // Deleting a course removes unreferenced R2 keys and leaves cross-course linked keys intact.
  const sharedKey = 'client-r2-1/12-000888/c1/notes/l1/shared-note.pdf';
  const ownKey = 'client-r2-1/12-000888/c1/notes/l2/own-note.pdf';
  await env.EDTECH_MEDIA.put(sharedKey, new Uint8Array(200));
  await env.EDTECH_MEDIA.put(ownKey, new Uint8Array(300));
  await env.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
    video_total: 60, video_used: 0, live_total: 60, live_used: 0, r2_bytes_total: 10000, r2_bytes_used: 500,
  }));
  await env.BRAND_KV.put(`courses_index:${BRAND}`, JSON.stringify(['c1', 'c2']));
  await env.BRAND_KV.put(`course:${BRAND}:c1`, JSON.stringify({
    course_id: 'c1',
    subjects: [{ id: 's1', lessons: [{ id: 'l1', notes_key: sharedKey }, { id: 'l2', notes_key: ownKey }] }],
  }));
  await env.BRAND_KV.put(`course:${BRAND}:c2`, JSON.stringify({
    course_id: 'c2',
    subjects: [{ id: 's1', lessons: [{ id: 'l9', notes_key: sharedKey }] }],
  }));
  const delCourseRes = await handleAdminDeleteCourse(new Request('https://nc.example/api/nc/v1/admin/courses/c1', {
    method: 'DELETE',
    headers: adminHeaders(),
  }), env, 'c1');
  assert.equal(delCourseRes.status, 200);
  const delCourseBody = await delCourseRes.json();
  assert.equal(delCourseBody.freed_bytes, 300);
  assert.ok(env.EDTECH_MEDIA.objects.has(sharedKey));
  assert.ok(!env.EDTECH_MEDIA.objects.has(ownKey));

  // Deduped 80% Telegram alert for kind: 'r2'.
  const telegramCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      telegramCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const alertEnv = {
      ...env,
      TELEGRAM_ALERT_BOT_TOKEN: 'bot-token-test',
      ALERT_TELEGRAM_CHAT_ID: '12345',
    };
    const r2HighQuota = {
      video_total: 60,
      video_used: 0,
      live_total: 60,
      live_used: 0,
      r2_bytes_total: 1000,
      r2_bytes_used: 850,
    };
    const first = await maybeSendEdtechQuotaAlert(alertEnv, { brandCode: BRAND, kind: 'r2', quota: r2HighQuota });
    const second = await maybeSendEdtechQuotaAlert(alertEnv, { brandCode: BRAND, kind: 'r2', quota: r2HighQuota });
    assert.equal(first.ok, true);
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already_sent');
    assert.equal(telegramCalls.length, 1);
    assert.ok(telegramCalls[0].text.includes('Storage Quota Warning'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Custom Code (HTML) mode includes the Buy Now auto-attach guidance note', () => {
  const adminPanel = readFileSync(new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url), 'utf8');
  assert.ok(adminPanel.includes('Do not hardcode fake prices or payment links in your HTML'));
  assert.ok(adminPanel.includes('Buy Now'));
  assert.ok(adminPanel.includes('Customer Order Fields'));
  assert.ok(adminPanel.includes('auto-attach from the post settings below'));
});
