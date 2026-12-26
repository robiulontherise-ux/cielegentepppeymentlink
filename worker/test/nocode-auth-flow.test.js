import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { handleNoCodeAuthRoute } from '../src/nocode-auth/routes.js';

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

test('GET /api/auth/nc/login renders Sign In / Sign Up / Forgot Password tabs', async () => {
  const { env, helpers } = makeEnv();

  const response = await handleNoCodeAuthRoute(new Request(loginPageUrl()), env, helpers);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /Sign in to myshop\.socialagent\.site/);
  assert.match(html, /data-tab="signin"/);
  assert.match(html, /data-tab="signup"/);
  assert.match(html, /data-tab="forgot"/);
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



