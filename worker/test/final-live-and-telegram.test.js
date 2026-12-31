import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import {
  buildRealtimeKitRoomRequest,
  formatRealtimeKitError,
} from '../middle-worker/src/edtech.js';
import { handleAdminLiveRoom } from '../middle-worker/src/index.js';
import { handleNoCodeAuthRoute } from '../src/nocode-auth/routes.js';
import { handleTelegramAuthRoute } from '../src/telegram-login/routes.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function makeBase64UrlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function makeSignedJwt(payload, secret) {
  const header = makeBase64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const body = makeBase64UrlJson(payload);
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(sig).toString('base64url')}`;
}

function makeLiveEnv(overrides = {}) {
  const brand = '12-000099';
  const email = 'teacher@example.com';
  const jwtSecret = 'test-jwt-secret-must-be-at-least-32-chars-long';
  const siteKv = new Map([
    [`brand:${brand}`, JSON.stringify({ brand_unique_code: brand, hostname: 'academy.socialagent.site', owner_email: email, status: 'on' })],
    [`owner:${email}:sites`, JSON.stringify([brand])],
  ]);
  const brandKv = new Map();
  const poolKv = new Map([
    [`nc:pool:site:${brand}`, JSON.stringify({ brand_unique_code: brand, client_id: 'client-99', hostname: 'academy.socialagent.site', owner_email: email, status: 'active' })],
  ]);
  const makeKv = (map) => ({
    async get(key, type) {
      const val = map.get(key);
      if (val === undefined) return null;
      if (type === 'json') {
        try { return JSON.parse(val); } catch { return null; }
      }
      return val;
    },
    async put(key, value) {
      map.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      map.delete(key);
    },
  });
  return {
    brand,
    email,
    jwtSecret,
    env: {
      JWT_Secret: jwtSecret,
      HMAC_SECRET: 'test-hmac-secret-for-teacher-join-urls-123456',
      SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(siteKv),
      NC_POOL_STATE_KV: makeKv(poolKv),
      BRAND_KV: makeKv(brandKv),
      MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
      ...overrides,
    },
  };
}

test('buildRealtimeKitRoomRequest reports exact missing_env names safely', () => {
  const missingAll = buildRealtimeKitRoomRequest({ accountId: '', appId: '', token: '' });
  assert.equal(missingAll.ok, false);
  assert.equal(missingAll.error, 'realtimekit_not_configured');
  assert.deepEqual(missingAll.missing_env, [
    'REALTIMEKIT_ACCOUNT_ID',
    'REALTIMEKIT_APP_ID',
    'REALTIMEKIT_API_TOKEN',
  ]);

  const missingApp = buildRealtimeKitRoomRequest({
    accountId: 'acc_1',
    appId: '  ',
    token: 'secret_should_never_appear',
  });
  assert.equal(missingApp.ok, false);
  assert.deepEqual(missingApp.missing_env, ['REALTIMEKIT_APP_ID']);
  assert.doesNotMatch(JSON.stringify(missingApp), /secret_should_never_appear/);
});

test('formatRealtimeKitError surfaces safe diagnostics for 401/403/404/400/422/502', () => {
  const e401 = formatRealtimeKitError({ status: 401, data: { errors: [{ code: 10000, message: 'Authentication error' }] } });
  assert.equal(e401.code, 'realtimekit_auth_failed');
  assert.equal(e401.upstream_status, 401);
  assert.match(e401.message, /HTTP 401 code 10000/);

  const e403 = formatRealtimeKitError({ status: 403, data: { errors: [{ code: 9109, message: 'Forbidden' }] } });
  assert.equal(e403.code, 'realtimekit_forbidden');
  assert.equal(e403.upstream_status, 403);

  const e404 = formatRealtimeKitError({ status: 404, data: { errors: [{ code: 7003, message: 'Not found' }] } });
  assert.equal(e404.code, 'realtimekit_not_found');
  assert.equal(e404.upstream_status, 404);
  assert.match(e404.message, /realtimekit_http_404: HTTP 404 code 7003/);

  const e400 = formatRealtimeKitError({ status: 400, data: { errors: [{ code: 1001, message: 'Bad field' }] } });
  assert.equal(e400.code, 'realtimekit_http_400');
  assert.equal(e400.upstream_status, 400);

  const e422 = formatRealtimeKitError({ status: 422, data: { message: 'Invalid title' } });
  assert.equal(e422.code, 'realtimekit_http_422');
  assert.equal(e422.upstream_status, 422);

  const e502 = formatRealtimeKitError({ status: 502, data: {} });
  assert.equal(e502.code, 'realtimekit_api_error');
  assert.equal(e502.upstream_status, 502);
});

test('handleAdminLiveRoom succeeds with meeting_id + signed join_url when Cloudflare omits join_link', async () => {
  const { brand, email, jwtSecret, env } = makeLiveEnv({
    REALTIMEKIT_ACCOUNT_ID: 'acc_test',
    REALTIMEKIT_APP_ID: 'app_test',
    REALTIMEKIT_API_TOKEN: 'cf_tok_secret',
  });
  const jwt = await makeSignedJwt({ iss: 'social-agent', sub: email, email, brand_unique_code: brand, client_id: 'client-99', exp: Math.floor(Date.now() / 1000) + 3600 }, jwtSecret);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.cloudflare.com/client/v4/accounts/acc_test/realtime/kit/app_test/meetings');
    assert.equal(init?.headers?.authorization, 'Bearer cf_tok_secret');
    return new Response(JSON.stringify({
      success: true,
      result: { id: 'mtg-abc-123', title: 'Physics Chapter 1' },
    }), { status: 201, headers: { 'content-type': 'application/json' } });
  };
  try {
    const res = await handleAdminLiveRoom(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': brand, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Physics Chapter 1', course_id: 'physics-101', duration_mins: 45 }),
    }), env);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.configured, true);
    assert.equal(body.private_room, true);
    assert.equal(body.meeting_id, 'mtg-abc-123');
    assert.match(body.join_url, /^https:\/\/nc-middle\.socialagent\.site\/api\/nc\/v1\/live\/join\?token=/);
    assert.doesNotMatch(JSON.stringify(body), /cf_tok_secret/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleAdminLiveRoom reports missing_env and upstream 401/404 without masking or leaking secrets', async () => {
  const missingSetup = makeLiveEnv();
  const jwt1 = await makeSignedJwt({ iss: 'social-agent', sub: missingSetup.email, email: missingSetup.email, brand_unique_code: missingSetup.brand, client_id: 'client-99', exp: Math.floor(Date.now() / 1000) + 3600 }, missingSetup.jwtSecret);
  const missRes = await handleAdminLiveRoom(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/room', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt1}`, 'x-brand-code': missingSetup.brand, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Live 1', course_id: 'c1' }),
  }), missingSetup.env);
  assert.equal(missRes.status, 200);
  const missBody = await missRes.json();
  assert.equal(missBody.configured, false);
  assert.deepEqual(missBody.missing_env, ['REALTIMEKIT_ACCOUNT_ID', 'REALTIMEKIT_APP_ID', 'REALTIMEKIT_API_TOKEN']);
  assert.match(missBody.message, /missing_env: REALTIMEKIT_ACCOUNT_ID/);

  const authFail = makeLiveEnv({
    REALTIMEKIT_ACCOUNT_ID: 'acc_test',
    REALTIMEKIT_APP_ID: 'app_test',
    REALTIMEKIT_API_TOKEN: 'super_secret_token_never_print',
  });
  const jwt2 = await makeSignedJwt({ iss: 'social-agent', sub: authFail.email, email: authFail.email, brand_unique_code: authFail.brand, client_id: 'client-99', exp: Math.floor(Date.now() / 1000) + 3600 }, authFail.jwtSecret);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    errors: [{ code: 10000, message: 'Authentication error' }],
  }), { status: 401, headers: { 'content-type': 'application/json' } });
  try {
    const res401 = await handleAdminLiveRoom(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt2}`, 'x-brand-code': authFail.brand, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Live 1', course_id: 'c1' }),
    }), authFail.env);
    assert.equal(res401.status, 502);
    const body401 = await res401.json();
    assert.equal(body401.ok, false);
    assert.equal(body401.code, 'realtimekit_auth_failed');
    assert.equal(body401.upstream_status, 401);
    assert.equal(body401.upstream_code, '10000');
    assert.match(body401.message, /realtimekit_auth_failed: HTTP 401 code 10000/);
    assert.doesNotMatch(JSON.stringify(body401), /super_secret_token_never_print/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('EdTechCoursesPanel provides custom Subject input, private-only form, and unmasked live errors', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/mysite/components/EdTechCoursesPanel.tsx'), 'utf8');
  assert.match(src, /list="live-subject-options"/);
  assert.match(src, /<datalist id="live-subject-options">/);
  assert.match(src, /Start Private Live Class/);
  assert.match(src, /Schedule Private Live Class/);
  assert.doesNotMatch(src, /Live Join URL \(Zoom \/ Meet \/ YouTube Live\)/);
  assert.doesNotMatch(src, /Replay Video URL \(optional, after class ends\)/);
  assert.doesNotMatch(src, /Could not create live room right now\./);
  assert.match(src, /missing_env:/);
  assert.match(src, /line_busy/);
});

test('Telegram login renders clickable "I clicked Start — Verify & Sign In" on main and No-Code pages', async () => {
  const loginSrc = fs.readFileSync(path.join(ROOT, 'src/pages/EmailLogin.jsx'), 'utf8');
  assert.match(loginSrc, /I clicked Start — Verify & Sign In/);
  assert.match(loginSrc, /Open the Telegram bot again/);
  assert.doesNotMatch(loginSrc, /Waiting for Telegram…/);
  assert.match(loginSrc, /Not confirmed yet — open the Telegram bot, tap Start, then click Verify & Sign In again\./);
  assert.match(loginSrc, /disabled=\{busy \|\| tgVerifying\}/);

  const serviceKv = new Map([
    ['shop.socialagent.site', JSON.stringify({ hostname: 'shop.socialagent.site', brand_unique_code: '12-000042', status: 'on' })],
  ]);
  const res = await handleNoCodeAuthRoute(
    new Request('https://socialagent.site/api/auth/nc/login?brand=12-000042&return_to=' + encodeURIComponent('https://shop.socialagent.site/auth/callback')),
    { SOCIAL_AGENT_WEBSITE_SERVICE_KV: { async get(k) { return serviceKv.get(k) ?? null; } } },
    {
      json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } }),
      readJson: (r) => r.json().catch(() => ({})),
    },
  );
  const html = await res.text();
  assert.match(html, /I clicked Start — Verify & Sign In/);
  assert.match(html, /Open the Telegram bot again/);
  assert.doesNotMatch(html, /Waiting for Telegram…/);
  assert.doesNotMatch(html, /Social Agent/i);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new Function(scriptMatch[1]));
});

test('Telegram webhook handles /start <payload> and /start@botname <payload> and pending verify returns retryable message', async () => {
  const store = new Map();
  const stub = {
    async kvGet(k) { return store.has(k) ? structuredClone(store.get(k)) : null; },
    async kvPut(k, v) { store.set(k, structuredClone(v)); },
    async kvDelete(k) { store.delete(k); },
    async kvTake(k) {
      if (!store.has(k)) return null;
      const v = structuredClone(store.get(k));
      store.delete(k);
      return v;
    },
    async consumeRateLimit() { return { allowed: true, count: 1, remaining: 10, retryAfterSeconds: 60 }; },
  };
  const env = {
    JWT_Secret: 'unit-test-jwt-secret-must-be-at-least-32-chars-long',
    TELEGRAM_AUTH_BOT_TOKEN: '12345:test-token',
    TELEGRAM_AUTH_BOT_USERNAME: 'AgentofAuth_bot',
    TELEGRAM_WEBHOOK_SECRET: 'wh_secret_test',
    AUTH_VERIFY_OBJECT: { idFromName: (n) => n, get: () => stub },
  };
  const helpers = {
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } }),
    readJson: (r) => r.json().catch(() => ({})),
    hashText: async (v) => sha256(String(v)),
    randomToken: (n = 32) => randomBytes(n).toString('base64url'),
    timingSafeEqualText: (a, b) => a === b,
    isOriginAllowed: () => true,
    getMotherRecord: async () => ({}),
    issueMotherSession: async () => ({ token: 'tok', cookie: 'sa_session=1; HttpOnly; Path=/' }),
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
  try {
    // 1) Request link -> get cookie + challenge_id + startToken
    const req1 = await handleTelegramAuthRoute(new Request('https://socialagent.site/api/auth/telegram/request-link', {
      method: 'POST',
      headers: { origin: 'https://socialagent.site', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }), env, helpers);
    const body1 = await req1.json();
    const cookieHeader = req1.headers.get('set-cookie').split(';')[0];
    const startToken = new URL(body1.login_url).searchParams.get('start');

    // 2) Verify before webhook -> retryable pending message
    const pendRes = await handleTelegramAuthRoute(new Request('https://socialagent.site/api/auth/telegram/verify', {
      method: 'POST',
      headers: { origin: 'https://socialagent.site', cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ challenge_id: body1.challenge_id }),
    }), env, helpers);
    const pendBody = await pendRes.json();
    assert.equal(pendRes.status, 200);
    assert.equal(pendBody.status, 'pending');
    assert.match(pendBody.message, /Not confirmed yet/);

    // 3) Webhook with /start@AgentofAuth_bot <payload>
    const whRes = await handleTelegramAuthRoute(new Request('https://socialagent.site/api/auth/telegram/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': 'wh_secret_test',
      },
      body: JSON.stringify({
        message: {
          chat: { id: 777001, type: 'private' },
          from: { id: 777001, first_name: 'TestUser' },
          text: `/start@AgentofAuth_bot ${startToken}`,
        },
      }),
    }), env, helpers);
    assert.equal(whRes.status, 200);

    // 4) Verify after webhook -> signed in!
    const okRes = await handleTelegramAuthRoute(new Request('https://socialagent.site/api/auth/telegram/verify', {
      method: 'POST',
      headers: { origin: 'https://socialagent.site', cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ challenge_id: body1.challenge_id }),
    }), env, helpers);
    const okBody = await okRes.json();
    assert.equal(okRes.status, 200);
    assert.equal(okBody.status, 'verified');
    assert.equal(okBody.user.telegram_chat_id, '777001');
  } finally {
    globalThis.fetch = origFetch;
  }
});
