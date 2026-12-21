import { EmailMessage } from 'cloudflare:email';

const OTP_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function randomCode() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
}

function rawEmail({ from, to, subject, text }) {
  return [
    `From: Social Agent <${from}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    text,
  ].join('\r\n');
}

async function hashText(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, salt = crypto.randomUUID()) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 120000, hash: 'SHA-256' }, key, 256);
  return { salt, hash: [...new Uint8Array(bits)].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
}

async function issueSession(record, env) {
  const token = crypto.randomUUID();
  await record.storeSession(await hashText(token), Date.now() + SESSION_TTL_SECONDS * 1000);
  return `session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}

async function sendCode(env, email, code) {
  const from = env.EMAIL_FROM;
  if (!env.EMAIL || !from) throw new Error('Email binding is not configured.');
  const message = rawEmail({
    from,
    to: email,
    subject: 'Your Social Agent verification code',
    text: `Your Social Agent verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
  });
  await env.EMAIL.send(new EmailMessage(from, email, message));
}

async function requestCode(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const intent = body.intent === 'signup' ? 'signup' : 'signin';
  if (!EMAIL_RE.test(email)) return json({ message: 'Enter a valid email address.' }, 400);
  const id = env.USER_RECORDS.idFromName(email);
  const record = env.USER_RECORDS.get(id);
  const user = await record.getUser();
  if (intent === 'signin' && !user) return json({ message: 'No Social Agent account was found for this email.' }, 404);
  if (intent === 'signup' && user?.passwordHash) return json({ message: 'An account already exists for this email. Please sign in.' }, 409);
  const code = randomCode();
  await record.saveOtp({ codeHash: await hashText(code), intent, expiresAt: Date.now() + OTP_TTL_MS });
  await sendCode(env, email, code);
  return json({ ok: true });
}

async function verifyCode(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const intent = body.intent === 'signup' ? 'signup' : 'signin';
  if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) return json({ message: 'The email or verification code is invalid.' }, 400);
  const record = env.USER_RECORDS.get(env.USER_RECORDS.idFromName(email));
  const otp = await record.getOtp();
  if (!otp || otp.expiresAt < Date.now() || otp.codeHash !== await hashText(code)) return json({ message: 'The verification code is invalid or expired.' }, 400);
  await record.clearOtp();
  if (intent === 'signup') {
    await record.markEmailVerified(email);
    return json({ ok: true, needsPassword: true });
  }
  const user = await record.getUser();
  if (!user?.passwordHash) return json({ message: 'Complete sign up before signing in.' }, 409);
  const cookie = await issueSession(record, env);
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}

async function setPassword(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!EMAIL_RE.test(email) || password.length < 8) return json({ message: 'Use a valid email and a password with at least 8 characters.' }, 400);
  const record = env.USER_RECORDS.get(env.USER_RECORDS.idFromName(email));
  const user = await record.getUser();
  if (!user?.emailVerifiedAt) return json({ message: 'Verify your email before setting a password.' }, 403);
  const { salt, hash } = await hashPassword(password);
  await record.savePassword({ passwordHash: hash, passwordSalt: salt });
  const cookie = await issueSession(record, env);
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}

export class UserRecord {
  constructor(state) { this.state = state; }
  async getUser() { return (await this.state.storage.get('user')) || null; }
  async getOtp() { return (await this.state.storage.get('otp')) || null; }
  async saveOtp(otp) { await this.state.storage.put('otp', otp); }
  async clearOtp() { await this.state.storage.delete('otp'); }
  async markEmailVerified(email) {
    const user = (await this.getUser()) || { email };
    user.email = email;
    user.emailVerifiedAt = Date.now();
    await this.state.storage.put('user', user);
  }
  async savePassword(password) {
    const user = (await this.getUser()) || {};
    await this.state.storage.put('user', { ...user, ...password, updatedAt: Date.now() });
  }
  async storeSession(sessionHash, expiresAt) { await this.state.storage.put(`session:${sessionHash}`, { expiresAt }); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/api/auth/request-code') {
      try { return await requestCode(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to send the verification email.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/verify-code') {
      try { return await verifyCode(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to verify the code.' }, 503); }
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/set-password') {
      try { return await setPassword(request, env); } catch (error) { console.error(error); return json({ message: 'Unable to save the password.' }, 503); }
    }
    return new Response('Not found', { status: 404 });
  },
};
