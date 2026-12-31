import crypto from 'node:crypto';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROFILE_PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const SESSION_COOKIE = 'sa_session';
const TELEGRAM_COUNTRIES = {
  BD: '+880',
  PK: '+92',
  IN: '+91',
  NP: '+977',
  LK: '+94',
  MY: '+60',
  VN: '+84',
  PH: '+63',
  ID: '+62',
};

function createMockAuthMiddleware() {
  // In-memory store (resets when server restarts)
  const users = new Map();
  const otps = new Map();
  const setupTokens = new Map();
  const sessions = new Map();
  const avatars = new Map();

  const sendJson = (res, status, data, headers = {}) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end(JSON.stringify(data));
  };

  const readBuffer = (req, limit = PROFILE_PHOTO_MAX_BYTES + 256 * 1024) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          reject(Object.assign(new Error('Payload too large.'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const readJson = async (req) => {
    try {
      const buf = await readBuffer(req, 64 * 1024);
      return buf.length ? JSON.parse(buf.toString('utf8')) : {};
    } catch {
      return {};
    }
  };

  const parseCookies = (req) => {
    const out = {};
    const header = req.headers.cookie || '';
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
    return out;
  };

  const extractToken = (req) => {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
    return parseCookies(req)[SESSION_COOKIE] || '';
  };

  const getSessionEmail = (req) => {
    const token = extractToken(req);
    if (!token) return null;
    const session = sessions.get(token);
    if (!session || session.expiresAt < Date.now()) {
      if (session) sessions.delete(token);
      return null;
    }
    return session.email;
  };

  const buildCookie = (token, maxAgeSec) =>
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;

  const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => {
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return { salt, hash };
  };

  const verifyPassword = (password, user) => {
    if (!user?.passwordHash || !user?.passwordSalt) return false;
    const candidate = Buffer.from(crypto.scryptSync(password, user.passwordSalt, 64));
    const expected = Buffer.from(user.passwordHash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  };

  const issueSession = (email) => {
    const token = crypto.randomBytes(32).toString('base64url');
    const maxAgeSec = 60 * 60 * 24 * 7;
    sessions.set(token, { email, expiresAt: Date.now() + maxAgeSec * 1000 });
    return { token, cookie: buildCookie(token, maxAgeSec) };
  };

  const profilePayload = (email) => {
    const user = users.get(email);
    const p = user?.profile || {};
    return {
      name: p.name || '',
      telegramCountryIso: p.telegramCountryIso || '',
      telegramDialCode: p.telegramDialCode || '',
      telegramNumber: p.telegramNumber || '',
      avatarUrl: p.avatarKey ? `/api/auth/profile/avatar?v=${encodeURIComponent(p.avatarUpdatedAt || '1')}` : '',
      avatarUpdatedAt: p.avatarUpdatedAt || null,
    };
  };

  const parseMultipartFile = (buffer, contentType) => {
    const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
    if (!match) return null;
    const boundary = Buffer.from(`--${match[1] || match[2]}`);
    let start = buffer.indexOf(boundary);
    while (start !== -1) {
      const partStart = start + boundary.length;
      if (buffer[partStart] === 0x2d && buffer[partStart + 1] === 0x2d) break;
      const headerStart = partStart + (buffer[partStart] === 0x0d ? 2 : 1);
      const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), headerStart);
      if (headerEnd === -1) break;
      const nextBoundary = buffer.indexOf(boundary, headerEnd + 4);
      if (nextBoundary === -1) break;
      const headers = buffer.slice(headerStart, headerEnd).toString('utf8');
      if (/name="file"/i.test(headers)) {
        const mimeMatch = /content-type:\s*([^\r\n;]+)/i.exec(headers);
        const contentTypeVal = mimeMatch ? mimeMatch[1].trim().toLowerCase() : '';
        const bodyEnd = buffer[nextBoundary - 2] === 0x0d ? nextBoundary - 2 : nextBoundary - 1;
        return { contentType: contentTypeVal, data: buffer.slice(headerEnd + 4, bodyEnd) };
      }
      start = nextBoundary;
    }
    return null;
  };

  return async (req, res, next) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/auth/')) return next();

    try {
      if (req.method === 'POST' && url.pathname === '/api/auth/request-code') {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const intent = body.intent === 'reset' ? 'reset' : 'signup';
        if (!EMAIL_RE.test(email)) return sendJson(res, 400, { message: 'Enter a valid email address.' });
        if (intent === 'signup' && users.has(email)) {
          return sendJson(res, 409, { message: 'An account already exists for this email. Please sign in.', code: 'ACCOUNT_EXISTS' });
        }
        const code = String(crypto.randomInt(100000, 1000000));
        otps.set(email, { code, intent, expiresAt: Date.now() + 10 * 60 * 1000 });
        console.info(`[mock-auth] ${intent} code for ${email}: ${code} (local fallback: 123456)`);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/verify-code') {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const intent = body.intent === 'reset' ? 'reset' : 'signup';
        if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
          return sendJson(res, 400, { message: 'Enter a valid email and 6-digit verification code.' });
        }
        const pending = otps.get(email);
        if (!pending || pending.intent !== intent || pending.expiresAt < Date.now()) {
          return sendJson(res, 400, { message: 'Request a new verification code first.' });
        }
        if (code !== pending.code && code !== '123456') {
          return sendJson(res, 400, { message: 'Invalid verification code.' });
        }
        otps.delete(email);
        const setupToken = crypto.randomBytes(24).toString('base64url');
        setupTokens.set(setupToken, { email, intent, expiresAt: Date.now() + 15 * 60 * 1000 });
        return sendJson(res, 200, { ok: true, needsPassword: true, setupToken });
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/set-password') {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
        const setupToken = typeof body.setupToken === 'string' ? body.setupToken : '';
        const intent = body.intent === 'reset' ? 'reset' : 'signup';
        if (password.length < 8) return sendJson(res, 400, { message: 'Password must be at least 8 characters.' });
        if (password !== confirmPassword) return sendJson(res, 400, { message: 'Passwords do not match.' });
        const setup = setupTokens.get(setupToken);
        if (!setup || setup.email !== email || setup.intent !== intent || setup.expiresAt < Date.now()) {
          return sendJson(res, 403, { message: 'Your verification session expired. Request a new code.', code: 'SETUP_TOKEN_INVALID' });
        }
        setupTokens.delete(setupToken);
        const { salt, hash } = hashPassword(password);
        const existing = users.get(email) || { email, profile: {} };
        users.set(email, { ...existing, email, passwordHash: hash, passwordSalt: salt });
        if (intent === 'reset') {
          for (const [k, s] of sessions.entries()) {
            if (s.email === email) sessions.delete(k);
          }
        }
        const { token, cookie } = issueSession(email);
        return sendJson(res, 200, { ok: true, user: { email }, token }, { 'set-cookie': cookie });
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const user = users.get(email);
        if (!user || !verifyPassword(password, user)) {
          return sendJson(res, 401, { message: 'Invalid email or password.' });
        }
        const { token, cookie } = issueSession(email);
        return sendJson(res, 200, { ok: true, user: { email }, token }, { 'set-cookie': cookie });
      }

      if (req.method === 'GET' && url.pathname === '/api/auth/me') {
        const email = getSessionEmail(req);
        if (!email) return sendJson(res, 401, { message: 'Not authenticated.' });
        const rawCountry = String(req.headers['cf-ipcountry'] || '').trim().toUpperCase();
        const country = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX' && rawCountry !== 'T1' ? rawCountry : '';
        return sendJson(res, 200, { ok: true, country, user: { email } });
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
        const token = extractToken(req);
        if (token) sessions.delete(token);
        return sendJson(res, 200, { ok: true }, { 'set-cookie': buildCookie('', 0) });
      }

      if (req.method === 'GET' && url.pathname === '/api/auth/profile') {
        const email = getSessionEmail(req);
        if (!email) return sendJson(res, 401, { message: 'Not authenticated.' });
        return sendJson(res, 200, { ok: true, profile: profilePayload(email) });
      }

      if (req.method === 'GET' && url.pathname === '/api/auth/profile/location') {
        const rawCountry = String(req.headers['cf-ipcountry'] || '').trim().toUpperCase();
        const countryIso = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX' && rawCountry !== 'T1' ? rawCountry : '';
        return sendJson(res, 200, { ok: true, countryIso });
      }

      if (req.method === 'PUT' && url.pathname === '/api/auth/profile') {
        const email = getSessionEmail(req);
        if (!email) return sendJson(res, 401, { message: 'Not authenticated.' });
        const body = await readJson(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const countryIso = typeof body.telegramCountryIso === 'string' ? body.telegramCountryIso.toUpperCase() : '';
        const dialCode = TELEGRAM_COUNTRIES[countryIso];
        const telegramNumber = typeof body.telegramNumber === 'string' ? body.telegramNumber.replace(/\D/g, '') : '';
        const fullDigits = `${(dialCode || '').replace(/\D/g, '')}${telegramNumber}`;
        if (!name || name.length > 80) return sendJson(res, 400, { message: 'Enter a name up to 80 characters.' });
        if (!dialCode || telegramNumber.length < 4 || fullDigits.length > 15) {
          return sendJson(res, 400, { message: 'Choose a listed country and enter a valid Telegram number.' });
        }
        const user = users.get(email) || { email, profile: {} };
        user.profile = {
          ...(user.profile || {}),
          name,
          telegramCountryIso: countryIso,
          telegramDialCode: dialCode,
          telegramNumber,
          updatedAt: Date.now(),
        };
        users.set(email, user);
        return sendJson(res, 200, { ok: true, profile: profilePayload(email) });
      }

      if (req.method === 'PUT' && url.pathname === '/api/auth/profile/avatar') {
        const email = getSessionEmail(req);
        if (!email) return sendJson(res, 401, { message: 'Not authenticated.' });
        const raw = await readBuffer(req);
        const file = parseMultipartFile(raw, req.headers['content-type']);
        if (!file || !file.data.length) return sendJson(res, 400, { message: 'Choose an image file.' });
        if (file.data.length > PROFILE_PHOTO_MAX_BYTES) {
          return sendJson(res, 413, { message: 'Profile photos must be 3 MB or smaller.' });
        }
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.contentType)) {
          return sendJson(res, 415, { message: 'Use a JPG, PNG, or WebP image.' });
        }
        const avatarUpdatedAt = Date.now();
        avatars.set(email, file);
        const user = users.get(email) || { email, profile: {} };
        user.profile = { ...(user.profile || {}), avatarKey: email, avatarUpdatedAt, updatedAt: avatarUpdatedAt };
        users.set(email, user);
        return sendJson(res, 200, { ok: true, avatarUrl: `/api/auth/profile/avatar?v=${avatarUpdatedAt}`, avatarUpdatedAt });
      }

      if (req.method === 'GET' && url.pathname === '/api/auth/profile/avatar') {
        const email = getSessionEmail(req);
        if (!email) return sendJson(res, 401, { message: 'Not authenticated.' });
        const file = avatars.get(email);
        if (!file) return sendJson(res, 404, { message: 'No profile photo has been uploaded.' });
        res.statusCode = 200;
        res.setHeader('content-type', file.contentType);
        res.setHeader('cache-control', 'private, no-store, max-age=0');
        res.setHeader('x-content-type-options', 'nosniff');
        res.end(file.data);
        return;
      }

      return sendJson(res, 404, { message: 'Not found.' });
    } catch (err) {
      return sendJson(res, err?.status || 500, { message: err?.message || 'Internal error.' });
    }
  };
}

function mockAuthPlugin() {
  const middleware = createMockAuthMiddleware();
  return {
    name: 'mock-auth-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), react(), mockAuthPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
  },
  build: {
    sourcemap: false,
  },
});
