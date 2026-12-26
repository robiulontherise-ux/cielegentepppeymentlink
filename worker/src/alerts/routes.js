// Service-alert Telegram connection ("Connect Telegram for Service Alert").
//
// Flow
// ----
// 1. POST /api/alerts/telegram/connect-link   (dashboard JWT required)
//      - 5-minute one-time token in the `telegram-alert-flow` Durable Object,
//      - returns `https://t.me/<TELEGRAM_ALERT_BOT_USERNAME>?start=link_<token>`.
// 2. POST /api/alerts/telegram/webhook        (Telegram -> Worker, secret header)
//      - reads the REAL numeric `message.chat.id` + `@username`,
//      - consumes the one-time token,
//      - saves `alert_telegram_chat_id` in the client's Durable Object AND in
//        KV `client:{client_id}:contact` (read-modify-write, nothing is lost).
// 3. GET  /api/alerts/telegram/status         (dashboard JWT required)
//      - `Connected: @username` / `Not connected` + the effective fallback tier.
//
// The Alert Bot is a SEPARATE bot from the Telegram login bot: it uses
// `TELEGRAM_ALERT_BOT_TOKEN` / `TELEGRAM_ALERT_BOT_USERNAME` and its own
// `TELEGRAM_ALERT_WEBHOOK_SECRET`. Token values never reach the browser.

import { readClientContact, updateClientContact } from '../mother-client/kv-sync.js';
import {
  alertBotUsername,
  alertStatusText,
  maskChatId,
  normalizeAlertEmail,
  normalizeAlertUsername,
  normalizeChatId,
  resolveAlertTarget,
} from '../../shared/alertTarget.js';

const ALERT_FLOW_OBJECT = 'telegram-alert-flow';
const ALERT_TTL_SECONDS = 5 * 60;
const ALERT_MAX_LINKS = 5;
const ALERT_NOTE = 'এমন Telegram অ্যাকাউন্ট কানেক্ট করুন যেটা সবসময় আপনার সাথে থাকে।';
const BOT_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const START_PAYLOAD_RE = /^link_[A-Za-z0-9_-]{32,64}$/;
const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?\s+(link_[A-Za-z0-9_-]{32,64})$/;

function alertConfig(env) {
  const botToken = typeof env?.TELEGRAM_ALERT_BOT_TOKEN === 'string' ? env.TELEGRAM_ALERT_BOT_TOKEN.trim() : '';
  const webhookSecret = typeof env?.TELEGRAM_ALERT_WEBHOOK_SECRET === 'string'
    ? env.TELEGRAM_ALERT_WEBHOOK_SECRET.trim()
    : (typeof env?.TELEGRAM_WEBHOOK_SECRET === 'string' ? env.TELEGRAM_WEBHOOK_SECRET.trim() : '');
  return { botToken, botUsername: alertBotUsername(env), webhookSecret };
}

function getAlertStore(env) {
  const binding = env?.AUTH_VERIFY_OBJECT;
  if (!binding) throw new Error('AUTH_VERIFY_OBJECT binding is not configured.');
  return binding.get(binding.idFromName(ALERT_FLOW_OBJECT));
}

const challengeKey = (id) => `alert:challenge:${id}`;
const startKey = (hash) => `alert:start:${hash}`;
const activeKey = (clientId) => `alert:active:${clientId}`;
const rateKey = (clientId) => `alert:rate:${clientId}`;

async function callTelegram(env, method, payload) {
  const { botToken } = alertConfig(env);
  if (!botToken) throw new Error('TELEGRAM_ALERT_BOT_TOKEN is not configured.');
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(`Telegram ${method} failed`);
  return result.result;
}

async function replyToTelegram(env, chatId, text) {
  try {
    await callTelegram(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
  } catch {
    // The confirmation message is best-effort; the connection itself is saved.
  }
}

function clientIdOf(auth, user) {
  const fromToken = typeof auth?.payload?.client_id === 'string' ? auth.payload.client_id.trim() : '';
  if (fromToken) return fromToken;
  return user?.profileId ? String(user.profileId).trim() : '';
}

// Saves the Alert Bot chat id in the client's Durable Object AND the KV contact
// record. Both are attempted: whichever succeeds makes the alert deliverable.
async function saveAlertChatId(env, helpers, { clientId, email, chatId, username }) {
  const numeric = normalizeChatId(chatId);
  if (!numeric) return { ok: false, do: false, kv: false };
  let doSaved = false;
  try {
    const record = await helpers.getMotherRecord(env, { email });
    if (record && typeof record.saveAlertTelegramChatId === 'function') {
      await record.saveAlertTelegramChatId(numeric, username);
      doSaved = true;
    }
  } catch {
    doSaved = false;
  }
  const kvSaved = await updateClientContact(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, clientId, {
    alert_telegram_chat_id: numeric,
    alert_telegram_username: normalizeAlertUsername(username),
  });
  return { ok: doSaved || kvSaved, do: doSaved, kv: kvSaved };
}

// ---------- POST /api/alerts/telegram/connect-link ----------

async function handleConnectLink(request, env, helpers) {
  const origin = request.headers.get('origin');
  if (origin && !helpers.isOriginAllowed(request, env, { requireOrigin: true })) {
    return helpers.json({ ok: false, error: 'ORIGIN_NOT_ALLOWED', message: 'Requests from this origin are not allowed.' }, 403);
  }

  const auth = await helpers.getAuthenticatedSession(request, env);
  if (!auth) return helpers.json({ ok: false, error: 'UNAUTHORIZED', message: 'Not authenticated.' }, 401);

  const { botToken, botUsername } = alertConfig(env);
  if (!botToken || !botUsername || !BOT_USERNAME_RE.test(botUsername)) {
    return helpers.json({
      ok: false,
      error: 'ALERT_BOT_NOT_CONFIGURED',
      message: 'The Telegram alert bot is not configured yet.',
    }, 503);
  }

  const user = await auth.record.getUser();
  const clientId = clientIdOf(auth, user);
  if (!clientId) {
    return helpers.json({
      ok: false,
      error: 'PROFILE_NOT_READY',
      message: 'Your profile is not ready yet. Sign in again and retry.',
    }, 409);
  }

  const store = getAlertStore(env);
  const rate = await store.consumeRateLimit(rateKey(clientId), ALERT_MAX_LINKS, ALERT_TTL_SECONDS * 1000);
  if (!rate.allowed) {
    return helpers.json({
      ok: false,
      error: 'ALERT_LINK_RATE_LIMITED',
      retry_after_seconds: rate.retryAfterSeconds,
      message: 'Too many connect links. Please wait five minutes.',
    }, 429);
  }

  // One active link per client: a new one invalidates the previous challenge.
  const activeKeyName = activeKey(clientId);
  const previous = await store.kvGet(activeKeyName);
  if (previous?.challengeId) {
    await store.kvDelete(challengeKey(previous.challengeId));
    if (previous.startHash) await store.kvDelete(startKey(previous.startHash));
  }

  const now = Date.now();
  const challengeId = crypto.randomUUID();
  const startToken = helpers.randomToken(32);
  const startPayload = `link_${startToken}`;
  if (!START_PAYLOAD_RE.test(startPayload)) {
    return helpers.json({ ok: false, error: 'TOKEN_GENERATION_FAILED' }, 500);
  }
  const startHash = await helpers.hashText(startPayload);
  const challenge = {
    challengeId,
    clientId,
    email: normalizeAlertEmail(auth.payload?.sub),
    startHash,
    createdAt: now,
    expiresAt: now + ALERT_TTL_SECONDS * 1000,
    status: 'pending',
    chatId: '',
    username: '',
    connectedAt: 0,
  };
  await store.kvPut(challengeKey(challengeId), challenge);
  await store.kvPut(startKey(startHash), challengeId);
  await store.kvPut(activeKeyName, { challengeId, startHash });

  return helpers.json({
    ok: true,
    challenge_id: challengeId,
    bot_username: botUsername,
    connect_url: `https://t.me/${botUsername}?start=${startPayload}`,
    expires_at: challenge.expiresAt,
    expires_in_seconds: ALERT_TTL_SECONDS,
    note: ALERT_NOTE,
    remaining_requests: Math.max(0, ALERT_MAX_LINKS - rate.count),
  }, 200);
}

// ---------- POST /api/alerts/telegram/webhook ----------

async function handleWebhook(request, env, helpers) {
  const { botToken, webhookSecret } = alertConfig(env);
  if (!botToken || !webhookSecret) {
    return helpers.json({ ok: false, error: 'ALERT_BOT_NOT_CONFIGURED' }, 503);
  }
  const supplied = request.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!helpers.timingSafeEqualText(supplied, webhookSecret)) {
    return helpers.json({ ok: false, error: 'WEBHOOK_UNAUTHORIZED' }, 403);
  }

  const update = await helpers.readJson(request);
  const message = update?.message;
  if (
    !message
    || message.chat?.type !== 'private'
    || !Number.isSafeInteger(message.chat.id)
    || message.chat.id <= 0
    || typeof message.text !== 'string'
  ) {
    return helpers.json({ ok: true });
  }

  const match = message.text.trim().match(START_COMMAND_RE);
  if (!match) {
    await replyToTelegram(env, message.chat.id, 'Open Profile → Brand and tap “Connect Telegram for Service Alert” to connect this account.');
    return helpers.json({ ok: true });
  }

  const chatId = message.chat.id;
  const username = typeof message.from?.username === 'string' ? message.from.username : '';
  const store = getAlertStore(env);
  const startHash = await helpers.hashText(match[1]);

  // One-time token: a replayed /start sees an empty key and is ignored.
  const challengeId = await store.kvTake(startKey(startHash));
  if (typeof challengeId !== 'string' || !challengeId) {
    await replyToTelegram(env, chatId, 'This connect link has expired or was already used. Generate a new one from Profile → Brand.');
    return helpers.json({ ok: true, connected: false, reason: 'expired' });
  }

  const challenge = await store.kvGet(challengeKey(challengeId));
  if (!challenge || Number(challenge.expiresAt) <= Date.now()) {
    await store.kvDelete(challengeKey(challengeId));
    await replyToTelegram(env, chatId, 'This connect link has expired. Generate a new one from Profile → Brand.');
    return helpers.json({ ok: true, connected: false, reason: 'expired' });
  }

  const saved = await saveAlertChatId(env, helpers, {
    clientId: challenge.clientId,
    email: challenge.email,
    chatId: String(chatId),
    username,
  });

  await store.kvPut(challengeKey(challengeId), {
    ...challenge,
    status: saved.ok ? 'connected' : 'failed',
    chatId: String(chatId),
    username: normalizeAlertUsername(username),
    connectedAt: Date.now(),
  });
  await store.kvDelete(activeKey(challenge.clientId));

  await replyToTelegram(
    env,
    chatId,
    saved.ok
      ? '✅ Connected. Service expiry, low-stock and order alerts will arrive in this Telegram account.'
      : '⚠️ The link was valid but the connection could not be saved. Please try again from Profile → Brand.',
  );
  return helpers.json({ ok: true, connected: saved.ok, saved });
}

// ---------- GET /api/alerts/telegram/status ----------

async function handleStatus(request, env, helpers) {
  const auth = await helpers.getAuthenticatedSession(request, env);
  if (!auth) return helpers.json({ ok: false, error: 'UNAUTHORIZED', message: 'Not authenticated.' }, 401);

  const user = await auth.record.getUser();
  const clientId = clientIdOf(auth, user);
  const email = normalizeAlertEmail(auth.payload?.sub);

  let chatId = normalizeChatId(user?.alertTelegramChatId);
  let username = normalizeAlertUsername(user?.alertTelegramUsername);
  let updatedAt = Number(user?.alertTelegramChatIdUpdatedAt) || 0;

  // KV is the second copy; the DO is authoritative but either one is enough.
  if ((!chatId || !username) && clientId) {
    const contact = await readClientContact(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, clientId);
    chatId = chatId || normalizeChatId(contact?.alert_telegram_chat_id);
    username = username || normalizeAlertUsername(contact?.alert_telegram_username);
    if (!updatedAt) updatedAt = Date.parse(contact?.alert_telegram_updated_at || '') || 0;
  }

  // The effective delivery target for billing / low-stock / order alerts.
  const target = resolveAlertTarget({
    alert_telegram_chat_id: chatId,
    alert_telegram_username: username,
    telegram_chat_id: normalizeChatId(user?.telegramChatId),
    email,
  }, env);

  return helpers.json({
    ok: true,
    connected: Boolean(chatId),
    status_text: alertStatusText({ chatId, username }),
    username,
    chat_id: chatId,
    chat_id_masked: maskChatId(chatId),
    tier: target.tier,
    channel: target.channel,
    email_fallback: email,
    login_telegram_connected: Boolean(normalizeChatId(user?.telegramChatId)),
    updated_at: updatedAt,
    bot_username: alertBotUsername(env),
    note: ALERT_NOTE,
  }, 200);
}

// ---------- Router ----------

export async function handleAlertRoute(request, env, helpers) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'POST' && url.pathname === '/api/alerts/telegram/connect-link') {
    return handleConnectLink(request, env, helpers);
  }
  if (method === 'POST' && url.pathname === '/api/alerts/telegram/webhook') {
    return handleWebhook(request, env, helpers);
  }
  if (method === 'GET' && url.pathname === '/api/alerts/telegram/status') {
    return handleStatus(request, env, helpers);
  }
  return helpers.json({ ok: false, error: 'NOT_FOUND' }, 404);
}

export default handleAlertRoute;



