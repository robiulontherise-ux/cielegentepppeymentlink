// support-call-worker: no-admin-online gate, 3 x 2s retry -> busy fallback,
// audio-only preset, the EdTech retry + camera/audio/screen-share preset and the
// `support_calls.manage` RBAC key.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CALL_RETRY_POLICY,
  SUPPORT_MEDIA_PRESET,
  SUPPORT_MESSAGES,
  adminCounts,
  answerCall,
  buildSupportRoomRequest,
  createCall,
  emptyHubState,
  endCall,
  hasSupportAdmin,
  queuePositionFor,
  queueView,
  setAdminPresence,
  supportAvailabilityStatus,
  supportCallConfigured,
  withCallRetry,
} from '../support-call-worker/src/call-core.js';
import { handleRequest as handleSupportCall } from '../support-call-worker/src/index.js';
import {
  CALL_RETRY_POLICY as EDTECH_RETRY_POLICY,
  EDTECH_MEDIA_PRESET,
  SUPPORT_MEDIA_PRESET as EDTECH_SUPPORT_PRESET,
  withCallRetry as edtechWithCallRetry,
} from '../middle-worker/src/edtech.js';
import { PERMISSION_KEYS, hasPermission, normalizeRoleInput } from '../accessmaintainworker/src/rbac.js';

const SECRET = 'support-call-test-secret-at-least-32-chars';
const INVOICE = 'PL-2026-CALL01';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeHub({ available = false, calls = [] } = {}) {
  return {
    async adminAvailable() {
      return { ok: true, available, counts: { online: available ? 1 : 0, busy: 0, waiting: 0, connected: 0 } };
    },
    async registerCall({ invoiceId, brandUniqueCode }) {
      const call = {
        call_id: 'SC-TEST-001',
        invoice_id: invoiceId,
        brand_unique_code: brandUniqueCode,
        status: 'waiting',
        meeting_id: 'meet-1',
      };
      calls.push(call);
      return { ok: true, already: false, call };
    },
    async snapshot() {
      return {
        ok: true,
        counts: { waiting: 0, connected: 0, admins_online: available ? 1 : 0, admins_busy: 0 },
        waiting: [],
        connected: [],
        admins: [],
      };
    },
    async callStatus() {
      return { ok: false, error: 'call_not_found' };
    },
  };
}

function makeEnv({ available = false, reported = true } = {}) {
  const calls = [];
  const hub = fakeHub({ available, calls });
  return {
    calls,
    env: {
      JWT_Secret: SECRET,
      HMAC_SECRET: SECRET,
      SUPPORT_REALTIMEKIT_ACCOUNT_ID: 'acc',
      SUPPORT_REALTIMEKIT_APP_ID: 'app',
      SUPPORT_REALTIMEKIT_API_TOKEN: 'tok',
      REPORT_WORKER: {
        async fetch() {
          return jsonResponse({ ok: true, reported, invoice_id: INVOICE, brand_unique_code: 'brand-a' });
        },
      },
      ACCESS_WORKER: {
        async fetch() {
          return jsonResponse({ ok: true, allowed: true, role: 'super_admin' });
        },
      },
      SUPPORT_CALL_HUB: {
        idFromName: (name) => name,
        get: () => hub,
      },
    },
  };
}

function joinRequest() {
  return new Request('https://socialagent.site/api/support-call/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoice_id: INVOICE }),
  });
}

test('3 x 2s retry then the "সব লাইন ব্যস্ত" fallback (never an immediate error)', async () => {
  assert.deepEqual(CALL_RETRY_POLICY, { attempts: 3, delay_ms: 2000 });
  const gaps = [];
  let calls = 0;
  const result = await withCallRetry(async () => {
    calls += 1;
    const error = new Error('429 rate limit');
    error.status = 429;
    throw error;
  }, { sleep: async (ms) => { gaps.push(ms); } });

  assert.equal(calls, 3, 'exactly 3 attempts');
  assert.deepEqual(gaps, [2000, 2000], 'two 2 second gaps');
  assert.equal(result.ok, false);
  assert.equal(result.busy, true);
  assert.match(SUPPORT_MESSAGES.line_busy, /ব্যস্ত/);
});

test('a non-retryable RealtimeKit error returns immediately', async () => {
  let calls = 0;
  const result = await withCallRetry(async () => {
    calls += 1;
    const error = new Error('invalid app id');
    error.status = 400;
    throw error;
  }, { sleep: async () => { throw new Error('must not sleep'); } });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.busy, false);
});


test('no approved admin online -> 409 with the exact Bangla message and NO room is created', async () => {
  const { env } = makeEnv({ available: false });
  const originalFetch = globalThis.fetch;
  let roomCalls = 0;
  globalThis.fetch = async () => {
    roomCalls += 1;
    throw new Error('RealtimeKit must not be called');
  };
  try {
    const response = await handleSupportCall(joinRequest(), env);
    assert.equal(response.status, 409);
    const data = await response.json();
    assert.equal(data.error, 'support_admin_offline');
    assert.equal(data.message, SUPPORT_MESSAGES.no_admin_online);
    assert.equal(roomCalls, 0, 'fail-closed: no room without an online admin');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a report is required before the call is unlocked', async () => {
  const { env } = makeEnv({ available: true, reported: false });
  const response = await handleSupportCall(joinRequest(), env);
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.equal(data.error, 'report_required');
});

test('missing SUPPORT_REALTIMEKIT_* is fail-closed (503 support_call_not_configured)', async () => {
  const { env } = makeEnv({ available: true });
  delete env.SUPPORT_REALTIMEKIT_API_TOKEN;
  assert.equal(supportCallConfigured(env), false);
  const response = await handleSupportCall(joinRequest(), env);
  assert.equal(response.status, 503);
  const data = await response.json();
  assert.equal(data.error, 'support_call_not_configured');
});

test('admin online -> audio-only room, retry policy and call queued', async () => {
  const { env, calls } = makeEnv({ available: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({
    success: true,
    result: { id: 'meeting-123', join_link: 'https://rtk.example/room' },
  });
  try {
    const response = await handleSupportCall(joinRequest(), env);
    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.audio_only, true);
    assert.equal(data.media.video, false);
    assert.equal(data.media.screen_share, false);
    assert.equal(data.call_id, 'SC-TEST-001');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].invoice_id, INVOICE);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Support Call is audio-only, EdTech live class keeps camera + audio + screen share', () => {
  assert.equal(SUPPORT_MEDIA_PRESET.audio, true);
  assert.equal(SUPPORT_MEDIA_PRESET.video, false);
  assert.equal(SUPPORT_MEDIA_PRESET.screen_share, false);
  assert.equal(SUPPORT_MEDIA_PRESET.preset_name, 'audio_only');

  assert.equal(EDTECH_MEDIA_PRESET.audio, true);
  assert.equal(EDTECH_MEDIA_PRESET.video, true);
  assert.equal(EDTECH_MEDIA_PRESET.screen_share, true);
  assert.equal(EDTECH_SUPPORT_PRESET.video, false);

  const request = buildSupportRoomRequest({ accountId: 'acc', appId: 'app', token: 'tok' });
  assert.equal(request.ok, true);
  assert.equal(request.body.audio_only, true);
  assert.equal(request.body.video_enabled, false);
  assert.equal(request.body.screenshare_enabled, false);
});

test('EdTech live room uses the same 3 x 2s retry and reports busy', async () => {
  assert.deepEqual(EDTECH_RETRY_POLICY, { attempts: 3, delay_ms: 2000 });
  const gaps = [];
  let calls = 0;
  const result = await edtechWithCallRetry(async () => {
    calls += 1;
    const error = new Error('concurrent participant limit');
    error.status = 503;
    throw error;
  }, { sleep: async (ms) => { gaps.push(ms); } });
  assert.equal(calls, 3);
  assert.deepEqual(gaps, [2000, 2000]);
  assert.equal(result.busy, true);
});

test('admin presence: online/busy count, stale admins become offline', () => {
  const now = Date.now();
  let state = setAdminPresence(emptyHubState(), { email: 'admin@example.com', status: 'online', now }).state;
  state = setAdminPresence(state, { email: 'second@example.com', status: 'busy', now }).state;
  assert.equal(hasSupportAdmin(state, now), true);
  const counts = adminCounts(state, now);
  assert.equal(counts.online, 1);
  assert.equal(counts.busy, 1);
  assert.equal(hasSupportAdmin(state, now + 120_000), false);
});

test('call queue: waiting -> connected (which invoice an admin is on) -> ended', () => {
  const now = Date.now();
  let state = setAdminPresence(emptyHubState(), { email: 'admin@example.com', status: 'online', now }).state;
  const created = createCall(state, { invoiceId: INVOICE, brandUniqueCode: 'brand-a', now });
  state = created.state;
  assert.equal(created.call.status, 'waiting');
  assert.equal(queueView(state, now).counts.waiting, 1);

  const answered = answerCall(state, { callId: created.call.call_id, adminEmail: 'admin@example.com', now: now + 1000 });
  state = answered.state;
  const view = queueView(state, now + 1000);
  assert.equal(view.counts.connected, 1);
  assert.equal(view.connected[0].invoice_id, INVOICE);
  assert.equal(view.connected[0].admin_email, 'admin@example.com');

  const ended = endCall(state, { callId: created.call.call_id, now: now + 2000 });
  assert.equal(ended.call.status, 'ended');
  assert.equal(queueView(ended.state, now + 2000).counts.connected, 0);
});

test('support_calls.manage is a real RBAC key (Super Admin can grant it)', () => {
  assert.ok(PERMISSION_KEYS.includes('support_calls.manage'));
  const subAdmin = normalizeRoleInput({
    email: 'sub@example.com',
    role: 'sub_admin',
    permissions: ['support_calls.manage'],
  });
  assert.equal(subAdmin.ok, true);
  assert.deepEqual(subAdmin.value.permissions, ['support_calls.manage']);
  assert.equal(
    hasPermission({ email: 'sub@example.com', role: 'sub_admin', status: 'active', permissions: ['support_calls.manage'] }, 'support_calls.manage'),
    true,
  );
  assert.equal(
    hasPermission({ email: 'sub@example.com', role: 'sub_admin', status: 'active', permissions: [] }, 'support_calls.manage'),
    false,
  );
});

test('queuePositionFor tracks FIFO serial position and supportAvailabilityStatus separates busy vs offline', () => {
  const now = Date.now();
  assert.equal(supportAvailabilityStatus({ admins_online: 0, admins_busy: 0 }), 'offline');
  assert.equal(supportAvailabilityStatus({ admins_online: 0, admins_busy: 1 }), 'busy');
  assert.equal(supportAvailabilityStatus({ admins_online: 1, admins_busy: 2 }), 'online');

  let state = setAdminPresence(emptyHubState(), { email: 'agent@example.com', status: 'busy', now }).state;
  const first = createCall(state, { invoiceId: 'PL-2026-Q1', brandUniqueCode: 'brand-a', now });
  state = first.state;
  const second = createCall(state, { invoiceId: 'PL-2026-Q2', brandUniqueCode: 'brand-a', now: now + 1000 });
  state = second.state;

  assert.equal(queuePositionFor(state, first.call.call_id, now + 1000), 1);
  assert.equal(queuePositionFor(state, second.call.call_id, now + 1000), 2);

  // Answering the first call moves the second caller from #2 -> #1.
  const answered = answerCall(state, { callId: first.call.call_id, adminEmail: 'agent@example.com', now: now + 2000 });
  assert.equal(queuePositionFor(answered.state, first.call.call_id, now + 2000), 0);
  assert.equal(queuePositionFor(answered.state, second.call.call_id, now + 2000), 1);
});
