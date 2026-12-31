import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { handleTelegramAuthRoute } from '../src/telegram-login/routes.js';

const ORIGIN = 'https://socialagent.site';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const BOT_TOKEN = '123456:unit-test-bot-token';
const BOT_USERNAME = 'SocialAgentAuthBot';
const WEBHOOK_SECRET = 'unit-test-webhook-secret';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function makeFlowStore() {
  const store = new Map();
  return {
    store,
    async kvGet(key) { return store.has(key) ? store.get(key) : null; },
    async kvPut(key, value) { store.set(key, value); return true; },
    async kvDelete(key) { store.delete(key); return true; },
    async kvTake(key) {
      if (!store.has(key)) return null;
      const value = store.get(key);
      store.delete(key);
      return value;
    },
    async consumeRateLimit(key, max, windowMs) {
      const now = Date.now();
      const current = store.get(key);
      let count = 0;
      let resetAt = now + windowMs;
      if (current && current.resetAt > now) {
        count = current.count;
        resetAt = current.resetAt;
      }
      const allowed = count < max;
      const nextCount = allowed ? count + 1 : count;
      store.set(key, { count: nextCount, resetAt });
      return {
        allowed,
        count: nextCount,
        remaining: Math.max(0, max - nextCount),
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      };
    },
  };
}

function makeEnv(overrides = {}) {
  const flow = makeFlowStore();
  return {
    flow,
    env: {
      AUTH_VERIFY_OBJECT: { idFromName: (name) => name, get: () => flow },
      JWT_Secret: JWT_SECRET,
      TELEGRAM_AUTH_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_AUTH_BOT_USERNAME: BOT_USERNAME,
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ALLOWED_ORIGINS: 'https://socialagent.site,https://www.socialagent.site',
      ...overrides,
    },
  };
}

function makeHelpers() {
  const issued = [];
  const lookedUp = [];
  return {
    issued,
    lookedUp,
    json: (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
    }),
    readJson: async (request) => {
      try {
        const body = await request.json();
        return body && typeof body === 'object' ? body : {};
      } catch {
        return {};
      }
    },
    hashText: async (value) => sha256(String(value)),
    randomToken: (bytes = 32) => randomBytes(bytes).toString('base64url'),
    timingSafeEqualText: (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b,
    isOriginAllowed: (request, env, { requireOrigin = false } = {}) => {
      const origin = request.headers.get('origin');
      if (!origin) return !requireOrigin;
      return origin === ORIGIN || origin === 'https://www.socialagent.site';
    },
    getMotherRecord: async (env, identity) => {
      lookedUp.push(identity);
      return { identity };
    },
    issueMotherSession: async (record, env, identity) => {
      issued.push(identity);
      return { token: 'unit-test-jwt', cookie: 'session=unit-test-jwt; Path=/; HttpOnly' };
    },
  };
}

function postRequest(path, body, { origin = ORIGIN, cookie = '', headers = {} } = {}) {
  const requestHeaders = { 'content-type': 'application/json', ...headers };
  if (origin) requestHeaders.origin = origin;
  if (cookie) requestHeaders.cookie = cookie;
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body || {}),
  });
}

function flowCookieFrom(response) {
  const header = response.headers.get('set-cookie') || '';
  return header.split(';')[0];
}

function stubTelegramFetch() {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function requestLink(env, helpers, options = {}) {
  const response = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/request-link', {}, options),
    env,
    helpers,
  );
  const body = await response.json();
  return { response, body, cookie: flowCookieFrom(response) };
}

function webhookRequest(update, secret = WEBHOOK_SECRET) {
  return postRequest('/api/auth/telegram/webhook', update, {
    origin: null,
    headers: { 'x-telegram-bot-api-secret-token': secret },
  });
}

function startUpdate(chatId, startToken, firstName = 'Test') {
  return {
    message: {
      chat: { id: chatId, type: 'private' },
      from: { id: chatId, first_name: firstName },
      text: `/start ${startToken}`,
    },
  };
}

// ---------- request-link ----------

test('request-link returns a t.me deep link and a signed HttpOnly 5-minute cookie', async () => {
  const { env, flow } = makeEnv();
  const helpers = makeHelpers();

  const { response, body, cookie } = await requestLink(env, helpers);

  assert.equal(response.status, 200);
  assert.match(body.login_url, new RegExp(`^https://t\\.me/${BOT_USERNAME}\\?start=[A-Za-z0-9_-]{32,64}$`));
  assert.match(cookie, /^__Host-sa_tg_flow=[0-9a-f-]{36}\.[A-Za-z0-9_-]+$/);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(response.headers.get('set-cookie'), /Secure/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Lax/);
  assert.match(response.headers.get('set-cookie'), /Max-Age=300/);
  assert.equal(body.remaining_requests, 1);
  assert.ok(body.expires_at > Date.now());

  const startToken = new URL(body.login_url).searchParams.get('start');
  const challenge = flow.store.get(`telegram-login:challenge:${body.challenge_id}`);
  assert.equal(challenge.confirmed, false);
  assert.equal(challenge.telegramChatId, null);
  assert.equal(challenge.startHash, sha256(startToken), 'only the start-token hash is stored');
  assert.equal(flow.store.get(`telegram-login:start:${sha256(startToken)}`), body.challenge_id);
  assert.ok(!JSON.stringify([...flow.store.values()]).includes(startToken), 'raw start token is never stored');
});

test('request-link allows 2 links per cookie in 5 minutes and rejects the third', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();

  const first = await requestLink(env, helpers);
  const second = await requestLink(env, helpers, { cookie: first.cookie });
  const third = await requestLink(env, helpers, { cookie: first.cookie });

  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  assert.equal(third.response.status, 429);
  assert.equal(third.body.error, 'TELEGRAM_LOGIN_RATE_LIMITED');
  assert.ok(Number(third.response.headers.get('retry-after')) > 0);
});

test('request-link limits 10 requests per IP in 5 minutes', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();
  const headers = { 'cf-connecting-ip': '203.0.113.9' };

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const { response } = await requestLink(env, helpers, { headers });
    assert.equal(response.status, 200, `request ${attempt} must pass`);
  }
  const { response, body } = await requestLink(env, helpers, { headers });
  assert.equal(response.status, 429);
  assert.equal(body.error, 'TELEGRAM_LOGIN_IP_RATE_LIMITED');
});

test('request-link requires an allowed browser origin and configured env vars', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();

  const noOrigin = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/request-link', {}, { origin: null }),
    env,
    helpers,
  );
  assert.equal(noOrigin.status, 403);
  assert.equal((await noOrigin.json()).error, 'ORIGIN_NOT_ALLOWED');

  const evil = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/request-link', {}, { origin: 'https://evil.example' }),
    env,
    helpers,
  );
  assert.equal(evil.status, 403);

  const unconfigured = makeEnv({ TELEGRAM_AUTH_BOT_TOKEN: '', TELEGRAM_AUTH_BOT_USERNAME: '' });
  const notConfigured = await requestLink(unconfigured.env, helpers);
  assert.equal(notConfigured.response.status, 503);
  assert.equal(notConfigured.body.error, 'TELEGRAM_LOGIN_NOT_CONFIGURED');
});



// ---------- webhook ----------

test('webhook rejects a wrong secret and accepts the configured one', async () => {
  const { env, flow } = makeEnv();
  const helpers = makeHelpers();
  const telegram = stubTelegramFetch();
  try {
    const link = await requestLink(env, helpers);
    const startToken = new URL(link.body.login_url).searchParams.get('start');

    const rejected = await handleTelegramAuthRoute(
      webhookRequest(startUpdate(5550001, startToken), 'wrong-secret'),
      env,
      helpers,
    );
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).error, 'WEBHOOK_UNAUTHORIZED');

    const accepted = await handleTelegramAuthRoute(webhookRequest(startUpdate(5550001, startToken)), env, helpers);
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { ok: true });

    const challenge = flow.store.get(`telegram-login:challenge:${link.body.challenge_id}`);
    assert.equal(challenge.confirmed, true);
    assert.equal(challenge.telegramChatId, '5550001');
    assert.equal(challenge.telegramUserId, '5550001');
    assert.equal(challenge.telegramName, 'Test');
    assert.equal(flow.store.has(`telegram-login:start:${sha256(startToken)}`), false, 'start token is one-time');

    assert.equal(telegram.calls.length, 1);
    assert.match(telegram.calls[0].url, /^https:\/\/api\.telegram\.org\/bot/);
    assert.match(telegram.calls[0].url, /\/sendMessage$/);
    assert.ok(!telegram.calls[0].url.includes(WEBHOOK_SECRET), 'webhook secret is never sent to Telegram');
  } finally {
    telegram.restore();
  }
});

test('webhook ignores unknown start tokens, non-private chats and repeated /start', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();
  const telegram = stubTelegramFetch();
  try {
    const link = await requestLink(env, helpers);
    const startToken = new URL(link.body.login_url).searchParams.get('start');

    const unknown = await handleTelegramAuthRoute(
      webhookRequest(startUpdate(5550001, 'A'.repeat(43))),
      env,
      helpers,
    );
    assert.equal(unknown.status, 200);
    assert.match(JSON.parse(telegram.calls.at(-1).body).text, /expired or was already used/);

    const group = await handleTelegramAuthRoute(
      webhookRequest({ message: { chat: { id: -100123, type: 'group' }, from: { id: 1 }, text: `/start ${startToken}` } }),
      env,
      helpers,
    );
    assert.equal(group.status, 200);

    const first = await handleTelegramAuthRoute(webhookRequest(startUpdate(5550001, startToken)), env, helpers);
    assert.equal(first.status, 200);
    const replay = await handleTelegramAuthRoute(webhookRequest(startUpdate(5550001, startToken)), env, helpers);
    assert.equal(replay.status, 200);
    assert.match(JSON.parse(telegram.calls.at(-1).body).text, /expired or was already used/);
  } finally {
    telegram.restore();
  }
});

// ---------- verify ----------

test('verify is pending before the webhook and then issues a JWT for tg:<chat_id>', async () => {
  const { env, flow } = makeEnv();
  const helpers = makeHelpers();
  const telegram = stubTelegramFetch();
  try {
    const link = await requestLink(env, helpers);
    const startToken = new URL(link.body.login_url).searchParams.get('start');

    const pending = await handleTelegramAuthRoute(
      postRequest('/api/auth/telegram/verify', { challenge_id: link.body.challenge_id }, { cookie: link.cookie }),
      env,
      helpers,
    );
    assert.equal(pending.status, 200);
    assert.equal((await pending.json()).status, 'pending');
    assert.equal(helpers.issued.length, 0, 'no JWT before the Telegram confirmation');

    await handleTelegramAuthRoute(webhookRequest(startUpdate(5550001, startToken, 'Nadia')), env, helpers);

    const verified = await handleTelegramAuthRoute(
      postRequest('/api/auth/telegram/verify', { challenge_id: link.body.challenge_id }, { cookie: link.cookie }),
      env,
      helpers,
    );
    assert.equal(verified.status, 200);
    const body = await verified.json();
    assert.equal(body.status, 'verified');
    assert.equal(body.token, 'unit-test-jwt');
    assert.equal(body.token_type, 'Bearer');
    assert.deepEqual(body.user, {
      email: 'telegram-5550001@users.invalid',
      telegram_chat_id: '5550001',
    });

    assert.deepEqual(helpers.lookedUp[0], { email: 'telegram-5550001@users.invalid', telegramChatId: '5550001' });
    assert.deepEqual(helpers.issued[0], {
      email: 'telegram-5550001@users.invalid',
      telegramChatId: '5550001',
      telegramUserId: '5550001',
      telegramName: 'Nadia',
    });

    const cookies = verified.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => cookie.startsWith('session=unit-test-jwt')));
    assert.ok(cookies.some((cookie) => cookie.startsWith('__Host-sa_tg_flow=;') && cookie.includes('Max-Age=0')));

    assert.equal(flow.store.has(`telegram-login:challenge:${link.body.challenge_id}`), false, 'challenge is single use');

    const replay = await handleTelegramAuthRoute(
      postRequest('/api/auth/telegram/verify', { challenge_id: link.body.challenge_id }, { cookie: link.cookie }),
      env,
      helpers,
    );
    assert.equal(replay.status, 410);
    assert.equal(helpers.issued.length, 1, 'replay must not mint a second JWT');
  } finally {
    telegram.restore();
  }
});

test('verify rejects a challenge opened by a different browser cookie', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();

  const first = await requestLink(env, helpers);
  const second = await requestLink(env, helpers);
  assert.notEqual(first.cookie, second.cookie);

  const response = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/verify', { challenge_id: first.body.challenge_id }, { cookie: second.cookie }),
    env,
    helpers,
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'CHALLENGE_SESSION_MISMATCH');
  assert.equal(helpers.issued.length, 0);
});

test('verify requires the signed flow cookie and a valid challenge id', async () => {
  const { env } = makeEnv();
  const helpers = makeHelpers();

  const noCookie = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/verify', { challenge_id: '11111111-1111-1111-1111-111111111111' }),
    env,
    helpers,
  );
  assert.equal(noCookie.status, 401);
  assert.equal((await noCookie.json()).error, 'LOGIN_FLOW_EXPIRED');

  const link = await requestLink(env, helpers);
  const tampered = `${link.cookie.split('.')[0]}.tampered-signature`;
  const badCookie = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/verify', { challenge_id: link.body.challenge_id }, { cookie: tampered }),
    env,
    helpers,
  );
  assert.equal(badCookie.status, 401);

  const badId = await handleTelegramAuthRoute(
    postRequest('/api/auth/telegram/verify', { challenge_id: 'not-a-uuid' }, { cookie: link.cookie }),
    env,
    helpers,
  );
  assert.equal(badId.status, 400);
  assert.equal((await badId.json()).error, 'INVALID_CHALLENGE');
});

test('webhook trims secret/bot username whitespace and exposes safe tg_debug:last_webhook on pending verify', async () => {
  const kvStore = new Map();
  const brandKv = {
    async get(key) { return kvStore.has(key) ? kvStore.get(key).value : null; },
    async put(key, value, opts) { kvStore.set(key, { value, opts }); },
  };
  const { env } = makeEnv({
    BRAND_KV: brandKv,
    TELEGRAM_AUTH_BOT_USERNAME: '  @AgentofAuth_bot  ',
    TELEGRAM_WEBHOOK_SECRET: `  ${WEBHOOK_SECRET}  `,
  });
  const helpers = makeHelpers();
  const telegram = stubTelegramFetch();
  try {
    const link = await requestLink(env, helpers);
    assert.match(link.body.login_url, /^https:\/\/t\.me\/AgentofAuth_bot\?start=/);
    const startToken = new URL(link.body.login_url).searchParams.get('start');

    const bad = await handleTelegramAuthRoute(webhookRequest(startUpdate(5550002, startToken), 'wrong-secret'), env, helpers);
    assert.equal(bad.status, 403);
    const storedFail = JSON.parse(kvStore.get('tg_debug:last_webhook').value);
    assert.equal(storedFail.status, 403);
    assert.equal(storedFail.reason, '403_secret_mismatch');
    assert.equal(kvStore.get('tg_debug:last_webhook').opts?.expirationTtl, 3600);
    assert.ok(!JSON.stringify(storedFail).includes(WEBHOOK_SECRET));
    assert.ok(!JSON.stringify(storedFail).includes(startToken));

    const pending = await handleTelegramAuthRoute(
      postRequest('/api/auth/telegram/verify', { challenge_id: link.body.challenge_id }, { cookie: link.cookie }),
      env,
      helpers,
    );
    const pendingJson = await pending.json();
    assert.equal(pendingJson.status, 'pending');
    assert.equal(pendingJson.last_webhook_status, 403);
    assert.equal(pendingJson.last_webhook_reason, '403_secret_mismatch');
    assert.match(pendingJson.message, /webhook: 403 \(403_secret_mismatch\)/);

    const ok = await handleTelegramAuthRoute(
      webhookRequest(startUpdate(5550002, startToken), `  ${WEBHOOK_SECRET}  `),
      env,
      helpers,
    );
    assert.equal(ok.status, 200);
    const storedOk = JSON.parse(kvStore.get('tg_debug:last_webhook').value);
    assert.equal(storedOk.status, 200);
    assert.equal(storedOk.reason, '200_confirmed');
  } finally {
    telegram.restore();
  }
});

test('SuperAdmin /api/admin/telegram/* routes enforce auth, use fixed webhook URL, never leak secrets, and route through gateway-worker', async () => {
  const { readFileSync } = await import('node:fs');
  const authSrc = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const gatewaySrc = readFileSync(new URL('../gateway-worker/src/index.js', import.meta.url), 'utf8');
  const wranglerSrc = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const panelSrc = readFileSync(new URL('../../src/components/payment-hub/SuperAdminPanel.jsx', import.meta.url), 'utf8');
  const loginSrc = readFileSync(new URL('../../src/pages/EmailLogin.jsx', import.meta.url), 'utf8');
  const ncRoutesSrc = readFileSync(new URL('../src/nocode-auth/routes.js', import.meta.url), 'utf8');

  // Fixed outbound webhook URL & allowed_updates: ['message'] (no user-supplied URL -> SSRF-safe)
  assert.match(authSrc, /const FIXED_TELEGRAM_WEBHOOK_URL = 'https:\/\/socialagent\.site\/api\/auth\/telegram\/webhook'/);
  assert.match(authSrc, /export async function handleAdminTelegramStatus\(/);
  assert.match(authSrc, /export async function handleAdminTelegramRegisterWebhook\(/);
  assert.match(authSrc, /allowed_updates:\s*\['message'\]/);
  assert.match(authSrc, /url\.pathname === '\/api\/admin\/telegram\/status'/);
  assert.match(authSrc, /url\.pathname === '\/api\/admin\/telegram\/register-webhook'/);
  assert.match(authSrc, /sanitizeTelegramDiagText\(sanitizeTelegramDiagText\(/);

  // Gateway & wrangler mount /api/admin/telegram/* to authworker
  assert.match(gatewaySrc, /export function isAdminTelegramPath\(/);
  assert.match(gatewaySrc, /isAuthPath\(url\.pathname\) \|\| isAdminTelegramPath\(url\.pathname\)/);
  assert.match(wranglerSrc, /socialagent\.site\/api\/admin\/telegram\/\*/);

  // SuperAdminPanel health card buttons & pending webhook format in login UIs
  assert.match(panelSrc, /Telegram Login Health/);
  assert.match(panelSrc, /Check Telegram Webhook/);
  assert.match(panelSrc, /Fix \/ Register Telegram Webhook/);
  assert.match(loginSrc, /webhook:/);
  assert.match(ncRoutesSrc, /webhook: \$\{whStatus\} \(\$\{whReason\}\)/);

  // Both handlers must call requireMotherSuperAdmin before touching Telegram API
  const statusFn = authSrc.slice(authSrc.indexOf('export async function handleAdminTelegramStatus'));
  const regFn = authSrc.slice(authSrc.indexOf('export async function handleAdminTelegramRegisterWebhook'));
  assert.match(statusFn.slice(0, 220), /const check = await requireMotherSuperAdmin\(request, env\);/);
  assert.match(regFn.slice(0, 220), /const check = await requireMotherSuperAdmin\(request, env\);/);
});
