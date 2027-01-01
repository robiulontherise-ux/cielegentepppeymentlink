import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { handleNoCodeAuthRoute } from '../src/nocode-auth/routes.js';
import { handleTelegramAuthRoute } from '../src/telegram-login/routes.js';

const BRAND = '12-000012';
const HOST = 'myshop.socialagent.site';
const RETURN_TO = `https://${HOST}/auth/callback`;
const CODE = '654321';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const PASSWORD = 'Str0ngPassw0rd!';

// ---------- helper implementations (mirror worker/src/index.js) ----------

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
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

async function hashText(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function hashPassword(password) {
  const saltBytes = randomBytes(16);
  const iterations = 10000;
  const hash = pbkdf2Sync(password, saltBytes, iterations, 32, 'sha256').toString('hex');
  return { salt: saltBytes.toString('hex'), saltEncoding: 'hex', iterations, hash };
}

async function verifyPassword(password, user) {
  if (!user?.passwordHash || !user?.passwordSalt) return false;
  const iterations = Number(user.passwordIterations) || 10000;
  const salt = user.passwordSaltEncoding === 'hex'
    ? Buffer.from(user.passwordSalt, 'hex')
    : Buffer.from(String(user.passwordSalt));
  const computed = pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
  return computed === user.passwordHash;
}

async function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function decodeJwt(token) {
  const [header, payload, signature] = token.split('.');
  const expected = createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  assert.equal(signature, expected, 'JWT must be signed with JWT_Secret');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const allowed = new Set();
  try { allowed.add(new URL(request.url).origin); } catch { /* ignore */ }
  for (const raw of String(env.ALLOWED_ORIGINS || '').split(',')) {
    const candidate = raw.trim();
    if (!candidate) continue;
    try { allowed.add(new URL(candidate).origin); } catch { /* ignore */ }
  }
  try { return allowed.has(new URL(origin).origin); } catch { return false; }
}

// ---------- Durable Object double ----------

function makeDurableObjects() {
  const records = new Map();
  const getRecord = (name) => {
    if (!records.has(name)) {
      const store = new Map();
      records.set(name, {
        store,
        getUser: async () => store.get('user') || null,
        markEmailVerified: async (email) => {
          const user = store.get('user') || { email };
          store.set('user', { ...user, email, emailVerifiedAt: Date.now() });
        },
        savePassword: async (password) => {
          const user = store.get('user') || {};
          store.set('user', { ...user, ...password, updatedAt: Date.now() });
        },
        getOtp: async () => store.get('otp') || null,
        saveOtp: async (otp) => { store.set('otp', otp); },
        clearOtp: async () => { store.delete('otp'); },
        getSetupToken: async () => store.get('setup') || null,
        saveSetupToken: async (setup) => { store.set('setup', setup); },
        clearSetupToken: async () => { store.delete('setup'); },
        getLoginState: async () => store.get('loginState') || null,
        saveLoginState: async (state) => { store.set('loginState', state); },
        clearLoginState: async () => { store.delete('loginState'); },
        storeSession: async (jtiHash, expiresAt) => { store.set(`session:${jtiHash}`, { expiresAt }); },
        getSession: async (jtiHash) => store.get(`session:${jtiHash}`) || null,
        deleteSession: async (jtiHash) => { store.delete(`session:${jtiHash}`); },
        clearAllSessions: async () => {
          for (const key of [...store.keys()]) {
            if (key.startsWith('session:')) store.delete(key);
          }
        },
      });
    }
    return records.get(name);
  };
  return { records, getRecord };
}

function makeEnv({ status = 'on', brand = BRAND } = {}) {
  const doos = makeDurableObjects();
  const emails = [];
  let tokenCounter = 0;
  const serviceKv = new Map([
    [HOST, JSON.stringify({ hostname: HOST, brand_unique_code: brand, status })],
  ]);

  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: {
      get: async (key) => (serviceKv.has(key) ? serviceKv.get(key) : null),
      put: async (key, value) => { serviceKv.set(key, value); },
      delete: async (key) => { serviceKv.delete(key); },
    },
    NOCODE_AUTH_OBJECT: { idFromName: (name) => name, get: (name) => doos.getRecord(name) },
    EMAIL: { send: async (message) => { emails.push(message); } },
    EMAIL_FROM: 'auth@socialagent.site',
    ALLOWED_ORIGINS: 'https://socialagent.site,https://www.socialagent.site',
    JWT_Secret: JWT_SECRET,
  };

  const helpers = {
    json,
    readJson,
    normalizeEmail: (value) => (typeof value === 'string' ? value.trim().toLowerCase() : ''),
    hashText,
    randomCode: () => CODE,
    randomToken: () => `handoff-token-${(tokenCounter += 1)}`,
    signJwt,
    isOriginAllowed,
    hashPassword,
    verifyPassword,
  };

  return { env, helpers, emails, doos, serviceKv };
}

function post(path, body, { origin = 'https://socialagent.site' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers.origin = origin;
  return new Request(`https://socialagent.site${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function loginPageUrl(brand = BRAND, returnTo = RETURN_TO) {
  return `https://socialagent.site/api/auth/nc/login?brand=${encodeURIComponent(brand)}&return_to=${encodeURIComponent(returnTo)}`;
}

async function signup(env, helpers, email = 'user@example.com', password = PASSWORD) {
  const requestCode = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email }),
    env,
    helpers,
  );
  assert.equal(requestCode.status, 200);

  const verify = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/verify-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email, code: CODE }),
    env,
    helpers,
  );
  assert.equal(verify.status, 200);
  const { setupToken } = await verify.json();

  const setPassword = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/set-password', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email,
      setupToken,
      password,
      confirmPassword: password,
    }),
    env,
    helpers,
  );
  assert.equal(setPassword.status, 200);
  return setPassword.json();
}

async function exchange(env, helpers, redirectUrl) {
  const handoffCode = new URL(redirectUrl).searchParams.get('code');
  assert.ok(handoffCode, 'redirect_url must carry a one-time code');
  return handleNoCodeAuthRoute(
    post('/api/auth/nc/exchange', {
      code: handoffCode,
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
    }, { origin: null }),
    env,
    helpers,
  );
}

// ---------- hosted page & hostname/brand/status gate ----------

test('GET /api/auth/nc/login renders exact white-labeled mother-site Sign In box without inner tabs', async () => {
  const { env, helpers } = makeEnv();

  const response = await handleNoCodeAuthRoute(new Request(loginPageUrl()), env, helpers);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /<title>Sign In<\/title>/);
  assert.doesNotMatch(html, /Social Agent/i, 'no Social Agent branding anywhere on hosted login page');
  assert.doesNotMatch(html, /Brand\s+\d{2}-\d{6}/i, 'no brand code shown in visible UI');
  assert.doesNotMatch(html, /Sign in to myshop/i, 'no hostname heading shown in visible UI');
  assert.doesNotMatch(html, /<nav[^>]*id="tabs"/i, 'no inner tab switcher inside the auth box');

  assert.match(html, /class="auth-box"/);
  assert.match(html, /class="auth-close-btn" href="https:\/\/myshop\.socialagent\.site\/"/);
  assert.match(html, /@keyframes auth-close-shimmer/);
  assert.match(html, /@keyframes auth-dropdown-in/);
  assert.match(html, /rgba\(5,24,61,\.98\)/);
  assert.match(html, /background:#cde5ff/);

  assert.match(html, /<p class="form-kicker" id="formKicker">Welcome back<\/p>/);
  assert.match(html, /<h2 id="formHeading">Sign in to continue<\/h2>/);
  assert.match(html, /<section id="tab-signin">/);
  assert.match(html, /<section id="tab-signup" class="hide">/);
  assert.match(html, /<section id="tab-forgot" class="hide">/);
  assert.match(html, /<button class="text-button" type="button" data-tab="forgot">Forgot password\?<\/button>/);
  assert.match(html, /<button class="text-button" type="button" data-tab="signin">Back to Sign In<\/button>/);
  assert.match(html, /Continue with Telegram/);
  assert.match(html, /\/api\/auth\/nc\/signup\/request-code/);
  assert.match(html, /\/api\/auth\/nc\/password\/reset/);
});

test('hostname must exist in SOCIAL_AGENT_WEBSITE_SERVICE_KV and match the brand', async () => {
  const unknown = makeEnv();
  const unknownRes = await handleNoCodeAuthRoute(
    new Request(loginPageUrl(BRAND, 'https://nope.socialagent.site/auth/callback')),
    unknown.env,
    unknown.helpers,
  );
  assert.equal(unknownRes.status, 403);
  assert.equal((await unknownRes.json()).code, 'HOST_UNKNOWN');

  const mismatch = makeEnv({ brand: '99-000099' });
  const mismatchRes = await handleNoCodeAuthRoute(new Request(loginPageUrl()), mismatch.env, mismatch.helpers);
  assert.equal(mismatchRes.status, 403);
  assert.equal((await mismatchRes.json()).code, 'HOST_MISMATCH');
});

test('status "off" in the service KV blocks every login entry point', async () => {
  const { env, helpers, emails } = makeEnv({ status: 'off' });

  const page = await handleNoCodeAuthRoute(new Request(loginPageUrl()), env, helpers);
  assert.equal(page.status, 403);
  assert.equal((await page.json()).code, 'SITE_OFF');

  const requestCode = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com' }),
    env,
    helpers,
  );
  assert.equal(requestCode.status, 403);
  assert.equal((await requestCode.json()).code, 'SITE_OFF');

  const login = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com', password: PASSWORD }),
    env,
    helpers,
  );
  assert.equal(login.status, 403);
  assert.equal(emails.length, 0);
});

test('GET /api/auth/nc/host-status reports the service KV status', async () => {
  const on = makeEnv();
  const onRes = await handleNoCodeAuthRoute(
    new Request(`https://socialagent.site/api/auth/nc/host-status?brand=${BRAND}&host=${HOST}`),
    on.env,
    on.helpers,
  );
  assert.deepEqual(await onRes.json(), { ok: true, allowed: true, status: 'on', reason: '' });

  const off = makeEnv({ status: 'off' });
  const offRes = await handleNoCodeAuthRoute(
    new Request(`https://socialagent.site/api/auth/nc/host-status?brand=${BRAND}&host=${HOST}`),
    off.env,
    off.helpers,
  );
  const offBody = await offRes.json();
  assert.equal(offBody.allowed, false);
  assert.equal(offBody.reason, 'site_off');
});

// ---------- signup ----------

test('signup emails an OTP, sets the password, then exchanges a one-time code for a JWT', async () => {
  const { env, helpers, emails, doos } = makeEnv();

  // Wrong code path (separate email so the 60s OTP cooldown stays per address).
  await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'other@example.com' }),
    env,
    helpers,
  );
  const badCode = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/verify-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'other@example.com', code: '000000' }),
    env,
    helpers,
  );
  assert.equal(badCode.status, 400);

  const result = await signup(env, helpers, 'User@Example.com');
  assert.equal(emails.length, 2);
  assert.equal(emails[0].to, 'other@example.com');
  assert.equal(emails[1].to, 'user@example.com');
  assert.equal(emails[1].subject, `Sign-up code for ${HOST}`);
  assert.match(emails[1].html, new RegExp(CODE));
  assert.match(emails[1].html, /user-select:all/);
  assert.match(result.redirect_url, new RegExp(`^https://${HOST.replace(/\./g, '\\.')}/auth/callback\\?code=`));

  const exchangeRes = await exchange(env, helpers, result.redirect_url);
  assert.equal(exchangeRes.status, 200);
  const exchanged = await exchangeRes.json();
  const payload = decodeJwt(exchanged.token);
  assert.equal(payload.sub, 'user@example.com');
  assert.equal(payload.brand_unique_code, BRAND);
  assert.equal(payload.iss, 'social-agent');
  assert.ok(payload.exp > Math.floor(Date.now() / 1000));

  // Customer state lives ONLY in `${brand_unique_code}:email:${email}`.
  const record = doos.records.get(`${BRAND}:email:user@example.com`);
  assert.ok(record, 'account must be stored under brand:email:<email>');
  assert.ok(record.store.get('user').passwordHash);
  assert.ok([...record.store.keys()].some((key) => key.startsWith('session:')));

  // The handoff code is single use.
  const replay = await exchange(env, helpers, result.redirect_url);
  assert.equal(replay.status, 403);
});

test('signup on an existing account returns 409 "Login করুন"', async () => {
  const { env, helpers, emails } = makeEnv();
  await signup(env, helpers);
  const sentBefore = emails.length;

  const response = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com' }),
    env,
    helpers,
  );

  assert.equal(response.status, 409);
  assert.equal((await response.json()).message, 'Login করুন');
  assert.equal(emails.length, sentBefore, 'no OTP email is sent for an existing account');
});

// ---------- password login & lockout ----------

test('password login issues a new JWT through the one-time exchange', async () => {
  const { env, helpers, doos } = makeEnv();
  const signupResult = await signup(env, helpers);
  const signupExchange = await exchange(env, helpers, signupResult.redirect_url);
  assert.equal(signupExchange.status, 200);

  const login = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'user@example.com',
      password: PASSWORD,
    }),
    env,
    helpers,
  );
  assert.equal(login.status, 200);
  const { redirect_url: redirectUrl } = await login.json();

  const exchangeRes = await exchange(env, helpers, redirectUrl);
  assert.equal(exchangeRes.status, 200);
  const payload = decodeJwt((await exchangeRes.json()).token);
  assert.equal(payload.brand_unique_code, BRAND);

  const record = doos.records.get(`${BRAND}:email:user@example.com`);
  const sessions = [...record.store.keys()].filter((key) => key.startsWith('session:'));
  assert.equal(sessions.length, 2, 'signup session + login session');
});

test('wrong passwords lock the account after 8 attempts', async () => {
  const { env, helpers } = makeEnv();
  await signup(env, helpers);

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const response = await handleNoCodeAuthRoute(
      post('/api/auth/nc/login', {
        brand_unique_code: BRAND,
        return_to: RETURN_TO,
        email: 'user@example.com',
        password: 'definitely-wrong',
      }),
      env,
      helpers,
    );
    assert.equal(response.status, 401, `attempt ${attempt} must be rejected`);
  }

  const locked = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'user@example.com',
      password: PASSWORD,
    }),
    env,
    helpers,
  );
  assert.equal(locked.status, 429);
  assert.equal((await locked.json()).code, 'LOGIN_LOCKED');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
});

test('password login for an unknown email returns 404 ACCOUNT_MISSING', async () => {
  const { env, helpers } = makeEnv();

  const response = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'nobody@example.com',
      password: PASSWORD,
    }),
    env,
    helpers,
  );

  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'ACCOUNT_MISSING');
});


// ---------- forgot password / reset ----------

test('forgot password does not disclose unknown emails', async () => {
  const { env, helpers, emails } = makeEnv();

  const response = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/forgot', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'nobody@example.com' }),
    env,
    helpers,
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(emails.length, 0);
});

test('reset password emails a reset OTP, clears every old session and rotates the password', async () => {
  const { env, helpers, emails, doos } = makeEnv();
  const signupResult = await signup(env, helpers);
  const signupExchange = await exchange(env, helpers, signupResult.redirect_url);
  assert.equal(signupExchange.status, 200);
  const record = doos.records.get(`${BRAND}:email:user@example.com`);
  const oldSessions = [...record.store.keys()].filter((key) => key.startsWith('session:'));
  assert.equal(oldSessions.length, 1);

  const forgot = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/forgot', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com' }),
    env,
    helpers,
  );
  assert.equal(forgot.status, 200);
  assert.equal(emails.length, 2);
  assert.equal(emails[1].subject, `Password reset code for ${HOST}`);

  const verify = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/verify-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com', code: CODE }),
    env,
    helpers,
  );
  assert.equal(verify.status, 200);
  const { setupToken } = await verify.json();

  const newPassword = 'N3wPassw0rd!';
  const reset = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/reset', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'user@example.com',
      setupToken,
      password: newPassword,
      confirmPassword: newPassword,
    }),
    env,
    helpers,
  );
  assert.equal(reset.status, 200);
  const { redirect_url: redirectUrl } = await reset.json();

  assert.equal(
    [...record.store.keys()].filter((key) => key.startsWith('session:')).length,
    0,
    'a password reset revokes every previous session',
  );

  const exchangeRes = await exchange(env, helpers, redirectUrl);
  assert.equal(exchangeRes.status, 200);
  decodeJwt((await exchangeRes.json()).token);

  const oldPassword = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com', password: PASSWORD }),
    env,
    helpers,
  );
  assert.equal(oldPassword.status, 401);

  const freshLogin = await handleNoCodeAuthRoute(
    post('/api/auth/nc/login', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com', password: newPassword }),
    env,
    helpers,
  );
  assert.equal(freshLogin.status, 200);
});

test('reset rejects a mismatched confirmation and an invalid setup token', async () => {
  const { env, helpers } = makeEnv();
  await signup(env, helpers);

  const mismatch = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/reset', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'user@example.com',
      setupToken: 'not-a-real-token',
      password: 'Whatever123!',
      confirmPassword: 'Different123!',
    }),
    env,
    helpers,
  );
  assert.equal(mismatch.status, 400);

  const badToken = await handleNoCodeAuthRoute(
    post('/api/auth/nc/password/reset', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: 'user@example.com',
      setupToken: 'not-a-real-token',
      password: 'Whatever123!',
      confirmPassword: 'Whatever123!',
    }),
    env,
    helpers,
  );
  assert.equal(badToken.status, 403);
  assert.equal((await badToken.json()).code, 'SETUP_TOKEN_INVALID');
});

// ---------- origin gate & 404 ----------

test('a disallowed browser origin cannot call the login page endpoints', async () => {
  const { env, helpers } = makeEnv();

  const blocked = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com' }, { origin: 'https://evil.example' }),
    env,
    helpers,
  );
  assert.equal(blocked.status, 403);

  const allowed = await handleNoCodeAuthRoute(
    post('/api/auth/nc/signup/request-code', { brand_unique_code: BRAND, return_to: RETURN_TO, email: 'user@example.com' }),
    env,
    helpers,
  );
  assert.equal(allowed.status, 200);
});

test('unknown /api/auth/nc/* paths fall through to a JSON 404', async () => {
  const { env, helpers } = makeEnv();

  const response = await handleNoCodeAuthRoute(post('/api/auth/nc/unknown', {}), env, helpers);

  assert.equal(response.status, 404);
  assert.equal((await response.json()).message, 'Not found.');
});

// ---------- ?tab=signup & Login with Telegram ----------

function makeTgFlowStore() {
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
      const count = current && current.resetAt > now ? current.count : 0;
      const resetAt = current && current.resetAt > now ? current.resetAt : now + windowMs;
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

test('GET /api/auth/nc/login respects ?tab=signup, renders Telegram button without secrets, and emits valid JS', async () => {
  const { env, helpers } = makeEnv();
  env.TELEGRAM_AUTH_BOT_TOKEN = '999999:super-secret-bot-token';
  env.TELEGRAM_AUTH_BOT_USERNAME = 'SocialAgentAuthBot';

  const res = await handleNoCodeAuthRoute(
    new Request(`https://socialagent.site/api/auth/nc/login?brand=${BRAND}&return_to=${encodeURIComponent(RETURN_TO)}&tab=signup`),
    env,
    helpers,
  );
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<title>Sign Up<\/title>/);
  assert.doesNotMatch(html, /<nav[^>]*id="tabs"/i, 'no inner tab switcher on Sign Up box');
  assert.match(html, /<p class="form-kicker" id="formKicker">Create your account<\/p>/);
  assert.match(html, /<h2 id="formHeading">Join the platform<\/h2>/);
  assert.match(html, /<section id="tab-signup">/);
  assert.match(html, /<section id="tab-signin" class="hide">/);
  assert.match(html, /Continue with Telegram/);
  assert.doesNotMatch(html, /<div id="tgBlock" class="hide"/, 'Telegram block stays visible on Sign Up view');
  assert.match(html, /class="auth-close-btn" href="https:\/\/myshop\.socialagent\.site\/"/);
  assert.ok(!html.includes('super-secret-bot-token'), 'bot token never reaches rendered HTML');
  assert.doesNotMatch(html, /Social Agent/i, 'no Social Agent text in hosted login HTML');

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'hosted login page includes inline script');
  assert.doesNotThrow(() => new Function(scriptMatch[1]), 'hosted login inline script must parse cleanly');
});

test('No-Code Telegram login completes request-link -> webhook -> verify -> exchange and blocks cross-scope/brand reuse', async () => {
  const { env, helpers, serviceKv } = makeEnv();
  const otherBrand = '12-000099';
  const otherHost = 'other.socialagent.site';
  const otherReturnTo = `https://${otherHost}/auth/callback`;
  serviceKv.set(otherHost, JSON.stringify({ hostname: otherHost, brand_unique_code: otherBrand, status: 'on' }));

  const flow = makeTgFlowStore();
  env.AUTH_VERIFY_OBJECT = { idFromName: () => 'telegram-login-flow', get: () => flow };
  env.TELEGRAM_AUTH_BOT_TOKEN = '123456:unit-test-bot-token';
  env.TELEGRAM_AUTH_BOT_USERNAME = 'SocialAgentAuthBot';
  env.TELEGRAM_WEBHOOK_SECRET = 'unit-test-webhook-secret';

  const tgHelpers = {
    ...helpers,
    timingSafeEqualText: (a, b) => typeof a === 'string' && typeof b === 'string' && a === b,
    isOriginAllowed: (request, currentEnv, { requireOrigin = false } = {}) => {
      const origin = request.headers.get('origin');
      if (!origin) return !requireOrigin;
      return origin === 'https://socialagent.site';
    },
    getMotherRecord: async () => { throw new Error('must never be called for nocode challenge'); },
    issueMotherSession: async () => { throw new Error('must never be called for nocode challenge'); },
  };
  helpers.isOriginAllowed = tgHelpers.isOriginAllowed;
  helpers.randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

  try {
    // 1. No-Code request-link creates scoped challenge + signed cookie.
    const reqRes = await handleNoCodeAuthRoute(
      post('/api/auth/nc/telegram/request-link', { brand_unique_code: BRAND, return_to: RETURN_TO }),
      env,
      helpers,
    );
    assert.equal(reqRes.status, 200);
    const reqData = await reqRes.json();
    assert.match(reqData.login_url, /^https:\/\/t\.me\/SocialAgentAuthBot\?start=[A-Za-z0-9_-]{32,64}$/);
    const cookie = (reqRes.headers.get('set-cookie') || '').split(';')[0];
    assert.match(cookie, /^__Host-sa_tg_flow=/);

    // 2. Verify is pending before webhook confirmation.
    const pendingRes = await handleNoCodeAuthRoute(
      new Request('https://socialagent.site/api/auth/nc/telegram/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://socialagent.site', cookie },
        body: JSON.stringify({ brand_unique_code: BRAND, return_to: RETURN_TO, challenge_id: reqData.challenge_id }),
      }),
      env,
      helpers,
    );
    assert.equal(pendingRes.status, 200);
    assert.equal((await pendingRes.json()).status, 'pending');

    // 3. Existing shared Telegram webhook confirms the challenge.
    const startToken = new URL(reqData.login_url).searchParams.get('start');
    const webhookRes = await handleTelegramAuthRoute(
      new Request('https://socialagent.site/api/auth/telegram/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'unit-test-webhook-secret',
        },
        body: JSON.stringify({
          message: {
            chat: { id: 7770001, type: 'private' },
            from: { id: 7770001, first_name: 'Tariq' },
            text: `/start ${startToken}`,
          },
        }),
      }),
      env,
      tgHelpers,
    );
    assert.equal(webhookRes.status, 200);
    assert.equal(flow.store.get(`telegram-login:challenge:${reqData.challenge_id}`).confirmed, true);

    // 4. Mother-site verify rejects a No-Code scoped challenge.
    const crossScope = await handleTelegramAuthRoute(
      new Request('https://socialagent.site/api/auth/telegram/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://socialagent.site', cookie },
        body: JSON.stringify({ challenge_id: reqData.challenge_id }),
      }),
      env,
      tgHelpers,
    );
    assert.equal(crossScope.status, 403);
    assert.equal((await crossScope.json()).error, 'CHALLENGE_SCOPE_MISMATCH');

    // 5. No-Code verify rejects a different brand/return_to.
    const crossBrand = await handleNoCodeAuthRoute(
      new Request('https://socialagent.site/api/auth/nc/telegram/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://socialagent.site', cookie },
        body: JSON.stringify({ brand_unique_code: otherBrand, return_to: otherReturnTo, challenge_id: reqData.challenge_id }),
      }),
      env,
      helpers,
    );
    assert.equal(crossBrand.status, 403);
    assert.equal((await crossBrand.json()).error, 'CHALLENGE_BRAND_MISMATCH');

    // 6. Matching brand + cookie verifies and issues a one-time handoff code.
    const verifiedRes = await handleNoCodeAuthRoute(
      new Request('https://socialagent.site/api/auth/nc/telegram/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://socialagent.site', cookie },
        body: JSON.stringify({ brand_unique_code: BRAND, return_to: RETURN_TO, challenge_id: reqData.challenge_id }),
      }),
      env,
      helpers,
    );
    assert.equal(verifiedRes.status, 200);
    const verified = await verifiedRes.json();
    assert.equal(verified.status, 'verified');
    assert.equal(verified.user.telegram_chat_id, '7770001');
    const handoffCode = new URL(verified.redirect_url).searchParams.get('code');
    assert.ok(handoffCode);

    // 7. Server-to-server /exchange mints JWT carrying telegram_chat_id + brand_unique_code.
    const exchangeRes = await handleNoCodeAuthRoute(
      post('/api/auth/nc/exchange', { code: handoffCode, brand_unique_code: BRAND, return_to: RETURN_TO }, { origin: null }),
      env,
      helpers,
    );
    assert.equal(exchangeRes.status, 200);
    const exchanged = await exchangeRes.json();
    assert.equal(exchanged.user.telegram_chat_id, '7770001');
    assert.equal(exchanged.user.brand_unique_code, BRAND);
    const payload = decodeJwt(exchanged.token);
    assert.equal(payload.sub, 'telegram-7770001@users.invalid');
    assert.equal(payload.brand_unique_code, BRAND);
    assert.equal(payload.telegram_chat_id, '7770001');
    assert.equal(payload.auth_provider, 'telegram');
    assert.equal(payload.telegram_name, 'Tariq');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/auth/nc/login shows tenant brand name and safe HTTPS logo when present in BRAND_KV', async () => {
  const { env, helpers } = makeEnv();
  const brandData = JSON.stringify({
    brand_unique_code: BRAND,
    brand_name: 'RSG Academy',
    logo_url: 'https://cdn.rsg.example/logo.png',
  });
  env.BRAND_KV = {
    async get(key) { return key === `brand:${BRAND}` ? brandData : null; },
  };
  const res = await handleNoCodeAuthRoute(
    new Request(`https://socialagent.site/api/auth/nc/login?brand=${BRAND}&return_to=${encodeURIComponent(RETURN_TO)}`),
    env,
    helpers,
  );
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /RSG Academy/);
  assert.match(html, /https:\/\/cdn\.rsg\.example\/logo\.png/);
  assert.match(html, /sessionStorage\.setItem/);
  assert.match(html, /\| webhook:/);
  assert.match(html, /I clicked Start — Verify & Sign In/);
  assert.match(html, /Open the Telegram bot again/);
  assert.doesNotMatch(html, /Social Agent/i);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new Function(scriptMatch[1]));
});

test('No-Code client worker renders in-tab tenant-branded auth UI and proxies Telegram verify -> handoff cookie same-origin', async () => {
  const { buildClientWorkerSource } = await import('../middle-worker/src/clientTemplate.js');
  const source = buildClientWorkerSource({
    design: {
      siteName: 'RSG Academy',
      logoUrl: 'https://cdn.rsg.example/logo.png',
      primaryColor: '#0ea5e9',
      categories: [],
    },
  });
  const modUrl = `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
  const worker = (await import(modUrl)).default;

  const env = {
    BRAND_UNIQUE_CODE: BRAND,
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    AUTH_EXCHANGE_URL: 'https://socialagent.site/api/auth/nc/exchange',
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
  };

  // 1. /login renders in-tab on tenant origin (no external redirect) with brand name & logo
  const loginRes = await worker.fetch(new Request('https://rsg.socialagent.site/login'), env, { waitUntil() {} });
  assert.equal(loginRes.status, 200);
  const loginHtml = await loginRes.text();
  assert.match(loginHtml, /RSG Academy/);
  assert.match(loginHtml, /https:\/\/cdn\.rsg\.example\/logo\.png/);
  assert.match(loginHtml, /Continue with Telegram/);
  assert.match(loginHtml, /I clicked Start — Verify & Sign In/);
  assert.match(loginHtml, /Open the Telegram bot again/);
  assert.doesNotMatch(loginHtml, /Social Agent/i);
  assert.doesNotMatch(loginHtml, /socialagent\.site\/api\/auth\/nc\/login/i);

  // Inline script parses cleanly
  const inlineScripts = [...loginHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(inlineScripts.length >= 1);
  for (const m of inlineScripts) {
    assert.doesNotThrow(() => new Function(m[1]));
  }

  // 2. Same-origin /api/auth/nc/telegram/request-link proxy sets __Host-sa_tg_flow cookie first-party
  const origFetch = globalThis.fetch;
  const upstreamCalls = [];
  globalThis.fetch = async (reqUrl, init) => {
    const u = String(reqUrl);
    const hdrs = new Headers(init?.headers || {});
    const body = init?.body ? JSON.parse(init.body) : null;
    upstreamCalls.push({ url: u, origin: hdrs.get('origin'), cookie: hdrs.get('cookie'), body });
    if (u.endsWith('/api/auth/nc/telegram/request-link')) {
      return new Response(JSON.stringify({
        ok: true,
        challenge_id: '11111111-1111-4111-8111-111111111111',
        login_url: 'https://t.me/AgentofAuth_bot?start=abc123',
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': '__Host-sa_tg_flow=signed_flow_tok; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300',
        },
      });
    }
    if (u.endsWith('/api/auth/nc/telegram/verify')) {
      return new Response(JSON.stringify({
        ok: true,
        status: 'verified',
        redirect_url: 'https://rsg.socialagent.site/auth/callback?code=handoff_tok_1',
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': '__Host-sa_tg_flow=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
        },
      });
    }
    if (u.endsWith('/api/auth/nc/exchange')) {
      return new Response(JSON.stringify({ ok: true, token: 'tenant_jwt_abc' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const reqLinkRes = await worker.fetch(new Request('https://rsg.socialagent.site/api/auth/nc/telegram/request-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://rsg.socialagent.site' },
      body: JSON.stringify({ brand_unique_code: 'spoofed', return_to: 'https://evil.example/auth/callback' }),
    }), env, { waitUntil() {} });
    assert.equal(reqLinkRes.status, 200);
    assert.match(reqLinkRes.headers.get('set-cookie') || '', /^__Host-sa_tg_flow=signed_flow_tok/);
    assert.equal(upstreamCalls[0].origin, 'https://socialagent.site');
    assert.equal(upstreamCalls[0].body.brand_unique_code, BRAND);
    assert.equal(upstreamCalls[0].body.return_to, 'https://rsg.socialagent.site/auth/callback');

    const verifyRes = await worker.fetch(new Request('https://rsg.socialagent.site/api/auth/nc/telegram/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://rsg.socialagent.site',
        cookie: '__Host-sa_tg_flow=signed_flow_tok',
      },
      body: JSON.stringify({ challenge_id: '11111111-1111-4111-8111-111111111111' }),
    }), env, { waitUntil() {} });
    assert.equal(verifyRes.status, 200);
    assert.equal(upstreamCalls[1].cookie, '__Host-sa_tg_flow=signed_flow_tok');
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.redirect_url, 'https://rsg.socialagent.site/auth/callback?code=handoff_tok_1');

    const cbRes = await worker.fetch(new Request(verifyBody.redirect_url), env, { waitUntil() {} });
    assert.equal(cbRes.status, 302);
    assert.match(cbRes.headers.get('set-cookie') || '', /^nc_session=tenant_jwt_abc;/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('custom-domain Telegram login proxy trusts gateway x-forwarded-host, prefers AUTH_WORKER binding, and exposes safe diagnostic code on non-JSON upstream errors', async () => {
  const { default: worker } = await import('../nocode-client-worker/src/index.js');
  const serviceCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('external fetch should not be called when AUTH_WORKER is bound');
  };

  try {
    const envWithBinding = {
      BRAND_UNIQUE_CODE: BRAND,
      AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
      AUTH_WORKER: {
        async fetch(req) {
          const parsedUrl = new URL(req.url);
          const body = await req.json();
          serviceCalls.push({ pathname: parsedUrl.pathname, body, accept: req.headers.get('accept') });
          if (parsedUrl.pathname === '/api/auth/nc/telegram/request-link') {
            return new Response(JSON.stringify({
              ok: true,
              challenge_id: '22222222-2222-4222-8222-222222222222',
              login_url: 'https://t.me/AgentofAuth_bot?start=custom_tok_1',
              expires_at: Date.now() + 300000,
            }), {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'set-cookie': '__Host-sa_tg_flow=custom_flow_tok; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300',
              },
            });
          }
          if (parsedUrl.pathname === '/api/auth/nc/telegram/verify') {
            return new Response('<html><title>522 Connection timed out</title></html>', {
              status: 522,
              headers: { 'content-type': 'text/html' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      },
    };

    // Custom domain proxied through gatewayworker arrives on *.workers.dev with x-forwarded-host
    const reqRes = await worker.fetch(new Request('https://nc-2-000002.socialagent-pool.workers.dev/api/auth/nc/telegram/request-link', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://rsgedu.online',
        'x-forwarded-host': 'rsgedu.online',
        'x-forwarded-proto': 'https',
        'x-social-agent-gateway': '1',
      },
      body: JSON.stringify({ return_to: 'https://rsgedu.online/auth/callback' }),
    }), envWithBinding, { waitUntil() {} });
    assert.equal(reqRes.status, 200);
    assert.match(reqRes.headers.get('set-cookie') || '', /^__Host-sa_tg_flow=custom_flow_tok/);
    const reqBody = await reqRes.json();
    assert.equal(reqBody.login_url, 'https://t.me/AgentofAuth_bot?start=custom_tok_1');
    assert.equal(serviceCalls[0].body.return_to, 'https://rsgedu.online/auth/callback');
    assert.equal(serviceCalls[0].body.brand_unique_code, BRAND);
    assert.equal(serviceCalls[0].accept, 'application/json');

    // Non-JSON HTML error page from upstream surfaces a safe diagnostic code instead of blind generic text
    const badRes = await worker.fetch(new Request('https://nc-2-000002.socialagent-pool.workers.dev/api/auth/nc/telegram/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://rsgedu.online',
        'x-forwarded-host': 'rsgedu.online',
        'x-forwarded-proto': 'https',
        'x-social-agent-gateway': '1',
      },
      body: JSON.stringify({ challenge_id: '22222222-2222-4222-8222-222222222222' }),
    }), envWithBinding, { waitUntil() {} });
    assert.equal(badRes.status, 522);
    const badBody = await badRes.json();
    assert.equal(badBody.ok, false);
    assert.equal(badBody.error, 'AUTH_UPSTREAM_HTTP_522');
    assert.match(badBody.message, /AUTH_UPSTREAM_HTTP_522/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
