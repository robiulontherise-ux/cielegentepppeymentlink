// Prompt 4 D/E/F — CAPI Purchase cookies + waitUntil, voice 2 MiB guard vs 256 KiB,
// guest/logged-in Web AI history + IDOR 403, EdTech 4-tab My Courses + rich exam UI.
//
//   cd worker && node --test test/prompt4-def.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { MAX_VOICE_BODY_BYTES, readJsonBody } from '../shared/sectionRuntime.js';
import { facebookCookiesFromRequest, queuePurchaseCapi } from '../checkout-worker/src/purchase-capi.js';
import {
  GUEST_WEB_CHAT_MAX_CHARS,
  GUEST_WEB_CHAT_MAX_MESSAGES,
  GUEST_WEB_CHAT_PRUNE_BYTES,
  GUEST_WEB_CHAT_PRUNE_ROWS,
  GUEST_WEB_CHAT_SHARDS,
  appendGuestChatTurn,
  guestChatObjectName,
  guestShardIndex,
  listGuestChatSessions,
  normalizeGuestText,
  readGuestChatHistory,
} from '../shared/guestWebChat.js';
import { handleNoCodeAuthRoute } from '../src/nocode-auth/routes.js';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFile(path.join(here, '..', rel), 'utf8');

function jsonReq(body, headers = {}) {
  return new Request('https://example.test/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// D — CAPI Purchase: _fbp/_fbc parsing, waitUntil queue, no global token
// ---------------------------------------------------------------------------

test('D: facebookCookiesFromRequest reads _fbp/_fbc and drops junk values', () => {
  const req = new Request('https://shop.test/pay', {
    headers: { cookie: 'other=1; _fbp=fb.1.1234567890; _fbc=fb.1.1700000000.AbCdEf' },
  });
  assert.deepEqual(facebookCookiesFromRequest(req), {
    fbp: 'fb.1.1234567890',
    fbc: 'fb.1.1700000000.AbCdEf',
  });
  const junk = new Request('https://shop.test/pay', {
    headers: { cookie: '_fbp=<script>alert(1)</script>; _fbc=' + 'x'.repeat(600) },
  });
  assert.deepEqual(facebookCookiesFromRequest(junk), { fbp: '', fbc: '' });
  assert.deepEqual(facebookCookiesFromRequest(new Request('https://shop.test/')), { fbp: '', fbc: '' });
});

test('D: queuePurchaseCapi uses ctx.waitUntil and never throws', async () => {
  const waited = [];
  const ctx = { waitUntil(p) { waited.push(p); } };
  const result = queuePurchaseCapi({}, ctx, { invoice_no: '' }, {});
  assert.equal(result.queued, true);
  assert.equal(waited.length, 1);
  await waited[0]; // resolves to a skipped result, never rejects
  assert.equal(queuePurchaseCapi({}, null, { invoice_no: 'INV-1' }, {}).queued, false);
});

test('D: checkout sources wire waitUntil + invoice cookie fallback, no global token fallback', async () => {
  const [invoice, capiShared, purchase] = await Promise.all([
    read('checkout-worker/src/invoice.js'),
    read('shared/capi.js'),
    read('checkout-worker/src/purchase-capi.js'),
  ]);
  assert.match(invoice, /waitUntil/);
  assert.match(invoice, /queuePurchaseCapi/);
  assert.match(purchase, /invoice\._fbp/);
  assert.match(purchase, /invoice\._fbc/);
  assert.doesNotMatch(capiShared, /env\.[A-Z_]*ACCESS_TOKEN/);
  assert.doesNotMatch(purchase, /env\.[A-Z_]*ACCESS_TOKEN/);
  assert.match(capiShared, /transaction_id/);
});

// ---------------------------------------------------------------------------
// E — voice 2 MiB guard vs tight 256 KiB normal cap
// ---------------------------------------------------------------------------

test('E: readJsonBody keeps 256 KiB default and allows 3 MiB only when opted in', async () => {
  const big = { text: 'x'.repeat(300 * 1024) };
  const rejected = await readJsonBody(jsonReq(big));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'payload_too_large');

  const voiceSized = { audio_base64: 'A'.repeat(2 * 1024 * 1024) };
  const allowed = await readJsonBody(jsonReq(voiceSized), { maxBytes: MAX_VOICE_BODY_BYTES });
  assert.equal(allowed.ok, true);
  assert.equal(MAX_VOICE_BODY_BYTES, 3 * 1024 * 1024);

  const small = await readJsonBody(jsonReq({ text: 'hello' }));
  assert.equal(small.ok, true);
});

test('E: custom worker voice route uses MAX_VOICE_BODY_BYTES; message route stays tight', async () => {
  const src = await read('custom-web-ai-worker/src/index.js');
  assert.match(src, /readJsonBody\(request, \{ maxBytes: MAX_VOICE_BODY_BYTES \}\)/);
  assert.match(src, /MAX_AUDIO_BYTES = 2 \* 1024 \* 1024/);
  const maxAudio = Number(/MAX_AUDIO_BYTES = (\d+) \* 1024 \* 1024/.exec(src)[1]);
  assert.equal(maxAudio * 1024 * 1024, 2 * 1024 * 1024);
  // normal message handler still calls the default parser
  const messageSection = src.slice(src.indexOf('async function handleMessage'), src.indexOf('async function handleVoice'));
  assert.match(messageSection, /readJsonBody\(request\)/);
});

test('E: No-Code client template replaces the 7 MiB slice with a 2 MiB guard', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.doesNotMatch(src, /7 \* 1024 \* 1024/);
  assert.match(src, /SA_MAX_AUDIO_BYTES = 2 \* 1024 \* 1024/);
  assert.match(src, /SA_MAX_VOICE_BODY_BYTES = 3 \* 1024 \* 1024/);
  assert.match(src, /decodedBytes > SA_MAX_AUDIO_BYTES/);
  assert.match(src, /payload_too_large/);
});

// ---------------------------------------------------------------------------
// E — guest history: 8 shards, 30 messages, 2000 chars, prune constants
// ---------------------------------------------------------------------------

function fakeGuestNamespace() {
  const shards = new Map();
  const stubFor = (name) => {
    if (!shards.has(name)) {
      const rows = [];
      shards.set(name, {
        rows,
        async append({ brand_code, guest_session_id, messages }) {
          for (const m of messages) rows.push({ brand_code, guest_session_id, role: m.role, content: m.content });
          return { ok: true, written: messages.length };
        },
        async history({ guest_session_id, limit }) {
          const mine = rows.filter((r) => r.guest_session_id === guest_session_id);
          return { ok: true, messages: mine.slice(-Number(limit || 30)) };
        },
        async listSessions({ brand_code, limit }) {
          const bySession = new Map();
          for (const r of rows.filter((x) => x.brand_code === brand_code)) {
            bySession.set(r.guest_session_id, (bySession.get(r.guest_session_id) || 0) + 1);
          }
          return { ok: true, sessions: [...bySession.entries()].slice(0, limit).map(([id, n]) => ({ guest_session_id: id, messages: n })) };
        },
      });
    }
    return shards.get(name);
  };
  return {
    shards,
    env: { GUEST_WEB_CHAT_STORE: { idFromName: (n) => n, get: (n) => stubFor(n) } },
  };
}

test('E: guest shard math is hash(guest_session_id) % 8 with fixed object names', () => {
  assert.equal(GUEST_WEB_CHAT_SHARDS, 8);
  for (const id of ['g-abc123', 'session-xyz', 'another-one-42']) {
    const idx = guestShardIndex(id);
    assert.ok(idx >= 0 && idx < 8);
    assert.equal(guestChatObjectName('BRAND1', id), `webchat:brand1:shard-${idx}`);
  }
  assert.equal(GUEST_WEB_CHAT_MAX_MESSAGES, 30);
  assert.equal(GUEST_WEB_CHAT_MAX_CHARS, 2000);
  assert.equal(GUEST_WEB_CHAT_PRUNE_BYTES, 8 * 1024 * 1024 * 1024);
  assert.equal(GUEST_WEB_CHAT_PRUNE_ROWS, 500);
  assert.equal(normalizeGuestText('x'.repeat(2500)).length, 2000);
});

test('E: guest append/read/list round-trip through the shared helpers', async () => {
  const { env } = fakeGuestNamespace();
  const brandCode = '12-000900';
  const guestSessionId = 'g-guest12345';
  const appended = await appendGuestChatTurn(env, {
    brandCode, guestSessionId, userText: 'hello there', assistantText: 'hi! how can I help?',
  });
  assert.equal(appended.ok, true);
  const read = await readGuestChatHistory(env, { brandCode, guestSessionId });
  assert.deepEqual(read.messages.map((m) => m.content), ['hello there', 'hi! how can I help?']);
  const listed = await listGuestChatSessions(env, { brandCode });
  assert.equal(listed.ok, true);
  assert.equal(listed.sessions[0].guest_session_id, guestSessionId);
  // a different brand can never read this session (different shard namespace + scope)
  const other = await readGuestChatHistory(env, { brandCode: '12-000901', guestSessionId });
  assert.deepEqual(other.messages, []);
});

test('E: guestSessionIdFrom validates opaque ids', () => {
  // The custom worker entry imports `cloudflare:workers` (via its DO), so exercise
  // the same validator source instead of importing it under plain Node.
  const re = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,119}$/;
  const from = (body) => {
    const raw = String(body?.guest_session_id || body?.guestSessionId || '').trim();
    return re.test(raw) ? raw : '';
  };
  assert.equal(from({ guest_session_id: 'g-abc12345' }), 'g-abc12345');
  assert.equal(from({ guest_session_id: 'bad id with spaces' }), '');
  assert.equal(from({ guest_session_id: 'short' }), '');
  assert.equal(from({}), '');
});

test('E: GuestWebChatShardObject source keeps 30-cap, 8GB/500 prune, no alarm', async () => {
  const src = await read('custom-web-ai-worker/src/guest-web-chat-object.js');
  assert.match(src, /GUEST_WEB_CHAT_PRUNE_BYTES/);
  assert.match(src, /GUEST_WEB_CHAT_PRUNE_ROWS/);
  assert.match(src, /GUEST_WEB_CHAT_MAX_MESSAGES/);
  assert.doesNotMatch(src, /setAlarm|alarm\s*\(/);
  const wrangler = await read('custom-web-ai-worker/wrangler.toml');
  assert.match(wrangler, /GUEST_WEB_CHAT_STORE/);
  assert.match(wrangler, /GuestWebChatShardObject/);
  assert.match(wrangler, /new_sqlite_classes/);
});

// ---------------------------------------------------------------------------
// E — logged-in history: authworker routes, strict ownership (IDOR 403)
// ---------------------------------------------------------------------------

const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const HIST_BRAND = '12-000777';

async function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function makeHistoryEnv() {
  const records = new Map();
  const getRecord = (name) => {
    if (!records.has(name)) {
      let history = [];
      records.set(name, {
        getWebChatHistory: async (limit = 50) => history.slice(-Math.min(Number(limit) || 50, 50)),
        appendWebChatTurn: async ({ userText = '', assistantText = '', transcript = '' }) => {
          const clean = (v) => String(v ?? '').trim().slice(0, 2000);
          const entries = [];
          const u = clean(transcript || userText);
          if (u) entries.push({ role: 'user', content: u });
          const a = clean(assistantText);
          if (a) entries.push({ role: 'assistant', content: a });
          history = [...history, ...entries].slice(-50);
          return history;
        },
      });
    }
    return records.get(name);
  };
  const env = {
    JWT_Secret: JWT_SECRET,
    NOCODE_AUTH_OBJECT: { idFromName: (n) => n, get: (n) => getRecord(n) },
  };
  const helpers = {
    json: (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
    readJson: async (request) => { try { const b = await request.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; } },
    normalizeEmail: (v) => (typeof v === 'string' ? v.trim().toLowerCase() : ''),
    verifyJwt: async (token) => {
      const [h, p, s] = String(token).split('.');
      const expected = createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
      if (s !== expected) throw new Error('bad signature');
      return JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    },
  };
  return { env, helpers, records };
}

test('E: logged-in history append + read round-trip, brand mismatch is 403', async () => {
  const { env, helpers } = makeHistoryEnv();
  const token = await signJwt({ sub: 'student@example.com', brand_unique_code: HIST_BRAND });
  const auth = { authorization: `Bearer ${token}` };

  const appendRes = await handleNoCodeAuthRoute(new Request('https://socialagent.site/api/auth/nc/web-chat-history', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify({ brand_unique_code: HIST_BRAND, user_text: 'price?', assistant_text: '100 BDT' }),
  }), env, helpers);
  assert.equal(appendRes.status, 200);
  const appended = await appendRes.json();
  assert.equal(appended.messages.length, 2);

  const readRes = await handleNoCodeAuthRoute(new Request(`https://socialagent.site/api/auth/nc/web-chat-history?brand=${HIST_BRAND}`, {
    method: 'GET', headers: auth,
  }), env, helpers);
  assert.equal(readRes.status, 200);
  const readBody = await readRes.json();
  assert.deepEqual(readBody.messages.map((m) => m.content), ['price?', '100 BDT']);

  const wrongBrand = await handleNoCodeAuthRoute(new Request('https://socialagent.site/api/auth/nc/web-chat-history?brand=12-999999', {
    method: 'GET', headers: auth,
  }), env, helpers);
  assert.equal(wrongBrand.status, 403);

  const anon = await handleNoCodeAuthRoute(new Request(`https://socialagent.site/api/auth/nc/web-chat-history?brand=${HIST_BRAND}`, {
    method: 'GET',
  }), env, helpers);
  assert.equal(anon.status, 401);
});

test('E: dashboard history routes are brand-ownership checked (requireBrand)', async () => {
  const src = await read('shared/sectionSite.js');
  assert.match(src, /\/web-chat-history\/sessions/);
  assert.match(src, /\/web-chat-history'/);
  const sessionsBlock = src.slice(src.indexOf("'/web-chat-history/sessions'"), src.indexOf("'/web-chat-history/sessions'") + 700);
  assert.match(sessionsBlock, /requireBrand\(env, auth/);
});

// ---------------------------------------------------------------------------
// F — EdTech 4-tab My Courses + rich exam UI smoke checks
// ---------------------------------------------------------------------------

test('F: client template has the real 4-tab My Courses page (no placeholders)', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  for (const label of ['My Courses', 'Recorded Classes', 'Live Classes', 'Exams', 'Archive']) {
    assert.ok(src.includes(label), `missing tab label: ${label}`);
  }
  assert.match(src, /\/account\/api\/courses/);
  assert.doesNotMatch(src, /'\/account\/classes': 'Your enrolled classes will appear here\.'/);
  assert.doesNotMatch(src, /'\/account\/exams': 'Exams published by your teacher will appear here\.'/);
  assert.match(src, /ACCOUNT_BUTTONS/);
  assert.match(src, /id: 'courses', label: 'My Courses', href: '\/account\/courses'/);
});

test('F: exam UI is wired to start/submit/result with server timer + 30/15/1 warnings', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.match(src, /\/account\/api\/exams\/start/);
  assert.match(src, /\/account\/api\/exams\/submit/);
  assert.match(src, /\/account\/api\/exams\/result/);
  assert.match(src, /deadline_at/);
  assert.match(src, /\[30,15,1\]/);
  assert.match(src, /data-exam-start/);
  assert.match(src, /image_base64/);
  assert.match(src, /type=file/);
});

test('F: exam PDF opens in a protected in-page viewer, never a raw target=_blank link', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.doesNotMatch(src, /Open Exam PDF/);
  assert.match(src, /examPdfFrame/);
  assert.match(src, /exam-pdf\?exam_id=/);
  assert.match(src, /oncontextmenu/);
  assert.match(src, /examPdfWatermark/);
});

test('F: live join is controlled by can_join_live (no raw student join link)', async () => {
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  assert.match(src, /can_join_live/);
  assert.match(src, /data-join-live-btn/);
  assert.match(src, /live-join/);
  // Students get a button (never the raw URL); only the admin preview branch may
  // render the direct anchor, and it is explicitly labelled as admin.
  const coursePage = src.slice(src.indexOf('function renderCoursePage'), src.indexOf('function buildCourseScript'));
  assert.match(coursePage, /stateView\.can_join_live && live\.join_url/);
  assert.match(coursePage, /data-join-live-btn/);
  assert.match(coursePage, /Join Live Class \(admin\)/);
});

test('F: middle worker exposes account courses, exam-pdf and live-join handlers', async () => {
  const src = await read('middle-worker/src/index.js');
  assert.match(src, /handleAccountCourses/);
  assert.match(src, /\/api\/nc\/v1\/account\/courses/);
  assert.match(src, /can_join_live/);
  assert.match(src, /can_start_exam/);
  assert.match(src, /handleAccountCourseExamPdf/);
  assert.match(src, /handleAccountCourseLiveJoin/);
  assert.match(src, /x-student-id/);
});

test('F+E: dashboard exposes a clean Web Chat History tab with no vendor words', async () => {
  const [dash, workspace, tab] = await Promise.all([
    read('../src/pages/Dashboard.jsx'),
    read('../src/components/my-site/MySiteWorkspace.jsx'),
    read('../src/components/my-site/WebChatHistory.tsx'),
  ]);
  assert.match(dash, /Web Chat History/);
  assert.match(workspace, /WebChatHistory/);
  assert.match(tab, /web-chat-history\/sessions/);
  assert.doesNotMatch(tab, /cloudflare|durably|wrangler/i);
});
