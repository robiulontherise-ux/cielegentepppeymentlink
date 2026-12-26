import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  applyRecordingToCourse,
  applyRoomEvent,
  buildTeacherJoinClaims,
  emptyRoomState,
  listenerQueuePosition,
  recordingSignatureText,
  roomEventSignatureText,
  roomPresenceView,
  signTeacherJoinToken,
  verifyTeacherJoinToken,
} from '../middle-worker/src/edtech.js';
import { handleInternalRecording, handleInternalRoomEvent } from '../middle-worker/src/index.js';

const SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const BRAND = '12-000700';
const COURSE = 'math-1';

function hmac(text) {
  return createHmac('sha256', SECRET).update(text).digest('hex');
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

function post(path, body) {
  return new Request(`https://nc-middle.example${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('signed Teacher Join Link: host / speaker / listener claims verify and expire', async () => {
  const built = buildTeacherJoinClaims({ brand: BRAND, courseId: COURSE, role: 'speaker', name: 'Teacher A' });
  assert.equal(built.ok, true);
  assert.equal(built.claims.role, 'speaker');
  assert.ok(built.claims.exp > built.claims.iat);

  const token = await signTeacherJoinToken(built.claims, SECRET);
  assert.ok(token.includes('.'));
  const verified = await verifyTeacherJoinToken(token, SECRET);
  assert.equal(verified.ok, true);
  assert.equal(verified.claims.role, 'speaker');

  const tampered = `${token.split('.')[0]}.${'f'.repeat(64)}`;
  assert.equal((await verifyTeacherJoinToken(tampered, SECRET)).ok, false);
  assert.equal((await verifyTeacherJoinToken(token, 'wrong-secret-wrong-secret-wrong-secret')).ok, false);

  const expired = buildTeacherJoinClaims({ brand: BRAND, courseId: COURSE, role: 'listener', now: Date.now() - 10 * 60 * 1000, ttlMinutes: 5 });
  const expiredToken = await signTeacherJoinToken(expired.claims, SECRET);
  assert.equal((await verifyTeacherJoinToken(expiredToken, SECRET)).error, 'expired');
  assert.equal(buildTeacherJoinClaims({ brand: BRAND, courseId: '', role: 'host' }).ok, false);
});

test('room presence: 20 speakers max, listeners queue FIFO, 30s ping and left', () => {
  const now = Date.parse('2026-12-25T10:00:00.000Z');
  let state = emptyRoomState();
  for (let index = 1; index <= 21; index += 1) {
    const result = applyRoomEvent(state, {
      type: 'joined',
      participantId: `sp-${index}`,
      role: 'speaker',
      name: `Speaker ${index}`,
      now: now + index,
    });
    assert.equal(result.ok, true);
    state = result.state;
  }
  const presence = roomPresenceView(state, now + 1000);
  assert.equal(presence.speakers, 20);
  assert.equal(presence.speaker_full, true);
  const downgraded = state.participants.find((item) => item.participant_id === 'sp-21');
  assert.equal(downgraded.role, 'listener');
  assert.equal(downgraded.requested_role, 'speaker');

  const joinedListener = applyRoomEvent(state, { type: 'joined', participantId: 'listener-1', role: 'listener', name: 'L1', now: now + 2000 });
  state = joinedListener.state;
  assert.equal(listenerQueuePosition(state, 'listener-1', now + 3000), 2);

  const pinged = applyRoomEvent(state, { type: 'ping', participantId: 'sp-1', role: 'speaker', now: now + 50 * 1000 });
  state = pinged.state;
  assert.equal(roomPresenceView(state, now + 50 * 1000).speakers, 20, 'ping keeps the speaker active');

  const left = applyRoomEvent(state, { type: 'left', participantId: 'sp-1', role: 'speaker', now: now + 60 * 1000 });
  state = left.state;
  assert.equal(roomPresenceView(state, now + 60 * 1000).speakers, 19);
  assert.equal(applyRoomEvent(state, { type: 'ping', participantId: 'missing' }).ok, false);
});

test('Auto-Record attaches a finished recording as a serial lesson', () => {
  const course = {
    course_id: COURSE,
    subjects: [{ id: 's1', name: 'Algebra', serial: 1, lessons: [{ id: 'l1', title: 'Intro', serial: 1, type: 'video', video_url: 'https://cdn.example/intro.mp4' }] }],
  };
  const appended = applyRecordingToCourse(course, { recordingUrl: 'https://cdn.example/rec-1.mp4', title: 'Live class 1', durationMins: 45 });
  assert.equal(appended.ok, true);
  assert.equal(appended.updated, false);
  assert.equal(appended.lesson.auto_recorded, true);
  assert.equal(appended.course.subjects[0].lessons.length, 2);
  assert.equal(appended.lesson.serial, 2);

  const updated = applyRecordingToCourse(appended.course, { recordingUrl: 'https://cdn.example/rec-2.mp4', lessonId: 'l1' });
  assert.equal(updated.updated, true);
  assert.equal(updated.course.subjects[0].lessons[0].video_url, 'https://cdn.example/rec-2.mp4');
  assert.equal(applyRecordingToCourse(course, { recordingUrl: 'javascript:alert(1)' }).ok, false);

test('room-event + recording webhooks are HMAC verified and persisted to BRAND_KV', async () => {
  const course = {
    course_id: COURSE,
    title: 'Math',
    subjects: [{ id: 's1', name: 'Algebra', serial: 1, lessons: [] }],
  };
  const env = {
    BRAND_KV: makeKv({ [`course:${BRAND}:${COURSE}`]: JSON.stringify(course) }),
    HMAC_SECRET: SECRET,
    SITE_ASSETS_PUBLIC_BASE_URL: 'https://site-assets.socialagent.site',
  };
  const ts = String(Math.floor(Date.now() / 1000));

  const roomText = roomEventSignatureText({ brand: BRAND, courseId: COURSE, event: 'joined', participantId: 'p-1', role: 'host', ts });
  const roomRes = await handleInternalRoomEvent(post('/api/nc/v1/internal/edtech/room-event', {
    brand_unique_code: BRAND,
    course_id: COURSE,
    event: 'joined',
    participant_id: 'p-1',
    role: 'host',
    ts,
    signature: hmac(roomText),
  }), env);
  assert.equal(roomRes.status, 200);
  const roomBody = await roomRes.json();
  assert.equal(roomBody.presence.host, true);
  const roomState = JSON.parse(await env.BRAND_KV.get(`edtech_room:${BRAND}:${COURSE}`));
  assert.equal(roomState.participants[0].participant_id, 'p-1');

  const badRoom = await handleInternalRoomEvent(post('/api/nc/v1/internal/edtech/room-event', {
    brand_unique_code: BRAND,
    course_id: COURSE,
    event: 'joined',
    participant_id: 'p-2',
    role: 'listener',
    ts,
    signature: 'f'.repeat(64),
  }), env);
  assert.equal(badRoom.status, 401);

  const recordingUrl = `brands/${BRAND}/${COURSE}/recordings/live-1.mp4`;
  const recText = recordingSignatureText({ brand: BRAND, courseId: COURSE, status: 'finished', recordingUrl, ts });
  const recRes = await handleInternalRecording(post('/api/nc/v1/internal/edtech/recording', {
    brand_unique_code: BRAND,
    course_id: COURSE,
    status: 'finished',
    recording_url: recordingUrl,
    title: 'Live class 1',
    duration_mins: 45,
    ts,
    signature: hmac(recText),
  }), env);
  assert.equal(recRes.status, 200);
  const recBody = await recRes.json();
  assert.equal(recBody.lesson.auto_recorded, true);
  assert.match(recBody.lesson.video_url, /^https:\/\/site-assets\.socialagent\.site\/brands\//);
  const saved = JSON.parse(await env.BRAND_KV.get(`course:${BRAND}:${COURSE}`));
  assert.equal(saved.subjects[0].lessons[0].video_url, recBody.lesson.video_url);
});

});
