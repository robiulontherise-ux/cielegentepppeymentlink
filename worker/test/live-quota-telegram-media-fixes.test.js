import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  handleAccountCourseMedia,
  handleAdminLiveRoom,
} from '../middle-worker/src/index.js';
import {
  applyLiveAttendanceEvent,
  creditQuota,
  emptyLiveAttendance,
  liveAttendanceSummary,
  normalizeEdtechQuota,
  quotaView,
} from '../middle-worker/src/edtech.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const BRAND = '12-000900';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signJwt(payload, secret = JWT_SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: 'social-agent',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...payload,
  }));
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${header}.${body}.${sig}`;
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key, type) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      if (type === 'json') {
        try { return JSON.parse(val); } catch { return null; }
      }
      return val;
    },
    async put(key, value) { store.set(key, typeof value === 'string' ? value : JSON.stringify(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function makeEnv(overrides = {}) {
  const ownerEmail = 'owner@example.com';
  const site = {
    brand_unique_code: BRAND,
    client_id: 'client-99',
    owner_email: ownerEmail,
    site_type: 'edtech',
    status: 'active',
  };
  return {
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://school.example.com',
    CLOUDFLARE_ACCOUNT_ID: 'acc-test',
    REALTIMEKIT_ACCOUNT_ID: 'acc-test',
    REALTIMEKIT_APP_ID: 'rk-app-test',
    REALTIMEKIT_API_TOKEN: 'rk-token-test',
    BRAND_KV: makeKv({
      [`edtech_quota:${BRAND}`]: {
        video_total: 60,
        video_used: 0,
        live_total: 60,
        live_used: 0,
        live_trial_granted: true,
        live_trial_total: 5,
      },
      [`course:${BRAND}:math-101`]: {
        id: 'math-101',
        course_id: 'math-101',
        title: 'Math 101',
        price: 0,
        state: 'active',
        curriculum: [],
      },
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({}),
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: site,
    }),
    NOCODE_SITE_POOL_KV: makeKv({
      [`site:${BRAND}`]: site,
    }),
    ...overrides,
  };
}

test('live room creation with defer_billing/actual does NOT burn 60 minutes upfront', async () => {
  const env = makeEnv();
  const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-99' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: true, result: { id: 'meeting-defer-1', room_url: 'https://rtk.example/m1' } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    // Immediate start (60 min) with defer_billing + actual billing_mode
    const startRes = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        duration_mins: 60,
        title: 'Deferred Start Class',
        defer_billing: true,
        billing_mode: 'actual',
      }),
    }), env);
    assert.equal(startRes.status, 201);
    const startData = await startRes.json();
    assert.equal(startData.configured, true);
    assert.equal(startData.billing_mode, 'actual');
    const afterStart = JSON.parse(await env.BRAND_KV.get(`edtech_quota:${BRAND}`));
    assert.equal(afterStart.live_used, 0);
    assert.equal(afterStart.live_total, 60);

    // Scheduled room (60 min) with defer_billing + actual billing_mode
    const schedRes = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        duration_mins: 60,
        title: 'Scheduled Class',
        schedule_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        defer_billing: true,
        billing_mode: 'actual',
      }),
    }), env);
    assert.equal(schedRes.status, 201);
    const afterSched = JSON.parse(await env.BRAND_KV.get(`edtech_quota:${BRAND}`));
    assert.equal(afterSched.live_used, 0);
    assert.equal(afterSched.live_total, 60);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('ended live room stops deducting ghost heartbeats and reports 0 active participants', () => {
  let state = emptyLiveAttendance('math-101', 'lesson-live-1');
  const t0 = 1_700_000_000_000;

  // Two students join
  let res = applyLiveAttendanceEvent(state, { courseId: 'math-101', liveClassId: 'lesson-live-1', studentId: 's1@example.com', event: 'join', nowMs: t0 });
  state = res.state;
  res = applyLiveAttendanceEvent(state, { courseId: 'math-101', liveClassId: 'lesson-live-1', studentId: 's2@example.com', event: 'join', nowMs: t0 });
  state = res.state;
  assert.equal(liveAttendanceSummary(state, t0).currently_active, 2);

  // Room ends
  res = applyLiveAttendanceEvent(state, { courseId: 'math-101', liveClassId: 'lesson-live-1', studentId: 'teacher@example.com', event: 'end', nowMs: t0 + 60_000 });
  state = res.state;
  assert.equal(state.ended, true);
  assert.equal(res.room_ended, true);
  assert.equal(liveAttendanceSummary(state, t0 + 60_000).currently_active, 0);
  assert.equal(liveAttendanceSummary(state, t0 + 60_000).ended, true);

  // Ghost heartbeat from s2 10 minutes later MUST NOT bill or reactivate
  res = applyLiveAttendanceEvent(state, { courseId: 'math-101', liveClassId: 'lesson-live-1', studentId: 's2@example.com', event: 'heartbeat', nowMs: t0 + 660_000 });
  assert.equal(res.room_ended, true);
  assert.equal(res.delta_seconds, 0);
  assert.equal(res.billable_minutes_delta, 0);
  assert.equal(liveAttendanceSummary(res.state, t0 + 660_000).currently_active, 0);

  // Late join attempt MUST NOT bill or reactivate
  res = applyLiveAttendanceEvent(res.state, { courseId: 'math-101', liveClassId: 'lesson-live-1', studentId: 's3@example.com', event: 'join', nowMs: t0 + 700_000 });
  assert.equal(res.room_ended, true);
  assert.equal(res.delta_seconds, 0);
  assert.equal(res.billable_minutes_delta, 0);
  assert.equal(liveAttendanceSummary(res.state, t0 + 700_000).currently_active, 0);
});

test('EdTechCoursesPanel and clientTemplate both request deferred actual billing on live room creation', () => {
  const panel = readFileSync(resolve(ROOT, 'src/mysite/components/EdTechCoursesPanel.tsx'), 'utf8');
  const template = readFileSync(resolve(ROOT, 'worker/middle-worker/src/clientTemplate.js'), 'utf8');
  const matches = panel.match(/billing_mode:\s*'actual'/g) || [];
  assert.ok(matches.length >= 2, 'Both live-room creation paths in EdTechCoursesPanel must pass billing_mode: actual');
  assert.match(panel, /defer_billing:\s*true/);
  assert.match(template, /defer_billing:true,billing_mode:"actual"/);
});

test('handleAccountCourseMedia supports HEAD, HTTP 206 Range slicing, CORS, and expose-headers', async () => {
  const bytes = new Uint8Array(100);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i;
  const mediaKey = `client-99/${BRAND}/math-101/videos/lesson-1/sample.mp4`;

  // Mock R2 that deliberately ignores `range` option to exercise the byte-slicing fallback
  const r2 = {
    async head(k) {
      if (k !== mediaKey) return null;
      return { size: bytes.byteLength, httpMetadata: { contentType: 'video/mp4' } };
    },
    async get(k) {
      if (k !== mediaKey) return null;
      return {
        size: bytes.byteLength,
        body: bytes,
        httpMetadata: { contentType: 'video/mp4' },
        customMetadata: {},
      };
    },
  };

  const env = makeEnv({ EDTECH_MEDIA: r2 });
  const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-99' });

  // HEAD probe
  const headUrl = new URL(`https://school.example.com/account/api/course/math-101/media?key=${encodeURIComponent(mediaKey)}`);
  const headRes = await handleAccountCourseMedia(
    new Request(headUrl, {
      method: 'HEAD',
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        'x-brand-code': BRAND,
        origin: 'https://school.example.com',
      },
    }),
    env,
    'math-101',
    headUrl,
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(headRes.headers.get('content-length'), '100');
  assert.equal(headRes.headers.get('content-type'), 'video/mp4');
  assert.equal(headRes.headers.get('access-control-allow-origin'), 'https://school.example.com');
  assert.match(headRes.headers.get('access-control-expose-headers') || '', /content-range/);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // Range 206 request
  const rangeRes = await handleAccountCourseMedia(
    new Request(headUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        'x-brand-code': BRAND,
        origin: 'https://school.example.com',
        range: 'bytes=10-19',
      },
    }),
    env,
    'math-101',
    headUrl,
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 10-19/100');
  assert.equal(rangeRes.headers.get('content-length'), '10');
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('access-control-allow-origin'), 'https://school.example.com');
  assert.match(rangeRes.headers.get('access-control-expose-headers') || '', /content-length/);
  const chunk = new Uint8Array(await rangeRes.arrayBuffer());
  assert.equal(chunk.byteLength, 10);
  assert.deepEqual([...chunk], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
});

test('media proxies forward HEAD, content-length, content-range, accept-ranges, and CORS headers', () => {
  const clientWorker = readFileSync(resolve(ROOT, 'worker/nocode-client-worker/src/index.js'), 'utf8');
  const template = readFileSync(resolve(ROOT, 'worker/middle-worker/src/clientTemplate.js'), 'utf8');
  const sectionSite = readFileSync(resolve(ROOT, 'worker/shared/sectionSite.js'), 'utf8');

  for (const [label, src] of [['nocode-client-worker', clientWorker], ['clientTemplate', template]]) {
    assert.match(src, /access-control-expose-headers/, `${label} must forward access-control-expose-headers`);
    assert.match(src, /content-length/, `${label} must forward content-length`);
    assert.match(src, /content-range/, `${label} must forward content-range`);
    assert.match(src, /accept-ranges/, `${label} must forward accept-ranges`);
    assert.match(src, /request\.method === 'HEAD'/, `${label} must support HEAD probes`);
  }
  assert.match(sectionSite, /headers\.set\('range'/);
  assert.match(sectionSite, /upstream\.status === 206 \|\| upstream\.status === 416/);
});

test('SuperAdmin EdTech quota and Telegram diagnostic routes enforce RBAC and never expose secrets', () => {
  const accessSrc = readFileSync(resolve(ROOT, 'worker/accessmaintainworker/src/index.js'), 'utf8');
  const authSrc = readFileSync(resolve(ROOT, 'worker/src/index.js'), 'utf8');
  const panelSrc = readFileSync(resolve(ROOT, 'src/components/payment-hub/SuperAdminPanel.jsx'), 'utf8');
  const loginSrc = readFileSync(resolve(ROOT, 'src/pages/EmailLogin.jsx'), 'utf8');
  const tgRoutes = readFileSync(resolve(ROOT, 'worker/src/telegram-login/routes.js'), 'utf8');

  // accessmaintainworker EdTech quota routes
  assert.match(accessSrc, /path === '\/api\/access\/admin\/edtech\/quota'/);
  assert.match(accessSrc, /async function requireSuperAdmin\(/);
  assert.match(accessSrc, /const allowedActions = \['add_live', 'reset_live_used', 'reset_trial', 'add_video'\]/);
  assert.match(accessSrc, /minutes < 1 \|\| minutes > 100000/);

  // quota helper math for SuperAdmin actions
  const exhausted = normalizeEdtechQuota({ video_total: 60, video_used: 0, live_total: 60, live_used: 60, live_trial_granted: true, live_trial_total: 5 });
  assert.equal(quotaView(exhausted).live_remaining, 0);
  const credited = creditQuota(exhausted, { kind: 'live', minutes: 120 });
  assert.equal(quotaView(credited).live_remaining, 120);
  assert.equal(quotaView({ ...exhausted, live_used: 0 }).live_remaining, 60);

  // authworker Telegram debug + getWebhookInfo routes
  assert.match(authSrc, /\/api\/auth\/admin\/telegram\/debug/);
  assert.match(authSrc, /\/api\/auth\/admin\/telegram\/webhook-info/);
  assert.match(authSrc, /SELECT is_super_admin FROM public\.profiles WHERE LOWER\(email\) = LOWER\(\$1\) LIMIT 1/);
  assert.match(authSrc, /bot_username_set: Boolean\(botUsername\)/);
  assert.match(authSrc, /token_set: Boolean\(token\)/);
  assert.match(authSrc, /webhook_secret_set: Boolean\(webhookSecret\)/);
  assert.match(authSrc, /sanitizeTelegramDiagText/);
  assert.match(authSrc, /\/bot\$\{token\}\/getWebhookInfo/);
  assert.match(authSrc, /\^\[0-9\]\+:\[A-Za-z0-9_-\]\+\$/);

  // SuperAdminPanel tab gated on isSuper
  assert.match(panelSrc, /\['edtech_debug', 'Live Quota & Telegram Debug'\]/);
  assert.match(panelSrc, /key === 'edtech_debug'\) return isSuper/);

  // Telegram webhook debug KV write and EmailLogin display
  for (const status of [
    '503_missing_env',
    '403_secret_mismatch',
    '200_non_private',
    '200_not_start',
    '200_token_missing',
    '200_token_expired',
    '200_already_used',
    '200_confirmed',
  ]) {
    assert.ok(tgRoutes.includes(status), `telegram-login/routes.js must log ${status}`);
  }
  assert.match(loginSrc, /last_webhook/);
});
