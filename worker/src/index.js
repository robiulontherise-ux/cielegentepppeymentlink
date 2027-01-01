import { DurableObject } from 'cloudflare:workers';
import { handleBrandRoutes, listBrands } from './brand.js';
import { handleNoCodeAuthRoute } from './nocode-auth/routes.js';
import { handleTelegramAuthRoute, readLastTelegramWebhookDebug } from './telegram-login/routes.js';
import { handleAlertRoute } from './alerts/routes.js';
import { handleAppRoutes } from './app/routes.js';
import { listDeviceRules } from './app/devices.js';
import { defaultSmsRules, readSmsRules } from '../shared/smsRules.js';
import {
  isTelegramChatId,
  motherEmailKey,
  motherKeyForPayload,
  motherLegacyEmailKey,
  motherTelegramKey,
} from './account-keys.js';
import { isHmacSecret } from './mother-client/secret.js';
import { clientEndpoints } from './mother-client/endpoints.js';
import { ensureMotherIdentity, regenerateMotherHmacSecret } from './mother-client/identity.js';
import { mirrorClientIdentity } from './mother-client/kv-sync.js';
import { rotateProfileSecret, upsertProfileIdentity, withNeonClient } from './mother-client/neon.js';
import { buildOtpLoginEmail } from '../shared/emailTemplates.js';

// No-Code customer accounts live in their own SQLite Durable Object. It is re-exported
// from the entry module (required for the `NOCODE_AUTH_OBJECT` binding) and shares
// nothing with `AuthVerifyObject`, so the mother-site `/api/auth/*` flow is untouched.
export { NoCodeAuthObject } from './nocode-auth/object.js';


const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const SETUP_TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_LOGIN_ATTEMPTS = 8;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
// Cloudflare Workers Web Crypto rejects PBKDF2 iteration counts above 10,000.
const PBKDF2_ITERATIONS = 10000;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const JWT_ISSUER = 'social-agent';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROFILE_PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const TELEGRAM_COUNTRIES = {
  BD: { name: 'Bangladesh', dialCode: '+880' },
  PK: { name: 'Pakistan', dialCode: '+92' },
  IN: { name: 'India', dialCode: '+91' },
  NP: { name: 'Nepal', dialCode: '+977' },
  LK: { name: 'Sri Lanka', dialCode: '+94' },
  MY: { name: 'Malaysia', dialCode: '+60' },
  VN: { name: 'Vietnam', dialCode: '+84' },
  PH: { name: 'Philippines', dialCode: '+63' },
  ID: { name: 'Indonesia', dialCode: '+62' },
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function getAllowedOrigins(request, env) {
  const allowed = new Set();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    // ignore invalid request URL
  }
  if (typeof env.ALLOWED_ORIGINS === 'string') {
    for (const raw of env.ALLOWED_ORIGINS.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try {
        allowed.add(new URL(candidate).origin);
      } catch {
        // ignore malformed origin entry
      }
    }
  }
  return allowed;
}

function isOriginAllowed(request, env, { requireOrigin = false } = {}) {
  const origin = request.headers.get('origin');
  if (!origin) return !requireOrigin;
  try {
    const normalized = new URL(origin).origin;
    return getAllowedOrigins(request, env).has(normalized);
  } catch {
    return false;
  }
}

function isSameOriginOrCustomHeader(request, env) {
  if (request.headers.get('x-requested-with') && isOriginAllowed(request, env)) return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  return isOriginAllowed(request, env, { requireOrigin: true });
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeText(text) {
  return base64UrlEncodeBytes(new TextEncoder().encode(text));
}

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const encoder = new TextEncoder();
  return timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));
}

function randomCode() {
  const buf = new Uint32Array(1);
  const limit = 4_294_000_000;
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return String(buf[0] % 1_000_000).padStart(6, '0');
    }
  }
}

function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncodeBytes(bytes);
}

async function hashText(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

async function derivePasswordHash(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hashPassword(password) {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const hash = await derivePasswordHash(password, saltBytes, PBKDF2_ITERATIONS);
  return {
    salt: bytesToHex(saltBytes),
    saltEncoding: 'hex',
    iterations: PBKDF2_ITERATIONS,
    hash,
  };
}

async function verifyPassword(password, user) {
  if (!user?.passwordHash || !user?.passwordSalt) return false;
  const iterations = Number(user.passwordIterations) || PBKDF2_ITERATIONS;
  const saltBytes = user.passwordSaltEncoding === 'hex'
    ? hexToBytes(user.passwordSalt)
    : new TextEncoder().encode(String(user.passwordSalt));
  if (!saltBytes) return false;
  const computed = await derivePasswordHash(password, saltBytes, iterations);
  return timingSafeEqualText(user.passwordHash, computed);
}

async function importJwtKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('JWT_Secret must be configured with at least 32 characters.');
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function signJwt(payload, secret) {
  const key = await importJwtKey(secret);
  const headerSegment = base64UrlEncodeText(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadSegment = base64UrlEncodeText(JSON.stringify(payload));
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
}

async function verifyJwt(token, secret) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, sigSegment] = parts;
  const headerBytes = base64UrlDecodeToBytes(headerSegment);
  const payloadBytes = base64UrlDecodeToBytes(payloadSegment);
  const sigBytes = base64UrlDecodeToBytes(sigSegment);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes));
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }

  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;
  const key = await importJwtKey(secret);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  if (!timingSafeEqualBytes(sigBytes, new Uint8Array(expectedSig))) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload?.iss !== JWT_ISSUER ||
    typeof payload?.sub !== 'string' ||
    !EMAIL_RE.test(payload.sub) ||
    typeof payload?.jti !== 'string' ||
    typeof payload?.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    return null;
  }
  return payload;
}

function buildSessionCookie(token, maxAge = SESSION_TTL_SECONDS) {
  return `session=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;
}

function extractToken(request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, fromCookie: false };
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('session=')) {
      const value = trimmed.slice('session='.length).trim();
      if (value) return { token: value, fromCookie: true };
    }
  }
  return { token: null, fromCookie: false };
}

async function getMotherRecord(env, { email = '', telegramChatId = '' } = {}) {
  const binding = env.AUTH_VERIFY_OBJECT;
  if (!binding) throw new Error('AUTH_VERIFY_OBJECT binding is not configured.');

  const chatId = String(telegramChatId ?? '').trim();
  if (isTelegramChatId(chatId)) {
    return binding.get(binding.idFromName(motherTelegramKey(chatId)));
  }

  const normalized = normalizeEmail(email);
  const canonical = binding.get(binding.idFromName(motherEmailKey(normalized)));
  const legacyKey = motherLegacyEmailKey(normalized);
  if (!legacyKey) return canonical;

  // Accounts created before the `email:<email>` key format keep their legacy
  // object (so no session, OTP or password is lost). New accounts always land on
  // the canonical key.
  try {
    if (await canonical.getUser()) return canonical;
    const legacy = binding.get(binding.idFromName(legacyKey));
    if (await legacy.getUser()) return legacy;
  } catch (error) {
    console.warn('mother account key lookup failed', error?.message || 'unknown');
  }
  return canonical;
}

function syncMotherProfile(env) {
  return (payload) => upsertProfileIdentity(env, payload);
}

async function issueJwtSession(record, email, clientId, env, extraClaims = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const jti = crypto.randomUUID();
  const exp = nowSec + SESSION_TTL_SECONDS;
  const token = await signJwt(
    {
      sub: email,
      email,
      client_id: clientId,
      iss: JWT_ISSUER,
      iat: nowSec,
      exp,
      jti,
      ...extraClaims,
    },
    env.JWT_Secret,
  );
  await record.storeSession(await hashText(jti), exp * 1000);
  return { token, cookie: buildSessionCookie(token) };
}

// First login only: generates/stores the client `hmac_secret` in the Durable
// Object and mirrors it (plus `telegram_chat_id` for Telegram logins) to Neon.
// Every later login is served from the Durable Object without touching Neon.
async function issueMotherSession(record, env, {
  email,
  telegramChatId = '',
  telegramUserId = '',
  telegramName = '',
}) {
  const chatId = String(telegramChatId ?? '').trim();
  const identity = await ensureMotherIdentity({
    record,
    email,
    telegramChatId: chatId,
    syncProfile: syncMotherProfile(env),
    onSyncError: (error) => console.error('mother identity sync failed', error?.message || 'unknown'),
  });

  const extraClaims = {};
  if (chatId) {
    extraClaims.telegram_chat_id = chatId;
    extraClaims.auth_provider = 'telegram';
    if (telegramUserId) extraClaims.telegram_user_id = String(telegramUserId);
    if (telegramName) extraClaims.telegram_name = String(telegramName).slice(0, 120);
  }

  const { token, cookie } = await issueJwtSession(record, email, identity.profileId, env, extraClaims);
  // Mirror the client's own signing key so ClientMfsObject can seed itself before the
  // Android app's first request (first login + every Telegram chat-id change).
  await mirrorClientIdentity(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, {
    clientId: identity.profileId,
    email,
    hmacSecret: identity.hmacSecret,
    telegramChatId: chatId,
  }).catch(() => false);
  return { token, cookie, profileId: identity.profileId, hmacSecret: identity.hmacSecret };
}

async function sendCode(env, email, code, intent) {
  const from = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';
  if (!env.EMAIL || !EMAIL_RE.test(from)) {
    throw new Error('Email Service binding or EMAIL_FROM is not configured.');
  }
  // Professional HTML card: "Social Agent (socialagent.site)" in subject + header,
  // a big `user-select: all` code box, a 10-minute expiry and a security note.
  // No marketing / service list, so Gmail keeps it out of Promotions.
  const message = buildOtpLoginEmail({
    code,
    hostname: 'socialagent.site',
    brandName: 'Social Agent',
    ttlMinutes: Math.round(OTP_TTL_MS / 60000),
    intent: normalizeIntent(intent),
    motherSite: true,
  });

  await env.EMAIL.send({
    from: { email: from, name: 'Social Agent' },
    to: email,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

function normalizeIntent(value) {
  if (value === 'signup') return 'signup';
  if (value === 'reset') return 'reset';
  return 'signin';
}

async function requestCode(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const intent = normalizeIntent(body.intent);
  if (!EMAIL_RE.test(email)) return json({ message: 'Enter a valid email address.' }, 400);

  const record = await getMotherRecord(env, { email });
  const user = await record.getUser();

  if (intent === 'signup' && user?.passwordHash) {
    return json(
      { message: 'An account already exists for this email. Please sign in.', code: 'ACCOUNT_EXISTS' },
      409,
    );
  }
  if (intent === 'reset' && !user?.passwordHash) {
    // Return a generic success response to avoid exposing account existence on password reset.
    return json({ ok: true });
  }
  if (intent === 'signin' && !user?.passwordHash) {
    return json({ message: 'No Social Agent account was found for this email.' }, 404);
  }

  const existingOtp = await record.getOtp();
  const now = Date.now();
  if (existingOtp?.lastSentAt && now - existingOtp.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - existingOtp.lastSentAt)) / 1000);
    return json(
      { message: `Please wait ${waitSeconds} seconds before requesting another code.` },
      429,
      { 'retry-after': String(waitSeconds) },
    );
  }

  const code = randomCode();
  await record.saveOtp({
    codeHash: await hashText(code),
    intent,
    attempts: 0,
    lastSentAt: now,
    expiresAt: now + OTP_TTL_MS,
  });
  try {
    await sendCode(env, email, code, intent);
  } catch (error) {
    await record.clearOtp();
    throw error;
  }
  return json({ ok: true });
}

async function verifyCode(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const intent = normalizeIntent(body.intent);
  if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
    return json({ message: 'The email or verification code is invalid.' }, 400);
  }

  const record = await getMotherRecord(env, { email });
  const otp = await record.getOtp();
  if (!otp || otp.expiresAt < Date.now() || otp.intent !== intent) {
    await record.clearOtp();
    return json({ message: 'The verification code is invalid or expired.' }, 400);
  }

  const submittedHash = await hashText(code);
  if (!timingSafeEqualText(otp.codeHash, submittedHash)) {
    const attempts = (otp.attempts || 0) + 1;
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await record.clearOtp();
      return json({ message: 'Too many invalid attempts. Please request a new code.' }, 429);
    }
    await record.saveOtp({ ...otp, attempts });
    return json({ message: 'The verification code is invalid or expired.' }, 400);
  }

  await record.clearOtp();

  if (intent === 'signup') {
    const existing = await record.getUser();
    if (existing?.passwordHash) {
      return json(
        { message: 'An account already exists for this email. Please sign in.', code: 'ACCOUNT_EXISTS' },
        409,
      );
    }
    await record.markEmailVerified(email);
    const setupToken = randomToken(32);
    await record.saveSetupToken({
      tokenHash: await hashText(setupToken),
      purpose: 'signup',
      expiresAt: Date.now() + SETUP_TOKEN_TTL_MS,
    });
    return json({ ok: true, needsPassword: true, setupToken });
  }

  if (intent === 'reset') {
    const existing = await record.getUser();
    if (!existing?.passwordHash) {
      return json({ message: 'The verification code is invalid or expired.' }, 400);
    }
    const setupToken = randomToken(32);
    await record.saveSetupToken({
      tokenHash: await hashText(setupToken),
      purpose: 'reset',
      expiresAt: Date.now() + SETUP_TOKEN_TTL_MS,
    });
    return json({ ok: true, needsPassword: true, setupToken });
  }

  const user = await record.getUser();
  if (!user?.passwordHash) return json({ message: 'Complete sign up before signing in.' }, 409);
  await importJwtKey(env.JWT_Secret);
  const { token, cookie } = await issueMotherSession(record, env, { email });
  return json({ ok: true, user: { email }, token }, 200, { 'set-cookie': cookie });
}

async function loginWithPassword(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!EMAIL_RE.test(email) || !password) {
    return json({ message: 'Enter your email address and password.' }, 400);
  }

  const record = await getMotherRecord(env, { email });
  const loginState = await record.getLoginState();
  if (loginState?.lockedUntil && loginState.lockedUntil > Date.now()) {
    return json({ message: 'Too many failed attempts. Please try again later or reset your password.' }, 429);
  }

  const user = await record.getUser();
  const valid = await verifyPassword(password, user);
  if (!valid) {
    const attempts = (loginState?.attempts || 0) + 1;
    const lockedUntil = attempts >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOGIN_LOCK_MS : 0;
    await record.saveLoginState({ attempts: lockedUntil ? 0 : attempts, lockedUntil });
    return json({ message: 'Invalid email or password.' }, 401);
  }

  await importJwtKey(env.JWT_Secret);
  await record.clearLoginState();
  const { token, cookie } = await issueMotherSession(record, env, { email });
  return json({ ok: true, user: { email }, token }, 200, { 'set-cookie': cookie });
}

async function setPassword(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
  const setupToken = typeof body.setupToken === 'string' ? body.setupToken.trim() : '';
  const intent = body.intent === 'reset' ? 'reset' : 'signup';

  if (!EMAIL_RE.test(email) || password.length < 8) {
    return json({ message: 'Use a valid email and a password with at least 8 characters.' }, 400);
  }
  if (password !== confirmPassword) {
    return json({ message: 'Passwords do not match. Please enter the same password twice.' }, 400);
  }
  if (!setupToken) {
    return json({ message: 'Verify your email before setting a password.' }, 403);
  }

  const record = await getMotherRecord(env, { email });
  const user = await record.getUser();

  if (intent === 'signup') {
    if (!user?.emailVerifiedAt) {
      return json({ message: 'Verify your email before setting a password.' }, 403);
    }
    if (user.passwordHash) {
      return json(
        { message: 'An account already exists for this email. Please sign in.', code: 'ACCOUNT_EXISTS' },
        409,
      );
    }
  } else if (!user?.passwordHash) {
    return json({ message: 'No Social Agent account was found for this email.' }, 404);
  }

  const setup = await record.getSetupToken();
  const setupHash = await hashText(setupToken);
  const setupTokenValid = Boolean(
    setup
    && setup.purpose === intent
    && setup.expiresAt >= Date.now()
    && timingSafeEqualText(setup.tokenHash, setupHash)
  );
  if (
    !setupTokenValid
  ) {
    console.error('set-password rejected setup token', {
      email,
      intent,
      hasSetupToken: Boolean(setup),
      purposeMatches: Boolean(setup?.purpose === intent),
      expired: Boolean(setup?.expiresAt && setup.expiresAt < Date.now()),
      emailVerified: Boolean(user?.emailVerifiedAt),
    });
    return json({ message: 'Your email verification session is invalid or expired. Request a new verification code and try again.', code: 'SETUP_TOKEN_INVALID' }, 403);
  }

  await importJwtKey(env.JWT_Secret);
  const { salt, saltEncoding, iterations, hash } = await hashPassword(password);
  await record.savePassword({
    passwordHash: hash,
    passwordSalt: salt,
    passwordSaltEncoding: saltEncoding,
    passwordIterations: iterations,
  });
  await record.clearSetupToken();
  await record.clearLoginState();
  if (intent === 'reset') {
    // Invalidate all previously issued sessions after a password reset.
    await record.clearAllSessions();
  }
  // Persist the password before resolving the external Neon profile. A temporary
  // Hyperdrive/Neon failure must not turn a successful signup into a lost account.
  const { token, cookie } = await issueMotherSession(record, env, { email });
  return json({ ok: true, user: { email }, token }, 200, { 'set-cookie': cookie });
}

async function getAuthenticatedSession(request, env) {
  const { token } = extractToken(request);
  if (!token) return null;
  const payload = await verifyJwt(token, env.JWT_Secret);
  if (!payload) return null;
  const record = await getMotherRecord(env, {
    email: payload.sub,
    telegramChatId: payload.telegram_chat_id,
  });
  const session = await record.getSession(await hashText(payload.jti));
  if (!session || session.expiresAt < Date.now()) return null;
  return { payload, record };
}

async function isMotherSuperAdmin(env, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  try {
    const row = await withNeonClient(env, async (client) => {
      const result = await client.query(
        'SELECT is_super_admin FROM public.profiles WHERE LOWER(email) = LOWER($1) LIMIT 1',
        [normalized],
      );
      return result?.rows?.[0] || null;
    });
    return row?.is_super_admin === true;
  } catch {
    return false;
  }
}

async function requireMotherSuperAdmin(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return { error: json({ ok: false, error: 'unauthorized', message: 'Not authenticated.' }, 401) };
  const email = normalizeEmail(auth.payload?.sub);
  const superAdmin = await isMotherSuperAdmin(env, email);
  if (!superAdmin) {
    return { error: json({ ok: false, error: 'super_admin_required', message: 'Only a Super Admin can access Telegram diagnostics.' }, 403) };
  }
  return { auth, email };
}

function sanitizeTelegramDiagText(raw, secretToken = '') {
  let out = typeof raw === 'string' ? raw : '';
  if (secretToken && out.includes(secretToken)) out = out.split(secretToken).join('[redacted]');
  return out.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[redacted]').slice(0, 300);
}

async function handleAdminTelegramDebug(request, env) {
  const check = await requireMotherSuperAdmin(request, env);
  if (check.error) return check.error;
  const lastWebhook = await readLastTelegramWebhookDebug(env);
  const token = typeof env?.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  const botUsername = typeof env?.TELEGRAM_AUTH_BOT_USERNAME === 'string' ? env.TELEGRAM_AUTH_BOT_USERNAME.replace(/^@+/, '').trim() : '';
  const webhookSecret = typeof env?.TELEGRAM_WEBHOOK_SECRET === 'string' ? env.TELEGRAM_WEBHOOK_SECRET.trim() : '';
  return json({
    ok: true,
    last_webhook: lastWebhook || null,
    bot_username_set: Boolean(botUsername),
    token_set: Boolean(token),
    webhook_secret_set: Boolean(webhookSecret),
  });
}

async function handleAdminTelegramWebhookInfo(request, env) {
  const check = await requireMotherSuperAdmin(request, env);
  if (check.error) return check.error;
  const token = typeof env?.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  if (!token) {
    return json({ ok: false, error: 'missing_bot_token', message: 'TELEGRAM_AUTH_BOT_TOKEN is not configured.' }, 503);
  }
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)) {
    return json({ ok: false, error: 'invalid_bot_token_format', message: 'TELEGRAM_AUTH_BOT_TOKEN format is invalid.' }, 503);
  }
  let upstream;
  try {
    upstream = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    return json({
      ok: false,
      error: 'telegram_unreachable',
      message: sanitizeTelegramDiagText(error?.message || 'Unable to reach Telegram API.', token),
    }, 502);
  }
  let payload = null;
  try {
    payload = await upstream.json();
  } catch {
    payload = null;
  }
  if (!upstream.ok || !payload || payload.ok !== true || !payload.result) {
    return json({
      ok: false,
      error: 'telegram_api_error',
      status: upstream.status,
      description: sanitizeTelegramDiagText(payload?.description || 'Telegram getWebhookInfo failed.', token),
    }, 502);
  }
  const info = payload.result;
  return json({
    ok: true,
    url: sanitizeTelegramDiagText(info.url || '', token),
    pending_update_count: Number.isFinite(Number(info.pending_update_count)) ? Number(info.pending_update_count) : 0,
    last_error_message: sanitizeTelegramDiagText(info.last_error_message || '', token),
    last_error_date: Number.isFinite(Number(info.last_error_date)) ? Number(info.last_error_date) : null,
  });
}

const FIXED_TELEGRAM_WEBHOOK_URL = 'https://socialagent.site/api/auth/telegram/webhook';

async function fetchTelegramWebhookInfoSafe(token, webhookSecret = '') {
  const upstream = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, {
    method: 'GET',
    headers: { accept: 'application/json' },
  });
  const payload = await upstream.json().catch(() => null);
  if (!upstream.ok || !payload || payload.ok !== true || !payload.result) {
    const rawDesc = payload?.description || 'Telegram getWebhookInfo failed.';
    return {
      ok: false,
      status: upstream.status,
      error: 'telegram_api_error',
      description: sanitizeTelegramDiagText(sanitizeTelegramDiagText(rawDesc, token), webhookSecret),
    };
  }
  const info = payload.result;
  return {
    ok: true,
    webhook_url: sanitizeTelegramDiagText(sanitizeTelegramDiagText(info.url || '', token), webhookSecret),
    pending_update_count: Number.isFinite(Number(info.pending_update_count)) ? Number(info.pending_update_count) : 0,
    last_error_message: sanitizeTelegramDiagText(sanitizeTelegramDiagText(info.last_error_message || '', token), webhookSecret),
    last_error_date: Number.isFinite(Number(info.last_error_date)) ? Number(info.last_error_date) : null,
  };
}

export async function handleAdminTelegramStatus(request, env) {
  const check = await requireMotherSuperAdmin(request, env);
  if (check.error) return check.error;
  const token = typeof env?.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  const botUsername = typeof env?.TELEGRAM_AUTH_BOT_USERNAME === 'string'
    ? env.TELEGRAM_AUTH_BOT_USERNAME.trim().replace(/^@+/, '').trim()
    : '';
  const webhookSecret = typeof env?.TELEGRAM_WEBHOOK_SECRET === 'string' ? env.TELEGRAM_WEBHOOK_SECRET.trim() : '';
  const lastWebhook = await readLastTelegramWebhookDebug(env);

  if (!token) {
    return json({
      ok: false,
      error: 'missing_bot_token',
      bot_username: botUsername,
      token_set: false,
      webhook_secret_set: Boolean(webhookSecret),
      webhook_url: '',
      pending_update_count: 0,
      last_error_message: 'TELEGRAM_AUTH_BOT_TOKEN is not configured.',
      last_error_date: null,
      last_webhook: lastWebhook || null,
    }, 503);
  }
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)) {
    return json({
      ok: false,
      error: 'invalid_bot_token_format',
      bot_username: botUsername,
      token_set: true,
      webhook_secret_set: Boolean(webhookSecret),
      webhook_url: '',
      pending_update_count: 0,
      last_error_message: 'TELEGRAM_AUTH_BOT_TOKEN format is invalid.',
      last_error_date: null,
      last_webhook: lastWebhook || null,
    }, 503);
  }

  try {
    const info = await fetchTelegramWebhookInfoSafe(token, webhookSecret);
    if (!info.ok) {
      return json({
        ok: false,
        error: info.error,
        bot_username: botUsername,
        token_set: true,
        webhook_secret_set: Boolean(webhookSecret),
        webhook_url: '',
        pending_update_count: 0,
        last_error_message: info.description,
        last_error_date: null,
        last_webhook: lastWebhook || null,
      }, 502);
    }
    return json({
      ok: true,
      bot_username: botUsername,
      token_set: true,
      webhook_secret_set: Boolean(webhookSecret),
      webhook_url: info.webhook_url,
      pending_update_count: info.pending_update_count,
      last_error_message: info.last_error_message,
      last_error_date: info.last_error_date,
      last_webhook: lastWebhook || null,
    });
  } catch (error) {
    return json({
      ok: false,
      error: 'telegram_unreachable',
      bot_username: botUsername,
      token_set: true,
      webhook_secret_set: Boolean(webhookSecret),
      webhook_url: '',
      pending_update_count: 0,
      last_error_message: sanitizeTelegramDiagText(sanitizeTelegramDiagText(error?.message || 'Unable to reach Telegram API.', token), webhookSecret),
      last_error_date: null,
      last_webhook: lastWebhook || null,
    }, 502);
  }
}

export async function handleAdminTelegramRegisterWebhook(request, env) {
  const check = await requireMotherSuperAdmin(request, env);
  if (check.error) return check.error;
  const token = typeof env?.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  const botUsername = typeof env?.TELEGRAM_AUTH_BOT_USERNAME === 'string'
    ? env.TELEGRAM_AUTH_BOT_USERNAME.trim().replace(/^@+/, '').trim()
    : '';
  const webhookSecret = typeof env?.TELEGRAM_WEBHOOK_SECRET === 'string' ? env.TELEGRAM_WEBHOOK_SECRET.trim() : '';
  const lastWebhook = await readLastTelegramWebhookDebug(env);

  if (!token) {
    return json({ ok: false, error: 'missing_bot_token', message: 'TELEGRAM_AUTH_BOT_TOKEN is not configured.' }, 503);
  }
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)) {
    return json({ ok: false, error: 'invalid_bot_token_format', message: 'TELEGRAM_AUTH_BOT_TOKEN format is invalid.' }, 503);
  }
  if (!webhookSecret) {
    return json({ ok: false, error: 'missing_webhook_secret', message: 'TELEGRAM_WEBHOOK_SECRET is not configured.' }, 503);
  }

  let setPayload = null;
  let setUpstream;
  try {
    setUpstream = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        url: FIXED_TELEGRAM_WEBHOOK_URL,
        secret_token: webhookSecret,
        allowed_updates: ['message'],
      }),
    });
    setPayload = await setUpstream.json().catch(() => null);
  } catch (error) {
    return json({
      ok: false,
      error: 'telegram_unreachable',
      description: sanitizeTelegramDiagText(sanitizeTelegramDiagText(error?.message || 'Unable to reach Telegram API.', token), webhookSecret),
      webhook_url: FIXED_TELEGRAM_WEBHOOK_URL,
    }, 502);
  }

  const description = sanitizeTelegramDiagText(
    sanitizeTelegramDiagText(setPayload?.description || (setPayload?.ok ? 'Webhook was set' : 'Telegram setWebhook failed.'), token),
    webhookSecret,
  );
  if (!setUpstream.ok || !setPayload || setPayload.ok !== true) {
    return json({
      ok: false,
      error: 'telegram_set_webhook_failed',
      status: setUpstream.status,
      description,
      webhook_url: FIXED_TELEGRAM_WEBHOOK_URL,
    }, 502);
  }

  let info = {
    ok: false,
    webhook_url: FIXED_TELEGRAM_WEBHOOK_URL,
    pending_update_count: 0,
    last_error_message: '',
    last_error_date: null,
  };
  try {
    info = await fetchTelegramWebhookInfoSafe(token, webhookSecret);
  } catch {
    // Return setWebhook success even if follow-up info probe temporarily fails.
  }

  return json({
    ok: true,
    description,
    bot_username: botUsername,
    token_set: true,
    webhook_secret_set: true,
    webhook_url: info.ok ? info.webhook_url : FIXED_TELEGRAM_WEBHOOK_URL,
    pending_update_count: info.ok ? info.pending_update_count : 0,
    last_error_message: info.ok ? info.last_error_message : '',
    last_error_date: info.ok ? info.last_error_date : null,
    last_webhook: lastWebhook || null,
  });
}

// ---------- client `hmac_secret` (dashboard / Android app) ----------
// Only the client's OWN per-account secret is returned. `JWT_Secret` and the
// global `HMAC_SECRET` are never exposed to a browser, Neon or a No-Code Worker.

async function getClientSecret(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  const user = await auth.record.getUser();
  const hmacSecret = isHmacSecret(user?.hmacSecret) ? user.hmacSecret : '';
  // `ws_url` + `webhook_url` are public endpoints (no secrets) returned together with the
  // caller's own hmac_secret, so the dashboard / Android app need one call only.
  const endpoints = clientEndpoints(env);
  const clientId = typeof auth.payload.client_id === 'string'
    ? auth.payload.client_id
    : (user?.profileId ? String(user.profileId) : '');

  // Backward-compatible extras: counts + the country-wise rules. Neither is a secret, and
  // a Hyperdrive/KV hiccup must never break the legacy response shape.
  let brandsCount = null;
  let devicesCount = null;
  try {
    const brands = clientId ? await listBrands(env, clientId) : [];
    brandsCount = Array.isArray(brands) ? brands.length : 0;
  } catch {
    brandsCount = null;
  }
  try {
    const rows = clientId ? await listDeviceRules(env, clientId) : [];
    devicesCount = Array.isArray(rows) ? rows.length : 0;
  } catch {
    devicesCount = null;
  }
  let smsRules = null;
  try {
    smsRules = (await readSmsRules(env)).rules;
  } catch {
    smsRules = defaultSmsRules();
  }

  return json({
    ok: true,
    hmac_secret: hmacSecret,
    ws_url: endpoints.ws_url,
    webhook_url: endpoints.webhook_url,
    has_secret: Boolean(hmacSecret),
    updated_at: user?.hmacSecretUpdatedAt || null,
    client_id: clientId,
    telegram_chat_id: user?.telegramChatId || '',
    brands_count: brandsCount,
    devices_count: devicesCount,
    sms_rules: smsRules,
  });
}

async function regenerateClientSecret(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  const { fromCookie } = extractToken(request);
  if (fromCookie && !isSameOriginOrCustomHeader(request, env)) {
    return json({ message: 'Forbidden.' }, 403);
  }
  const email = auth.payload.sub;
  try {
    const rotated = await regenerateMotherHmacSecret({
      record: auth.record,
      email,
      rotateProfileSecret: (payload) => rotateProfileSecret(env, payload),
    });
    // Keep the KV mirror + ClientMfsObject in sync after a rotation.
    await mirrorClientIdentity(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, {
      clientId: rotated.profileId || auth.payload.client_id,
      email,
      hmacSecret: rotated.hmacSecret,
      telegramChatId: auth.payload.telegram_chat_id,
    }).catch(() => false);
    return json({
      ok: true,
      hmac_secret: rotated.hmacSecret,
      updated_at: Date.now(),
      client_id: rotated.profileId || auth.payload.client_id || '',
    });
  } catch (error) {
    console.error('hmac secret regenerate failed', error?.message || 'unknown');
    return json({
      message: 'Unable to regenerate the HMAC secret. Please try again.',
      code: 'HMAC_REGENERATE_FAILED',
    }, 503);
  }
}

function profileResponse(profile = {}) {
  return {
    name: profile.name || '',
    telegramCountryIso: profile.telegramCountryIso || '',
    telegramDialCode: profile.telegramDialCode || '',
    telegramNumber: profile.telegramNumber || '',
    avatarUrl: profile.avatarKey ? `/api/auth/profile/avatar?v=${encodeURIComponent(profile.avatarUpdatedAt || '1')}` : '',
    avatarUpdatedAt: profile.avatarUpdatedAt || null,
  };
}

async function getProfile(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  return json({ ok: true, profile: profileResponse(await auth.record.getProfile()) });
}

function readRequestCountry(request) {
  const raw = typeof request.cf?.country === 'string' && request.cf.country
    ? request.cf.country
    : (request.headers?.get?.('cf-ipcountry') || '');
  const code = String(raw).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') return '';
  return code;
}

async function getProfileLocation(request) {
  const countryIso = readRequestCountry(request);
  return json({ ok: true, countryIso });
}

async function saveProfile(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  const body = await readJson(request);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) return json({ message: 'Enter a name up to 80 characters.' }, 400);
  const profile = await auth.record.getProfile();
  const hasPhoneInput = body.telegramNumber !== undefined || body.telegramCountryIso !== undefined;
  let nextProfile = {
    ...profile,
    name,
    updatedAt: Date.now(),
  };
  if (hasPhoneInput) {
    const countryIso = typeof body.telegramCountryIso === 'string' ? body.telegramCountryIso.toUpperCase() : '';
    const country = TELEGRAM_COUNTRIES[countryIso];
    const telegramNumber = typeof body.telegramNumber === 'string' ? body.telegramNumber.replace(/\D/g, '') : '';
    const fullNumber = `${country?.dialCode.replace(/\D/g, '') || ''}${telegramNumber}`;
    if (!country || telegramNumber.length < 4 || fullNumber.length > 15) {
      return json({ message: 'Choose a listed country and enter a valid Telegram number.' }, 400);
    }
    nextProfile = {
      ...nextProfile,
      telegramCountryIso: countryIso,
      telegramDialCode: country.dialCode,
      telegramNumber,
    };
  }
  await auth.record.saveProfile(nextProfile);
  return json({ ok: true, profile: profileResponse(nextProfile) });
}

async function uploadProfileAvatar(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  if (!env.profileinfobint) return json({ message: 'Profile image storage is unavailable.' }, 503);

  let form;
  try { form = await request.formData(); } catch { return json({ message: 'Choose a valid image file.' }, 400); }
  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function') return json({ message: 'Choose an image file.' }, 400);
  if (file.size <= 0 || file.size > PROFILE_PHOTO_MAX_BYTES) {
    return json({ message: 'Profile photos must be 3 MB or smaller.' }, 413);
  }
  const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const extension = extensions[String(file.type || '').toLowerCase()];
  if (!extension) return json({ message: 'Use a JPG, PNG, or WebP image.' }, 415);

  const previous = await auth.record.getProfile();
  const ownerKey = await hashText(auth.payload.sub);
  const objectKey = `profiles/${ownerKey}/avatar-${crypto.randomUUID()}.${extension}`;
  const avatarUpdatedAt = Date.now();
  await env.profileinfobint.put(objectKey, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type, cacheControl: 'private, no-store, max-age=0' },
  });
  try {
    await auth.record.saveProfile({ ...previous, avatarKey: objectKey, avatarUpdatedAt, updatedAt: avatarUpdatedAt });
  } catch (error) {
    await env.profileinfobint.delete(objectKey).catch(() => {});
    throw error;
  }
  if (previous.avatarKey && previous.avatarKey !== objectKey) {
    await env.profileinfobint.delete(previous.avatarKey).catch(() => {});
  }
  return json({ ok: true, avatarUrl: `/api/auth/profile/avatar?v=${avatarUpdatedAt}`, avatarUpdatedAt });
}

async function getProfileAvatar(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  if (!env.profileinfobint) return json({ message: 'Profile image storage is unavailable.' }, 503);
  const profile = await auth.record.getProfile();
  if (!profile.avatarKey) return json({ message: 'No profile photo has been uploaded.' }, 404);
  const object = await env.profileinfobint.get(profile.avatarKey);
  if (!object) return json({ message: 'Profile photo not found.' }, 404);
  const headers = new Headers({
    'cache-control': 'private, no-store, max-age=0',
    'x-content-type-options': 'nosniff',
  });
  object.writeHttpMetadata(headers);
  headers.set('content-type', object.httpMetadata?.contentType || 'application/octet-stream');
  headers.set('cache-control', 'private, no-store, max-age=0');
  return new Response(object.body, { headers });
}

async function getCurrentUser(request, env) {
  const auth = await getAuthenticatedSession(request, env);
  if (!auth) return json({ message: 'Not authenticated.' }, 401);
  return json({
    ok: true,
    country: readRequestCountry(request),
    user: {
      email: auth.payload.sub,
      client_id: typeof auth.payload.client_id === 'string' ? auth.payload.client_id : '',
      telegram_chat_id: typeof auth.payload.telegram_chat_id === 'string' ? auth.payload.telegram_chat_id : '',
    },
  });
}

async function logout(request, env) {
  const { token, fromCookie } = extractToken(request);
  if (fromCookie && !isSameOriginOrCustomHeader(request, env)) {
    return json({ message: 'Forbidden.' }, 403);
  }
  if (token) {
    const payload = await verifyJwt(token, env.JWT_Secret).catch(() => null);
    if (payload) {
      const record = await getMotherRecord(env, {
        email: payload.sub,
        telegramChatId: payload.telegram_chat_id,
      });
      await record.deleteSession(await hashText(payload.jti));
    }
  }
  return json({ ok: true }, 200, { 'set-cookie': buildSessionCookie('', 0) });
}

export class AuthVerifyObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }
  async getUser() { return (await this.ctx.storage.get('user')) || null; }
  async getProfile() { return (await this.ctx.storage.get('profile')) || {}; }
  async saveProfile(profile) { await this.ctx.storage.put('profile', profile); }
  async saveProfileId(profileId) {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', { ...user, profileId });
  }
  async getOtp() { return (await this.ctx.storage.get('otp')) || null; }
  async saveOtp(otp) { await this.ctx.storage.put('otp', otp); }
  async clearOtp() { await this.ctx.storage.delete('otp'); }
  async getSetupToken() { return (await this.ctx.storage.get('setup')) || null; }
  async saveSetupToken(setup) { await this.ctx.storage.put('setup', setup); }
  async clearSetupToken() { await this.ctx.storage.delete('setup'); }
  async getLoginState() { return (await this.ctx.storage.get('loginState')) || null; }
  async saveLoginState(loginState) { await this.ctx.storage.put('loginState', loginState); }
  async clearLoginState() { await this.ctx.storage.delete('loginState'); }
  async markEmailVerified(email) {
    const user = (await this.getUser()) || { email };
    user.email = email;
    user.emailVerifiedAt = Date.now();
    await this.ctx.storage.put('user', user);
  }
  async savePassword(password) {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', { ...user, ...password, updatedAt: Date.now() });
  }
  async storeSession(jtiHash, expiresAt) {
    await this.ctx.storage.put(`session:${jtiHash}`, { expiresAt });
  }
  async getSession(jtiHash) {
    return (await this.ctx.storage.get(`session:${jtiHash}`)) || null;
  }
  async deleteSession(jtiHash) {
    await this.ctx.storage.delete(`session:${jtiHash}`);
  }
  async clearAllSessions() {
    const entries = await this.ctx.storage.list({ prefix: 'session:' });
    const keys = [...entries.keys()];
    if (keys.length > 0) await this.ctx.storage.delete(keys);
  }

  // ---------- mother-client identity (`hmac_secret` / `telegram_chat_id`) ----------

  async saveHmacSecret(hmacSecret) {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', { ...user, hmacSecret, hmacSecretUpdatedAt: Date.now() });
  }

  async saveTelegramChatId(telegramChatId) {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', {
      ...user,
      telegramChatId: String(telegramChatId || ''),
      telegramChatIdUpdatedAt: Date.now(),
    });
  }

  async markIdentitySynced(telegramChatId = '') {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', {
      ...user,
      identitySyncedAt: Date.now(),
      identitySyncedTelegramChatId: String(telegramChatId || ''),
    });
  }

  // ---------- Service-alert Telegram (Alert Bot deep link) ----------
  // The client explicitly connected THIS Telegram account from Profile -> Brand,
  // so it is tier 1 of the alert priority (see worker/shared/alertTarget.js).

  async saveAlertTelegramChatId(alertTelegramChatId, alertTelegramUsername = '') {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', {
      ...user,
      alertTelegramChatId: String(alertTelegramChatId || ''),
      alertTelegramUsername: String(alertTelegramUsername || ''),
      alertTelegramChatIdUpdatedAt: Date.now(),
    });
  }

  async clearAlertTelegramChatId() {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', {
      ...user,
      alertTelegramChatId: '',
      alertTelegramUsername: '',
      alertTelegramChatIdUpdatedAt: Date.now(),
    });
  }

  // ---------- short-lived Telegram login flow storage ----------
  // Challenges (5 minutes), the one-time start-token index and the per-cookie /
  // per-IP rate-limit counters share the dedicated `telegram-login-flow` object.

  async kvGet(key) {
    return (await this.ctx.storage.get(String(key))) ?? null;
  }

  async kvPut(key, value) {
    await this.ctx.storage.put(String(key), value);
    return true;
  }

  async kvDelete(key) {
    await this.ctx.storage.delete(String(key));
    return true;
  }

  // Atomic read-and-delete: a replayed start token / verify challenge sees null.
  async kvTake(key) {
    return this.ctx.storage.transaction(async (txn) => {
      const storageKey = String(key);
      const value = await txn.get(storageKey);
      if (value === undefined || value === null) return null;
      await txn.delete(storageKey);
      return value;
    });
  }

  // Fixed-window counter used for the 2/cookie and 10/IP Telegram limits.
  async consumeRateLimit(key, max, windowMs) {
    return this.ctx.storage.transaction(async (txn) => {
      const storageKey = String(key);
      const limit = Number(max) > 0 ? Number(max) : 1;
      const window = Number(windowMs) > 0 ? Number(windowMs) : 60_000;
      const now = Date.now();
      const current = await txn.get(storageKey);
      let count = 0;
      let resetAt = now + window;
      if (current && typeof current === 'object' && Number(current.resetAt) > now) {
        count = Number(current.count) || 0;
        resetAt = Number(current.resetAt);
      }
      const allowed = count < limit;
      const nextCount = allowed ? count + 1 : count;
      await txn.put(storageKey, { count: nextCount, resetAt });
      return {
        allowed,
        count: nextCount,
        remaining: Math.max(0, limit - nextCount),
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      };
    });
  }
}

export class BrandAllocatorObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }
  async allocateBrand() {
    return this.ctx.storage.transaction(async (txn) => {
      const rawSerial = Number(await txn.get('brandSerialCounter'));
      const prevSerial = Number.isFinite(rawSerial) && rawSerial >= 0 ? Math.floor(rawSerial) : 0;
      const rawCode = Number(await txn.get('brandCodeCounter'));
      const prevCode = Number.isFinite(rawCode) && rawCode >= 0 ? Math.floor(rawCode) : 0;
      const serial = prevSerial + 1;
      const nextCode = prevCode + 1;
      if (!Number.isSafeInteger(serial) || serial < 1 || !Number.isSafeInteger(nextCode) || nextCode < 1) {
        throw new Error('Invalid Brand allocation counter.');
      }
      if (nextCode > 999999) throw new Error('The six-digit Brand code space is exhausted.');
      const brandCode = String(nextCode).padStart(6, '0');
      const brandUniqueCode = `${serial}-${brandCode}`;
      await txn.put('brandSerialCounter', serial);
      await txn.put('brandCodeCounter', nextCode);
      return { serial, brand_code: brandCode, brand_unique_code: brandUniqueCode };
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isAuthPath = url.pathname.startsWith('/api/auth/');
    const isBrandPath = url.pathname === '/api/brands' || url.pathname.startsWith('/api/brands/');
    const isBillingPath = url.pathname === '/api/billing' || url.pathname.startsWith('/api/billing/');
    // "Connect Telegram for Service Alert" + the Alert Bot webhook.
    const isAlertPath = url.pathname.startsWith('/api/alerts/');
    // App Bootstrap + Android device management (JWT required inside the module).
    const isAppPath = url.pathname === '/api/app' || url.pathname.startsWith('/api/app/');
    const isAdminTelegramPath = url.pathname.startsWith('/api/admin/telegram/');
    if (!isAuthPath && !isBrandPath && !isBillingPath && !isAlertPath && !isAppPath && !isAdminTelegramPath) {
      return new Response('Not found', { status: 404 });
    }

    // Same-origin dashboard proxy to billingworker (billing.socialagent.site).
    // The HttpOnly session cookie is forwarded; billingworker verifies JWT_Secret.
    // A service binding is preferred: a Worker subrequest to the same zone can time out
    // (522), while `BILLING_WORKER.fetch()` always reaches the billing Worker directly.
    if (isBillingPath) {
      const base = String(env?.BILLING_URL || 'https://billing.socialagent.site').replace(/\/+$/, '');
      const pathAndQuery = `${url.pathname.replace(/^\/api\/billing/, '/api')}${url.search}`;
      const headers = new Headers();
      const authorization = request.headers.get('authorization');
      if (authorization) headers.set('authorization', authorization);
      const cookie = request.headers.get('cookie');
      if (cookie) headers.set('cookie', cookie);
      headers.set('x-requested-with', request.headers.get('x-requested-with') || 'sa-billing');
      const method = request.method.toUpperCase();
      const body = method === 'GET' || method === 'HEAD' ? undefined : await request.text();
      const binding = env?.BILLING_WORKER;
      try {
        const upstream = binding && typeof binding.fetch === 'function'
          ? await binding.fetch(new Request(`https://billingworker${pathAndQuery}`, { method, headers, body }))
          : await fetch(`${base}${pathAndQuery}`, { method, headers, body });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: {
            'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      } catch {
        return json({ message: 'The billing service is unreachable right now.' }, 503);
      }
    }

    // No-Code login routes are mounted before the global origin gate:
    // GET /api/auth/nc/login is a top-level navigation and POST /api/auth/nc/exchange is a
    // server-to-server call from Client Workers — neither carries an Origin header, and the
    // routes module applies its own (relaxed) origin policy for the hosted login form.
    if (url.pathname.startsWith('/api/auth/nc/')) {
      try {
        return await handleNoCodeAuthRoute(request, env, {
          json,
          readJson,
          normalizeEmail,
          hashText,
          randomCode,
          randomToken,
          signJwt,
          verifyJwt,
          isOriginAllowed,
          hashPassword,
          verifyPassword,
        });
      } catch (error) {
        console.error('no-code auth request failed', error);
        return json({ message: 'Unable to complete the no-code login request.' }, 503);
      }
    }

    // Telegram login routes are mounted before the global origin gate as well:
    // POST /api/auth/telegram/webhook is a server-to-server call from Telegram with no
    // Origin header. The module applies its own origin policy to the two browser routes
    // (request-link / verify) and verifies the webhook secret header.
    if (url.pathname.startsWith('/api/auth/telegram/')) {
      try {
        return await handleTelegramAuthRoute(request, env, {
          json,
          readJson,
          hashText,
          randomToken,
          timingSafeEqualText,
          isOriginAllowed,
          getMotherRecord,
          issueMotherSession,
        });
      } catch (error) {
        console.error('telegram login request failed', error);
        return json({ message: 'Unable to complete the Telegram login request.' }, 503);
      }
    }

    // Service-alert Telegram connect flow. Mounted before the global origin gate
    // because the Alert Bot webhook is a server-to-server POST without an Origin
    // header; the module verifies the webhook secret and applies its own origin
    // policy to the two browser routes.
    if (url.pathname.startsWith('/api/alerts/')) {
      try {
        return await handleAlertRoute(request, env, {
          json,
          readJson,
          hashText,
          randomToken,
          timingSafeEqualText,
          isOriginAllowed,
          getAuthenticatedSession,
          getMotherRecord,
        });
      } catch (error) {
        console.error('alert request failed', error);
        return json({ message: 'Unable to process the alert request.' }, 503);
      }
    }

    // Reject cross-domain browser requests outside the configured allowed origins.
    // A mutation that carries `Authorization: Bearer <JWT>` (Android app / API client) is
    // not CSRF-able, so the app routes accept it without an Origin header — a cookie
    // request still must come from our own dashboard origin.
    const isMutation = request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH' || request.method === 'DELETE';
    const hasBearer = (request.headers.get('authorization') || '').startsWith('Bearer ');
    const bearerAppMutation = (isAppPath || isAdminTelegramPath) && isMutation && hasBearer;
    if (!isOriginAllowed(request, env, { requireOrigin: isMutation && !bearerAppMutation })) {
      return json({ message: 'Requests from this origin are not allowed.' }, 403);
    }

    if (isBrandPath) {
      const auth = await getAuthenticatedSession(request, env);
      if (!auth) return json({ message: 'Not authenticated.' }, 401);
      try { return await handleBrandRoutes(request, env, auth); }
      catch (error) { console.error('brand API request failed', error); return json({ message: 'Unable to process Brand request.' }, 503); }
    }

    // App Bootstrap + device routes: the module verifies the JWT itself (401 without it)
    // and only ever returns the caller's own brands / devices / hmac_secret.
    if (isAppPath) {
      try {
        return await handleAppRoutes(request, env, {
          json,
          readJson,
          getAuthenticatedSession,
          listBrands,
          extractToken,
          isSameOriginOrCustomHeader,
        });
      } catch (error) {
        console.error('app API request failed', error?.message || 'unknown');
        return json({ message: 'Unable to process the app request.' }, 503);
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/auth/request-code') {
      try { return await requestCode(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to send the verification email.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/verify-code') {
      try { return await verifyCode(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to verify the code.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/login') {
      try { return await loginWithPassword(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to sign in.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/set-password') {
      try { return await setPassword(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to save the password.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/profile') {
      try { return await getProfile(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to read the profile.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/profile/location') {
      try { return await getProfileLocation(request); } catch (error) { console.error(error); return json({ message: 'Unable to detect the country.' }, 503); }
    }
    if (request.method === 'PUT' && url.pathname === '/api/auth/profile') {
      try { return await saveProfile(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to save the profile.' }, 503); }
    }
    if (request.method === 'PUT' && url.pathname === '/api/auth/profile/avatar') {
      try { return await uploadProfileAvatar(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to save the profile photo.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/profile/avatar') {
      try { return await getProfileAvatar(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to read the profile photo.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/me') {
      try { return await getCurrentUser(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to verify session.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/client/secret') {
      try { return await getClientSecret(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to read the HMAC secret.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/client/secret/regenerate') {
      try { return await regenerateClientSecret(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to regenerate the HMAC secret.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
      try { return await logout(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to sign out.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/admin/telegram/debug') {
      try { return await handleAdminTelegramDebug(request, env); } catch { return json({ ok: false, error: 'telegram_debug_error', message: 'Unable to read Telegram diagnostics.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/admin/telegram/webhook-info') {
      try { return await handleAdminTelegramWebhookInfo(request, env); } catch { return json({ ok: false, error: 'telegram_webhook_info_error', message: 'Unable to read Telegram webhook info.' }, 503); }
    }
    if (request.method === 'GET' && url.pathname === '/api/admin/telegram/status') {
      try { return await handleAdminTelegramStatus(request, env); } catch { return json({ ok: false, error: 'telegram_status_error', message: 'Unable to read Telegram webhook status.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/admin/telegram/register-webhook') {
      try { return await handleAdminTelegramRegisterWebhook(request, env); } catch { return json({ ok: false, error: 'telegram_register_webhook_error', message: 'Unable to register Telegram webhook.' }, 503); }
    }
    // GET /api/auth/health — booleans only (never a secret value), so the blueprint's
    // global health matrix can verify bindings + configured secrets without a session.
    if (request.method === 'GET' && url.pathname === '/api/auth/health') {
      return json({
        ok: true,
        service: 'authworker',
        neon: 'hyperdrive',
        kv: Boolean(env?.BRAND_KV && env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV),
        durable_objects: Boolean(env?.AUTH_VERIFY_OBJECT && env?.BRAND_ALLOCATOR && env?.NOCODE_AUTH_OBJECT),
        queues: Boolean(env?.BRAND_QUEUE_00 && env?.BRAND_QUEUE_09),
        r2: Boolean(env?.BRAND_LOGOS && env?.profileinfobint),
        jwt_secret: typeof env?.JWT_Secret === 'string' && env.JWT_Secret.length >= 32,
        telegram_auth_bot: Boolean(env?.TELEGRAM_AUTH_BOT_TOKEN && env?.TELEGRAM_WEBHOOK_SECRET),
        telegram_alert_bot: Boolean(env?.TELEGRAM_ALERT_BOT_TOKEN && env?.TELEGRAM_ALERT_WEBHOOK_SECRET),
        time: new Date().toISOString(),
      });
    }
    return new Response('Not found', { status: 404 });
  },
};
