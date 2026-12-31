import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyLessonProgressUpdate,
  applyLiveAttendanceEvent,
  buildCourseAnalyticsSummary,
  emptyLiveAttendance,
  LIVE_HEARTBEAT_MAX_DELTA_SECONDS,
  liveAttendanceSummary,
  PROGRESS_MAX_DELTA_SECONDS,
} from '../middle-worker/src/edtech.js';
import {
  handleAccountCourse,
  handleAccountCourseLiveAttendance,
  handleAccountCourseProgress,
  handleAdminGrantAccess,
  handleAdminListCourses,
} from '../middle-worker/src/index.js';

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function base64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signTestJwt(payload, secret) {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64Url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${header}.${body}`);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  return `${header}.${body}.${base64Url(sig)}`;
}

test('live class attendance deduplicates students, bounds heartbeat delta, and avoids double-billing upfront minutes', () => {
  const t0 = 1_700_000_000_000;
  let doc = { ...emptyLiveAttendance('physics-101', 'live-wk1'), upfront_billed_minutes: 2 };

  // Student A joins twice -> still 1 unique student
  const j1 = applyLiveAttendanceEvent(doc, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'Alice@Example.com', event: 'join', nowMs: t0 });
  assert.equal(j1.ok, true);
  const j2 = applyLiveAttendanceEvent(j1.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'alice@example.com', event: 'join', nowMs: t0 + 10_000 });
  assert.equal(j2.summary.unique_joined, 1);
  assert.equal(j2.summary.currently_active, 1);

  // Rapid duplicate heartbeat (< 5s) -> rate-limited, 0 delta
  const spam = applyLiveAttendanceEvent(j2.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'alice@example.com', event: 'heartbeat', nowMs: t0 + 12_000 });
  assert.equal(spam.rate_limited, true);
  assert.equal(spam.delta_seconds, 0);

  // Huge forged gap (10 hours) -> clamped to LIVE_HEARTBEAT_MAX_DELTA_SECONDS (90s)
  const forged = applyLiveAttendanceEvent(j2.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'alice@example.com', event: 'heartbeat', nowMs: t0 + 10_000 + 36_000_000 });
  assert.equal(forged.delta_seconds, LIVE_HEARTBEAT_MAX_DELTA_SECONDS);
  assert.equal(forged.summary.total_participant_seconds, 90);
  // 90s = 1 full minute <= upfront_billed_minutes (2) -> 0 extra billable minutes!
  assert.equal(forged.billable_minutes_delta, 0);

  // Second student joins & sends 2 bounded heartbeats -> total 270s (4 mins) -> bills only 2 extra minutes (4 - 2 upfront)
  const bJoin = applyLiveAttendanceEvent(forged.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'bob@example.com', event: 'join', nowMs: t0 + 10_000 + 36_000_000 });
  assert.equal(bJoin.summary.unique_joined, 2);
  assert.equal(bJoin.summary.currently_active, 2);
  const bBeat1 = applyLiveAttendanceEvent(bJoin.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'bob@example.com', event: 'heartbeat', nowMs: t0 + 10_000 + 36_090_000 });
  const bBeat2 = applyLiveAttendanceEvent(bBeat1.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'bob@example.com', event: 'heartbeat', nowMs: t0 + 10_000 + 36_180_000 });
  assert.equal(bBeat2.summary.total_participant_seconds, 270);
  assert.equal(bBeat1.billable_minutes_delta + bBeat2.billable_minutes_delta, 2);

  // Alice sends a fresh heartbeat inside the active window; Bob leaves -> 1 active, 2 unique joined
  const aAlive = applyLiveAttendanceEvent(bBeat2.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'alice@example.com', event: 'heartbeat', nowMs: t0 + 10_000 + 36_185_000 });
  const left = applyLiveAttendanceEvent(aAlive.state, { courseId: 'physics-101', liveClassId: 'live-wk1', studentId: 'bob@example.com', event: 'leave', nowMs: t0 + 10_000 + 36_190_000 });
  assert.equal(left.summary.unique_joined, 2);
  assert.equal(left.summary.currently_active, 1);

  // After active window expires (> 2m), active count drops to 0
  const staleSummary = liveAttendanceSummary(left.state, t0 + 10_000 + 37_000_000);
  assert.equal(staleSummary.currently_active, 0);
  assert.equal(staleSummary.unique_joined, 2);
});

test('video progress clamps spoofed jumps monotonically, rate-limits bursts, and sticks completed at >=90%', () => {
  const t0 = 1_700_000_000_000;

  // First ping tries to spoof 99999s on a 100s lesson -> clamped to PROGRESS_MAX_DELTA_SECONDS (60s)
  const p1 = applyLessonProgressUpdate(null, {
    studentId: 's1@example.com',
    courseId: 'math-101',
    lessonId: 'lec-1',
    watchedSeconds: 99999,
    durationSeconds: 100,
    nowMs: t0,
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.lesson.watched_seconds, PROGRESS_MAX_DELTA_SECONDS);
  assert.equal(p1.lesson.percent, 60);
  assert.equal(p1.lesson.completed, false);

  // Burst ping within 5s -> rate-limited
  const burst = applyLessonProgressUpdate(p1.state, {
    studentId: 's1@example.com',
    courseId: 'math-101',
    lessonId: 'lec-1',
    watchedSeconds: 95,
    durationSeconds: 100,
    nowMs: t0 + 2_000,
  });
  assert.equal(burst.rate_limited, true);
  assert.equal(burst.lesson.watched_seconds, 60);

  // Rewind / smaller reported watched_seconds never decreases progress (monotonic)
  const rewind = applyLessonProgressUpdate(p1.state, {
    studentId: 's1@example.com',
    courseId: 'math-101',
    lessonId: 'lec-1',
    watchedSeconds: 10,
    durationSeconds: 100,
    nowMs: t0 + 30_000,
  });
  assert.equal(rewind.lesson.watched_seconds, 60);
  assert.equal(rewind.lesson.percent, 60);

  // Reaching 90% marks completed = true
  const done = applyLessonProgressUpdate(rewind.state, {
    studentId: 's1@example.com',
    courseId: 'math-101',
    lessonId: 'lec-1',
    watchedSeconds: 90,
    durationSeconds: 100,
    nowMs: t0 + 60_000,
  });
  assert.equal(done.lesson.percent, 90);
  assert.equal(done.lesson.completed, true);

  // Analytics summary aggregates cleanly
  const summary = buildCourseAnalyticsSummary({ students: { 's1@example.com': { watched_seconds: 90, completed_lessons: 1 } } }, 3);
  assert.deepEqual(summary, {
    enrolled_students: 3,
    total_watched_seconds: 90,
    total_watched_minutes: 1.5,
    total_completions: 1,
  });
});

test('middle-worker handlers track enrollment count, live attendance, and per-student progress end-to-end', async () => {
  const jwtSecret = 'test-jwt-secret-with-more-than-32-characters-9999';
  const brandCode = '12-000888';
  const ownerEmail = 'teacher@example.com';
  const studentEmail = 'learner@example.com';
  const brandKv = makeKv();
  const poolKv = makeKv();
  const serviceKv = makeKv();

  await poolKv.put(`nc:pool:site:${brandCode}`, JSON.stringify({
    brand_unique_code: brandCode,
    brand_id: 'brand_edtech',
    client_id: 'client_edtech',
    owner_email: ownerEmail,
    site_type: 'edtech',
    status: 'on',
    subdomain: 'academy.socialagent.site',
  }));
  await brandKv.put(`courses_index:${brandCode}`, JSON.stringify(['chem-101']));
  await brandKv.put(`course:${brandCode}:chem-101`, JSON.stringify({
    course_id: 'chem-101',
    title: 'Chemistry 101',
    state: 'active',
    subjects: [{ id: 's1', name: 'Atoms', serial: 1, lessons: [{ id: 'lec-1', title: 'Intro', serial: 1, duration_mins: 2 }] }],
    live_classes: [{ id: 'live-1', title: 'Orientation', schedule_at: '2026-12-31T18:00:00Z', join_url: 'https://meet.example.com/chem' }],
  }));

  const env = {
    JWT_Secret: jwtSecret,
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: poolKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
  };
  const ownerJwt = await signTestJwt({
    iss: 'social-agent',
    sub: ownerEmail,
    email: ownerEmail,
    client_id: 'client_edtech',
    brand_unique_code: brandCode,
    role: 'client',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, jwtSecret);
  const studentJwt = await signTestJwt({
    iss: 'social-agent',
    sub: studentEmail,
    email: studentEmail,
    brand_unique_code: brandCode,
    role: 'customer',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, jwtSecret);

  // Grant access to student -> enrolled_students becomes 1
  const grantRes = await handleAdminGrantAccess(new Request('https://nc-middle.example/api/nc/v1/admin/access', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': brandCode, 'x-requested-with': 'nc-admin', 'content-type': 'application/json' },
    body: JSON.stringify({ email: studentEmail, course_id: 'chem-101', status: 'active' }),
  }), env);
  assert.equal(grantRes.status, 200);

  // Student posts progress & live attendance join
  const progRes = await handleAccountCourseProgress(new Request('https://nc-middle.example/api/nc/v1/account/course/chem-101/progress', {
    method: 'POST',
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brandCode, 'content-type': 'application/json' },
    body: JSON.stringify({ lesson_id: 'lec-1', watched_seconds: 120, duration_seconds: 120, ended: true }),
  }), env, 'chem-101');
  assert.equal(progRes.status, 200);
  const progJson = await progRes.json();
  assert.equal(progJson.progress.watched_seconds, 60); // clamped on first ping

  const attRes = await handleAccountCourseLiveAttendance(new Request('https://nc-middle.example/api/nc/v1/account/course/chem-101/live-attendance', {
    method: 'POST',
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brandCode, 'content-type': 'application/json' },
    body: JSON.stringify({ live_class_id: 'live-1', event: 'join' }),
  }), env, 'chem-101');
  assert.equal(attRes.status, 200);
  const attJson = await attRes.json();
  assert.equal(attJson.attendance.unique_joined, 1);
  assert.equal(attJson.attendance.currently_active, 1);

  // Student GET course includes hydrated progress map
  const studentCourseRes = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/chem-101', {
    headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brandCode },
  }), env, 'chem-101');
  assert.equal(studentCourseRes.status, 200);
  const studentCourseJson = await studentCourseRes.json();
  assert.equal(studentCourseJson.progress['lec-1'].watched_seconds, 60);

  // Teacher list courses includes enrolled_students, analytics, and live_attendance
  const listRes = await handleAdminListCourses(new Request('https://nc-middle.example/api/nc/v1/admin/courses', {
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': brandCode, 'x-requested-with': 'nc-admin' },
  }), env);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.courses[0].enrolled_students, 1);
  assert.equal(listJson.courses[0].analytics.enrolled_students, 1);
  assert.equal(listJson.courses[0].analytics.total_watched_seconds, 60);
  assert.equal(listJson.courses[0].live_attendance['live-1'].unique_joined, 1);

  // Revoke access -> enrolled_students drops back to 0
  await handleAdminGrantAccess(new Request('https://nc-middle.example/api/nc/v1/admin/access', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': brandCode, 'x-requested-with': 'nc-admin', 'content-type': 'application/json' },
    body: JSON.stringify({ email: studentEmail, course_id: 'chem-101', status: 'revoked' }),
  }), env);
  const afterRevoke = await (await handleAdminListCourses(new Request('https://nc-middle.example/api/nc/v1/admin/courses', {
    headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': brandCode, 'x-requested-with': 'nc-admin' },
  }), env)).json();
  assert.equal(afterRevoke.courses[0].enrolled_students, 0);
});
