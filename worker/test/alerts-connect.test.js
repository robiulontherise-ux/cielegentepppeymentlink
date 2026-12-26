// "Connect Telegram for Service Alert" — one-click deep link + Alert Bot webhook.
//
// Covers: JWT requirement, the 5-minute one-time `link_<token>` deep link, the real
// numeric chat.id capture, saving in the client's DO + KV `client:{id}:contact`
// without losing the email/login chat id, and the `Connected: @username` status.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { handleAlertRoute } from '../src/alerts/routes.js';

const ORIGIN = 'https://socialagent.site';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const BOT_TOKEN = '987654:unit-test-alert-bot-token';
const BOT_USERNAME = 'SocialAgentAlertBot';
const WEBHOOK_SECRET = 'unit-test-alert-webhook-secret';
const CLIENT_ID = '1b2c3d4e-0000-4000-8000-000000000001';
const EMAIL = 'owner@example.com';
const NOTE = 'এমন Telegram অ্যাকাউন্ট কানেক্ট করুন যেটা সবসময় আপনার সাথে থাকে।';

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

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); return true; },
    async delete(key) { store.delete(key); return true; },
  };
}

function makeMotherRecord(user = {}) {
  const state = { user: { profileId: CLIENT_ID, email: EMAIL, ...user }, saves: [] };
  return {
    state,
    async getUser() { return state.user; },
    async saveAlertTelegramChatId(chatId, username) {
      state.saves.push({ chatId, username });
      state.user = {
        ...state.user,
        alertTelegramChatId: String(chatId),
        alertTelegramUsername: String(username || ''),
        alertTelegramChatIdUpdatedAt: Date.now(),
      };
    },
  };
}

function makeEnv({ kv = makeKv(), flow = makeFlowStore(), overrides = {} } = {}) {
  return {
    kv,
    flow,
    env: {
      AUTH_VERIFY_OBJECT: { idFromName: (name) => name, get: () => flow },
      SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
      JWT_Secret: JWT_SECRET,
      TELEGRAM_ALERT_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_ALERT_BOT_USERNAME: BOT_USERNAME,
      TELEGRAM_ALERT_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ALLOWED_ORIGINS: ORIGIN,
      ...overrides,
    },
  };
}

function makeHelpers({ record, authenticated = true } = {}) {
  return {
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
    isOriginAllowed: (request) => (request.headers.get('origin') || '') === ORIGIN,
    getAuthenticatedSession: async () => (authenticated
      ? { payload: { sub: EMAIL, client_id: CLIENT_ID }, record }
      : null),
    getMotherRecord: async () => record,
  };
}

function post(path, body, { headers = {}, origin = ORIGIN } = {}) {
  const requestHeaders = { 'content-type': 'application/json', ...headers };
  if (origin) requestHeaders.origin = origin;
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body || {}),
  });
}

function get(path, { headers = {} } = {}) {
  return new Request(`${ORIGIN}${path}`, { headers });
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

async function createLink(env, helpers) {
  const response = await handleAlertRoute(post('/api/alerts/telegram/connect-link', {}), env, helpers);
  return { response, body: await response.json() };
}

function startPayloadFrom(connectUrl) {
  const url = new URL(connectUrl);
  assert.equal(url.hostname, 't.me');
  assert.equal(url.pathname, `/${BOT_USERNAME}`);
  return url.searchParams.get('start');
}

test('connect-link requires a dashboard session', async () => {
  const { env } = makeEnv();
  const response = await handleAlertRoute(
    post('/api/alerts/telegram/connect-link', {}),
    env,
    makeHelpers({ authenticated: false }),
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'UNAUTHORIZED');
});

test('connect-link returns the 5-minute one-time t.me deep link with the exact note', async () => {
  const { env } = makeEnv();
  const { response, body } = await createLink(env, makeHelpers({ record: makeMotherRecord() }));
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.bot_username, BOT_USERNAME);
  assert.equal(body.note, NOTE);
  assert.equal(body.expires_in_seconds, 300);
  const payload = startPayloadFrom(body.connect_url);
  assert.match(payload, /^link_[A-Za-z0-9_-]{32,64}$/);
  assert.ok(body.expires_at > Date.now());
});

test('connect-link is 503 when the Alert Bot is not configured', async () => {
  const { env } = makeEnv({ overrides: { TELEGRAM_ALERT_BOT_TOKEN: '', TELEGRAM_ALERT_BOT_USERNAME: '' } });
  const { response, body } = await createLink(env, makeHelpers({ record: makeMotherRecord() }));
  assert.equal(response.status, 503);
  assert.equal(body.error, 'ALERT_BOT_NOT_CONFIGURED');
});

test('the webhook rejects a request without the Alert Bot secret header', async () => {
  const { env } = makeEnv();
  const response = await handleAlertRoute(
    post('/api/alerts/telegram/webhook', {
      message: { chat: { id: 5550001, type: 'private' }, text: '/start link_x' },
    }),
    env,
    makeHelpers({ record: makeMotherRecord() }),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'WEBHOOK_UNAUTHORIZED');
});

test('the Alert Bot /start link_<token> saves chat.id + username in the DO and the KV contact', async () => {
  const kv = makeKv({
    [`client:${CLIENT_ID}:contact`]: JSON.stringify({
      client_id: CLIENT_ID,
      email: EMAIL,
      telegram_chat_id: '9990002',
      hmac_secret: 'never-touch-me',
    }),
  });
  const record = makeMotherRecord();
  const { env } = makeEnv({ kv });
  const helpers = makeHelpers({ record });
  const telegram = stubTelegramFetch();
  try {
    const { body } = await createLink(env, helpers);
    const payload = startPayloadFrom(body.connect_url);

    const webhook = await handleAlertRoute(
      post('/api/alerts/telegram/webhook', {
        update_id: 1,
        message: {
          message_id: 10,
          text: `/start ${payload}`,
          chat: { id: 5550001, type: 'private' },
          from: { id: 5550001, username: 'always_on', first_name: 'Owner' },
        },
      }, { headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET }, origin: null }),
      env,
      helpers,
    );
    assert.equal(webhook.status, 200);
    const result = await webhook.json();
    assert.equal(result.ok, true);
    assert.equal(result.connected, true);

    // 1) the client's Durable Object
    assert.deepEqual(record.state.saves, [{ chatId: '5550001', username: 'always_on' }]);

    // 2) the KV contact record, without losing the email / login chat id
    const contact = JSON.parse(kv.store.get(`client:${CLIENT_ID}:contact`));
    assert.equal(contact.alert_telegram_chat_id, '5550001');
    assert.equal(contact.alert_telegram_username, 'always_on');
    assert.equal(contact.email, EMAIL);
    assert.equal(contact.telegram_chat_id, '9990002');
    assert.equal(contact.hmac_secret, 'never-touch-me');
    assert.ok(contact.alert_telegram_updated_at);

    // The bot confirms inside Telegram.
    assert.equal(telegram.calls.length, 1);
    assert.match(telegram.calls[0].url, /sendMessage$/);
  } finally {
    telegram.restore();
  }
});

test('the one-time start token cannot be replayed', async () => {
  const record = makeMotherRecord();
  const { env } = makeEnv();
  const helpers = makeHelpers({ record });
  const telegram = stubTelegramFetch();
  try {
    const { body } = await createLink(env, helpers);
    const payload = startPayloadFrom(body.connect_url);
    const message = {
      message_id: 10,
      text: `/start ${payload}`,
      chat: { id: 5550001, type: 'private' },
      from: { id: 5550001, username: 'always_on' },
    };
    const first = await handleAlertRoute(
      post('/api/alerts/telegram/webhook', { message }, { headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET }, origin: null }),
      env,
      helpers,
    );
    assert.equal((await first.json()).connected, true);

    const replay = await handleAlertRoute(
      post('/api/alerts/telegram/webhook', { message }, { headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET }, origin: null }),
      env,
      helpers,
    );
    const replayBody = await replay.json();
    assert.equal(replayBody.connected, false);
    assert.equal(replayBody.reason, 'expired');
    assert.equal(record.state.saves.length, 1);
  } finally {
    telegram.restore();
  }
});

test('the status endpoint reports `Connected: @username` and the effective tier', async () => {
  const record = makeMotherRecord();
  const { env } = makeEnv();
  const helpers = makeHelpers({ record });

  const before = await handleAlertRoute(get('/api/alerts/telegram/status'), env, helpers);
  assert.equal(before.status, 200);
  const beforeBody = await before.json();
  assert.equal(beforeBody.connected, false);
  assert.equal(beforeBody.status_text, 'Not connected');
  assert.equal(beforeBody.tier, 'email');
  assert.equal(beforeBody.note, NOTE);

  await record.saveAlertTelegramChatId('5550001', 'always_on');

  const after = await handleAlertRoute(get('/api/alerts/telegram/status'), env, helpers);
  const afterBody = await after.json();
  assert.equal(afterBody.connected, true);
  assert.equal(afterBody.status_text, 'Connected: @always_on');
  assert.equal(afterBody.tier, 'profile_telegram');
  assert.equal(afterBody.chat_id_masked, '••••0001');
});

test('the status endpoint falls back to the KV contact when the DO has no alert chat id', async () => {
  const kv = makeKv({
    [`client:${CLIENT_ID}:contact`]: JSON.stringify({
      client_id: CLIENT_ID,
      email: EMAIL,
      alert_telegram_chat_id: '7770004',
      alert_telegram_username: 'kv_user',
      alert_telegram_updated_at: new Date().toISOString(),
    }),
  });
  const { env } = makeEnv({ kv });
  const response = await handleAlertRoute(
    get('/api/alerts/telegram/status'),
    env,
    makeHelpers({ record: makeMotherRecord() }),
  );
  const body = await response.json();
  assert.equal(body.connected, true);
  assert.equal(body.status_text, 'Connected: @kv_user');
  assert.equal(body.tier, 'profile_telegram');
});

test('the status endpoint requires a session', async () => {
  const { env } = makeEnv();
  const response = await handleAlertRoute(
    get('/api/alerts/telegram/status'),
    env,
    makeHelpers({ authenticated: false }),
  );
  assert.equal(response.status, 401);
});


