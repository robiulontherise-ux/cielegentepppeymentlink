// Telegram Login for the mother site (socialagent.site) — mounted by authworker
// BEFORE the global ALLOWED_ORIGINS gate, because the Telegram webhook is a
// server-to-server POST without an Origin header.
//
// Flow (follows the public `robiulontherise-ux/mecopay` reference implementation:
// `docs/telegram-login-flow.md` + `cloudflare/authworker/telegram-login-routes.js`)
// ------------------------------------------------------------------------------
// 1. POST /api/auth/telegram/request-link
//      - creates (or reuses) a signed, HttpOnly flow cookie,
//      - stores a 5-minute challenge in the Durable Object,
//      - returns `login_url` = https://t.me/<bot>?start=<one-time token>.
//      - limits: 2 links / 5 minutes per cookie, 10 requests / 5 minutes per IP.
// 2. POST /api/auth/telegram/webhook
//      - verifies `X-Telegram-Bot-Api-Secret-Token` against TELEGRAM_WEBHOOK_SECRET,
//      - consumes the one-time start token and stores `telegram_chat_id` on the challenge.
// 3. POST /api/auth/telegram/verify
//      - the user clicks "Verify and sign in" (no polling, no WebSocket),
//      - `pending` until the webhook confirmed, then the challenge is consumed once
//        and a normal HS256 session JWT is issued for the `tg:<chat_id>` client.
//
// Telegram never shares a verified email, so the identity uses a synthetic
// `telegram-<id>@users.invalid` address and is NEVER auto-merged with an email account.
// The bot token, webhook secret and JWT_Secret never reach the browser, Neon, the
// Android app or a No-Code Client Worker.

import { syntheticTelegramEmail } from '../account-keys.js';

const FLOW_COOKIE = '__Host-sa_tg_flow';
const FLOW_TTL_SECONDS = 5 * 60;
const COOKIE_MAX_REQUESTS = 2;
const IP_MAX_REQUESTS = 10;
const FLOW_OBJECT_NAME = 'telegram-login-flow';
const SESSION_SIGNATURE_CONTEXT = 'telegram-login-session:v1';
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOT_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const START_TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([A-Za-z0-9_-]{32,64}))?$/;

const encoder = new TextEncoder();

function base64UrlFromBytes(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

function buildFlowCookie(value, maxAge = FLOW_TTL_SECONDS) {
  return `${FLOW_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function buildJsonResponse(payload, status, cookies) {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    pragma: 'no-cache',
  });
  for (const cookie of cookies || []) {
    if (typeof cookie === 'string' && cookie) headers.append('set-cookie', cookie);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

async function signFlowSession(jwtSecret, sessionId) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(jwtSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${SESSION_SIGNATURE_CONTEXT}:${sessionId}`));
  return base64UrlFromBytes(new Uint8Array(signature));
}

async function readFlowSessionDiagnostic(request, env, helpers) {
  const raw = readCookie(request, FLOW_COOKIE);
  if (!raw) return { sessionId: null, reason: 'cookie_missing' };
  const separator = raw.lastIndexOf('.');
  if (separator < 1) return { sessionId: null, reason: 'cookie_invalid' };
  const sessionId = raw.slice(0, separator);
  if (!SESSION_ID_RE.test(sessionId)) return { sessionId: null, reason: 'cookie_invalid' };
  if (typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) return { sessionId: null, reason: 'secret_missing' };
  const expected = await signFlowSession(env.JWT_Secret, sessionId);
  return helpers.timingSafeEqualText(raw.slice(separator + 1), expected)
    ? { sessionId, reason: 'ok' }
    : { sessionId: null, reason: 'cookie_invalid' };
}

async function readFlowSession(request, env, helpers) {
  return (await readFlowSessionDiagnostic(request, env, helpers)).sessionId;
}

async function createFlowSession(request, env, helpers) {
  const existing = await readFlowSession(request, env, helpers);
  if (existing) return { sessionId: existing, cookie: null };
  const sessionId = crypto.randomUUID();
  const signature = await signFlowSession(env.JWT_Secret, sessionId);
  return { sessionId, cookie: buildFlowCookie(`${sessionId}.${signature}`) };
}

function getFlowStore(env) {
  const binding = env.AUTH_VERIFY_OBJECT;
  if (!binding) throw new Error('AUTH_VERIFY_OBJECT binding is not configured.');
  return binding.get(binding.idFromName(FLOW_OBJECT_NAME));
}

const challengeKey = (challengeId) => `telegram-login:challenge:${challengeId}`;
const startKey = (startHash) => `telegram-login:start:${startHash}`;
const activeKey = (sessionId) => `telegram-login:active:${sessionId}`;
const ipRateKey = (ipHash) => `telegram-login:rate:ip:${ipHash}`;
const cookieRateKey = (sessionId) => `telegram-login:rate:cookie:${sessionId}`;

const LAST_WEBHOOK_DEBUG_KEY = 'tg_debug:last_webhook';
const LAST_WEBHOOK_TTL_SECONDS = 3600;

async function recordLastWebhook(env, status, reason) {
  if (!env?.BRAND_KV || typeof env.BRAND_KV.put !== 'function') return;
  try {
    await env.BRAND_KV.put(
      LAST_WEBHOOK_DEBUG_KEY,
      JSON.stringify({ at: new Date().toISOString(), status: Number(status) || 0, reason: String(reason || '').slice(0, 64) }),
      { expirationTtl: LAST_WEBHOOK_TTL_SECONDS },
    );
  } catch {
    // Debug logging must never break the webhook or leak errors.
  }
}

export async function readLastTelegramWebhookDebug(env) {
  if (!env?.BRAND_KV || typeof env.BRAND_KV.get !== 'function') return null;
  try {
    const raw = await env.BRAND_KV.get(LAST_WEBHOOK_DEBUG_KEY);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return null;
    const status = Number(parsed.status) || 0;
    const reason = String(parsed.reason || '').slice(0, 64);
    const at = typeof parsed.at === 'string' ? parsed.at.slice(0, 40) : '';
    if (!status && !reason) return null;
    return { status, reason, at };
  } catch {
    return null;
  }
}

function telegramConfig(env) {
  const botToken = typeof env.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  const botUsername = typeof env.TELEGRAM_AUTH_BOT_USERNAME === 'string'
    ? env.TELEGRAM_AUTH_BOT_USERNAME.trim().replace(/^@+/, '').trim()
    : '';
  const webhookSecret = typeof env.TELEGRAM_WEBHOOK_SECRET === 'string' ? env.TELEGRAM_WEBHOOK_SECRET.trim() : '';
  return { botToken, botUsername, webhookSecret };
}

async function callTelegramApi(env, method, payload) {
  const { botToken } = telegramConfig(env);
  if (!botToken) throw new Error('TELEGRAM_AUTH_BOT_TOKEN is not configured.');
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
    await callTelegramApi(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
  } catch {
    console.warn('[telegram-login] confirmation message could not be sent');
  }
}

function isAllowedBrowserOrigin(request, env, helpers) {
  if (!request.headers.get('origin')) return false;
  return helpers.isOriginAllowed(request, env, { requireOrigin: true });
}

function parseChallenge(value) {
  if (!value || typeof value !== 'object') return null;
  return value;
}

function rateLimitedResponse(payload, retryAfterSeconds, cookies) {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'retry-after': String(retryAfterSeconds),
  });
  for (const cookie of cookies || []) {
    if (typeof cookie === 'string' && cookie) headers.append('set-cookie', cookie);
  }
  return new Response(JSON.stringify(payload), { status: 429, headers });
}

// ---------- POST /api/auth/telegram/request-link ----------

async function handleRequestLink(request, env, helpers) {
  if (!isAllowedBrowserOrigin(request, env, helpers)) {
    return helpers.json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' }, 403);
  }
  const { botToken, botUsername } = telegramConfig(env);
  const missing = [];
  if (!botToken) missing.push('TELEGRAM_AUTH_BOT_TOKEN');
  if (!botUsername) missing.push('TELEGRAM_AUTH_BOT_USERNAME');
  if (!env.AUTH_VERIFY_OBJECT) missing.push('AUTH_VERIFY_OBJECT');
  if (typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) missing.push('JWT_Secret');
  if (missing.length > 0) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_LOGIN_NOT_CONFIGURED',
      missing,
      message: `Telegram login is not configured (missing: ${missing.join(', ')}).`,
    }, 503);
  }
  if (!BOT_USERNAME_RE.test(botUsername)) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_AUTH_BOT_USERNAME_INVALID',
      message: 'Telegram login bot username (TELEGRAM_AUTH_BOT_USERNAME) is invalid.',
    }, 503);
  }

  const flow = await createFlowSession(request, env, helpers);
  const cookies = flow.cookie ? [flow.cookie] : [];

  const clientIp = (request.headers.get('cf-connecting-ip') || '').trim();
  if (clientIp) {
    const ipHash = await helpers.hashText(`telegram-login-ip:v1:${clientIp}`);
    const ipRate = await getFlowStore(env).consumeRateLimit(ipRateKey(ipHash), IP_MAX_REQUESTS, FLOW_TTL_SECONDS * 1000);
    if (!ipRate.allowed) {
      return rateLimitedResponse({
        ok: false,
        error: 'TELEGRAM_LOGIN_IP_RATE_LIMITED',
        retry_after_seconds: ipRate.retryAfterSeconds,
        message: 'Too many Telegram login requests from this network. Please wait five minutes.',
      }, ipRate.retryAfterSeconds, cookies);
    }
  }

  const store = getFlowStore(env);
  const cookieRate = await store.consumeRateLimit(cookieRateKey(flow.sessionId), COOKIE_MAX_REQUESTS, FLOW_TTL_SECONDS * 1000);
  if (!cookieRate.allowed) {
    return rateLimitedResponse({
      ok: false,
      error: 'TELEGRAM_LOGIN_RATE_LIMITED',
      retry_after_seconds: cookieRate.retryAfterSeconds,
      message: 'You can request up to two Telegram login links in five minutes.',
    }, cookieRate.retryAfterSeconds, cookies);
  }

  // A new link invalidates the previous active challenge for this cookie.
  const activeKeyName = activeKey(flow.sessionId);
  const previous = parseChallenge(await store.kvGet(activeKeyName));
  if (previous?.challengeId && previous?.startHash) {
    await store.kvDelete(challengeKey(previous.challengeId));
    await store.kvDelete(startKey(previous.startHash));
  }

  const now = Date.now();
  const challengeId = crypto.randomUUID();
  const startToken = helpers.randomToken(32);
  const startHash = await helpers.hashText(startToken);
  const challenge = {
    challengeId,
    sessionId: flow.sessionId,
    startHash,
    createdAt: now,
    expiresAt: now + FLOW_TTL_SECONDS * 1000,
    confirmed: false,
    telegramUserId: null,
    telegramName: null,
    telegramChatId: null,
  };
  await store.kvPut(challengeKey(challengeId), challenge);
  await store.kvPut(startKey(startHash), challengeId);
  await store.kvPut(activeKeyName, { challengeId, startHash });

  return buildJsonResponse({
    ok: true,
    challenge_id: challengeId,
    login_url: `https://t.me/${botUsername}?start=${startToken}`,
    expires_at: challenge.expiresAt,
    remaining_requests: Math.max(0, COOKIE_MAX_REQUESTS - cookieRate.count),
  }, 200, cookies);
}

// ---------- POST /api/auth/telegram/webhook ----------

async function handleWebhook(request, env, helpers) {
  const { botToken, webhookSecret } = telegramConfig(env);
  const missing = [];
  if (!botToken) missing.push('TELEGRAM_AUTH_BOT_TOKEN');
  if (!webhookSecret) missing.push('TELEGRAM_WEBHOOK_SECRET');
  if (missing.length > 0) {
    await recordLastWebhook(env, 503, '503_missing_env');
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_LOGIN_NOT_CONFIGURED',
      missing,
      message: `Telegram webhook is not configured (missing: ${missing.join(', ')}).`,
    }, 503);
  }
  const suppliedSecret = (request.headers.get('x-telegram-bot-api-secret-token') || '').trim();
  if (!helpers.timingSafeEqualText(suppliedSecret, webhookSecret)) {
    await recordLastWebhook(env, 403, '403_secret_mismatch');
    return helpers.json({ ok: false, error: 'WEBHOOK_UNAUTHORIZED' }, 403);
  }

  const update = await helpers.readJson(request);
  const message = update?.message;
  if (
    !message
    || message.chat?.type !== 'private'
    || !Number.isSafeInteger(message.chat.id)
    || message.chat.id <= 0
    || !Number.isSafeInteger(message.from?.id)
    || message.from.id <= 0
    || typeof message.text !== 'string'
  ) {
    await recordLastWebhook(env, 200, '200_non_private');
    return helpers.json({ ok: true });
  }

  const match = message.text.trim().match(START_COMMAND_RE);
  if (!match) {
    await recordLastWebhook(env, 200, '200_not_start');
    return helpers.json({ ok: true });
  }

  const chatId = message.chat.id;
  const startToken = match[1];
  if (!startToken || !START_TOKEN_RE.test(startToken)) {
    await recordLastWebhook(env, 200, '200_token_missing');
    await replyToTelegram(env, chatId, 'To sign in, open Telegram from the Social Agent login page and tap Start.');
    return helpers.json({ ok: true });
  }

  const store = getFlowStore(env);
  const startHash = await helpers.hashText(startToken);
  const startKeyName = startKey(startHash);
  const challengeId = await store.kvGet(startKeyName);
  if (typeof challengeId !== 'string' || !challengeId) {
    await recordLastWebhook(env, 200, '200_token_expired');
    await replyToTelegram(env, chatId, 'This Social Agent login link has expired or was already used. Request a new link in your browser.');
    return helpers.json({ ok: true });
  }

  const challenge = parseChallenge(await store.kvGet(challengeKey(challengeId)));
  if (!challenge || challenge.expiresAt <= Date.now()) {
    await store.kvDelete(startKeyName);
    await recordLastWebhook(env, 200, '200_token_expired');
    await replyToTelegram(env, chatId, 'This Social Agent login link has expired. Request a new link in your browser.');
    return helpers.json({ ok: true });
  }
  if (challenge.confirmed) {
    await recordLastWebhook(env, 200, '200_already_used');
    await replyToTelegram(env, chatId, 'Telegram is already confirmed. Return to your browser and click Verify and sign in.');
    return helpers.json({ ok: true });
  }

  // One-time start token: a second /start for the same link is ignored.
  const claimedChallengeId = await store.kvTake(startKeyName);
  if (claimedChallengeId !== challengeId) {
    await recordLastWebhook(env, 200, '200_already_used');
    return helpers.json({ ok: true });
  }

  const telegramUserId = String(message.from.id);
  const telegramName = [message.from.first_name, message.from.last_name]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ')
    .slice(0, 120)
    || (typeof message.from.username === 'string' ? message.from.username.slice(0, 120) : `Telegram user ${telegramUserId}`);

  await store.kvPut(challengeKey(challengeId), {
    ...challenge,
    confirmed: true,
    telegramUserId,
    telegramChatId: String(chatId),
    telegramName,
    confirmedAt: Date.now(),
  });
  await recordLastWebhook(env, 200, '200_confirmed');
  await replyToTelegram(env, chatId, 'Telegram confirmed. Return to your browser and click “Verify and sign in”. This request expires in five minutes.');
  return helpers.json({ ok: true });
}



// ---------- POST /api/auth/telegram/verify ----------

async function handleVerify(request, env, helpers) {
  if (!isAllowedBrowserOrigin(request, env, helpers)) {
    return helpers.json({ ok: false, state: 'origin_not_allowed', error: 'ORIGIN_NOT_ALLOWED' }, 403);
  }
  const flowAuth = await readFlowSessionDiagnostic(request, env, helpers);
  const sessionId = flowAuth.sessionId;
  if (!sessionId) {
    const state = flowAuth.reason === 'cookie_missing' ? 'cookie_missing' : flowAuth.reason;
    return helpers.json({
      ok: false,
      status: 'expired',
      state,
      error: 'LOGIN_FLOW_EXPIRED',
      message: `Request a new Telegram login link. [state: ${state}]`,
    }, 401);
  }

  const body = await helpers.readJson(request);
  const challengeId = typeof body.challenge_id === 'string' ? body.challenge_id.trim() : '';
  if (!SESSION_ID_RE.test(challengeId)) {
    return helpers.json({ ok: false, state: 'invalid_challenge', error: 'INVALID_CHALLENGE' }, 400);
  }

  const store = getFlowStore(env);
  const challenge = parseChallenge(await store.kvGet(challengeKey(challengeId)));
  if (!challenge) {
    return helpers.json({
      ok: false,
      status: 'expired',
      state: 'not_found',
      error: 'CHALLENGE_EXPIRED',
      message: 'The Telegram login request was not found. Please request a new one. [state: not_found]',
    }, 410);
  }
  if (challenge.expiresAt <= Date.now()) {
    return helpers.json({
      ok: false,
      status: 'expired',
      state: 'expired',
      error: 'CHALLENGE_EXPIRED',
      message: 'The Telegram login link expired. Please request a new one. [state: expired]',
    }, 410);
  }
  if (challenge.sessionId !== sessionId) {
    return helpers.json({
      ok: false,
      state: 'session_mismatch',
      error: 'CHALLENGE_SESSION_MISMATCH',
      message: 'This Telegram login request does not match your browser session. [state: session_mismatch]',
    }, 403);
  }
  if (challenge.scope === 'nocode') {
    return helpers.json({
      ok: false,
      state: 'wrong_scope',
      error: 'CHALLENGE_SCOPE_MISMATCH',
      message: 'This Telegram login request belongs to a different login page. [state: wrong_scope]',
    }, 403);
  }
  if (!challenge.confirmed || !challenge.telegramUserId || !challenge.telegramChatId) {
    const lastWebhook = await readLastTelegramWebhookDebug(env);
    const whStatus = lastWebhook?.status ? String(lastWebhook.status) : 'none';
    const whReason = lastWebhook?.reason || 'no_webhook_hit_yet';
    const diagState = `pending, webhook: ${whStatus} (${whReason})`;
    return helpers.json({
      ok: true,
      status: 'pending',
      state: 'pending',
      ...(lastWebhook?.status ? { last_webhook_status: lastWebhook.status } : {}),
      ...(lastWebhook?.reason ? { last_webhook_reason: lastWebhook.reason } : {}),
      message: `Not confirmed yet — open the Telegram bot, tap Start, then click Verify & Sign In again. [state: ${diagState}]`,
    }, 200);
  }

  // Single use: a replayed verify always sees an empty challenge.
  const consumed = parseChallenge(await store.kvTake(challengeKey(challengeId)));
  if (
    !consumed
    || consumed.sessionId !== sessionId
    || consumed.scope === 'nocode'
    || !consumed.confirmed
    || !consumed.telegramChatId
  ) {
    return helpers.json({
      ok: false,
      status: 'expired',
      state: 'already_used',
      error: 'CHALLENGE_ALREADY_USED',
      message: 'This Telegram login link was already used. Please request a new one. [state: already_used]',
    }, 410);
  }
  const activeKeyName = activeKey(sessionId);
  const active = parseChallenge(await store.kvGet(activeKeyName));
  if (active?.challengeId === challengeId) await store.kvDelete(activeKeyName);

  const chatId = String(consumed.telegramChatId);
  const email = syntheticTelegramEmail(chatId);
  const record = await helpers.getMotherRecord(env, { email, telegramChatId: chatId });
  const session = await helpers.issueMotherSession(record, env, {
    email,
    telegramChatId: chatId,
    telegramUserId: String(consumed.telegramUserId),
    telegramName: String(consumed.telegramName || ''),
  });

  return buildJsonResponse({
    ok: true,
    status: 'verified',
    state: 'verified',
    token: session.token,
    token_type: 'Bearer',
    user: { email, telegram_chat_id: chatId },
  }, 200, [session.cookie, buildFlowCookie('', 0)]);
}

// ---------- Router ----------

export async function handleTelegramAuthRoute(request, env, helpers) {
  const url = new URL(request.url);
  if (request.method !== 'POST') {
    return helpers.json({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  }
  if (url.pathname === '/api/auth/telegram/request-link') return handleRequestLink(request, env, helpers);
  if (url.pathname === '/api/auth/telegram/webhook') return handleWebhook(request, env, helpers);
  if (url.pathname === '/api/auth/telegram/verify') return handleVerify(request, env, helpers);
  return helpers.json({ ok: false, error: 'NOT_FOUND' }, 404);
}
