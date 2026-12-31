import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleAccountCourseMedia,
  handleAdminEdtechMediaUpload,
  handleAdminLiveRoom,
  handleAdminStreamDirectUpload,
  handleGetPublicMedia,
  handleInternalEdtechTopupCredit,
  isSafePublicMediaKey,
  maybeSendEdtechQuotaAlert,
  normalizeCourseRecord,
} from '../middle-worker/src/index.js';
import {
  LIVE_TRIAL_MINUTES,
  addQuotaUsage,
  applyLiveTrialGrant,
  buildRealtimeKitRoomRequest,
  buildStreamDirectUploadRequest,
  creditQuota,
  integrationState,
  normalizeCurriculum,
  normalizeEdtechQuota,
  normalizeTopupPackages,
  quotaView,
  reorderCurriculum,
} from '../middle-worker/src/edtech.js';
import { buildClientWorkerSource } from '../middle-worker/src/clientTemplate.js';

const BRAND = '12-000300';
const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function makeKv(records = {}) {
  const store = new Map(Object.entries(records).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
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

function makeEnv() {
  return {
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      'platform:edtech-topup': JSON.stringify({
        video: [{ id: 'video-300', name: 'Video 300 minutes', minutes: 300, price: 5 }],
        live: [{ id: 'live-120', name: 'Live 120 minutes', minutes: 120, price: 4 }],
      }),
    }),
    HMAC_SECRET,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
  };
}

function creditRequest(body, signature) {
  return new Request('https://nc-middle.example/api/nc/v1/internal/edtech/topup/credit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, signature }),
  });
}

test('quota wallet: usage, top-up credit and clean percentages', () => {
  const base = normalizeEdtechQuota(null);
  assert.equal(base.video_total, 60);
  const used = addQuotaUsage(base, { video_minutes: 30, live_minutes: 10 });
  const view = quotaView(used, null);
  assert.equal(view.video_left, 30);
  assert.equal(view.video_percent, 50);
  assert.equal(view.live_left, 50);
  assert.equal(view.video_exhausted, false);
  const empty = quotaView(addQuotaUsage(base, { video_minutes: 60 }), null);
  assert.equal(empty.video_exhausted, true);
  assert.equal(creditQuota(base, { kind: 'video', minutes: 300 }).video_total, 360);
  assert.equal(creditQuota(base, { kind: 'live', minutes: 120 }).live_total, 180);
});

test('Class → Subject → Serial Lessons normalisation and drag-and-drop reorder', () => {
  const curriculum = normalizeCurriculum({
    class_name: 'Class 9',
    subject: 'Mathematics',
    subjects: [
      { id: 'algebra', name: 'Algebra', lessons: [{ id: 'l1', title: 'One' }, { id: 'l2', title: 'Two' }] },
      { id: 'geometry', name: 'Geometry', lessons: [{ id: 'g1', title: 'Shapes' }] },
    ],
    display: { lessons_per_page: 5, subjects_per_page: 3 },
  });
  assert.equal(curriculum.class_name, 'Class 9');
  assert.equal(curriculum.subjects.length, 2);
  assert.deepEqual(curriculum.subjects[0].lessons.map((lesson) => lesson.serial), [1, 2]);
  assert.equal(curriculum.display.lessons_per_page, 5);

  const reordered = reorderCurriculum({ subjects: curriculum.subjects }, { subjects: ['geometry', 'algebra'] });
  assert.deepEqual(reordered.subjects.map((subject) => subject.id), ['geometry', 'algebra']);
  assert.deepEqual(reordered.subjects.map((subject) => subject.serial), [1, 2]);

  const lessons = reorderCurriculum({ subjects: curriculum.subjects }, { subject_id: 'algebra', lessons: ['l2', 'l1'] });
  const algebra = lessons.subjects.find((subject) => subject.id === 'algebra');
  assert.deepEqual(algebra.lessons.map((lesson) => lesson.id), ['l2', 'l1']);
});

test('normalizeCourseRecord stores the curriculum + paging settings', () => {
  const record = normalizeCourseRecord({
    course_id: 'math-101',
    title: 'Math 101',
    class_name: 'Class 9',
    subjects: [{ id: 'algebra', name: 'Algebra', lessons: [{ title: 'Intro', duration_mins: 30 }] }],
    display: { lessons_per_page: 7, subjects_per_page: 2 },
  });
  assert.equal(record.class_name, 'Class 9');
  assert.equal(record.subjects[0].lessons[0].title, 'Intro');
  assert.equal(record.display.lessons_per_page, 7);
  assert.equal(record.display.subjects_per_page, 2);
});

test('Stream and RealtimeKit request builders + clean setup state', () => {
  assert.equal(buildStreamDirectUploadRequest({}).ok, false);
  const stream = buildStreamDirectUploadRequest({ accountId: 'acc', token: 'tok', name: 'Lesson 1' });
  assert.ok(stream.url.endsWith('/stream/direct_upload'));
  assert.equal(stream.body.meta.name, 'Lesson 1');
  assert.equal(buildRealtimeKitRoomRequest({ accountId: 'acc' }).ok, false);
  const room = buildRealtimeKitRoomRequest({ accountId: 'acc', appId: 'app', token: 'tok', title: 'Live' });
  assert.ok(room.url.includes('/realtime/kit/app/meetings'));

  const clean = integrationState({});
  assert.equal(clean.stream.state, 'clean_setup');
  assert.equal(clean.realtimekit.state, 'clean_setup');
  const ready = integrationState({
    STREAM_ACCOUNT_ID: 'acc',
    STREAM_API_TOKEN: 'tok',
    REALTIMEKIT_ACCOUNT_ID: 'acc',
    REALTIMEKIT_APP_ID: 'app',
    REALTIMEKIT_API_TOKEN: 'tok',
  });
  assert.equal(ready.stream.configured, true);
  assert.equal(ready.realtimekit.configured, true);
});

test('a paid top-up is credited once (HMAC verified) and is idempotent', async () => {
  const env = makeEnv();
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`topup-credit|${BRAND}|video|300|BIL-TOPUP-1|${ts}`)
    .digest('hex');
  const body = { brand_unique_code: BRAND, kind: 'video', minutes: 300, invoice_no: 'BIL-TOPUP-1', ts };
  const first = await handleInternalEdtechTopupCredit(creditRequest(body, signature), env);
  assert.equal(first.status, 200);
  const firstJson = await first.json();
  assert.equal(firstJson.ok, true);
  assert.equal(firstJson.quota.video_total, 360);

  const second = await handleInternalEdtechTopupCredit(creditRequest(body, signature), env);
  const secondJson = await second.json();
  assert.equal(secondJson.already, true);
  assert.equal(secondJson.quota.video_total, 360);

  const bad = await handleInternalEdtechTopupCredit(creditRequest(body, 'f'.repeat(64)), env);
  assert.equal(bad.status, 401);
});

test('the generated Client Worker contains the EdTech admin, top-up and orders features', () => {
  const source = buildClientWorkerSource({ design: { siteName: 'Edu' } });
  assert.match(source, /Live Class Top-Up/);
  assert.match(source, /curriculumList/);
  assert.match(source, /data-invoice-pdf/);
  assert.match(source, /saDownloadInvoicePdf/);
  assert.match(source, /stream\/direct-upload/);
  assert.match(source, /live\/room/);
  assert.match(source, /account\/api\/orders/);
});

test('top-up packages come from KV (or the safe defaults)', () => {
  const packages = normalizeTopupPackages({
    video: [{ id: 'video-300', name: 'Video 300', minutes: 300, price: 5 }],
  });
  assert.equal(packages.video[0].id, 'video-300');
  assert.ok(packages.live.length > 0);
  assert.ok(normalizeTopupPackages(null).video.length > 0);
});

const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars!!';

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
  const sig = b64url(createHmac('sha256', secret).update(`${header}.${body}`).digest());
  return `${header}.${body}.${sig}`;
}

function makeR2(initial = {}) {
  const store = new Map(Object.entries(initial).map(([key, entry]) => [
    key,
    { bytes: new Uint8Array(entry.bytes), httpMetadata: entry.httpMetadata || {} },
  ]));
  const makeObj = (item, offset = 0, length = item.bytes.byteLength) => {
    const slice = item.bytes.slice(offset, offset + length);
    return {
      size: item.bytes.byteLength,
      httpMetadata: item.httpMetadata,
      body: slice,
      writeHttpMetadata(headers) {
        if (item.httpMetadata?.contentType) headers.set('content-type', item.httpMetadata.contentType);
        if (item.httpMetadata?.cacheControl) headers.set('cache-control', item.httpMetadata.cacheControl);
      },
    };
  };
  return {
    store,
    async put(key, data, options = {}) {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
      store.set(key, { bytes, httpMetadata: options.httpMetadata || {} });
    },
    async head(key) {
      const item = store.get(key);
      if (!item) return null;
      return { size: item.bytes.byteLength, httpMetadata: item.httpMetadata };
    },
    async get(key, options = {}) {
      const item = store.get(key);
      if (!item) return null;
      if (options.range && Number.isInteger(options.range.offset) && Number.isInteger(options.range.length)) {
        return makeObj(item, options.range.offset, options.range.length);
      }
      return makeObj(item);
    },
  };
}

function makeRichEnv(overrides = {}) {
  const site = {
    brand_unique_code: BRAND,
    client_id: 'client-42',
    owner_email: 'owner@example.com',
    status: 'active',
  };
  return {
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    TELEGRAM_ALERT_BOT_TOKEN: 'bot-token-test',
    BRAND_KV: makeKv({
      'client:client-42:contact': { alert_telegram_chat_id: '123456789' },
      [`course:${BRAND}:course-a`]: { course_id: 'course-a', state: 'active' },
      [`course:${BRAND}:course-b`]: { course_id: 'course-b', state: 'active' },
      [`access:${BRAND}:student@example.com:course-a`]: { status: 'active', course_id: 'course-a' },
    }),
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: site,
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    SITE_ASSETS: makeR2(),
    EDTECH_MEDIA: makeR2(),
    STREAM_ACCOUNT_ID: 'cf-acc',
    STREAM_API_TOKEN: 'cf-tok',
    REALTIMEKIT_ACCOUNT_ID: 'cf-acc',
    REALTIMEKIT_APP_ID: 'cf-app',
    REALTIMEKIT_API_TOKEN: 'cf-tok',
    ...overrides,
  };
}

test('80% EdTech video & live quota Telegram alerts fire once per threshold and reset on top-up', async () => {
  const sentMessages = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes('api.telegram.org')) {
      const payload = JSON.parse(String(init.body || '{}'));
      sentMessages.push(payload.text || '');
      return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), { status: 200 });
    }
    if (target.includes('/stream/direct_upload')) {
      return new Response(JSON.stringify({ success: true, result: { uid: 'uid-1', uploadURL: 'https://upload.example/1' } }), { status: 200 });
    }
    if (target.includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: true, result: { id: 'room-1', join_link: 'https://live.example/1' } }), { status: 200 });
    }
    return origFetch(url, init);
  };

  try {
    const env = makeRichEnv();
    const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });

    // Seed quota at 45/60 video & 45/60 live (75% — below threshold)
    await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('feature:edtech_stream_enabled', JSON.stringify({ enabled: true }));
    await env.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
      video_total: 60,
      video_used: 45,
      live_total: 60,
      live_used: 45,
    }));

    // Below 80% -> no alert
    const below = await maybeSendEdtechQuotaAlert(env, {
      brandCode: BRAND,
      kind: 'video',
      quota: { video_total: 60, video_used: 45, live_total: 60, live_used: 45 },
    });
    assert.equal(below.skipped, true);
    assert.equal(sentMessages.length, 0);

    // Stream upload pushes video from 45 -> 50 / 60 (83%) -> fires video alert once
    const s1 = await handleAdminStreamDirectUpload(new Request('https://nc-middle.example/api/nc/v1/admin/stream/direct-upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ max_duration_seconds: 300, name: 'Lesson 1' }),
    }), env);
    assert.equal(s1.status, 201);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0], /Video Quota Warning/);

    // Second upload pushes video from 50 -> 55 / 60 (92%) -> deduped, no repeat alert
    const s2 = await handleAdminStreamDirectUpload(new Request('https://nc-middle.example/api/nc/v1/admin/stream/direct-upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ max_duration_seconds: 300, name: 'Lesson 2' }),
    }), env);
    assert.equal(s2.status, 201);
    assert.equal(sentMessages.length, 1);

    // Live room pushes live from 45 -> 50 / 60 (83%) -> fires live alert once
    const l1 = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 5, title: 'Live 1', billing_mode: 'upfront_capped' }),
    }), env);
    assert.equal(l1.status, 201);
    assert.equal(sentMessages.length, 2);
    assert.match(sentMessages[1], /Live Class Quota Warning/);

    // Second live room pushes live from 50 -> 55 / 60 -> deduped
    const l2 = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 5, title: 'Live 2', billing_mode: 'upfront_capped' }),
    }), env);
    assert.equal(l2.status, 201);
    assert.equal(sentMessages.length, 2);

    // Top-up increases video_total to 360 -> resets threshold so crossing 80% fires again
    const topped = creditQuota({ video_total: 60, video_used: 55, live_total: 60, live_used: 55 }, { kind: 'video', minutes: 300 });
    assert.equal(topped.video_total, 360);
    const afterTopup = await maybeSendEdtechQuotaAlert(env, {
      brandCode: BRAND,
      kind: 'video',
      quota: { ...topped, video_used: 290 },
    });
    assert.equal(afterTopup.ok, true);
    assert.equal(sentMessages.length, 3);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleGetPublicMedia allows safe course thumbnail/note keys and rejects traversal', async () => {
  const thumbKey = `${BRAND}/math-101/thumbnails/abc-123.webp`;
  const noteKey = `${BRAND}/math-101/notes/doc-456.pdf`;
  const legacyKey = `nc-sites/${BRAND}/media/logo-1.png`;
  const videoKey = `${BRAND}/math-101/videos/secret-1.mp4`;
  const env = makeRichEnv({
    SITE_ASSETS: makeR2({
      [thumbKey]: { bytes: Buffer.from('thumb'), httpMetadata: { contentType: 'image/webp' } },
      [noteKey]: { bytes: Buffer.from('pdf'), httpMetadata: { contentType: 'application/pdf' } },
      [legacyKey]: { bytes: Buffer.from('png'), httpMetadata: { contentType: 'image/png' } },
      [videoKey]: { bytes: Buffer.from('mp4'), httpMetadata: { contentType: 'video/mp4' } },
    }),
  });

  assert.equal(isSafePublicMediaKey(thumbKey), true);
  assert.equal(isSafePublicMediaKey(noteKey), true);
  assert.equal(isSafePublicMediaKey(legacyKey), true);
  assert.equal(isSafePublicMediaKey(videoKey), false);
  assert.equal(isSafePublicMediaKey(`${BRAND}/../secret/thumbnails/a.png`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/../../evil.png`), false);
  assert.equal(isSafePublicMediaKey(`${BRAND}/math-101/thumbnails/a%2e%2e.png`), false);
  assert.equal(isSafePublicMediaKey(`${BRAND}/math-101/thumbnails/a\\b.png`), false);

  const okThumb = await handleGetPublicMedia(env, thumbKey);
  assert.equal(okThumb.status, 200);
  const okNote = await handleGetPublicMedia(env, noteKey);
  assert.equal(okNote.status, 200);
  const okLegacy = await handleGetPublicMedia(env, legacyKey);
  assert.equal(okLegacy.status, 200);
  const badTraversal = await handleGetPublicMedia(env, `${BRAND}/math-101/thumbnails/../notes/doc-456.pdf`);
  assert.equal(badTraversal.status, 404);
  const badVideo = await handleGetPublicMedia(env, videoKey);
  assert.equal(badVideo.status, 404);
});

test('EDTECH_MEDIA upload enforces strict tenant prefix and playback blocks cross-course keys + serves HTTP Range 206', async () => {
  const env = makeRichEnv();
  const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });
  const studentJwt = signJwt({ sub: 'student@example.com', brand_unique_code: BRAND });

  const form = new FormData();
  form.append('course_id', 'course-a');
  form.append('lesson_id', 'lesson-1');
  // Spoofed form fields must be ignored in favor of authenticated site ownership
  form.append('client_id', 'evil-client');
  form.append('brand_unique_code', '99-999999');
  form.append('video', new File([Buffer.from('0123456789abcdef')], 'intro.mp4', { type: 'video/mp4' }));
  form.append('thumbnail', new File([Buffer.from('THUMB')], 'intro.png', { type: 'image/png' }));

  const uploadRes = await handleAdminEdtechMediaUpload(new Request('https://nc-middle.example/api/nc/v1/admin/edtech/media-upload', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND },
    body: form,
  }), env);
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();
  assert.ok(uploaded.video_r2_key.startsWith(`client-42/${BRAND}/course-a/videos/lesson-1/`));
  assert.ok(uploaded.thumb_r2_key.startsWith(`client-42/${BRAND}/course-a/thumbnails/lesson-1/`));

  // Enrolled student plays full video (200) with private no-store
  const fullUrl = new URL(`https://nc-middle.example/api/nc/v1/account/course/course-a/media?key=${encodeURIComponent(uploaded.video_r2_key)}`);
  const fullRes = await handleAccountCourseMedia(new Request(fullUrl, {
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND },
  }), env, 'course-a', fullUrl);
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(fullRes.headers.get('cache-control'), 'private, no-store');
  assert.equal(await fullRes.text(), '0123456789abcdef');

  // HTTP Range request returns 206 Partial Content
  const rangeRes = await handleAccountCourseMedia(new Request(fullUrl, {
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND, range: 'bytes=2-6' },
  }), env, 'course-a', fullUrl);
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 2-6/16');
  assert.equal(rangeRes.headers.get('content-length'), '5');
  assert.equal(rangeRes.headers.get('cache-control'), 'private, no-store');
  assert.equal(await rangeRes.text(), '23456');

  // Out-of-range request returns 416
  const badRangeRes = await handleAccountCourseMedia(new Request(fullUrl, {
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND, range: 'bytes=99-120' },
  }), env, 'course-a', fullUrl);
  assert.equal(badRangeRes.status, 416);

  // Cross-course key rejected with 403 even for owner
  const crossCourseKey = `client-42/${BRAND}/course-b/videos/lesson-1/other.mp4`;
  const crossUrl = new URL(`https://nc-middle.example/api/nc/v1/account/course/course-a/media?key=${encodeURIComponent(crossCourseKey)}`);
  const crossRes = await handleAccountCourseMedia(new Request(crossUrl, {
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND },
  }), env, 'course-a', crossUrl);
  assert.equal(crossRes.status, 403);

  // Traversal key rejected with 403
  const travKey = `client-42/${BRAND}/course-a/videos/../course-b/other.mp4`;
  const travUrl = new URL(`https://nc-middle.example/api/nc/v1/account/course/course-a/media?key=${encodeURIComponent(travKey)}`);
  const travRes = await handleAccountCourseMedia(new Request(travUrl, {
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND },
  }), env, 'course-a', travUrl);
  assert.equal(travRes.status, 403);
});

test('5 free trial live class minutes are granted once per brand, cap duration, and never reset after exhaustion', async () => {
  // Pure helper: grants 5 mins once when live_total is 0
  const firstGrant = applyLiveTrialGrant({ video_total: 60, video_used: 0, live_total: 0, live_used: 0 });
  assert.equal(firstGrant.granted, true);
  assert.equal(firstGrant.quota.live_total, LIVE_TRIAL_MINUTES);
  assert.equal(firstGrant.quota.live_trial_granted, true);
  assert.equal(firstGrant.quota.live_trial_total, LIVE_TRIAL_MINUTES);
  assert.equal(quotaView(firstGrant.quota, null).live_trial_left, LIVE_TRIAL_MINUTES);
  assert.equal(quotaView(firstGrant.quota, null).live_trial_active, true);

  // Pure helper: after exhaustion, calling applyLiveTrialGrant again never resets or re-grants
  const exhausted = { ...firstGrant.quota, live_used: LIVE_TRIAL_MINUTES };
  const secondGrant = applyLiveTrialGrant(exhausted);
  assert.equal(secondGrant.granted, false);
  assert.equal(secondGrant.quota.live_total, LIVE_TRIAL_MINUTES);
  assert.equal(secondGrant.quota.live_used, LIVE_TRIAL_MINUTES);
  const exhaustedView = quotaView(secondGrant.quota, null);
  assert.equal(exhaustedView.live_left, 0);
  assert.equal(exhaustedView.live_trial_left, 0);
  assert.equal(exhaustedView.live_trial_active, false);
  assert.equal(exhaustedView.live_exhausted, true);

  // Integration via handleAdminLiveRoom: caps 60-min request to 5 mins, then returns 402 on next attempt
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: true, result: { id: 'trial-room-1', join_link: 'https://live.example/trial' } }), { status: 200 });
    }
    return origFetch(url, init);
  };
  try {
    const env = makeRichEnv();
    const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });
    await env.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
      video_total: 60,
      video_used: 0,
      live_total: 0,
      live_used: 0,
    }));

    const firstRoom = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 60, title: 'Trial Live Class', billing_mode: 'upfront_capped' }),
    }), env);
    assert.equal(firstRoom.status, 201);
    const firstJson = await firstRoom.json();
    assert.equal(firstJson.duration_mins, LIVE_TRIAL_MINUTES);
    assert.equal(firstJson.trial_capped, true);

    const saved = JSON.parse(await env.BRAND_KV.get(`edtech_quota:${BRAND}`));
    assert.equal(saved.live_trial_granted, true);
    assert.equal(saved.live_total, LIVE_TRIAL_MINUTES);
    assert.equal(saved.live_used, LIVE_TRIAL_MINUTES);

    const secondRoom = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 5, title: 'Second Trial Attempt' }),
    }), env);
    assert.equal(secondRoom.status, 402);
    const secondJson = await secondRoom.json();
    assert.equal(secondJson.code, 'quota_exhausted');
    assert.equal(secondJson.live_total, LIVE_TRIAL_MINUTES);
    assert.equal(secondJson.live_used, LIVE_TRIAL_MINUTES);
    assert.equal(secondJson.live_remaining, 0);
    assert.equal(secondJson.live_trial_granted, true);
    assert.equal(secondJson.live_trial_total, LIVE_TRIAL_MINUTES);
    assert.match(secondJson.message, /0\/5 min remaining, trial used: yes/);

    // Topping up paid minutes clears the trial badge and leaves trial flag intact
    const topped = quotaView(creditQuota(saved, { kind: 'live', minutes: 120 }), null);
    assert.equal(topped.live_trial_granted, true);
    assert.equal(topped.live_trial_active, false);
    assert.equal(topped.live_trial_left, 0);
    assert.equal(topped.live_remaining, 120);

    // Existing brand with 60/60 used and NO live_trial_granted gets 5 free minutes once
    const legacyGranted = applyLiveTrialGrant({ video_total: 60, video_used: 0, live_total: 60, live_used: 60 });
    assert.equal(legacyGranted.granted, true);
    assert.equal(legacyGranted.quota.live_total, 65);
    assert.equal(legacyGranted.quota.live_trial_granted, true);
    assert.equal(quotaView(legacyGranted.quota, null).live_remaining, LIVE_TRIAL_MINUTES);
    assert.equal(applyLiveTrialGrant({ ...legacyGranted.quota, live_used: 65 }).granted, false);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Failed room creation (missing_env or upstream error) MUST NOT deduct or consume trial minutes
  const failEnv = makeRichEnv({ REALTIMEKIT_APP_ID: '' });
  const failOwnerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });
  await failEnv.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
    video_total: 60,
    video_used: 0,
    live_total: 0,
    live_used: 0,
  }));
  const missingEnvRes = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
    method: 'POST',
    headers: { authorization: `Bearer ${failOwnerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
    body: JSON.stringify({ duration_mins: 5, title: 'Trial Missing Env' }),
  }), failEnv);
  assert.equal(missingEnvRes.status, 200);
  const missingEnvJson = await missingEnvRes.json();
  assert.equal(missingEnvJson.configured, false);
  const afterMissingEnv = JSON.parse(await failEnv.BRAND_KV.get(`edtech_quota:${BRAND}`));
  assert.equal(afterMissingEnv.live_used, 0);
  assert.equal(afterMissingEnv.live_total, LIVE_TRIAL_MINUTES);

  const origFetch2 = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: false, errors: [{ code: 1000, message: 'boom' }] }), { status: 400 });
    }
    return origFetch2(url, init);
  };
  try {
    const errEnv = makeRichEnv();
    await errEnv.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
      video_total: 60,
      video_used: 0,
      live_total: 0,
      live_used: 0,
    }));
    const errRes = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${failOwnerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 5, title: 'Trial Upstream Fail' }),
    }), errEnv);
    assert.equal(errRes.status, 502);
    const afterErr = JSON.parse(await errEnv.BRAND_KV.get(`edtech_quota:${BRAND}`));
    assert.equal(afterErr.live_used, 0);
    assert.equal(afterErr.live_total, LIVE_TRIAL_MINUTES);
  } finally {
    globalThis.fetch = origFetch2;
  }
});

test('omitting defer_billing on live room creation defaults to 0 minutes deducted upfront', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: true, result: { id: 'default-defer-room', join_link: 'https://live.example/defer' } }), { status: 200 });
    }
    return origFetch(url, init);
  };
  try {
    const env = makeRichEnv();
    const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });
    await env.BRAND_KV.put(`edtech_quota:${BRAND}`, JSON.stringify({
      video_total: 60,
      video_used: 0,
      live_total: 60,
      live_used: 0,
      live_trial_granted: true,
      live_trial_total: 5,
    }));
    const res = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 60, title: 'Omits Defer Flag' }),
    }), env);
    assert.equal(res.status, 201);
    const saved = JSON.parse(await env.BRAND_KV.get(`edtech_quota:${BRAND}`));
    assert.equal(saved.live_used, 0);
    assert.equal(saved.live_total, 60);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('R2 course media restores inferred video/mp4 Content-Type when writeHttpMetadata sets application/octet-stream, and client workers wire video_r2_key + Stream-OFF fallback', async () => {
  const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const key = `client-42/${BRAND}/course-a/videos/lesson-1/clip.mp4`;
  const r2 = {
    async head(k) {
      if (k !== key) return null;
      return { size: bytes.byteLength, httpMetadata: { contentType: 'application/octet-stream' } };
    },
    async get(k) {
      if (k !== key) return null;
      return {
        size: bytes.byteLength,
        body: bytes,
        httpMetadata: { contentType: 'application/octet-stream' },
        writeHttpMetadata(h) { h.set('content-type', 'application/octet-stream'); },
        customMetadata: {},
      };
    },
  };
  const env = makeRichEnv({ EDTECH_MEDIA: r2, ALLOWED_ORIGINS: 'https://school.example.com' });
  const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });
  const reqUrl = new URL(`https://nc-middle.example/api/nc/v1/account/course/course-a/media?key=${encodeURIComponent(key)}`);
  const res = await handleAccountCourseMedia(
    new Request(reqUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        'x-brand-code': BRAND,
        origin: 'https://school.example.com',
        range: 'bytes=0-3',
      },
    }),
    env,
    'course-a',
    reqUrl,
  );
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('content-range'), 'bytes 0-3/10');
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://school.example.com');

  const { readFileSync } = await import('node:fs');
  const middleSrc = readFileSync(new URL('../middle-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(middleSrc, /accountCourseMediaMatch && \(method === 'GET' \|\| method === 'HEAD'\)/);
  assert.match(middleSrc, /edtech_stream_enabled: streamEnabled/);

  for (const rel of ['../nocode-client-worker/src/index.js', '../middle-worker/src/clientTemplate.js']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /function resolvePrivateVideoSrc\(/);
    assert.match(src, /item\.video_r2_key && courseId/);
    assert.match(src, /rawUrl\.startsWith\('\/api\/nc\/v1\/account\/course\/'\)/);
    assert.match(src, /edtech_stream_enabled === false/);
    assert.match(src, /upstreamHeaders\.origin = originHeader/);
  }
});

test('SuperAdmin Reset live_used to 0 + Add Live Minutes update the exact BRAND_KV key read by handleAdminLiveRoom and immediately unlock live room creation', async () => {
  const { readFileSync } = await import('node:fs');
  const accessSrc = readFileSync(new URL('../accessmaintainworker/src/index.js', import.meta.url), 'utf8');
  const accessToml = readFileSync(new URL('../accessmaintainworker/wrangler.toml', import.meta.url), 'utf8');
  const middleToml = readFileSync(new URL('../middle-worker/wrangler.toml', import.meta.url), 'utf8');
  const panelSrc = readFileSync(new URL('../../src/components/payment-hub/SuperAdminPanel.jsx', import.meta.url), 'utf8');
  const edtechPanelSrc = readFileSync(new URL('../../src/mysite/components/EdTechCoursesPanel.tsx', import.meta.url), 'utf8');

  // Both workers MUST bind BRAND_KV to the exact same namespace ID.
  assert.match(accessToml, /binding = "BRAND_KV"\s+id = "eb698fbd3df04952beb3b36fd34164b3"/);
  assert.match(middleToml, /binding = "BRAND_KV"\s+id = "eb698fbd3df04952beb3b36fd34164b3"/);

  // accessmaintainworker must NOT silently fall back to SOCIAL_AGENT_WEBSITE_SERVICE_KV for edtech_quota,
  // must re-read KV after writing, must support ?list=1, and must return flat verified fields.
  assert.match(accessSrc, /function edtechQuotaKv\(env\)\s*\{\s*return env\?\.BRAND_KV \|\| null;\s*\}/);
  assert.match(accessSrc, /url\.searchParams\.get\('list'\) === '1'/);
  assert.match(accessSrc, /const verifiedRaw = await kvGetJson\(kv, kvKey\);/);
  assert.match(accessSrc, /kv_verify_failed/);
  assert.match(accessSrc, /kv_binding: 'BRAND_KV'/);
  assert.match(accessSrc, /kv_key: kvKey/);

  // UI verification: localStorage remember, brand picker, readout card with KV Key, inline feedback, and brand in 402 error.
  assert.match(panelSrc, /sa_edtech_quota_brand/);
  assert.match(panelSrc, /sa-edtech-quota-brands/);
  assert.match(panelSrc, /KV Key:/);
  assert.match(panelSrc, /quotaFeedback/);
  assert.match(edtechPanelSrc, /brand: \$\{safeBrand\}/);

  // Live behavioral check on shared BRAND_KV: 60/60 exhausted -> 402 with brand -> reset_live_used + add_live -> 201!
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/realtime/kit/')) {
      return new Response(JSON.stringify({ success: true, result: { id: 'unlocked-room-1', join_link: 'https://live.example/unlocked' } }), { status: 200 });
    }
    return origFetch(url, init);
  };
  try {
    const sharedBrandKv = makeKv({
      [`edtech_quota:${BRAND}`]: {
        video_total: 60,
        video_used: 0,
        live_total: 60,
        live_used: 60,
        live_trial_granted: true,
        live_trial_total: 5,
      },
    });
    const env = makeRichEnv({ BRAND_KV: sharedBrandKv });
    const ownerJwt = signJwt({ sub: 'owner@example.com', brand_unique_code: BRAND, client_id: 'client-42' });

    // 1. Exhausted before SuperAdmin fix -> 402 with exact brand code visible
    const blocked = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 60, title: 'Blocked Class' }),
    }), env);
    assert.equal(blocked.status, 402);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.brand_unique_code, BRAND);
    assert.match(blockedJson.message, new RegExp(`brand: ${BRAND}, 0/60 min remaining, trial used: yes`));

    // 2. Apply the exact same mutations as SuperAdmin reset_live_used + add_live (120m) on edtech_quota:{BRAND}
    const kvKey = `edtech_quota:${BRAND}`;
    const afterReset = { ...normalizeEdtechQuota(JSON.parse(await sharedBrandKv.get(kvKey))), live_used: 0 };
    await sharedBrandKv.put(kvKey, JSON.stringify(afterReset));
    const afterAdd = creditQuota(normalizeEdtechQuota(JSON.parse(await sharedBrandKv.get(kvKey))), { kind: 'live', minutes: 120 });
    await sharedBrandKv.put(kvKey, JSON.stringify(afterAdd));

    // 3. Verify immediate re-read via handleAdminLiveRoom succeeds (201) with 0/180m used
    const unlocked = await handleAdminLiveRoom(new Request('https://nc-middle.example/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
      body: JSON.stringify({ duration_mins: 60, title: 'Unlocked Class' }),
    }), env);
    assert.equal(unlocked.status, 201);
    const saved = JSON.parse(await sharedBrandKv.get(kvKey));
    assert.equal(saved.live_used, 0);
    assert.equal(saved.live_total, 180);
  } finally {
    globalThis.fetch = origFetch;
  }
});

