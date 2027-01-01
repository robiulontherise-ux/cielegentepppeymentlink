import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import worker from '../middle-worker/src/index.js';
import {
  COURSE_CHAT_DISABLED_MESSAGE,
  COURSE_CHAT_MAX_MESSAGES,
  COURSE_CHAT_RATE_MAX,
  applyCourseChatMessage,
  applyCourseChatSettings,
  checkCourseChatRateLimit,
  courseChatDoName,
  defaultCourseChatState,
  deleteCourseChatMessage,
  hashCourseChatUserKey,
  muteCourseChatUser,
  publicChatStateView,
  publicCommentView,
  publicMessageView,
  unmuteCourseChatUser,
  updateCourseChatProfile,
  toggleCourseChatReaction,
  addCourseChatComment,
  deleteCourseChatComment,
  validateSafeAvatarUrl,
} from '../middle-worker/src/courseChat.js';
import { PLATFORM_SERVICES } from '../../src/lib/pricingCatalog.js';
import { SERVICE_KV_TARGETS, UNIFIED_PLATFORM_SERVICES } from '../billing-worker/src/pricing-core.js';
import { SERVICE_IDS, DEFAULT_SERVICES } from '../accessmaintainworker/src/pricing.js';

const readText = (relPath) => fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');

function createKv() {
  const map = new Map();
  return {
    map,
    async get(key, type) {
      if (!map.has(key)) return null;
      const val = map.get(key);
      if (type === 'json') return JSON.parse(JSON.stringify(val));
      return typeof val === 'string' ? val : JSON.stringify(val);
    },
    async put(key, val) {
      map.set(key, typeof val === 'string' ? val : JSON.stringify(val));
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

// Faithful in-memory mock of the CourseChatObject DO namespace keyed by idFromName().
function createCourseChatNamespace() {
  const rooms = new Map();

  function getOrCreateRoom(name) {
    if (!rooms.has(name)) {
      rooms.set(name, { state: defaultCourseChatState(''), buckets: new Map() });
    }
    return rooms.get(name);
  }

  return {
    rooms,
    idFromName(name) {
      return { name };
    },
    get(id) {
      const room = getOrCreateRoom(id.name);
      return {
        async fetch(request) {
          const url = new URL(request.url);
          const role = request.headers.get('x-chat-role') === 'teacher' ? 'teacher' : 'student';
          const userKey = String(request.headers.get('x-chat-user-key') || '').trim();
          const courseId = String(request.headers.get('x-chat-course-id') || '').trim();
          const courseTitle = String(request.headers.get('x-chat-course-title') || '').trim();
          const j = (obj, status = 200) => new Response(JSON.stringify(obj), {
            status,
            headers: { 'content-type': 'application/json' },
          });

          if (request.method === 'GET' && url.pathname === '/state') {
            return j(publicChatStateView(room.state, { role, userKey, courseId, courseTitle }));
          }
          const body = await request.json().catch(() => ({}));
          if (request.method === 'POST' && url.pathname === '/settings') {
            if (role !== 'teacher') return j({ ok: false, message: 'Teacher access required.' }, 403);
            const res = applyCourseChatSettings(room.state, body, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, settings: res.settings });
          }
          if (request.method === 'POST' && url.pathname === '/message') {
            const res = applyCourseChatMessage(room.state, {
              sender_role: role,
              user_key: userKey,
              display_name: body.display_name || request.headers.get('x-chat-display-name') || '',
              avatar_url: body.avatar_url || request.headers.get('x-chat-avatar-url') || '',
              text: body.text,
              is_notice: body.is_notice === true,
            }, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, message: publicMessageView(res.message, { isTeacher: role === 'teacher', viewerUserKey: userKey }) }, 201);
          }
          if (request.method === 'POST' && url.pathname === '/profile') {
            const res = updateCourseChatProfile(room.state, {
              user_key: userKey,
              display_name: body.display_name || request.headers.get('x-chat-display-name') || '',
              avatar_url: body.avatar_url !== undefined ? body.avatar_url : (request.headers.get('x-chat-avatar-url') || ''),
            }, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, profile: res.profile });
          }
          if (request.method === 'POST' && url.pathname === '/react') {
            const res = toggleCourseChatReaction(room.state, {
              post_id: body.post_id || body.message_id || '',
              user_key: userKey,
              sender_role: role,
              reaction: body.reaction || '',
            }, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, post_id: res.post_id, reaction_counts: res.reaction_counts, my_reaction: res.my_reaction });
          }
          if (request.method === 'POST' && url.pathname === '/comment') {
            const res = addCourseChatComment(room.state, {
              post_id: body.post_id || body.message_id || '',
              sender_role: role,
              user_key: userKey,
              display_name: body.display_name || request.headers.get('x-chat-display-name') || '',
              avatar_url: body.avatar_url || request.headers.get('x-chat-avatar-url') || '',
              text: body.text,
            }, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, post_id: res.post_id, comment: publicCommentView(res.comment, { isTeacher: role === 'teacher' }) }, 201);
          }
          if (request.method === 'POST' && url.pathname === '/comment/delete') {
            if (role !== 'teacher') return j({ ok: false, message: 'Teacher access required.' }, 403);
            const res = deleteCourseChatComment(
              room.state,
              body.message_id || body.post_id || '',
              body.comment_id || '',
              { courseTitle },
            );
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, post_id: res.post_id, comment_id: res.comment_id });
          }
          if (request.method === 'POST' && url.pathname === '/delete') {
            if (role !== 'teacher') return j({ ok: false, message: 'Teacher access required.' }, 403);
            const res = deleteCourseChatMessage(room.state, body.message_id, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, deleted_id: res.deleted_id });
          }
          if (request.method === 'POST' && url.pathname === '/mute') {
            if (role !== 'teacher') return j({ ok: false, message: 'Teacher access required.' }, 403);
            const res = muteCourseChatUser(room.state, body, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, muted_users: res.muted_users });
          }
          if (request.method === 'POST' && url.pathname === '/unmute') {
            if (role !== 'teacher') return j({ ok: false, message: 'Teacher access required.' }, 403);
            const res = unmuteCourseChatUser(room.state, body.user_key, { courseTitle });
            if (!res.ok) return j({ ok: false, code: res.code, message: res.message }, res.status);
            room.state = res.state;
            return j({ ok: true, muted_users: res.muted_users });
          }
          return j({ ok: false }, 404);
        },
      };
    },
  };
}

function toBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signJwt(secret, sub) {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = toBase64Url(JSON.stringify({
    iss: 'social-agent',
    sub,
    exp: Math.floor(Date.now() / 1000) + 3600,
  }));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

function makeTestEnv() {
  const secret = 'phase3_test_jwt_secret_at_least_32_characters_long';
  const brandKv = createKv();
  const poolKv = createKv();
  const serviceKv = createKv();
  const courseChatNs = createCourseChatNamespace();
  return {
    secret,
    brandKv,
    poolKv,
    courseChatNs,
    env: {
      JWT_Secret: secret,
      BRAND_KV: brandKv,
      NC_POOL_STATE_KV: poolKv,
      SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
      COURSE_CHAT: courseChatNs,
      ALLOWED_ORIGINS: 'https://socialagent.site',
      AUTH_LOGIN_URL: 'https://auth.internal/api/auth/nc/login',
    },
  };
}

test('courseChatDoName isolates strictly by (brand_code, course_id)', () => {
  const a1 = courseChatDoName('brand_alpha', 'math-101');
  const b1 = courseChatDoName('brand_beta', 'math-101');
  const a2 = courseChatDoName('brand_alpha', 'phys-202');
  assert.equal(a1, 'course_chat:brand_alpha:math-101');
  assert.notEqual(a1, b1);
  assert.notEqual(a1, a2);
  assert.equal(courseChatDoName('bad brand!', 'math-101'), '');
  assert.equal(courseChatDoName('brand_alpha', '../etc'), '');
});

test('course_chat pricing parity across catalog, billing-worker, accessmaintainworker, and seed JSON', () => {
  const seed = JSON.parse(readText('../docs/platform-pricing.seed.json'));
  const cat = PLATFORM_SERVICES.find((s) => s.id === 'course_chat');
  const billing = UNIFIED_PLATFORM_SERVICES.find((s) => s.id === 'course_chat');
  const access = DEFAULT_SERVICES.find((s) => s.id === 'course_chat');
  const seeded = seed.services.find((s) => s.id === 'course_chat');

  assert.ok(cat && billing && access && seeded, 'course_chat must exist in all 4 pricing sources');
  assert.equal(cat.price, 250);
  assert.equal(cat.priceUsd, 2);
  assert.equal(cat.category, 'edtech');
  assert.equal(billing.price, 250);
  assert.equal(billing.price_usd, 2);
  assert.equal(billing.price_bdt, 250);
  assert.equal(SERVICE_KV_TARGETS.course_chat, 'service');
  assert.equal(access.price, 250);
  assert.equal(access.days, 30);
  assert.ok(SERVICE_IDS.includes('course_chat'));
  assert.equal(seeded.price, 250);
  assert.equal(seeded.category, 'edtech');
});

test('enrollment, ownership, enabled=false, and notice-only mode are strictly enforced', async () => {
  const { env, secret, brandKv, poolKv, courseChatNs } = makeTestEnv();
  const brand = 'edtech_brand_1';
  const courseId = 'hsc-math-1';
  await poolKv.put(`nc:pool:site:${brand}`, {
    brand_unique_code: brand,
    owner_email: 'owner@example.com',
    site_type: 'edtech',
  });
  await brandKv.put(`course:${brand}:${courseId}`, {
    course_id: courseId,
    title: 'HSC Higher Math',
    state: 'active',
  });
  await brandKv.put(`access:${brand}:student@example.com:${courseId}`, {
    status: 'active',
    course_id: courseId,
  });

  const ownerJwt = await signJwt(secret, 'owner@example.com');
  const studentJwt = await signJwt(secret, 'student@example.com');
  const strangerJwt = await signJwt(secret, 'stranger@example.com');

  const call = (path, { method = 'GET', token = '', body = undefined } = {}) => {
    const headers = { 'x-brand-code': brand };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['x-requested-with'] = 'nc-test';
    }
    return worker.fetch(new Request(`https://nc-middle.socialagent.site${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env);
  };

  // Unauthenticated -> 401
  assert.equal((await call(`/api/nc/v1/account/course/${courseId}/chat`)).status, 401);

  // Non-enrolled stranger -> 403 LOCKED
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (urlInput) => {
    if (String(urlInput).startsWith('https://auth.internal/api/auth/nc/access')) {
      return new Response(JSON.stringify({ ok: true, access: { status: 'none' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return origFetch(urlInput);
  };
  let strangerRes;
  try {
    strangerRes = await call(`/api/nc/v1/account/course/${courseId}/chat`, { token: strangerJwt });
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal(strangerRes.status, 403);

  // Non-owner hitting admin route -> 403
  assert.equal((await call(`/api/nc/v1/admin/courses/${courseId}/chat`, { token: studentJwt })).status, 403);

  // Disabled by default -> student blocked with exact message
  const offRes = await call(`/api/nc/v1/account/course/${courseId}/chat`, { token: studentJwt });
  assert.equal(offRes.status, 403);
  const offBody = await offRes.json();
  assert.equal(offBody.code, 'chat_disabled');
  assert.equal(offBody.message, COURSE_CHAT_DISABLED_MESSAGE);

  // Owner enables chat in Notice-Only mode (students_can_chat: false) with pinned notice
  const enableRes = await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: {
      action: 'settings',
      enabled: true,
      students_can_chat: false,
      group_name: 'HSC Math Official Group',
      pinned_notice: 'Class starts at 8 PM <script>alert(1)</script>',
    },
  });
  assert.equal(enableRes.status, 200);
  const enableData = await enableRes.json();
  assert.equal(enableData.settings.enabled, true);
  assert.equal(enableData.settings.students_can_chat, false);
  assert.ok(!enableData.settings.pinned_notice.includes('<script>'));
  assert.ok(enableData.settings.pinned_notice.includes('&lt;script&gt;'));

  // Student can read notices/history while notice-only
  const studentRead = await call(`/api/nc/v1/account/course/${courseId}/chat`, { token: studentJwt });
  assert.equal(studentRead.status, 200);
  const readData = await studentRead.json();
  assert.equal(readData.settings.group_name, 'HSC Math Official Group');
  assert.equal(readData.muted_users, undefined); // never leak muted list to students

  // Student send blocked in notice-only mode -> 403 chat_notice_only
  const noticeBlock = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: 'Ayesha', text: 'Hello everyone' },
  });
  assert.equal(noticeBlock.status, 403);
  assert.equal((await noticeBlock.json()).code, 'chat_notice_only');

  // Teacher can still post a notice in notice-only mode
  const teacherPost = await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: {
      action: 'send_message',
      display_name: 'Prof. Karim',
      text: 'Exam PDF uploaded! <b>Check now</b>',
      is_notice: true,
    },
  });
  assert.equal(teacherPost.status, 201);
  const tMsg = (await teacherPost.json()).message;
  assert.equal(tMsg.sender_role, 'teacher');
  assert.equal(tMsg.is_notice, true);
  assert.ok(!tMsg.text.includes('<b>'));

  // Turn on open student messaging
  await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: { action: 'settings', students_can_chat: true },
  });

  // Reject email and numeric Telegram ID as display names
  const badEmail = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: 'student@example.com', text: 'Hi' },
  });
  assert.equal(badEmail.status, 400);

  const badTg = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: '1234567890', text: 'Hi' },
  });
  assert.equal(badTg.status, 400);

  // Valid student message succeeds with XSS escaped & NO email/Telegram ID leakage
  const studentSend = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: 'Ayesha R.', text: 'Thanks <img src=x onerror=alert(1)>' },
  });
  assert.equal(studentSend.status, 201);
  const sMsg = (await studentSend.json()).message;
  assert.equal(sMsg.display_name, 'Ayesha R.');
  assert.ok(!sMsg.text.includes('<img'));
  assert.ok(sMsg.text.includes('&lt;img'));

  // Verify room storage NEVER holds raw email
  const storedRaw = JSON.stringify(courseChatNs.rooms.get(`course_chat:${brand}:${courseId}`).state);
  assert.ok(!storedRaw.includes('student@example.com'));
  assert.ok(!storedRaw.includes('owner@example.com'));

  // Teacher sees opaque user_key for moderation, mutes student, student send blocked, then unmutes
  const adminRead = await (await call(`/api/nc/v1/admin/courses/${courseId}/chat`, { token: ownerJwt })).json();
  const studentMsgInAdmin = adminRead.messages.find((m) => m.id === sMsg.id);
  assert.match(studentMsgInAdmin.user_key, /^u_[a-f0-9]{20}$/);

  const muteRes = await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: { action: 'mute_user', user_key: studentMsgInAdmin.user_key, display_name: 'Ayesha R.' },
  });
  assert.equal(muteRes.status, 200);

  const mutedAttempt = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: 'Ayesha R.', text: 'Can I still send?' },
  });
  assert.equal(mutedAttempt.status, 403);
  assert.equal((await mutedAttempt.json()).code, 'chat_muted');

  await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: { action: 'unmute_user', user_key: studentMsgInAdmin.user_key },
  });
  const unmutedAttempt = await call(`/api/nc/v1/account/course/${courseId}/chat`, {
    method: 'POST',
    token: studentJwt,
    body: { display_name: 'Ayesha R.', text: 'Thank you!' },
  });
  assert.equal(unmutedAttempt.status, 201);

  // Teacher deletes message
  const delRes = await call(`/api/nc/v1/admin/courses/${courseId}/chat`, {
    method: 'POST',
    token: ownerJwt,
    body: { action: 'delete_message', message_id: sMsg.id },
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).deleted_id, sMsg.id);

  // Cross-course isolation: another course room stays empty & disabled
  const otherCourseKey = `course_chat:${brand}:other-course`;
  assert.equal(courseChatNs.rooms.has(otherCourseKey), false);
});

test('message rolling history caps at 500 and rate limit trips after 6 rapid messages', async () => {
  const userKey = await hashCourseChatUserKey('student@example.com');
  assert.match(userKey, /^u_[a-f0-9]{20}$/);
  let state = applyCourseChatSettings(defaultCourseChatState('Cap Test'), { enabled: true }).state;
  for (let i = 0; i < COURSE_CHAT_MAX_MESSAGES + 25; i++) {
    const res = applyCourseChatMessage(state, {
      sender_role: 'student',
      user_key: userKey,
      display_name: 'Tester',
      text: `msg-${i}`,
    });
    assert.equal(res.ok, true);
    state = res.state;
  }
  assert.equal(state.messages.length, COURSE_CHAT_MAX_MESSAGES);
  assert.equal(state.messages[0].text, 'msg-25');

  const buckets = new Map();
  const base = 1_700_000_000_000;
  for (let i = 0; i < COURSE_CHAT_RATE_MAX; i++) {
    assert.equal(checkCourseChatRateLimit(buckets, userKey, base + i * 100).ok, true);
  }
  assert.equal(checkCourseChatRateLimit(buckets, userKey, base + 800).ok, false);
  assert.equal(checkCourseChatRateLimit(buckets, userKey, base + 12_000).ok, true);

  // Mute / unmute helper smoke check
  const m1 = muteCourseChatUser(state, { user_key: userKey, display_name: 'Tester' });
  assert.equal(m1.state.muted_users.length, 1);
  const m2 = unmuteCourseChatUser(m1.state, userKey);
  assert.equal(m2.state.muted_users.length, 0);
});

test('DO binding, worker-entry export, index.js purity, rebuilt client template, and white-label UI', () => {
  const wrangler = readText('../middle-worker/wrangler.toml');
  const entry = readText('../middle-worker/src/worker-entry.js');
  const indexSrc = readText('../middle-worker/src/index.js');
  const doSrc = readText('../middle-worker/src/course-chat-object.js');
  const rebuiltClient = readText('../nocode-client-worker/src/index.js');
  const adminPanel = readText('../../src/mysite/components/CourseGroupChatPanel.tsx');

  assert.match(wrangler, /name\s*=\s*"COURSE_CHAT"/);
  assert.match(wrangler, /class_name\s*=\s*"CourseChatObject"/);
  assert.match(wrangler, /tag\s*=\s*"v3"/);
  assert.match(wrangler, /new_sqlite_classes\s*=\s*\["CourseChatObject"\]/);

  assert.match(entry, /export\s+\{\s*CourseChatObject\s*\}\s+from\s+'\.\/course-chat-object\.js'/);
  assert.doesNotMatch(indexSrc, /from\s+['"]cloudflare:workers['"]/);

  // WebSocket Hibernation API usage in DO class
  assert.match(doSrc, /this\.ctx\.acceptWebSocket\(/);
  assert.match(doSrc, /async\s+webSocketMessage\(/);
  assert.match(doSrc, /async\s+webSocketClose\(/);
  assert.match(doSrc, /async\s+webSocketError\(/);

  // Rebuilt client worker includes Groups tab, Course Group modal, Display Name & Avatar gate, and WS proxy
  assert.match(rebuiltClient, /cgNameGate/);
  assert.match(rebuiltClient, /cgAvatarInput/);
  assert.match(rebuiltClient, /\/account\/groups/);
  assert.match(rebuiltClient, /\/account\/api\/groups/);
  assert.match(rebuiltClient, /\/chat\/ws/);
  assert.match(rebuiltClient, /Notice-only mode/);

  // White-label check (no vendor names in client/admin UI copy)
  for (const forbidden of [/Cloudflare/i, /Durable Object/i, /\bWorkers\b/, /\bR2\b/, /\bKV\b/]) {
    assert.doesNotMatch(adminPanel, forbidden);
  }
});

test('Facebook Group community: separate /account/groups cards, https avatars, reactions dedupe/switch, threaded comments, and mute blocks all', async () => {
  const { env, secret, brandKv, poolKv, courseChatNs } = makeTestEnv();
  const brand = 'edtech_comm_1';
  const c1 = 'math-101';
  const c2 = 'phys-202';
  await poolKv.put(`nc:pool:site:${brand}`, {
    brand_unique_code: brand,
    owner_email: 'owner@example.com',
    site_type: 'edtech',
  });
  await brandKv.put(`courses_index:${brand}`, [c1, c2]);
  await brandKv.put(`course:${brand}:${c1}`, { course_id: c1, title: 'Higher Math', state: 'active' });
  await brandKv.put(`course:${brand}:${c2}`, { course_id: c2, title: 'Physics Pro', state: 'active' });
  await brandKv.put(`access:${brand}:student@example.com:${c1}`, { status: 'active', course_id: c1 });
  await brandKv.put(`access:${brand}:student@example.com:${c2}`, { status: 'active', course_id: c2 });

  const ownerJwt = await signJwt(secret, 'owner@example.com');
  const studentJwt = await signJwt(secret, 'student@example.com');

  const call = (path, { method = 'GET', token = '', body = undefined } = {}) => {
    const headers = { 'x-brand-code': brand };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['x-requested-with'] = 'nc-test';
    }
    return worker.fetch(new Request(`https://nc-middle.socialagent.site${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env);
  };

  // Avatar URL validator strictly allows https:// without credentials
  assert.equal(validateSafeAvatarUrl('https://cdn.example.com/pic.png').ok, true);
  assert.equal(validateSafeAvatarUrl('http://cdn.example.com/pic.png').ok, false);
  assert.equal(validateSafeAvatarUrl('javascript:alert(1)').ok, false);
  assert.equal(validateSafeAvatarUrl('https://user:pass@cdn.example.com/a.png').ok, false);

  // Enable both course groups with distinct notices & post in c1
  await call(`/api/nc/v1/admin/courses/${c1}/chat`, {
    method: 'POST', token: ownerJwt,
    body: { action: 'settings', enabled: true, students_can_chat: true, group_name: 'Math Circle', pinned_notice: 'Live class 8 PM' },
  });
  await call(`/api/nc/v1/admin/courses/${c2}/chat`, {
    method: 'POST', token: ownerJwt,
    body: { action: 'settings', enabled: true, students_can_chat: false, group_name: 'Physics Hub', pinned_notice: 'Quiz Friday' },
  });

  // Display name rejects < and >
  const xssName = await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'update_profile', display_name: '<b>Bob</b>', avatar_url: 'https://cdn.example.com/bob.png' },
  });
  assert.equal(xssName.status, 400);

  // Bad avatar URL rejected
  const badAvatar = await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'update_profile', display_name: 'Ayesha', avatar_url: 'http://insecure.example/a.png' },
  });
  assert.equal(badAvatar.status, 400);

  // Valid profile update works
  const goodProf = await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'update_profile', display_name: 'Ayesha', avatar_url: 'https://cdn.example.com/ayesha.png' },
  });
  assert.equal(goodProf.status, 200);

  // Student posts in c1
  const postRes = await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'send_message', display_name: 'Ayesha', text: 'When is chapter 3 live?' },
  });
  assert.equal(postRes.status, 201);
  const postId = (await postRes.json()).message.id;

  // Separate Groups endpoint lists BOTH enrolled groups independently
  const groupsRes = await call('/api/nc/v1/account/groups', { token: studentJwt });
  assert.equal(groupsRes.status, 200);
  const groupsData = await groupsRes.json();
  assert.equal(groupsData.groups.length, 2);
  const g1 = groupsData.groups.find((g) => g.course_id === c1);
  const g2 = groupsData.groups.find((g) => g.course_id === c2);
  assert.equal(g1.group_name, 'Math Circle');
  assert.equal(g1.post_count, 1);
  assert.equal(g1.pinned_notice, 'Live class 8 PM');
  assert.equal(g2.group_name, 'Physics Hub');
  assert.equal(g2.post_count, 0);
  assert.equal(g2.pinned_notice, 'Quiz Friday');
  assert.equal(g2.students_can_chat, false);

  // Like -> Love switch -> Love toggle off (deduplicated per user_key)
  const r1 = await (await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'react', post_id: postId, reaction: 'like' },
  })).json();
  assert.deepEqual(r1.reaction_counts, { like: 1, love: 0 });
  assert.equal(r1.my_reaction, 'like');

  const r2 = await (await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'react', post_id: postId, reaction: 'love' },
  })).json();
  assert.deepEqual(r2.reaction_counts, { like: 0, love: 1 });
  assert.equal(r2.my_reaction, 'love');

  const r3 = await (await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'react', post_id: postId, reaction: 'love' },
  })).json();
  assert.deepEqual(r3.reaction_counts, { like: 0, love: 0 });
  assert.equal(r3.my_reaction, '');

  // Threaded comment with XSS escaped + zero email leakage
  const cmtRes = await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'add_comment', post_id: postId, display_name: 'Ayesha', text: 'Reply <script>x()</script>' },
  });
  assert.equal(cmtRes.status, 201);
  const cmt = (await cmtRes.json()).comment;
  assert.ok(!cmt.text.includes('<script>'));
  assert.ok(cmt.text.includes('&lt;script&gt;'));
  assert.equal(cmt.user_key, undefined); // never exposed to students

  // Notice-only blocks student comments in c2
  const tPostC2 = await (await call(`/api/nc/v1/admin/courses/${c2}/chat`, {
    method: 'POST', token: ownerJwt,
    body: { action: 'send_message', text: 'Exam notice', is_notice: true },
  })).json();
  const cmtBlocked = await call(`/api/nc/v1/account/course/${c2}/chat`, {
    method: 'POST', token: studentJwt,
    body: { action: 'add_comment', post_id: tPostC2.message.id, display_name: 'Ayesha', text: 'Trying to comment' },
  });
  assert.equal(cmtBlocked.status, 403);
  assert.equal((await cmtBlocked.json()).code, 'chat_notice_only');

  // Mute student -> blocks posting, commenting, AND reacting
  const adminState = await (await call(`/api/nc/v1/admin/courses/${c1}/chat`, { token: ownerJwt })).json();
  const studentKey = adminState.messages.find((m) => m.id === postId).user_key;
  await call(`/api/nc/v1/admin/courses/${c1}/chat`, {
    method: 'POST', token: ownerJwt, body: { action: 'mute_user', user_key: studentKey, display_name: 'Ayesha' },
  });
  assert.equal((await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'react', post_id: postId, reaction: 'like' },
  })).status, 403);
  assert.equal((await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'add_comment', post_id: postId, display_name: 'Ayesha', text: 'Muted reply' },
  })).status, 403);

  // Unmute reverses mute; teacher deletes comment
  await call(`/api/nc/v1/admin/courses/${c1}/chat`, {
    method: 'POST', token: ownerJwt, body: { action: 'unmute_user', user_key: studentKey },
  });
  assert.equal((await call(`/api/nc/v1/account/course/${c1}/chat`, {
    method: 'POST', token: studentJwt, body: { action: 'react', post_id: postId, reaction: 'like' },
  })).status, 200);

  const delCmt = await call(`/api/nc/v1/admin/courses/${c1}/chat`, {
    method: 'POST', token: ownerJwt, body: { action: 'delete_comment', post_id: postId, comment_id: cmt.id },
  });
  assert.equal(delCmt.status, 200);

  // Zero raw email stored anywhere in room state
  const rawRoom = JSON.stringify(courseChatNs.rooms.get(`course_chat:${brand}:${c1}`).state);
  assert.ok(!rawRoom.includes('student@example.com'));
  assert.ok(!rawRoom.includes('owner@example.com'));
});

