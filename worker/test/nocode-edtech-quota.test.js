import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleInternalEdtechTopupCredit,
  normalizeCourseRecord,
} from '../middle-worker/src/index.js';
import {
  addQuotaUsage,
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

  assert.equal(creditQuota(base, { kind: 'live', minutes: 120 }).live_total, 180);
});

test('top-up packages come from KV (or the safe defaults)', () => {
  const packages = normalizeTopupPackages({
    video: [{ id: 'video-300', name: 'Video 300', minutes: 300, price: 5 }],
  });
  assert.equal(packages.video[0].id, 'video-300');
  assert.ok(packages.live.length > 0);
  assert.ok(normalizeTopupPackages(null).video.length > 0);
});
