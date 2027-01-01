import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRealtimeKitParticipantRequest,
  buildTeacherJoinClaims,
  resolveRealtimeKitPreset,
  sanitizeClassroomJoinError,
  signTeacherJoinToken,
  speakerQueueFullMessage,
  verifyTeacherJoinToken,
} from '../middle-worker/src/edtech.js';
import {
  handleAccountCourseLiveJoin,
  handleAdminLiveRoom,
  handleAdminSaveCourse,
  handleAdminTeacherJoinLink,
  handleLiveAction,
  handleLiveJoin,
  handleLivePing,
} from '../middle-worker/src/index.js';

async function signJwt(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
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

const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const BRAND = '2-000002';
const COURSE = 'course1';
const API_SECRET = 'super_secret_rtk_api_token_never_leak';

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function makeEnv(extra = {}, kvSeed = {}) {
  const brandKv = makeKv({
    [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, subdomain: 'demo', owner_email: 'teacher@example.com', client_id: 'client-1', status: 'on' }),
    [`owner:teacher@example.com:sites`]: JSON.stringify([BRAND]),
    [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: 'teacher@example.com', client_id: 'client-1', status: 'active' }),
    [`course:${BRAND}:${COURSE}`]: JSON.stringify({
      course_id: COURSE,
      title: 'Live Physics <script>alert(1)</script>',
      state: 'active',
      live_classes: [{
        id: 'live-1',
        title: 'Chapter 1 Live',
        meeting_id: 'mtg-live-001',
        join_url: '',
      }],
    }),
    [`edtech_quota:${BRAND}`]: JSON.stringify({
      video_total: 60,
      video_used: 0,
      live_total: 60,
      live_used: 0,
      live_trial_granted: true,
      live_trial_total: 5,
    }),
    ...kvSeed,
  });
  return {
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        client_id: 'client-1',
        hostname: 'demo.socialagent.site',
        owner_email: 'teacher@example.com',
        status: 'active',
      }),
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        hostname: 'demo.socialagent.site',
        owner_email: 'teacher@example.com',
        status: 'on',
      }),
      'owner:teacher@example.com:sites': JSON.stringify([BRAND]),
    }),
    HMAC_SECRET,
    JWT_Secret: JWT_SECRET,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    REALTIMEKIT_ACCOUNT_ID: 'acc_test_123',
    REALTIMEKIT_APP_ID: 'app_test_456',
    REALTIMEKIT_API_TOKEN: API_SECRET,
    ...extra,
  };
}

function stripScriptAndStyle(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

test('resolveRealtimeKitPreset, buildRealtimeKitParticipantRequest, and sanitizeClassroomJoinError', () => {
  assert.equal(resolveRealtimeKitPreset('host'), 'group_call_host');
  assert.equal(resolveRealtimeKitPreset('speaker'), 'group_call_participant');
  assert.equal(resolveRealtimeKitPreset('listener'), 'webinar_viewer');
  assert.equal(resolveRealtimeKitPreset('speaker', { REALTIMEKIT_SPEAKER_PRESET: 'custom_speaker' }), 'custom_speaker');

  const missing = buildRealtimeKitParticipantRequest({ accountId: '', appId: '', token: '', meetingId: 'mtg-1' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'realtimekit_not_configured');

  const missingMeeting = buildRealtimeKitParticipantRequest({ accountId: 'a', appId: 'b', token: 'c', meetingId: '' });
  assert.equal(missingMeeting.ok, false);
  assert.equal(missingMeeting.error, 'missing_meeting_id');

  const built = buildRealtimeKitParticipantRequest({
    accountId: 'acc_1',
    appId: 'app_2',
    token: 'Bearer tok_3',
    meetingId: 'mtg_4',
    name: 'Host Teacher',
    presetName: 'group_call_host',
    customParticipantId: 'p-1',
  });
  assert.equal(built.ok, true);
  assert.equal(
    built.url,
    'https://api.cloudflare.com/client/v4/accounts/acc_1/realtime/kit/app_2/meetings/mtg_4/participants',
  );
  assert.equal(built.headers.authorization, 'Bearer tok_3');
  assert.deepEqual(built.body, {
    name: 'Host Teacher',
    preset_name: 'group_call_host',
    custom_participant_id: 'p-1',
  });

  for (const status of [401, 403, 404, 429, 500, 502]) {
    const safe = sanitizeClassroomJoinError({ status });
    assert.ok(safe.message);
    assert.doesNotMatch(safe.message, /cloudflare|realtimekit|dyte|worker|token|account|secret|env/i);
  }
});

test('handleLiveJoin returns white-labeled HTML Live Classroom page for browsers and escapes XSS', async () => {
  const env = makeEnv();
  const built = buildTeacherJoinClaims({
    brand: BRAND,
    courseId: COURSE,
    role: 'host',
    name: 'Teacher <b>One</b>',
    email: 'teacher@example.com',
    meetingId: 'mtg-live-001',
    liveClassId: 'live-1',
  });
  const token = await signTeacherJoinToken(built.claims, HMAC_SECRET);
  const url = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(token)}`);

  const origFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (reqUrl, init) => {
    captured = { url: String(reqUrl), init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({
      success: true,
      result: { token: 'short_lived_participant_jwt_123' },
    }), { status: 201, headers: { 'content-type': 'application/json' } });
  };
  try {
    const res = await handleLiveJoin(new Request(url.toString(), {
      headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    }), env, url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /^text\/html/i);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');

    // Verify server-side participant minting used group_call_host
    assert.equal(
      captured.url,
      'https://api.cloudflare.com/client/v4/accounts/acc_test_123/realtime/kit/app_test_456/meetings/mtg-live-001/participants',
    );
    assert.equal(captured.body.preset_name, 'group_call_host');
    assert.equal(captured.init.headers.authorization, `Bearer ${API_SECRET}`);

    const html = await res.text();
    assert.match(html, /<!doctype html>/i);
    assert.match(html, /btn-mic/);
    assert.match(html, /btn-cam/);
    assert.match(html, /btn-share/);
    assert.match(html, /btn-leave/);
    assert.match(html, /btn-join/);
    assert.match(html, /participant-count/);
    assert.match(html, /\/api\/nc\/v1\/live\/ping\?token=/);
    assert.match(html, /short_lived_participant_jwt_123/);

    // XSS safety: raw tags from course title / name must be escaped
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

    // Zero secret leaks anywhere in HTML
    assert.doesNotMatch(html, new RegExp(API_SECRET));
    assert.doesNotMatch(html, new RegExp(HMAC_SECRET));
    assert.doesNotMatch(html, /REALTIMEKIT_API_TOKEN|HMAC_SECRET|JWT_Secret/);

    // White-label check on all visible UI text
    const visibleText = stripScriptAndStyle(html);
    assert.doesNotMatch(visibleText, /\b(cloudflare|realtimekit|dyte|workers?)\b/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleLiveJoin returns JSON for ?format=json and Accept: application/json', async () => {
  const env = makeEnv();
  const built = buildTeacherJoinClaims({
    brand: BRAND,
    courseId: COURSE,
    role: 'host',
    name: 'Host',
    meetingId: 'mtg-live-001',
    liveClassId: 'live-1',
  });
  const token = await signTeacherJoinToken(built.claims, HMAC_SECRET);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true,
    result: { authToken: 'api_participant_tok_789' },
  }), { status: 201, headers: { 'content-type': 'application/json' } });

  try {
    const urlQuery = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(token)}&format=json`);
    const res1 = await handleLiveJoin(new Request(urlQuery.toString(), { headers: { accept: 'text/html' } }), env, urlQuery);
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('content-type') || '', /application\/json/i);
    const body1 = await res1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.brand_unique_code, BRAND);
    assert.equal(body1.course_id, COURSE);
    assert.equal(body1.role, 'host');
    assert.equal(body1.participant_ready, true);
    assert.equal(body1.auth_token, 'api_participant_tok_789');
    assert.ok(body1.media);
    assert.doesNotMatch(JSON.stringify(body1), new RegExp(API_SECRET));

    const urlAccept = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(token)}`);
    const res2 = await handleLiveJoin(new Request(urlAccept.toString(), { headers: { accept: 'application/json' } }), env, urlAccept);
    assert.equal(res2.status, 200);
    assert.match(res2.headers.get('content-type') || '', /application\/json/i);
    const body2 = await res2.json();
    assert.equal(body2.ok, true);
    assert.equal(body2.participant_ready, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleLiveJoin handles upstream failures safely and falls back listener preset when missing', async () => {
  const env = makeEnv();
  const hostBuilt = buildTeacherJoinClaims({
    brand: BRAND,
    courseId: COURSE,
    role: 'host',
    meetingId: 'mtg-live-001',
  });
  const hostToken = await signTeacherJoinToken(hostBuilt.claims, HMAC_SECRET);
  const origFetch = globalThis.fetch;

  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    errors: [{ code: 10000, message: `Authentication error with Cloudflare RealtimeKit token ${API_SECRET}` }],
  }), { status: 401, headers: { 'content-type': 'application/json' } });

  try {
    const jsonUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(hostToken)}&format=json`);
    const jsonRes = await handleLiveJoin(new Request(jsonUrl.toString()), env, jsonUrl);
    assert.equal(jsonRes.status, 200);
    const jsonBody = await jsonRes.json();
    assert.equal(jsonBody.participant_ready, false);
    assert.doesNotMatch(jsonBody.media_error, new RegExp(API_SECRET));
    assert.doesNotMatch(jsonBody.media_error, /cloudflare|realtimekit|dyte|worker|token/i);

    const htmlUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(hostToken)}`);
    const htmlRes = await handleLiveJoin(new Request(htmlUrl.toString(), { headers: { accept: 'text/html' } }), env, htmlUrl);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.doesNotMatch(html, new RegExp(API_SECRET));
    assert.doesNotMatch(stripScriptAndStyle(html), /\b(cloudflare|realtimekit|dyte|workers?)\b/i);

    // Listener preset fallback: webinar_viewer missing -> retry with group_call_participant
    const presetsTried = [];
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      presetsTried.push(payload.preset_name);
      if (payload.preset_name === 'webinar_viewer') {
        return new Response(JSON.stringify({
          success: false,
          errors: [{ code: 400, message: 'Preset webinar_viewer not found' }],
        }), { status: 404, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        result: { token: 'listener_fallback_token' },
      }), { status: 201, headers: { 'content-type': 'application/json' } });
    };
    const listenerBuilt = buildTeacherJoinClaims({
      brand: BRAND,
      courseId: COURSE,
      role: 'listener',
      meetingId: 'mtg-live-001',
    });
    const listenerToken = await signTeacherJoinToken(listenerBuilt.claims, HMAC_SECRET);
    const lUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(listenerToken)}&format=json`);
    const lRes = await handleLiveJoin(new Request(lUrl.toString()), env, lUrl);
    const lBody = await lRes.json();
    assert.equal(lBody.participant_ready, true);
    assert.equal(lBody.auth_token, 'listener_fallback_token');
    assert.deepEqual(presetsTried, ['webinar_viewer', 'group_call_participant']);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleLiveJoin rejects invalid tokens with HTML error for browsers and JSON for API', async () => {
  const env = makeEnv();
  const badUrl = new URL('https://nc-middle.socialagent.site/api/nc/v1/live/join?token=bad.token');
  const htmlRes = await handleLiveJoin(new Request(badUrl.toString(), { headers: { accept: 'text/html' } }), env, badUrl);
  assert.equal(htmlRes.status, 403);
  assert.match(htmlRes.headers.get('content-type') || '', /^text\/html/i);
  const html = await htmlRes.text();
  assert.match(html, /not valid or has expired/i);
  assert.doesNotMatch(stripScriptAndStyle(html), /\b(cloudflare|realtimekit|dyte|workers?)\b/i);

  const jsonUrl = new URL('https://nc-middle.socialagent.site/api/nc/v1/live/join?token=bad.token&format=json');
  const jsonRes = await handleLiveJoin(new Request(jsonUrl.toString()), env, jsonUrl);
  assert.equal(jsonRes.status, 403);
  const jsonBody = await jsonRes.json();
  assert.equal(jsonBody.ok, false);
});

test('handleLivePing tracks joined -> ping -> left presence and rejects bad tokens', async () => {
  const env = makeEnv();
  const built = buildTeacherJoinClaims({
    brand: BRAND,
    courseId: COURSE,
    role: 'host',
    name: 'Host Teacher',
    meetingId: 'mtg-live-001',
    liveClassId: 'live-1',
  });
  const token = await signTeacherJoinToken(built.claims, HMAC_SECRET);
  const pingUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=${encodeURIComponent(token)}`);

  const badRes = await handleLivePing(new Request('https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=bad.sig', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'ping' }),
  }), env, new URL('https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=bad.sig'));
  assert.equal(badRes.status, 403);

  const joinRes = await handleLivePing(new Request(pingUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'joined' }),
  }), env, pingUrl);
  assert.equal(joinRes.status, 200);
  const joinBody = await joinRes.json();
  assert.equal(joinBody.presence.host, true);
  assert.equal(joinBody.presence.active, 1);

  const beatRes = await handleLivePing(new Request(pingUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'ping' }),
  }), env, pingUrl);
  assert.equal(beatRes.status, 200);
  assert.equal((await beatRes.json()).presence.active, 1);

  const leftRes = await handleLivePing(new Request(pingUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'left' }),
  }), env, pingUrl);
  assert.equal(leftRes.status, 200);
  const leftBody = await leftRes.json();
  assert.equal(leftBody.presence.host, false);
  assert.equal(leftBody.presence.active, 0);
});

test('handleAdminLiveRoom mints host token with meeting_id and student live-join redirects with student role', async () => {
  const teacherJwt = await signJwt({
    iss: 'social-agent',
    sub: 'teacher@example.com',
    email: 'teacher@example.com',
    brand_unique_code: BRAND,
    client_id: 'client-1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, JWT_SECRET);
  const studentJwt = await signJwt({
    iss: 'social-agent',
    sub: 'student@example.com',
    email: 'student@example.com',
    brand_unique_code: BRAND,
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, JWT_SECRET);

  const env = makeEnv({
    AUTH_WORKER: {
      async fetch() {
        return new Response(JSON.stringify({
          allowed: true,
          access_list: [COURSE],
          client_id: 'client-1',
          brand_unique_code: BRAND,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true,
    result: { id: 'mtg-created-999', title: 'Chapter 2 Live' },
  }), { status: 201, headers: { 'content-type': 'application/json' } });

  try {
    const roomRes = await handleAdminLiveRoom(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${teacherJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: 'Chapter 2 Live', course_id: COURSE, duration_mins: 45 }),
    }), env);
    assert.equal(roomRes.status, 201);
    const roomBody = await roomRes.json();
    const teacherToken = new URL(roomBody.join_url).searchParams.get('token');
    const teacherClaims = await verifyTeacherJoinToken(teacherToken, HMAC_SECRET);
    assert.equal(teacherClaims.ok, true);
    assert.equal(teacherClaims.claims.role, 'host');
    assert.equal(teacherClaims.claims.meeting_id, 'mtg-created-999');

    // Save the teacher's signed join URL onto the course, then verify student gets their own scoped token (NOT host!).
    const course = JSON.parse(await env.BRAND_KV.get(`course:${BRAND}:${COURSE}`));
    course.live_classes[0].join_url = roomBody.join_url;
    course.live_classes[0].meeting_id = '';
    await env.BRAND_KV.put(`course:${BRAND}:${COURSE}`, JSON.stringify(course));
    await env.BRAND_KV.put(`access:${BRAND}:student@example.com:${COURSE}`, JSON.stringify({ status: 'active' }));

    const studentRes = await handleAccountCourseLiveJoin(new Request(
      `https://nc-middle.socialagent.site/api/nc/v1/account/course/${COURSE}/live-join?live_id=live-1`,
      { headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND } },
    ), env, COURSE);
    assert.equal(studentRes.status, 302);
    const loc = studentRes.headers.get('location') || '';
    assert.match(loc, /^https:\/\/nc-middle\.socialagent\.site\/api\/nc\/v1\/live\/join\?token=/);
    const studentToken = new URL(loc).searchParams.get('token');
    assert.notEqual(studentToken, teacherToken);
    const studentClaims = await verifyTeacherJoinToken(studentToken, HMAC_SECRET);
    assert.equal(studentClaims.ok, true);
    assert.equal(studentClaims.claims.role, 'speaker');
    assert.equal(studentClaims.claims.email, 'student@example.com');
    assert.equal(studentClaims.claims.meeting_id, 'mtg-created-999');

    // External https:// join URL stays untouched
    course.live_classes[0].join_url = 'https://meet.example.com/room-42';
    course.live_classes[0].meeting_id = '';
    await env.BRAND_KV.put(`course:${BRAND}:${COURSE}`, JSON.stringify(course));
    const extRes = await handleAccountCourseLiveJoin(new Request(
      `https://nc-middle.socialagent.site/api/nc/v1/account/course/${COURSE}/live-join?live_id=live-1`,
      { headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND } },
    ), env, COURSE);
    assert.equal(extRes.status, 302);
    assert.equal(extRes.headers.get('location'), 'https://meet.example.com/room-42');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('realistic >500-char signed join_url from handleAdminLiveRoom survives handleAdminSaveCourse and opens Live Classroom HTML (200)', async () => {
  const longEmail = 'robiulontherise@gmail.com';
  const uuidMeetingId = '123e4567-e89b-42d3-a456-426614174000';
  const teacherJwt = await signJwt({
    iss: 'social-agent',
    sub: longEmail,
    email: longEmail,
    brand_unique_code: BRAND,
    client_id: 'client-1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, JWT_SECRET);

  const env = makeEnv({}, {
    [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, subdomain: 'demo', owner_email: longEmail, client_id: 'client-1', status: 'on' }),
    [`owner:${longEmail}:sites`]: JSON.stringify([BRAND]),
    [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: longEmail, client_id: 'client-1', status: 'active' }),
  });
  await env.NC_POOL_STATE_KV.put(`nc:pool:site:${BRAND}`, JSON.stringify({
    brand_unique_code: BRAND,
    client_id: 'client-1',
    hostname: 'demo.socialagent.site',
    owner_email: longEmail,
    status: 'active',
  }));

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (reqUrl) => {
    const urlStr = String(reqUrl);
    if (urlStr.endsWith('/participants')) {
      return new Response(JSON.stringify({
        success: true,
        result: { token: 'live_classroom_participant_jwt' },
      }), { status: 201, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      success: true,
      result: { id: uuidMeetingId, title: 'Class #01 — ok' },
    }), { status: 201, headers: { 'content-type': 'application/json' } });
  };

  try {
    const roomRes = await handleAdminLiveRoom(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/room', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${teacherJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Class #01 — ok',
        course_id: COURSE,
        live_class_id: 'live-abcde',
        duration_mins: 60,
      }),
    }), env);
    assert.equal(roomRes.status, 201);
    const roomBody = await roomRes.json();
    assert.ok(roomBody.join_url.length > 500, `Expected realistic signed URL > 500 chars, got ${roomBody.join_url.length}`);

    // Persist through handleAdminSaveCourse (which runs normalizeCourseRecord -> safeHttpsUrl)
    const saveRes = await handleAdminSaveCourse(new Request(`https://nc-middle.socialagent.site/api/nc/v1/admin/courses/${COURSE}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${teacherJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        course_id: COURSE,
        title: 'Course 1',
        live_classes: [{
          id: 'live-abcde',
          title: 'Class #01 — ok',
          schedule_at: new Date().toISOString(),
          join_url: roomBody.join_url,
          meeting_id: uuidMeetingId,
        }],
      }),
    }), env, COURSE);
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    const persistedJoinUrl = saveBody.course.live_classes[0].join_url;
    assert.equal(persistedJoinUrl, roomBody.join_url, 'Signed join_url must NOT be truncated when saving course');

    // Fetch exact persisted join_url as a browser
    const joinParsed = new URL(persistedJoinUrl);
    const joinRes = await handleLiveJoin(new Request(persistedJoinUrl, {
      headers: { accept: 'text/html,application/xhtml+xml' },
    }), env, joinParsed);
    assert.equal(joinRes.status, 200);
    assert.match(joinRes.headers.get('content-type') || '', /^text\/html/i);
    const html = await joinRes.text();
    assert.doesNotMatch(html, /Live Classroom Link Expired/i);
    assert.match(html, /btn-join/);
    assert.match(html, /live_classroom_participant_jwt/);

    // Minting a fresh host link via handleAdminTeacherJoinLink also opens with HTTP 200
    const refreshRes = await handleAdminTeacherJoinLink(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/live/teacher-link', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${teacherJwt}`,
        'x-brand-code': BRAND,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        course_id: COURSE,
        live_class_id: 'live-abcde',
        meeting_id: uuidMeetingId,
        role: 'host',
      }),
    }), env);
    assert.equal(refreshRes.status, 201);
    const refreshBody = await refreshRes.json();
    assert.equal(refreshBody.ok, true);
    const freshJoinUrl = new URL(refreshBody.join_url);
    const freshJoinRes = await handleLiveJoin(new Request(refreshBody.join_url, {
      headers: { accept: 'text/html' },
    }), env, freshJoinUrl);
    assert.equal(freshJoinRes.status, 200);
    const freshHtml = await freshJoinRes.text();
    assert.doesNotMatch(freshHtml, /Live Classroom Link Expired/i);
    assert.match(freshHtml, /btn-join/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Live classroom enforces 20-speaker hard cap, queues 21st requester with Bengali serial message, and sets Permissions-Policy', async () => {
  const env = makeEnv();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true,
    result: { token: 'room_media_jwt' },
  }), { status: 201, headers: { 'content-type': 'application/json' } });

  try {
    // Fill 20 active speakers via signed pings
    for (let i = 1; i <= 20; i += 1) {
      const sp = buildTeacherJoinClaims({
        brand: BRAND,
        courseId: COURSE,
        role: 'speaker',
        name: `Speaker ${i}`,
        meetingId: 'mtg-live-001',
        liveClassId: 'live-1',
      });
      const tok = await signTeacherJoinToken(sp.claims, HMAC_SECRET);
      const u = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=${encodeURIComponent(tok)}`);
      const res = await handleLivePing(new Request(u.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'joined' }),
      }), env, u);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.presence.speakers, i);
    }

    // 21st requester tries to join as speaker -> downgraded to listener + Bengali serial #1
    const sp21 = buildTeacherJoinClaims({
      brand: BRAND,
      courseId: COURSE,
      role: 'speaker',
      name: 'Speaker 21',
      meetingId: 'mtg-live-001',
      liveClassId: 'live-1',
    });
    const tok21 = await signTeacherJoinToken(sp21.claims, HMAC_SECRET);
    const join21JsonUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(tok21)}&format=json`);
    const join21JsonRes = await handleLiveJoin(new Request(join21JsonUrl.toString()), env, join21JsonUrl);
    assert.equal(join21JsonRes.status, 200);
    const join21Body = await join21JsonRes.json();
    assert.equal(join21Body.role, 'listener');
    assert.equal(join21Body.downgraded, true);
    assert.equal(join21Body.queue_position, 1);
    assert.equal(join21Body.queue_message, speakerQueueFullMessage(1));
    assert.equal(
      join21Body.queue_message,
      '২০ জন স্পিকার পূর্ণ হয়ে গেছে — আপনি এখন শুনতে পারবেন; একজন স্পিকার সরে গেলে সুযোগ পাবেন (সিরিয়াল: #1)।',
    );

    // HTML join page includes Permissions-Policy, default muted/cam-off, and zero vendor leaks
    const join21HtmlUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(tok21)}`);
    const join21HtmlRes = await handleLiveJoin(new Request(join21HtmlUrl.toString(), {
      headers: { accept: 'text/html' },
    }), env, join21HtmlUrl);
    assert.equal(join21HtmlRes.status, 200);
    assert.equal(
      join21HtmlRes.headers.get('permissions-policy'),
      'camera=(self), microphone=(self), display-capture=(self)',
    );
    const html = await join21HtmlRes.text();
    assert.match(html, /defaults:\s*\{\s*audio:\s*false,\s*video:\s*false\s*\}/);
    assert.match(html, /২০ জন স্পিকার পূর্ণ হয়ে গেছে/);
    assert.match(html, /\/api\/nc\/v1\/live\/action\?token=/);
    assert.doesNotMatch(stripScriptAndStyle(html), /\b(cloudflare|realtimekit|dyte|workers?)\b/i);

    // Request speaker action when 20 full -> queued with serial #1
    const actUrl21 = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(tok21)}`);
    const reqRes = await handleLiveAction(new Request(actUrl21.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'request_speaker' }),
    }), env, actUrl21);
    assert.equal(reqRes.status, 200);
    const reqBody = await reqRes.json();
    assert.equal(reqBody.queued, true);
    assert.equal(reqBody.speaker_full, true);
    assert.equal(reqBody.queue_position, 1);
    assert.equal(reqBody.message, speakerQueueFullMessage(1));

    // Host trying to allow_speaker while 20 active gets 409 speaker_cap_reached
    const hostClaims = buildTeacherJoinClaims({
      brand: BRAND,
      courseId: COURSE,
      role: 'host',
      name: 'Teacher Host',
      meetingId: 'mtg-live-001',
      liveClassId: 'live-1',
    });
    const hostTok = await signTeacherJoinToken(hostClaims.claims, HMAC_SECRET);
    const hostActUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(hostTok)}`);
    const capRes = await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'allow_speaker', target_participant_id: sp21.claims.participant_id }),
    }), env, hostActUrl);
    assert.equal(capRes.status, 409);
    const capBody = await capRes.json();
    assert.equal(capBody.error, 'speaker_cap_reached');
    assert.equal(capBody.message, speakerQueueFullMessage(1));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Live classroom permissions (all 3 OFF), layout controls, chat rules, moderation, and promotion fresh_auth_token', async () => {
  const env = makeEnv();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true,
    result: { token: 'promoted_speaker_jwt_999' },
  }), { status: 201, headers: { 'content-type': 'application/json' } });

  try {
    const host = buildTeacherJoinClaims({
      brand: BRAND, courseId: COURSE, role: 'host', name: 'Teacher', meetingId: 'mtg-live-001', liveClassId: 'live-1',
    });
    const student = buildTeacherJoinClaims({
      brand: BRAND, courseId: COURSE, role: 'listener', name: 'Student A', meetingId: 'mtg-live-001', liveClassId: 'live-1',
    });
    const hostTok = await signTeacherJoinToken(host.claims, HMAC_SECRET);
    const studentTok = await signTeacherJoinToken(student.claims, HMAC_SECRET);
    const hostActUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(hostTok)}`);
    const studentActUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(studentTok)}`);
    const studentPingUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=${encodeURIComponent(studentTok)}`);

    // Student joins room
    await handleLivePing(new Request(studentPingUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'joined' }),
    }), env, studentPingUrl);

    // Student blocked from host-only actions
    const denied = await handleLiveAction(new Request(studentActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'toggle_permissions', allow_chat: false }),
    }), env, studentActUrl);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, 'host_only');

    // Host turns Open Mic, Hand Raise, and Chat ALL OFF simultaneously (lecture-only mode)
    const permRes = await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'toggle_permissions',
        allow_self_unmute: false,
        allow_hand_raise: false,
        allow_chat: false,
      }),
    }), env, hostActUrl);
    assert.equal(permRes.status, 200);
    const permBody = await permRes.json();
    assert.deepEqual(permBody.permissions, {
      allow_self_unmute: false,
      allow_hand_raise: false,
      allow_chat: false,
    });

    // Student cannot raise hand or send chat while OFF
    const handBlocked = await handleLiveAction(new Request(studentActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'raise_hand' }),
    }), env, studentActUrl);
    assert.equal(handBlocked.status, 403);
    assert.equal((await handBlocked.json()).error, 'hand_raise_disabled');

    const chatBlocked = await handleLiveAction(new Request(studentActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_chat', text: 'Hello!' }),
    }), env, studentActUrl);
    assert.equal(chatBlocked.status, 403);
    assert.equal((await chatBlocked.json()).error, 'chat_disabled');

    // Teacher can still post a notice when chat is OFF
    const noticeRes = await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_chat', text: 'Class starts now' }),
    }), env, hostActUrl);
    assert.equal(noticeRes.status, 200);
    const noticeBody = await noticeRes.json();
    assert.equal(noticeBody.chat_message.is_notice, true);
    assert.equal(noticeBody.chat.length, 1);

    // Host updates camera/screen/PiP/student-panel layout
    const layoutRes = await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'update_layout',
        solo_mode: 'circle',
        pip_shape: 'square',
        pip_size: 'large',
        pip_corner: 'top-left',
        panel_position: 'bottom',
      }),
    }), env, hostActUrl);
    assert.equal(layoutRes.status, 200);
    assert.deepEqual((await layoutRes.json()).layout, {
      solo_mode: 'circle',
      pip_shape: 'square',
      pip_size: 'large',
      pip_corner: 'top-left',
      pip_x: 14,
      pip_y: 24,
      pip_width_pct: 24,
      panel_position: 'bottom',
    });

    // Host promotes student listener -> speaker; next student ping returns fresh_auth_token
    const promoteRes = await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'allow_speaker', target_participant_id: student.claims.participant_id }),
    }), env, hostActUrl);
    assert.equal(promoteRes.status, 200);

    const pingAfterPromote = await handleLivePing(new Request(studentPingUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'ping' }),
    }), env, studentPingUrl);
    assert.equal(pingAfterPromote.status, 200);
    const pBody = await pingAfterPromote.json();
    assert.equal(pBody.your_state.role, 'speaker');
    assert.equal(pBody.fresh_auth_token, 'promoted_speaker_jwt_999');

    // Host enables chat; student rate-limit triggers on rapid second message
    await handleLiveAction(new Request(hostActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'toggle_permissions', allow_chat: true }),
    }), env, hostActUrl);
    const m1 = await handleLiveAction(new Request(studentActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_chat', text: 'First msg' }),
    }), env, studentActUrl);
    assert.equal(m1.status, 200);
    const m2 = await handleLiveAction(new Request(studentActUrl.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_chat', text: 'Too fast' }),
    }), env, studentActUrl);
    assert.equal(m2.status, 429);
    assert.equal((await m2.json()).error, 'rate_limited');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Live classroom renders Brand title, safe https favicon, friendly labels, clamped face overlay coordinates, and student-visible overlay', async () => {
  const env = makeEnv();
  await env.BRAND_KV.put(`brand:${BRAND}`, JSON.stringify({
    brand_name: 'RSG Academy',
    favicon_url: 'https://rsgedu.online/favicon.png',
  }));
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true,
    result: { token: 'overlay_test_jwt' },
  }), { status: 201, headers: { 'content-type': 'application/json' } });

  try {
    const host = buildTeacherJoinClaims({
      brand: BRAND, courseId: COURSE, role: 'host', name: 'Teacher', meetingId: 'mtg-live-001', liveClassId: 'live-1',
    });
    const hostTok = await signTeacherJoinToken(host.claims, HMAC_SECRET);

    // Save clamped custom face overlay coords via handleLiveAction
    const actUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(hostTok)}`);
    const actRes = await handleLiveAction(new Request(actUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'update_layout',
        pip_x: 150,         // clamped to 100
        pip_y: -12,         // clamped to 0
        pip_width_pct: 55,  // clamped to 40
        pip_shape: 'square',
      }),
    }), env, actUrl);
    assert.equal(actRes.status, 200);
    const savedLayout = (await actRes.json()).layout;
    assert.equal(savedLayout.pip_x, 100);
    assert.equal(savedLayout.pip_y, 0);
    assert.equal(savedLayout.pip_width_pct, 40);
    assert.equal(savedLayout.pip_shape, 'square');

    // Render HTML for student
    const student = buildTeacherJoinClaims({
      brand: BRAND, courseId: COURSE, role: 'listener', name: 'Student B', meetingId: 'mtg-live-001', liveClassId: 'live-1',
    });
    const studentTok = await signTeacherJoinToken(student.claims, HMAC_SECRET);
    const joinUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(studentTok)}`);
    const htmlRes = await handleLiveJoin(new Request(joinUrl.toString(), {
      headers: { accept: 'text/html' },
    }), env, joinUrl);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();

    assert.match(html, /<title>RSG Academy — Chapter 1 Live<\/title>/);
    assert.match(html, /<link rel="icon" href="https:\/\/rsgedu\.online\/favicon\.png" \/>/);
    assert.match(html, /Camera Layout:/);
    assert.match(html, /Face Overlay \(on Screen Share\):/);
    assert.doesNotMatch(html, /Teacher View:/);
    assert.doesNotMatch(html, />PiP:</);
    assert.match(html, /id="pip-size-slider"/);
    assert.match(html, /id="pip-resize-handle"/);
    assert.match(html, /left:100%;top:0%;width:40%;/);
    // Critical regression check: overlay visibility MUST NOT be gated by && isHost
    assert.doesNotMatch(html, /var hasHostCam = Boolean\(screenOwnerId && meeting && meeting\.self && meeting\.self\.videoEnabled && meeting\.self\.videoTrack && isHost\)/);
    assert.match(html, /resolveTeacherOverlayParticipant/);

    // Unsafe favicon protocols are rejected cleanly
    await env.BRAND_KV.put(`brand:${BRAND}`, JSON.stringify({
      brand_name: 'RSG Academy',
      favicon_url: 'javascript:alert(1)',
    }));
    const unsafeHtml = await (await handleLiveJoin(new Request(joinUrl.toString(), {
      headers: { accept: 'text/html' },
    }), env, joinUrl)).text();
    assert.doesNotMatch(unsafeHtml, /<link rel="icon"/);
    assert.doesNotMatch(unsafeHtml, /javascript:alert/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
