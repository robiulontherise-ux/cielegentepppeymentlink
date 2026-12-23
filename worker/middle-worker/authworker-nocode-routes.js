// Ready-to-wire route module for the main `authworker` (worker/src/index.js).
// Verifies brand_unique_code + return_to hostname against BRAND_KV (`allowed-host:{hostname}`),
// then stores OTP & sessions in AuthVerifyObject keyed by `${brand_unique_code}:${email}`
// so each No-Code site has isolated user identity matching the main login flow.
//
// Mount inside authworker fetch():
//   import { handleNoCodeAuthRoute } from './authworker-nocode-routes.js';
//   if (url.pathname.startsWith('/api/auth/nc/')) {
//     return handleNoCodeAuthRoute(request, env, { json, readJson, normalizeEmail, hashText, randomCode, randomToken, signJwt, sendCode });
//   }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const HANDOFF_TTL_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const JWT_ISSUER = 'social-agent';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function parseSafeReturnTo(rawReturnTo) {
  try {
    const parsed = new URL(String(rawReturnTo || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.pathname !== '/auth/callback') return null;
    return parsed;
  } catch {
    return null;
  }
}

async function isBrandHostAllowed(env, brandCode, hostname) {
  if (!env.BRAND_KV || !BRAND_CODE_RE.test(brandCode) || !hostname) return false;
  const mapped = await env.BRAND_KV.get(`allowed-host:${hostname.toLowerCase()}`);
  return mapped === brandCode;
}

// Durable Object key isolates accounts strictly per brand_unique_code + email.
function getBrandEmailDo(env, brandCode, email) {
  return env.AUTH_VERIFY_OBJECT.get(env.AUTH_VERIFY_OBJECT.idFromName(`nc:${brandCode}:${email}`));
}

function getHandoffDo(env, codeHash) {
  return env.AUTH_VERIFY_OBJECT.get(env.AUTH_VERIFY_OBJECT.idFromName(`nc-handoff:${codeHash}`));
}

function renderBrandedLoginPage({ brandCode, returnTo, hostname }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Sign in — ${escHtml(hostname)}</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#050505;color:#f4f4f5;font-family:system-ui,sans-serif;padding:20px}
.box{width:100%;max-width:400px;background:#111113;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:28px}
h1{margin:0 0 6px;font-size:1.35rem}p{margin:0 0 18px;font-size:.9rem;opacity:.72}
label{display:block;font-size:.84rem;opacity:.82;margin-bottom:6px}
input{width:100%;background:#0a0a0c;color:#f4f4f5;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:10px 12px;font:inherit;margin-bottom:12px}
button{width:100%;background:#10b981;color:#050505;border:0;border-radius:10px;padding:11px;font-weight:700;cursor:pointer;font-size:.95rem}
.msg{margin-top:12px;font-size:.88rem;color:#fca5a5}.ok{color:#6ee7b7}.hide{display:none}
</style></head><body><div class="box">
<h1>Sign in to ${escHtml(hostname)}</h1>
<p>Brand: ${escHtml(brandCode)}</p>
<form id="reqForm"><label>Email</label><input id="email" type="email" required placeholder="you@example.com" /><button type="submit">Send Login Code</button></form>
<form id="verForm" class="hide"><label>6-Digit Code</label><input id="code" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="123456" /><button type="submit">Verify &amp; Continue</button></form>
<div id="msg" class="msg"></div>
<script>
const brand=${JSON.stringify(brandCode)};
const returnTo=${JSON.stringify(returnTo)};
let savedEmail='';
const msg=document.getElementById('msg');
document.getElementById('reqForm').onsubmit=async(e)=>{
  e.preventDefault();msg.className='msg';msg.textContent='Sending code...';
  savedEmail=document.getElementById('email').value.trim();
  const r=await fetch('/api/auth/nc/request-code',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({brand_unique_code:brand,return_to:returnTo,email:savedEmail})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){msg.textContent=d.message||'Failed to send code.';return;}
  document.getElementById('reqForm').classList.add('hide');
  document.getElementById('verForm').classList.remove('hide');
  msg.className='msg ok';msg.textContent='Verification code sent to your email.';
};
document.getElementById('verForm').onsubmit=async(e)=>{
  e.preventDefault();msg.className='msg';msg.textContent='Verifying...';
  const code=document.getElementById('code').value.trim();
  const r=await fetch('/api/auth/nc/verify-code',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({brand_unique_code:brand,return_to:returnTo,email:savedEmail,code})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){msg.textContent=d.message||'Invalid code.';return;}
  location.href=d.redirect_url;
};
</script></div></body></html>`;
}

export async function handleNoCodeAuthRoute(request, env, helpers) {
  const { json, readJson, normalizeEmail, hashText, randomCode, randomToken, signJwt } = helpers;
  const url = new URL(request.url);

  // 1. Hosted login page linked from every No-Code site's footer Login button.
  if (request.method === 'GET' && url.pathname === '/api/auth/nc/login') {
    const brandCode = String(url.searchParams.get('brand') || '').trim();
    const returnUrl = parseSafeReturnTo(url.searchParams.get('return_to'));
    if (!BRAND_CODE_RE.test(brandCode) || !returnUrl) {
      return json({ message: 'Invalid brand or return_to URL.' }, 400);
    }
    const allowed = await isBrandHostAllowed(env, brandCode, returnUrl.hostname);
    if (!allowed) {
      return json({ message: 'This domain is not authorized for the specified brand.' }, 403);
    }
    return new Response(
      renderBrandedLoginPage({ brandCode, returnTo: returnUrl.toString(), hostname: returnUrl.hostname }),
      { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    );
  }

  // 2. Request OTP code scoped strictly to brand_unique_code + email in DO.
  if (request.method === 'POST' && url.pathname === '/api/auth/nc/request-code') {
    const body = await readJson(request);
    const brandCode = String(body.brand_unique_code || '').trim();
    const email = normalizeEmail(body.email);
    const returnUrl = parseSafeReturnTo(body.return_to);
    if (!BRAND_CODE_RE.test(brandCode) || !EMAIL_RE.test(email) || !returnUrl) {
      return json({ message: 'Enter a valid email, brand code, and return URL.' }, 400);
    }
    if (!(await isBrandHostAllowed(env, brandCode, returnUrl.hostname))) {
      return json({ message: 'Domain is not allowed for this brand.' }, 403);
    }

    const record = getBrandEmailDo(env, brandCode, email);
    const existingOtp = await record.getOtp();
    const now = Date.now();
    if (existingOtp?.lastSentAt && now - existingOtp.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - existingOtp.lastSentAt)) / 1000);
      return json({ message: `Please wait ${waitSeconds} seconds.` }, 429, { 'retry-after': String(waitSeconds) });
    }

    const code = randomCode();
    await record.saveOtp({
      codeHash: await hashText(code),
      intent: 'nc_login',
      attempts: 0,
      lastSentAt: now,
      expiresAt: now + OTP_TTL_MS,
    });

    const from = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';
    if (!env.EMAIL || !EMAIL_RE.test(from)) {
      await record.clearOtp();
      return json({ message: 'Email service is not configured.' }, 503);
    }
    try {
      await env.EMAIL.send({
        from: { email: from, name: returnUrl.hostname },
        to: email,
        subject: `Login Code: ${code}`,
        text: `Your login code for ${returnUrl.hostname} is ${code}. It expires in 10 minutes.`,
        html: `<p>Your login code for <strong>${escHtml(returnUrl.hostname)}</strong> is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`,
      });
    } catch (err) {
      await record.clearOtp();
      throw err;
    }
    return json({ ok: true });
  }

  // 3. Verify OTP and issue a short-lived one-time handoff code back to client site.
  if (request.method === 'POST' && url.pathname === '/api/auth/nc/verify-code') {
    const body = await readJson(request);
    const brandCode = String(body.brand_unique_code || '').trim();
    const email = normalizeEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const returnUrl = parseSafeReturnTo(body.return_to);
    if (!BRAND_CODE_RE.test(brandCode) || !EMAIL_RE.test(email) || !/^\d{6}$/.test(code) || !returnUrl) {
      return json({ message: 'Invalid verification request.' }, 400);
    }
    if (!(await isBrandHostAllowed(env, brandCode, returnUrl.hostname))) {
      return json({ message: 'Domain is not allowed for this brand.' }, 403);
    }

    const record = getBrandEmailDo(env, brandCode, email);
    const otp = await record.getOtp();
    if (!otp || otp.expiresAt < Date.now() || otp.intent !== 'nc_login') {
      await record.clearOtp();
      return json({ message: 'Code expired or invalid.' }, 400);
    }

    const submittedHash = await hashText(code);
    if (!timingSafeEqualText(otp.codeHash, submittedHash)) {
      const attempts = (otp.attempts || 0) + 1;
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await record.clearOtp();
        return json({ message: 'Too many invalid attempts.' }, 429);
      }
      await record.saveOtp({ ...otp, attempts });
      return json({ message: 'Code expired or invalid.' }, 400);
    }

    await record.clearOtp();
    await record.markEmailVerified(email);

    // Issue 60-second single-use handoff code so session JWT never appears in a browser URL.
    const handoffCode = randomToken(32);
    const handoffHash = await hashText(handoffCode);
    const handoffDo = getHandoffDo(env, handoffHash);
    await handoffDo.saveSetupToken({
      tokenHash: handoffHash,
      purpose: 'nc_handoff',
      email,
      brandCode,
      returnTo: returnUrl.toString(),
      expiresAt: Date.now() + HANDOFF_TTL_MS,
    });

    returnUrl.searchParams.set('code', handoffCode);
    return json({ ok: true, redirect_url: returnUrl.toString() });
  }

  // 4. Server-to-server code exchange called by Client Worker /auth/callback.
  if (request.method === 'POST' && url.pathname === '/api/auth/nc/exchange') {
    const body = await readJson(request);
    const handoffCode = typeof body.code === 'string' ? body.code.trim() : '';
    const brandCode = String(body.brand_unique_code || '').trim();
    const returnTo = String(body.return_to || '').trim();
    if (!handoffCode || !BRAND_CODE_RE.test(brandCode) || !returnTo) {
      return json({ message: 'Invalid exchange request.' }, 400);
    }

    const handoffHash = await hashText(handoffCode);
    const handoffDo = getHandoffDo(env, handoffHash);
    const saved = await handoffDo.getSetupToken();
    await handoffDo.clearSetupToken();

    if (
      !saved
      || saved.purpose !== 'nc_handoff'
      || saved.expiresAt < Date.now()
      || saved.brandCode !== brandCode
      || saved.returnTo !== returnTo
    ) {
      return json({ message: 'Exchange code invalid or expired.' }, 403);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const jti = crypto.randomUUID();
    const exp = nowSec + SESSION_TTL_SECONDS;
    const token = await signJwt(
      {
        sub: saved.email,
        email: saved.email,
        brand_unique_code: saved.brandCode,
        iss: JWT_ISSUER,
        iat: nowSec,
        exp,
        jti,
      },
      env.JWT_Secret,
    );
    const userRecord = getBrandEmailDo(env, saved.brandCode, saved.email);
    await userRecord.storeSession(await hashText(jti), exp * 1000);

    return json({ ok: true, token, user: { email: saved.email, brand_unique_code: saved.brandCode } });
  }

  return json({ message: 'Not found.' }, 404);
}
