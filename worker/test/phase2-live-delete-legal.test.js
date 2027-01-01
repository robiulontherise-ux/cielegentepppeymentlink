import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import {
  applyRoomChatMessage,
  applyRoomEvent,
  applyRoomLayout,
  buildTeacherJoinClaims,
  emptyRoomState,
  normalizeRoomLayout,
  roomPresenceView,
  sanitizeLiveDisplayName,
  signTeacherJoinToken,
  validateLiveDisplayName,
} from '../middle-worker/src/edtech.js';
import {
  handleDeleteSite,
  handleLiveAction,
  handleLiveJoin,
  handleLivePing,
} from '../middle-worker/src/index.js';
import { renderLiveClassroomPage } from '../middle-worker/src/liveClassroomPage.js';
import { handleBrandRoutes } from '../src/brand.js';

const HMAC_SECRET = 'phase2-test-hmac-secret-at-least-32-chars!!';
const JWT_SECRET = 'phase2-test-jwt-secret-at-least-32-chars!!';
const BRAND_CODE = '1-000101';
const COURSE = 'course-101';
const CLIENT_ID = '00000000-0000-4000-8000-000000000001';

const readText = (relPath) => fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      if (type === 'json') return typeof val === 'string' ? JSON.parse(val) : val;
      return typeof val === 'string' ? val : JSON.stringify(val);
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function signJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = createHmac('sha256', JWT_SECRET).update(`${h}.${b}`).digest('base64url');
  return `${h}.${b}.${s}`;
}

function makeMiddleEnv() {
  return {
    HMAC_SECRET,
    JWT_Secret: JWT_SECRET,
    JWT_SECRET,
    BRAND_KV: makeKv(),
    NC_POOL_STATE_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
  };
}

test('pip_width_pct accepts 5, clamps <5 and >40, and supports XS(6)/S(10)/M(16)/L(24) presets', () => {
  assert.equal(normalizeRoomLayout({ pip_width_pct: 5 }).pip_width_pct, 5);
  assert.equal(normalizeRoomLayout({ pip_width_pct: 2 }).pip_width_pct, 5);
  assert.equal(normalizeRoomLayout({ pip_width_pct: 0 }).pip_width_pct, 5);
  assert.equal(normalizeRoomLayout({ pip_width_pct: 40 }).pip_width_pct, 40);
  assert.equal(normalizeRoomLayout({ pip_width_pct: 80 }).pip_width_pct, 40);

  assert.equal(applyRoomLayout(emptyRoomState(), { pip_size: 'xsmall' }).layout.pip_width_pct, 6);
  assert.equal(applyRoomLayout(emptyRoomState(), { pip_size: 'small' }).layout.pip_width_pct, 10);
  assert.equal(applyRoomLayout(emptyRoomState(), { pip_size: 'medium' }).layout.pip_width_pct, 16);
  assert.equal(applyRoomLayout(emptyRoomState(), { pip_size: 'large' }).layout.pip_width_pct, 24);

  const html = renderLiveClassroomPage({ title: 'Physics Live', role: 'host', layout: { pip_width_pct: 6, pip_size: 'xsmall' } });
  assert.match(html, /min="5" max="40"/);
  assert.match(html, /XS \(6%\)/);
  assert.match(html, /S \(10%\)/);
  assert.match(html, /M \(16%\)/);
  assert.match(html, /L \(24%\)/);
  assert.match(html, /id="prejoin-display-name"/);

  // Ensure rendered client script has valid syntax
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1);
  assert.doesNotThrow(() => new Function(scriptMatches[scriptMatches.length - 1][1]));
});

test('live class display_name blocks emails, Telegram chat IDs, control chars, and XSS with zero leakage', async () => {
  assert.equal(sanitizeLiveDisplayName('rahim@gmail.com'), '');
  assert.equal(sanitizeLiveDisplayName('1234567890'), '');
  assert.equal(sanitizeLiveDisplayName('-100192837465'), '');
  assert.equal(sanitizeLiveDisplayName('tg:1234567'), '');
  assert.equal(sanitizeLiveDisplayName('bad\x00name'), '');
  assert.equal(sanitizeLiveDisplayName('<script>alert(1)</script>Rahim'), 'scriptalert(1)/scriptRahim');
  assert.equal(validateLiveDisplayName('rahim@gmail.com').ok, false);
  assert.equal(validateLiveDisplayName('987654321').ok, false);
  assert.equal(validateLiveDisplayName('Rahim\nEvil').ok, false);
  assert.equal(validateLiveDisplayName('A'.repeat(41)).ok, false);
  assert.equal(validateLiveDisplayName('Rahim Ahmed').ok, true);

  // Claims never expose email in display_name/name
  const claimsRes = buildTeacherJoinClaims({
    brand: BRAND_CODE,
    courseId: COURSE,
    role: 'listener',
    name: 'student@example.com',
    email: 'student@example.com',
  });
  assert.equal(claimsRes.ok, true);
  assert.equal(claimsRes.claims.name, '');
  assert.equal(claimsRes.claims.display_name, '');

  const env = makeMiddleEnv();
  const tok = await signTeacherJoinToken(claimsRes.claims, HMAC_SECRET);

  // Join HTML must NOT auto-fill email or Telegram ID
  const joinUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/join?token=${encodeURIComponent(tok)}`);
  const joinHtml = await (await handleLiveJoin(new Request(joinUrl.toString(), { headers: { accept: 'text/html' } }), env, joinUrl)).text();
  assert.ok(!joinHtml.includes('student@example.com'));

  // Join JSON returns empty display_name instead of email
  joinUrl.searchParams.set('format', 'json');
  const joinJson = await (await handleLiveJoin(new Request(joinUrl.toString()), env, joinUrl)).json();
  assert.equal(joinJson.display_name, '');
  assert.ok(!JSON.stringify(joinJson).includes('student@example.com'));

  // Ping rejects raw email as display_name
  const pingUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/ping?token=${encodeURIComponent(tok)}`);
  const badPing = await handleLivePing(new Request(pingUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'joined', display_name: 'leak@example.com' }),
  }), env, pingUrl);
  assert.equal(badPing.status, 400);

  // Ping with valid display_name saves it safely
  const goodPing = await handleLivePing(new Request(pingUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'joined', display_name: 'Karim Uddin' }),
  }), env, pingUrl);
  assert.equal(goodPing.status, 200);
  const pingBody = await goodPing.json();
  assert.equal(pingBody.presence.participants[0].display_name, 'Karim Uddin');
  assert.ok(!JSON.stringify(pingBody).includes('student@example.com'));

  // Action send_chat uses display_name only and rejects email override
  const actUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/live/action?token=${encodeURIComponent(tok)}`);
  const badChat = await handleLiveAction(new Request(actUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'send_chat', text: 'Hello', display_name: '123456789' }),
  }), env, actUrl);
  assert.equal(badChat.status, 400);

  const okChat = await handleLiveAction(new Request(actUrl.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'send_chat', text: 'Salam teacher!' }),
  }), env, actUrl);
  assert.equal(okChat.status, 200);
  const chatBody = await okChat.json();
  assert.equal(chatBody.chat[0].display_name, 'Karim Uddin');
  assert.ok(!JSON.stringify(chatBody).includes('student@example.com'));

  // Even pre-existing polluted state never leaks email or Telegram ID through roomPresenceView / chat
  const polluted = applyRoomChatMessage(
    applyRoomEvent(emptyRoomState(), { type: 'joined', participantId: 'p1', role: 'listener', name: '9876543210' }).state,
    { participantId: 'p1', name: 'bad@mail.com', role: 'listener', messageText: 'Hi' },
  ).state;
  const view = roomPresenceView(polluted);
  assert.equal(view.participants[0].display_name, 'Participant');
  assert.ok(!JSON.stringify(view).includes('9876543210'));
  assert.ok(!JSON.stringify(polluted.chat).includes('bad@mail.com'));
});

test('Brand delete and No-Code Site delete return 403 delete_disabled while UI removes Delete Brand and keeps Custom Domain disconnect', async () => {
  const brandEnv = {
    BRAND_KV: makeKv(),
    BRAND_ALLOCATOR: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('{}') }) },
  };
  const brandAuth = { payload: { client_id: CLIENT_ID } };

  const delBrand = await handleBrandRoutes(
    new Request(`https://api.example.com/api/brands/${CLIENT_ID}`, { method: 'DELETE' }),
    brandEnv,
    brandAuth,
  );
  assert.equal(delBrand.status, 403);
  const delBrandBody = await delBrand.json();
  assert.equal(delBrandBody.error, 'delete_disabled');
  assert.match(delBrandBody.message, /cannot be deleted/i);

  const delReq = await handleBrandRoutes(
    new Request(`https://api.example.com/api/brands/requests/${CLIENT_ID}`, { method: 'DELETE' }),
    brandEnv,
    brandAuth,
  );
  assert.equal(delReq.status, 403);
  assert.equal((await delReq.json()).error, 'delete_disabled');

  const middleEnv = makeMiddleEnv();
  const jwt = signJwt({ sub: 'owner@example.com', email: 'owner@example.com', client_id: CLIENT_ID, iss: 'social-agent', exp: Math.floor(Date.now() / 1000) + 3600 });
  const delSite = await handleDeleteSite(
    new Request(`https://nc-middle.socialagent.site/api/nc/sites/${BRAND_CODE}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${jwt}` },
    }),
    middleEnv,
    BRAND_CODE,
  );
  assert.equal(delSite.status, 403);
  const delSiteBody = await delSite.json();
  assert.equal(delSiteBody.error, 'delete_disabled');
  assert.match(delSiteBody.message, /cannot be deleted/i);

  // UI confirms Delete Brand button is removed while Custom Domain Disconnect remains
  const brandTab = readText('../../src/components/my-section/BrandTab.jsx');
  assert.ok(!brandTab.includes('Delete Brand'));
  assert.ok(!brandTab.includes('confirmDelete'));
  const customDomainUi = readText('../../src/components/my-site/IntegrateCustomDomain.tsx');
  assert.ok(customDomainUi.includes('handleDisconnectDomain'));
});

test('Legal pages (Terms, Privacy, Data Deletion) contain required Phase 2 disclosures and zero vendor names', () => {
  const legal = readText('../../src/pages/LegalPages.jsx');
  for (const forbidden of ['Cloudflare', 'cloudflare', 'Workers', 'RealtimeKit', 'workers.dev', 'R2 bucket', 'BRAND_KV', 'SOCIAL_AGENT_WEBSITE_SERVICE_KV']) {
    assert.ok(!legal.includes(forbidden), `LegalPages.jsx must not expose "${forbidden}"`);
  }
  assert.match(legal, /30-day cycle/i);
  assert.match(legal, /Social Bot Base/);
  assert.match(legal, /Extra Channel/);
  assert.match(legal, /Social CAPI/);
  assert.match(legal, /participant-minutes/);
  assert.match(legal, /unlimited students and unlimited views/i);
  assert.match(legal, /non-refundable/i);
  assert.match(legal, /cannot be self-deleted/i);
  assert.match(legal, /identity verification/i);
  assert.match(legal, /required by law/i);
});
