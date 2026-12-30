// No-Code (white-label) login routes for the main `authworker` (worker/src/index.js).
//
// Design contract
// ---------------
// 1. `SOCIAL_AGENT_WEBSITE_SERVICE_KV` is the single source of truth for *which hostname
//    belongs to which brand and whether the site is switched on*. It is READ ONLY here:
//    key = hostname (lowercase), value = JSON
//      { "hostname": "...", "brand_unique_code": "...", "status": "on" | "off" }
//    A bare brand-code string value is also accepted (older records). This KV never holds
//    customer passwords, sessions or account counters.
// 2. Customer accounts live in the dedicated `NOCODE_AUTH_OBJECT` Durable Object, keyed
//    `${brand_unique_code}:email:${email}` (or `${brand_unique_code}:tg:<chat_id>`) so the
//    same email can own separate accounts per brand. See `../account-keys.js`.
// 3. The mother site keeps using `AuthVerifyObject` + `/api/auth/*` — nothing here touches it.
//
// Mounted inside authworker fetch() before the global ALLOWED_ORIGINS gate:
//   import { handleNoCodeAuthRoute } from './nocode-auth/routes.js';
//   if (url.pathname.startsWith('/api/auth/nc/')) {
//     return handleNoCodeAuthRoute(request, env, { json, readJson, normalizeEmail, hashText,
//       randomCode, randomToken, signJwt, isOriginAllowed, hashPassword, verifyPassword });
//   }

import { buildNoCodeLoginEmail } from './email.js';
import {
  customerEmailKey,
  customerLegacyEmailKey,
  customerTelegramKey,
  isTelegramChatId,
  syntheticTelegramEmail,
} from '../account-keys.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const SETUP_TOKEN_TTL_MS = 15 * 60 * 1000;
const HANDOFF_TTL_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_LOGIN_ATTEMPTS = 8;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const JWT_ISSUER = 'social-agent';
const SERVICE_STATUS_BLOCKED = new Set(['off', 'disabled', 'inactive', 'blocked']);

// Shared Telegram login flow state (reuses the mother site's `telegram-login-flow` DO and
// `/api/auth/telegram/webhook`, strictly scoped via `scope: 'nocode'`, `brandCode`, `returnTo`).
const TG_FLOW_COOKIE = '__Host-sa_tg_flow';
const TG_FLOW_TTL_SECONDS = 5 * 60;
const TG_COOKIE_MAX_REQUESTS = 2;
const TG_IP_MAX_REQUESTS = 10;
const TG_FLOW_OBJECT_NAME = 'telegram-login-flow';
const TG_SESSION_SIGNATURE_CONTEXT = 'telegram-login-session:v1';
const TG_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TG_BOT_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const TG_ENCODER = new TextEncoder();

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

// ---------- SOCIAL_AGENT_WEBSITE_SERVICE_KV (hostname -> brand + status) ----------

export async function readServiceHost(env, hostname) {
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = String(hostname || '').trim().toLowerCase();
  if (!kv || !HOSTNAME_RE.test(host)) return null;
  const raw = await kv.get(host);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        hostname: host,
        brandUniqueCode: String(parsed.brand_unique_code || parsed.brand || '').trim(),
        status: String(parsed.status || 'on').trim().toLowerCase() || 'on',
      };
    }
  } catch {
    // Not JSON: fall through to the legacy bare-brand-code format.
  }
  const legacyBrand = String(raw).trim();
  return { hostname: host, brandUniqueCode: legacyBrand, status: 'on' };
}

export async function verifyServiceHost(env, brandCode, hostname) {
  const entry = await readServiceHost(env, hostname);
  if (!entry) return { ok: false, reason: 'unknown_host', entry: null };
  if (entry.brandUniqueCode !== brandCode) return { ok: false, reason: 'brand_mismatch', entry };
  if (SERVICE_STATUS_BLOCKED.has(entry.status)) return { ok: false, reason: 'site_off', entry };
  return { ok: true, reason: '', entry };
}

// Client Brand Name for the OTP subject/header. BRAND_KV `brand:{code}` is the canonical
// record; when it is missing we fall back to the brand code (never a broken email).
async function readBrandName(env, brandCode) {
  const code = String(brandCode || '').trim();
  const kv = env?.BRAND_KV;
  if (!code || !kv || typeof kv.get !== 'function') return '';
  try {
    const raw = await kv.get(`brand:${code}`);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return String(parsed?.brand_name || parsed?.name || parsed?.display_name || parsed?.site_name || parsed?.title || '')
      .trim()
      .slice(0, 80);
  } catch {
    return '';
  }
}

function hostError(json, reason) {
  if (reason === 'site_off') {
    return json({ message: 'This site is currently turned off. Please contact the site owner.', code: 'SITE_OFF' }, 403);
  }
  if (reason === 'brand_mismatch') {
    return json({ message: 'This domain is not authorized for the specified brand.', code: 'HOST_MISMATCH' }, 403);
  }
  return json({ message: 'This domain is not registered for a No-Code site.', code: 'HOST_UNKNOWN' }, 403);
}

// ---------- Durable Object accessors ----------

function normalizeAccountEmailValue(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// Customer accounts live in ONE permanent Durable Object per identity:
//   <brand_unique_code>:email:<email>   or   <brand_unique_code>:tg:<chat_id>
// Accounts created before the prefixed format keep their legacy
// `<brand_unique_code>:<email>` object so no session, OTP, order or access entry
// is ever lost. The customer path never calls Neon.
export async function resolveNoCodeAccountDo(env, brandCode, { email = '', telegramChatId = '' } = {}) {
  const binding = env.NOCODE_AUTH_OBJECT;
  if (!binding) throw new Error('NOCODE_AUTH_OBJECT binding is not configured.');

  const brand = String(brandCode || '').trim();
  const chatId = String(telegramChatId || '').trim();
  if (isTelegramChatId(chatId)) {
    return binding.get(binding.idFromName(customerTelegramKey(brand, chatId)));
  }

  const normalized = normalizeAccountEmailValue(email);
  const canonical = binding.get(binding.idFromName(customerEmailKey(brand, normalized)));
  const legacyKey = customerLegacyEmailKey(brand, normalized);
  if (!legacyKey) return canonical;

  try {
    if (await canonical.getUser()) return canonical;
    const legacy = binding.get(binding.idFromName(legacyKey));
    if (await legacy.getUser()) return legacy;
  } catch (error) {
    console.warn('no-code account key lookup failed', error?.message || 'unknown');
  }
  return canonical;
}

function getHandoffDo(env, codeHash) {
  const binding = env.NOCODE_AUTH_OBJECT;
  if (!binding) throw new Error('NOCODE_AUTH_OBJECT binding is not configured.');
  return binding.get(binding.idFromName(`nc-handoff:${codeHash}`));
}

// ---------- Hosted login page (white-labeled Sign In / Sign Up + Forgot Password view) ----------

function renderLoginPage({ brandCode, returnTo, initialTab = 'signin' }) {
  const startTab = initialTab === 'signup' ? 'signup' : (initialTab === 'forgot' ? 'forgot' : 'signin');
  const activeClass = (name) => (startTab === name ? ' class="active"' : '');
  const hideClass = (name) => (startTab === name ? '' : ' class="hide"');
  const tabsClass = startTab === 'forgot' ? ' class="tabs hide"' : ' class="tabs"';
  const hideTgBlock = startTab === 'forgot' ? ' class="hide"' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>Sign In</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070a10;color:#f4f4f5;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:400px;background:#11151d;border:1px solid rgba(255,255,255,.11);border-radius:16px;padding:26px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.tabs{display:flex;gap:6px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:4px;margin-bottom:20px}
.tabs button{flex:1;background:transparent;border:0;color:rgba(244,244,245,.66);font:inherit;font-size:.86rem;font-weight:600;padding:9px 8px;border-radius:9px;cursor:pointer;transition:background .15s ease,color .15s ease}
.tabs button:hover{color:#f4f4f5}
.tabs button.active{background:#f4f4f5;color:#090d16}
.view-head{margin:0 0 16px;font-size:1.25rem;font-weight:700;letter-spacing:-.02em;color:#f4f4f5}
label{display:block;font-size:.8rem;font-weight:600;color:rgba(244,244,245,.82);margin-bottom:6px}
input{width:100%;height:43px;background:#0a0e16;color:#f4f4f5;border:1px solid rgba(255,255,255,.14);border-radius:9px;padding:0 12px;font:inherit;font-size:.92rem;margin-bottom:13px;outline:none;transition:border-color .15s ease,box-shadow .15s ease}
input::placeholder{color:rgba(244,244,245,.34)}
input:focus{border-color:rgba(244,244,245,.55);box-shadow:0 0 0 3px rgba(244,244,245,.1)}
button.primary{width:100%;min-height:43px;background:#f4f4f5;color:#090d16;border:0;border-radius:9px;padding:10px 14px;font-weight:700;cursor:pointer;font-size:.92rem;transition:background .15s ease,transform .15s ease}
button.primary:hover:not(:disabled){background:#ffffff;transform:translateY(-1px)}
button.primary:disabled{opacity:.6;cursor:not-allowed}
.link-row{display:flex;justify-content:center;margin-top:12px}
button.link{background:none;border:0;color:#cbd5e1;font:inherit;font-size:.82rem;font-weight:600;padding:4px 8px;cursor:pointer;text-decoration:none;transition:color .15s ease}
button.link:hover{color:#ffffff;text-decoration:underline;text-underline-offset:3px}
.divider{display:flex;align-items:center;gap:10px;margin:18px 0 14px;font-size:.7rem;text-transform:uppercase;letter-spacing:.1em;color:rgba(244,244,245,.45)}
.divider::before,.divider::after{content:'';flex:1;height:1px;background:rgba(255,255,255,.12)}
button.telegram{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;border:1px solid rgba(112,174,255,.45);border-radius:9px;color:#dcebff;background:rgba(112,174,255,.12);font:inherit;font-size:.88rem;font-weight:700;cursor:pointer;transition:background .15s ease}
button.telegram:hover:not(:disabled){background:rgba(112,174,255,.22)}
button.telegram:disabled{opacity:.6;cursor:not-allowed}
.tg-actions{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.tg-open{display:inline-flex;align-items:center;justify-content:center;border:1px solid rgba(112,174,255,.3);border-radius:9px;padding:9px 12px;color:#93c5fd;font-size:.84rem;font-weight:600;text-decoration:none}
.tg-open:hover{background:rgba(112,174,255,.1)}
.msg{margin-top:14px;font-size:.84rem;color:#fca5a5;min-height:1.2em;text-align:center}
.msg.ok{color:#a6e5c7}
.hide{display:none}
.step{font-size:.78rem;color:rgba(244,244,245,.58);margin-bottom:12px}
</style></head><body>
<main class="card">
<nav id="tabs"${tabsClass} aria-label="Account access">
<button type="button" data-tab="signin"${activeClass('signin')}>Sign In</button>
<button type="button" data-tab="signup"${activeClass('signup')}>Sign Up</button>
</nav>

<section id="tab-signin"${hideClass('signin')}>
<form id="signinForm">
<label for="signinEmail">Email</label>
<input id="signinEmail" type="email" autocomplete="username" required placeholder="you@example.com" />
<label for="signinPassword">Password</label>
<input id="signinPassword" type="password" autocomplete="current-password" required placeholder="Your password" />
<button class="primary" type="submit">Sign In</button>
<div class="link-row"><button class="link" type="button" data-tab="forgot">Forgot password?</button></div>
</form>
</section>

<section id="tab-signup"${hideClass('signup')}>
<div class="step">Step 1 — confirm your email</div>
<form id="signupEmailForm">
<label for="signupEmail">Email</label>
<input id="signupEmail" type="email" autocomplete="email" required placeholder="you@example.com" />
<button class="primary" type="submit">Send Verification Code</button>
</form>
<form id="signupCodeForm" class="hide">
<div class="step">Step 2 — enter the 6-digit code</div>
<label for="signupCode">Verification code</label>
<input id="signupCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="123456" />
<button class="primary" type="submit">Verify Code</button>
</form>
<form id="signupPasswordForm" class="hide">
<div class="step">Step 3 — choose your password</div>
<label for="signupPassword">Password (min 8 characters)</label>
<input id="signupPassword" type="password" autocomplete="new-password" required minlength="8" />
<label for="signupConfirm">Confirm password</label>
<input id="signupConfirm" type="password" autocomplete="new-password" required minlength="8" />
<button class="primary" type="submit">Create Account</button>
</form>
</section>

<section id="tab-forgot"${hideClass('forgot')}>
<h1 class="view-head">Reset password</h1>
<div class="step">Step 1 — confirm your email</div>
<form id="forgotEmailForm">
<label for="forgotEmail">Email</label>
<input id="forgotEmail" type="email" autocomplete="email" required placeholder="you@example.com" />
<button class="primary" type="submit">Send Reset Code</button>
</form>
<form id="forgotCodeForm" class="hide">
<div class="step">Step 2 — enter the 6-digit code</div>
<label for="forgotCode">Reset code</label>
<input id="forgotCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="123456" />
<button class="primary" type="submit">Verify Code</button>
</form>
<form id="forgotPasswordForm" class="hide">
<div class="step">Step 3 — choose a new password</div>
<label for="forgotPassword">New password (min 8 characters)</label>
<input id="forgotPassword" type="password" autocomplete="new-password" required minlength="8" />
<label for="forgotConfirm">Confirm new password</label>
<input id="forgotConfirm" type="password" autocomplete="new-password" required minlength="8" />
<button class="primary" type="submit">Reset Password</button>
</form>
<div class="link-row"><button class="link" type="button" data-tab="signin">Back to Sign In</button></div>
</section>

<div id="tgBlock"${hideTgBlock}>
<div class="divider"><span>or</span></div>
<button id="tgStartBtn" class="telegram" type="button">
<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.6c.3-1.2-.8-2.1-1.9-1.7L2.9 9.5c-1.2.5-1.1 2.2.1 2.5l4.4 1.4 1.7 5.3c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9l3-14.5zM8.8 12.6l8.6-5.4c.2-.1.4.2.2.3l-7.1 6.4-.3 3.2-1.4-4.5z"/></svg>
<span>Continue with Telegram</span>
</button>
<div id="tgActions" class="tg-actions hide">
<a id="tgOpenLink" class="tg-open" href="#" target="_blank" rel="noopener noreferrer">Open Telegram Bot &amp; press Start</a>
<button id="tgVerifyBtn" class="primary" type="button">Verify and sign in</button>
</div>
</div>

<div id="msg" class="msg" role="status" aria-live="polite"></div>
</main>
<script>
(function () {
  var BRAND = ${JSON.stringify(brandCode)};
  var RETURN_TO = ${JSON.stringify(returnTo)};
  var msg = document.getElementById('msg');
  var tabsNav = document.getElementById('tabs');
  var tgBlock = document.getElementById('tgBlock');
  var tgStartBtn = document.getElementById('tgStartBtn');
  var tgActions = document.getElementById('tgActions');
  var tgOpenLink = document.getElementById('tgOpenLink');
  var tgVerifyBtn = document.getElementById('tgVerifyBtn');
  var state = { signupEmail: '', signupToken: '', forgotEmail: '', forgotToken: '', tgChallengeId: '', tgLoginUrl: '' };

  function show(text, ok) {
    msg.textContent = text || '';
    msg.className = ok ? 'msg ok' : 'msg';
  }
  function showStep(prefix, step) {
    var map = { 1: 'EmailForm', 2: 'CodeForm', 3: 'PasswordForm' };
    for (var i = 1; i <= 3; i += 1) {
      var el = document.getElementById(prefix + map[i]);
      if (el) el.classList.toggle('hide', i !== step);
    }
  }
  function resetTelegram() {
    state.tgChallengeId = '';
    state.tgLoginUrl = '';
    if (tgActions) tgActions.classList.add('hide');
    if (tgOpenLink) tgOpenLink.setAttribute('href', '#');
    if (tgStartBtn) {
      tgStartBtn.disabled = false;
      var span = tgStartBtn.querySelector('span');
      if (span) span.textContent = 'Continue with Telegram';
    }
    if (tgVerifyBtn) tgVerifyBtn.disabled = false;
  }
  function switchTab(name) {
    var names = ['signin', 'signup', 'forgot'];
    for (var i = 0; i < names.length; i += 1) {
      var section = document.getElementById('tab-' + names[i]);
      if (section) section.classList.toggle('hide', names[i] !== name);
    }
    if (tabsNav) tabsNav.classList.toggle('hide', name === 'forgot');
    var buttons = document.querySelectorAll('#tabs button');
    for (var j = 0; j < buttons.length; j += 1) {
      buttons[j].classList.toggle('active', buttons[j].getAttribute('data-tab') === name);
    }
    if (tgBlock) tgBlock.classList.toggle('hide', name === 'forgot');
    show('', true);
  }
  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    });
  }
  function finish(result) {
    if (result.ok && result.data.redirect_url) {
      show('Success — redirecting...', true);
      location.href = result.data.redirect_url;
      return true;
    }
    return false;
  }
  function fail(result, fallback) {
    show(result.data.message || fallback || 'Something went wrong. Please try again.', false);
  }

  var tabButtons = document.querySelectorAll('[data-tab]');
  for (var i = 0; i < tabButtons.length; i += 1) {
    tabButtons[i].addEventListener('click', function (event) {
      switchTab(event.currentTarget.getAttribute('data-tab'));
    });
  }

  document.getElementById('signinForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Signing in...', true);
    post('/api/auth/nc/login', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      email: document.getElementById('signinEmail').value.trim(),
      password: document.getElementById('signinPassword').value,
    }).then(function (result) {
      if (!finish(result)) fail(result, 'Unable to sign in.');
    });
  });

  document.getElementById('signupEmailForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Sending code...', true);
    var email = document.getElementById('signupEmail').value.trim();
    post('/api/auth/nc/signup/request-code', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: email,
    }).then(function (result) {
      if (result.ok) {
        state.signupEmail = email;
        showStep('signup', 2);
        show('Verification code sent to your email.', true);
        return;
      }
      if (result.data.code === 'ACCOUNT_EXISTS') {
        document.getElementById('signinEmail').value = email;
        switchTab('signin');
        show('This email already has an account — please sign in.', false);
        return;
      }
      fail(result, 'Unable to send the verification code.');
    });
  });

  document.getElementById('signupCodeForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Verifying...', true);
    post('/api/auth/nc/signup/verify-code', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: state.signupEmail,
      code: document.getElementById('signupCode').value.trim(),
    }).then(function (result) {
      if (result.ok && result.data.setupToken) {
        state.signupToken = result.data.setupToken;
        showStep('signup', 3);
        show('Email confirmed — choose your password.', true);
        return;
      }
      fail(result, 'The verification code is invalid or expired.');
    });
  });

  document.getElementById('signupPasswordForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Creating your account...', true);
    post('/api/auth/nc/signup/set-password', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: state.signupEmail,
      setupToken: state.signupToken,
      password: document.getElementById('signupPassword').value,
      confirmPassword: document.getElementById('signupConfirm').value,
    }).then(function (result) {
      if (!finish(result)) fail(result, 'Unable to create the account.');
    });
  });

  document.getElementById('forgotEmailForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Sending reset code...', true);
    var email = document.getElementById('forgotEmail').value.trim();
    post('/api/auth/nc/password/forgot', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: email,
    }).then(function (result) {
      if (result.ok) {
        state.forgotEmail = email;
        showStep('forgot', 2);
        show('If that email is registered, a reset code is on its way.', true);
        return;
      }
      fail(result, 'Unable to send the reset code.');
    });
  });

  document.getElementById('forgotCodeForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Verifying...', true);
    post('/api/auth/nc/password/verify-code', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: state.forgotEmail,
      code: document.getElementById('forgotCode').value.trim(),
    }).then(function (result) {
      if (result.ok && result.data.setupToken) {
        state.forgotToken = result.data.setupToken;
        showStep('forgot', 3);
        show('Code verified — choose a new password.', true);
        return;
      }
      fail(result, 'The reset code is invalid or expired.');
    });
  });

  document.getElementById('forgotPasswordForm').addEventListener('submit', function (event) {
    event.preventDefault();
    show('Resetting your password...', true);
    post('/api/auth/nc/password/reset', {
      brand_unique_code: BRAND, return_to: RETURN_TO, email: state.forgotEmail,
      setupToken: state.forgotToken,
      password: document.getElementById('forgotPassword').value,
      confirmPassword: document.getElementById('forgotConfirm').value,
    }).then(function (result) {
      if (!finish(result)) fail(result, 'Unable to reset the password.');
    });
  });

  if (tgStartBtn) {
    tgStartBtn.addEventListener('click', function () {
      tgStartBtn.disabled = true;
      show('Creating your Telegram login link...', true);
      post('/api/auth/nc/telegram/request-link', {
        brand_unique_code: BRAND,
        return_to: RETURN_TO,
      }).then(function (result) {
        var loginUrl = result.data && typeof result.data.login_url === 'string' ? result.data.login_url : '';
        var challengeId = result.data && typeof result.data.challenge_id === 'string' ? result.data.challenge_id : '';
        if (result.ok && challengeId && loginUrl.indexOf('https://t.me/') === 0) {
          state.tgChallengeId = challengeId;
          state.tgLoginUrl = loginUrl;
          tgOpenLink.setAttribute('href', loginUrl);
          tgActions.classList.remove('hide');
          var span = tgStartBtn.querySelector('span');
          if (span) span.textContent = 'Waiting for Telegram confirmation…';
          show('Open Telegram, press Start, then click "Verify and sign in".', true);
          return;
        }
        resetTelegram();
        fail(result, 'Telegram login is unavailable right now.');
      }).catch(function () {
        resetTelegram();
        show('Unable to reach the server. Please try again.', false);
      });
    });
  }

  if (tgVerifyBtn) {
    tgVerifyBtn.addEventListener('click', function () {
      if (!state.tgChallengeId) {
        show('Request a Telegram login link first.', false);
        return;
      }
      tgVerifyBtn.disabled = true;
      show('Checking Telegram confirmation...', true);
      post('/api/auth/nc/telegram/verify', {
        brand_unique_code: BRAND,
        return_to: RETURN_TO,
        challenge_id: state.tgChallengeId,
      }).then(function (result) {
        if (result.ok && result.data.status === 'pending') {
          tgVerifyBtn.disabled = false;
          show(result.data.message || 'Open Telegram, press Start, then verify here.', true);
          return;
        }
        if (finish(result)) return;
        if (result.status === 401 || result.status === 410) {
          resetTelegram();
          fail(result, 'Your Telegram login link expired. Please request a new one.');
          return;
        }
        tgVerifyBtn.disabled = false;
        fail(result, 'Unable to verify Telegram login.');
      }).catch(function () {
        tgVerifyBtn.disabled = false;
        show('Unable to reach the server. Please try again.', false);
      });
    });
  }
})();
</script>
</body></html>`;
}

// ---------- shared request helpers ----------

async function resolveBrandContext(request, env, helpers, { requireEmail = true } = {}) {
  const body = await helpers.readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const returnUrl = parseSafeReturnTo(body.return_to);
  if (!BRAND_CODE_RE.test(brandCode) || !returnUrl) {
    return {
      error: helpers.json({ message: 'A valid brand_unique_code and return_to URL are required.' }, 400),
    };
  }
  // SOCIAL_AGENT_WEBSITE_SERVICE_KV: hostname exists, brand matches and the site is not "off".
  const host = await verifyServiceHost(env, brandCode, returnUrl.hostname);
  if (!host.ok) return { error: hostError(helpers.json, host.reason) };

  const email = helpers.normalizeEmail(body.email);
  if (requireEmail && !EMAIL_RE.test(email)) {
    return { error: helpers.json({ message: 'Enter a valid email address.' }, 400) };
  }
  return { body, brandCode, email, returnUrl, host: host.entry };
}

async function sendOtpEmail(env, { code, email, hostname, brandCode, intent }) {
  const from = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';
  if (!env.EMAIL || !EMAIL_RE.test(from)) throw new Error('Email service is not configured.');
  const brandName = await readBrandName(env, brandCode);
  const message = buildNoCodeLoginEmail({
    code,
    hostname,
    brandCode,
    brandName,
    intent,
    ttlMinutes: Math.round(OTP_TTL_MS / 60000),
  });
  await env.EMAIL.send({
    from: { email: from, name: hostname },
    to: email,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

async function issueOtp(env, helpers, { brandCode, email, intent, hostname }) {
  const record = await resolveNoCodeAccountDo(env, brandCode, { email });
  const existing = await record.getOtp();
  const now = Date.now();
  if (existing?.lastSentAt && now - existing.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - existing.lastSentAt)) / 1000);
    return {
      error: helpers.json(
        { message: `Please wait ${waitSeconds} seconds before requesting another code.` },
        429,
        { 'retry-after': String(waitSeconds) },
      ),
    };
  }

  const code = helpers.randomCode();
  await record.saveOtp({
    codeHash: await helpers.hashText(code),
    intent,
    attempts: 0,
    lastSentAt: now,
    expiresAt: now + OTP_TTL_MS,
  });
  try {
    await sendOtpEmail(env, { code, email, hostname, brandCode, intent });
  } catch (error) {
    await record.clearOtp();
    throw error;
  }
  return { ok: true, record };
}

async function consumeOtp(env, helpers, { brandCode, email, code, intent }) {
  const record = await resolveNoCodeAccountDo(env, brandCode, { email });
  const otp = await record.getOtp();
  if (!otp || otp.expiresAt < Date.now() || otp.intent !== intent) {
    await record.clearOtp();
    return { error: helpers.json({ message: 'The verification code is invalid or expired.' }, 400) };
  }

  const submittedHash = await helpers.hashText(code);
  if (!timingSafeEqualText(otp.codeHash, submittedHash)) {
    const attempts = (otp.attempts || 0) + 1;
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await record.clearOtp();
      return { error: helpers.json({ message: 'Too many invalid attempts. Please request a new code.' }, 429) };
    }
    await record.saveOtp({ ...otp, attempts });
    return { error: helpers.json({ message: 'The verification code is invalid or expired.' }, 400) };
  }

  await record.clearOtp();
  return { ok: true, record };
}

// A 60-second single-use code handed back to the Client Worker, which exchanges it
// server-to-server for the session JWT (so the JWT never appears in a browser URL).
async function issueHandoff(env, helpers, {
  brandCode,
  email,
  returnUrl,
  telegramChatId = '',
  telegramUserId = '',
  telegramName = '',
}) {
  const handoffCode = helpers.randomToken(32);
  const handoffHash = await helpers.hashText(handoffCode);
  const record = getHandoffDo(env, handoffHash);
  const safeChatId = isTelegramChatId(telegramChatId) ? String(telegramChatId).trim() : '';
  await record.saveSetupToken({
    tokenHash: handoffHash,
    purpose: 'nc_handoff',
    email,
    brandCode,
    returnTo: returnUrl.toString(),
    expiresAt: Date.now() + HANDOFF_TTL_MS,
    ...(safeChatId
      ? {
          telegramChatId: safeChatId,
          telegramUserId: String(telegramUserId || '').slice(0, 64),
          telegramName: String(telegramName || '').slice(0, 120),
        }
      : {}),
  });
  const redirect = new URL(returnUrl.toString());
  redirect.searchParams.set('code', handoffCode);
  return redirect.toString();
}

function validateNewPassword(password, confirmPassword) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return 'Use a password with at least 8 characters.';
  }
  if (password !== confirmPassword) return 'Passwords do not match. Please enter the same password twice.';
  return '';
}

// ---------- Sign Up: OTP -> password -> one-time code -> JWT ----------

async function handleSignupRequestCode(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;

  const record = await resolveNoCodeAccountDo(env, ctx.brandCode, { email: ctx.email });
  const user = await record.getUser();
  if (user?.passwordHash) {
    return helpers.json({ message: 'Login করুন', code: 'ACCOUNT_EXISTS' }, 409);
  }

  const otp = await issueOtp(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    intent: 'signup',
    hostname: ctx.returnUrl.hostname,
  });
  if (otp.error) return otp.error;
  return helpers.json({ ok: true });
}

async function handleSignupVerifyCode(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;
  const code = typeof ctx.body.code === 'string' ? ctx.body.code.trim() : '';
  if (!/^\d{6}$/.test(code)) {
    return helpers.json({ message: 'The verification code is invalid or expired.' }, 400);
  }

  const consumed = await consumeOtp(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    code,
    intent: 'signup',
  });
  if (consumed.error) return consumed.error;

  const record = consumed.record;
  const existing = await record.getUser();
  if (existing?.passwordHash) {
    return helpers.json({ message: 'Login করুন', code: 'ACCOUNT_EXISTS' }, 409);
  }

  await record.markEmailVerified(ctx.email);
  const setupToken = helpers.randomToken(32);
  await record.saveSetupToken({
    tokenHash: await helpers.hashText(setupToken),
    purpose: 'signup',
    expiresAt: Date.now() + SETUP_TOKEN_TTL_MS,
  });
  return helpers.json({ ok: true, needsPassword: true, setupToken });
}

async function handleSignupSetPassword(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  const confirmPassword = typeof ctx.body.confirmPassword === 'string' ? ctx.body.confirmPassword : '';
  const setupToken = typeof ctx.body.setupToken === 'string' ? ctx.body.setupToken.trim() : '';

  const problem = validateNewPassword(password, confirmPassword);
  if (problem) return helpers.json({ message: problem }, 400);
  if (!setupToken) {
    return helpers.json(
      { message: 'Verify your email before setting a password.', code: 'SETUP_TOKEN_INVALID' },
      403,
    );
  }

  const record = await resolveNoCodeAccountDo(env, ctx.brandCode, { email: ctx.email });
  const user = await record.getUser();
  if (user?.passwordHash) {
    return helpers.json({ message: 'Login করুন', code: 'ACCOUNT_EXISTS' }, 409);
  }
  if (!user?.emailVerifiedAt) {
    return helpers.json(
      { message: 'Verify your email before setting a password.', code: 'SETUP_TOKEN_INVALID' },
      403,
    );
  }

  const setup = await record.getSetupToken();
  const setupValid = Boolean(
    setup
    && setup.purpose === 'signup'
    && setup.expiresAt >= Date.now()
    && timingSafeEqualText(setup.tokenHash, await helpers.hashText(setupToken)),
  );
  if (!setupValid) {
    return helpers.json(
      {
        message: 'Your email verification session is invalid or expired. Request a new verification code and try again.',
        code: 'SETUP_TOKEN_INVALID',
      },
      403,
    );
  }

  const { salt, saltEncoding, iterations, hash } = await helpers.hashPassword(password);
  await record.savePassword({
    passwordHash: hash,
    passwordSalt: salt,
    passwordSaltEncoding: saltEncoding,
    passwordIterations: iterations,
  });
  await record.clearSetupToken();
  await record.clearLoginState();

  const redirectUrl = await issueHandoff(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    returnUrl: ctx.returnUrl,
  });
  return helpers.json({ ok: true, needsExchange: true, redirect_url: redirectUrl });
}

// ---------- Password Login (lockout aware) ----------

async function handlePasswordLogin(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  if (!password) return helpers.json({ message: 'Enter your email address and password.' }, 400);

  const record = await resolveNoCodeAccountDo(env, ctx.brandCode, { email: ctx.email });
  const loginState = await record.getLoginState();
  if (loginState?.lockedUntil && loginState.lockedUntil > Date.now()) {
    const waitSeconds = Math.ceil((loginState.lockedUntil - Date.now()) / 1000);
    return helpers.json(
      {
        message: 'Too many failed attempts. Please try again later or reset your password.',
        code: 'LOGIN_LOCKED',
      },
      429,
      { 'retry-after': String(waitSeconds) },
    );
  }

  const user = await record.getUser();
  if (!user?.passwordHash) {
    return helpers.json(
      { message: 'No account was found for this email. Please sign up first.', code: 'ACCOUNT_MISSING' },
      404,
    );
  }

  const valid = await helpers.verifyPassword(password, user);
  if (!valid) {
    const attempts = (loginState?.attempts || 0) + 1;
    const lockedUntil = attempts >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOGIN_LOCK_MS : 0;
    await record.saveLoginState({ attempts: lockedUntil ? 0 : attempts, lockedUntil });
    return helpers.json({ message: 'Invalid email or password.' }, 401);
  }

  await record.clearLoginState();
  const redirectUrl = await issueHandoff(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    returnUrl: ctx.returnUrl,
  });
  return helpers.json({ ok: true, needsExchange: true, redirect_url: redirectUrl });
}

// ---------- Forgot Password / Reset (OTP -> new password -> revoke sessions -> JWT) ----------

async function handleForgotPassword(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;

  const record = await resolveNoCodeAccountDo(env, ctx.brandCode, { email: ctx.email });
  const user = await record.getUser();
  // Generic success keeps the endpoint from disclosing which emails are registered.
  if (!user?.passwordHash) return helpers.json({ ok: true });

  const otp = await issueOtp(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    intent: 'reset',
    hostname: ctx.returnUrl.hostname,
  });
  if (otp.error) return otp.error;
  return helpers.json({ ok: true });
}

async function handleResetVerifyCode(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;
  const code = typeof ctx.body.code === 'string' ? ctx.body.code.trim() : '';
  if (!/^\d{6}$/.test(code)) {
    return helpers.json({ message: 'The reset code is invalid or expired.' }, 400);
  }

  const consumed = await consumeOtp(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    code,
    intent: 'reset',
  });
  if (consumed.error) return consumed.error;

  const record = consumed.record;
  const user = await record.getUser();
  if (!user?.passwordHash) {
    return helpers.json({ message: 'The reset code is invalid or expired.' }, 400);
  }

  const setupToken = helpers.randomToken(32);
  await record.saveSetupToken({
    tokenHash: await helpers.hashText(setupToken),
    purpose: 'reset',
    expiresAt: Date.now() + SETUP_TOKEN_TTL_MS,
  });
  return helpers.json({ ok: true, needsPassword: true, setupToken });
}

async function handleResetPassword(request, env, helpers) {
  const ctx = await resolveBrandContext(request, env, helpers);
  if (ctx.error) return ctx.error;
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  const confirmPassword = typeof ctx.body.confirmPassword === 'string' ? ctx.body.confirmPassword : '';
  const setupToken = typeof ctx.body.setupToken === 'string' ? ctx.body.setupToken.trim() : '';

  const problem = validateNewPassword(password, confirmPassword);
  if (problem) return helpers.json({ message: problem }, 400);
  if (!setupToken) {
    return helpers.json(
      { message: 'Verify the reset code before choosing a password.', code: 'SETUP_TOKEN_INVALID' },
      403,
    );
  }

  const record = await resolveNoCodeAccountDo(env, ctx.brandCode, { email: ctx.email });
  const user = await record.getUser();
  if (!user?.passwordHash) {
    return helpers.json({ message: 'No account was found for this email.', code: 'ACCOUNT_MISSING' }, 404);
  }

  const setup = await record.getSetupToken();
  const setupValid = Boolean(
    setup
    && setup.purpose === 'reset'
    && setup.expiresAt >= Date.now()
    && timingSafeEqualText(setup.tokenHash, await helpers.hashText(setupToken)),
  );
  if (!setupValid) {
    return helpers.json(
      {
        message: 'Your reset session is invalid or expired. Request a new reset code and try again.',
        code: 'SETUP_TOKEN_INVALID',
      },
      403,
    );
  }

  const { salt, saltEncoding, iterations, hash } = await helpers.hashPassword(password);
  await record.savePassword({
    passwordHash: hash,
    passwordSalt: salt,
    passwordSaltEncoding: saltEncoding,
    passwordIterations: iterations,
  });
  await record.clearSetupToken();
  await record.clearLoginState();
  // A password reset revokes every previously issued session for this brand + email.
  await record.clearAllSessions();

  const redirectUrl = await issueHandoff(env, helpers, {
    brandCode: ctx.brandCode,
    email: ctx.email,
    returnUrl: ctx.returnUrl,
  });
  return helpers.json({ ok: true, needsExchange: true, redirect_url: redirectUrl });
}

// ---------- Server-to-server exchange (Client Worker /auth/callback) ----------

async function handleExchange(request, env, helpers) {
  const body = await helpers.readJson(request);
  const handoffCode = typeof body.code === 'string' ? body.code.trim() : '';
  const brandCode = String(body.brand_unique_code || '').trim();
  const returnTo = String(body.return_to || '').trim();
  if (!handoffCode || !BRAND_CODE_RE.test(brandCode) || !returnTo) {
    return helpers.json({ message: 'Invalid exchange request.' }, 400);
  }

  const handoffHash = await helpers.hashText(handoffCode);
  const handoff = getHandoffDo(env, handoffHash);
  const saved = await handoff.getSetupToken();
  await handoff.clearSetupToken();

  if (
    !saved
    || saved.purpose !== 'nc_handoff'
    || saved.expiresAt < Date.now()
    || saved.brandCode !== brandCode
    || saved.returnTo !== returnTo
  ) {
    return helpers.json({ message: 'Exchange code invalid or expired.' }, 403);
  }

  const telegramChatId = isTelegramChatId(saved.telegramChatId) ? String(saved.telegramChatId).trim() : '';
  const nowSec = Math.floor(Date.now() / 1000);
  const jti = crypto.randomUUID();
  const exp = nowSec + SESSION_TTL_SECONDS;
  const claims = {
    sub: saved.email,
    email: saved.email,
    brand_unique_code: saved.brandCode,
    iss: JWT_ISSUER,
    iat: nowSec,
    exp,
    jti,
  };
  if (telegramChatId) {
    claims.telegram_chat_id = telegramChatId;
    claims.auth_provider = 'telegram';
    if (saved.telegramUserId) claims.telegram_user_id = String(saved.telegramUserId);
    if (saved.telegramName) claims.telegram_name = String(saved.telegramName);
  }
  const token = await helpers.signJwt(claims, env.JWT_Secret);

  const account = await resolveNoCodeAccountDo(env, saved.brandCode, { email: saved.email, telegramChatId });
  await account.storeSession(await helpers.hashText(jti), exp * 1000);

  return helpers.json({
    ok: true,
    token,
    user: {
      email: saved.email,
      brand_unique_code: saved.brandCode,
      ...(telegramChatId ? { telegram_chat_id: telegramChatId } : {}),
    },
  });
}

// ---------- Telegram Login for hosted No-Code login page ----------
// Reuses the mother site's `telegram-login-flow` DO and `/api/auth/telegram/webhook`
// so a single bot + webhook serves both mother and white-label sites securely.
// Challenges created here carry `scope: 'nocode'`, `brandCode`, and `returnTo`, and
// can NEVER be exchanged on the mother site or for a different brand/domain.

function tgBase64UrlFromBytes(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function tgReadCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

function tgBuildFlowCookie(value, maxAge = TG_FLOW_TTL_SECONDS) {
  return `${TG_FLOW_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function tgBuildJsonResponse(payload, status, cookies) {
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

function tgRateLimitedResponse(payload, retryAfterSeconds, cookies) {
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

async function tgSignFlowSession(jwtSecret, sessionId) {
  const key = await crypto.subtle.importKey(
    'raw',
    TG_ENCODER.encode(jwtSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    TG_ENCODER.encode(`${TG_SESSION_SIGNATURE_CONTEXT}:${sessionId}`),
  );
  return tgBase64UrlFromBytes(new Uint8Array(signature));
}

async function tgReadFlowSession(request, env) {
  const raw = tgReadCookie(request, TG_FLOW_COOKIE);
  if (!raw) return null;
  const separator = raw.lastIndexOf('.');
  if (separator < 1) return null;
  const sessionId = raw.slice(0, separator);
  if (!TG_SESSION_ID_RE.test(sessionId)) return null;
  if (typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) return null;
  const expected = await tgSignFlowSession(env.JWT_Secret, sessionId);
  return timingSafeEqualText(raw.slice(separator + 1), expected) ? sessionId : null;
}

async function tgCreateFlowSession(request, env) {
  const existing = await tgReadFlowSession(request, env);
  if (existing) return { sessionId: existing, cookie: null };
  const sessionId = crypto.randomUUID();
  const signature = await tgSignFlowSession(env.JWT_Secret, sessionId);
  return { sessionId, cookie: tgBuildFlowCookie(`${sessionId}.${signature}`) };
}

function tgGetFlowStore(env) {
  const binding = env.AUTH_VERIFY_OBJECT;
  if (!binding) return null;
  return binding.get(binding.idFromName(TG_FLOW_OBJECT_NAME));
}

function tgConfig(env) {
  const botToken = typeof env.TELEGRAM_AUTH_BOT_TOKEN === 'string' ? env.TELEGRAM_AUTH_BOT_TOKEN.trim() : '';
  const botUsername = typeof env.TELEGRAM_AUTH_BOT_USERNAME === 'string'
    ? env.TELEGRAM_AUTH_BOT_USERNAME.replace(/^@/, '').trim()
    : '';
  return { botToken, botUsername };
}

function tgIsAllowedBrowserOrigin(request, env, helpers) {
  if (!request.headers.get('origin')) return false;
  if (typeof helpers.isOriginAllowed !== 'function') return false;
  return helpers.isOriginAllowed(request, env, { requireOrigin: true });
}

const tgChallengeKey = (id) => `telegram-login:challenge:${id}`;
const tgStartKey = (hash) => `telegram-login:start:${hash}`;
const tgActiveKey = (sessionId) => `telegram-login:active:${sessionId}`;
const tgIpRateKey = (ipHash) => `telegram-login:rate:ip:${ipHash}`;
const tgCookieRateKey = (sessionId) => `telegram-login:rate:cookie:${sessionId}`;

async function handleNoCodeTelegramRequestLink(request, env, helpers) {
  if (!tgIsAllowedBrowserOrigin(request, env, helpers)) {
    return helpers.json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' }, 403);
  }
  const ctx = await resolveBrandContext(request, env, helpers, { requireEmail: false });
  if (ctx.error) return ctx.error;

  const { botToken, botUsername } = tgConfig(env);
  const store = tgGetFlowStore(env);
  if (!botToken || !botUsername || !store || typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_LOGIN_NOT_CONFIGURED',
      message: 'Telegram login is not configured right now.',
    }, 503);
  }
  if (!TG_BOT_USERNAME_RE.test(botUsername)) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_AUTH_BOT_USERNAME_INVALID',
      message: 'Telegram login is not configured properly.',
    }, 503);
  }

  const flow = await tgCreateFlowSession(request, env);
  const cookies = flow.cookie ? [flow.cookie] : [];

  const clientIp = (request.headers.get('cf-connecting-ip') || '').trim();
  if (clientIp) {
    const ipHash = await helpers.hashText(`telegram-login-ip:v1:${clientIp}`);
    const ipRate = await store.consumeRateLimit(tgIpRateKey(ipHash), TG_IP_MAX_REQUESTS, TG_FLOW_TTL_SECONDS * 1000);
    if (!ipRate.allowed) {
      return tgRateLimitedResponse({
        ok: false,
        error: 'TELEGRAM_LOGIN_IP_RATE_LIMITED',
        retry_after_seconds: ipRate.retryAfterSeconds,
        message: 'Too many Telegram login requests from this network. Please wait five minutes.',
      }, ipRate.retryAfterSeconds, cookies);
    }
  }

  const cookieRate = await store.consumeRateLimit(tgCookieRateKey(flow.sessionId), TG_COOKIE_MAX_REQUESTS, TG_FLOW_TTL_SECONDS * 1000);
  if (!cookieRate.allowed) {
    return tgRateLimitedResponse({
      ok: false,
      error: 'TELEGRAM_LOGIN_RATE_LIMITED',
      retry_after_seconds: cookieRate.retryAfterSeconds,
      message: 'You can request up to two Telegram login links in five minutes.',
    }, cookieRate.retryAfterSeconds, cookies);
  }

  // A new link invalidates the previous active challenge for this cookie.
  const activeKeyName = tgActiveKey(flow.sessionId);
  const previous = await store.kvGet(activeKeyName);
  if (previous && typeof previous === 'object' && previous.challengeId && previous.startHash) {
    await store.kvDelete(tgChallengeKey(previous.challengeId));
    await store.kvDelete(tgStartKey(previous.startHash));
  }

  const now = Date.now();
  const challengeId = crypto.randomUUID();
  const startToken = helpers.randomToken(32);
  const startHash = await helpers.hashText(startToken);
  const challenge = {
    challengeId,
    sessionId: flow.sessionId,
    startHash,
    scope: 'nocode',
    brandCode: ctx.brandCode,
    returnTo: ctx.returnUrl.toString(),
    createdAt: now,
    expiresAt: now + TG_FLOW_TTL_SECONDS * 1000,
    confirmed: false,
    telegramUserId: null,
    telegramName: null,
    telegramChatId: null,
  };
  await store.kvPut(tgChallengeKey(challengeId), challenge);
  await store.kvPut(tgStartKey(startHash), challengeId);
  await store.kvPut(activeKeyName, { challengeId, startHash });

  return tgBuildJsonResponse({
    ok: true,
    challenge_id: challengeId,
    login_url: `https://t.me/${botUsername}?start=${startToken}`,
    expires_at: challenge.expiresAt,
    remaining_requests: Math.max(0, TG_COOKIE_MAX_REQUESTS - cookieRate.count),
  }, 200, cookies);
}

async function handleNoCodeTelegramVerify(request, env, helpers) {
  if (!tgIsAllowedBrowserOrigin(request, env, helpers)) {
    return helpers.json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' }, 403);
  }
  const sessionId = await tgReadFlowSession(request, env);
  if (!sessionId) {
    return helpers.json({
      ok: false,
      status: 'expired',
      error: 'LOGIN_FLOW_EXPIRED',
      message: 'Request a new Telegram login link.',
    }, 401);
  }
  const store = tgGetFlowStore(env);
  if (!store) {
    return helpers.json({ ok: false, error: 'TELEGRAM_LOGIN_NOT_CONFIGURED' }, 503);
  }

  const ctx = await resolveBrandContext(request, env, helpers, { requireEmail: false });
  if (ctx.error) return ctx.error;

  const challengeId = typeof ctx.body.challenge_id === 'string' ? ctx.body.challenge_id.trim() : '';
  if (!TG_SESSION_ID_RE.test(challengeId)) {
    return helpers.json({ ok: false, error: 'INVALID_CHALLENGE' }, 400);
  }

  const challenge = await store.kvGet(tgChallengeKey(challengeId));
  if (!challenge || typeof challenge !== 'object' || challenge.expiresAt <= Date.now()) {
    return helpers.json({ ok: false, status: 'expired', error: 'CHALLENGE_EXPIRED', message: 'Telegram login link expired.' }, 410);
  }
  if (challenge.sessionId !== sessionId) {
    return helpers.json({ ok: false, error: 'CHALLENGE_SESSION_MISMATCH' }, 403);
  }
  if (challenge.scope !== 'nocode') {
    return helpers.json({ ok: false, error: 'CHALLENGE_SCOPE_MISMATCH' }, 403);
  }
  if (challenge.brandCode !== ctx.brandCode || challenge.returnTo !== ctx.returnUrl.toString()) {
    return helpers.json({ ok: false, error: 'CHALLENGE_BRAND_MISMATCH' }, 403);
  }
  if (!challenge.confirmed || !challenge.telegramUserId || !challenge.telegramChatId) {
    return helpers.json({
      ok: true,
      status: 'pending',
      message: 'Open Telegram, press Start, then verify here.',
    }, 200);
  }

  // Single use: a replayed verify always sees an empty challenge.
  const consumed = await store.kvTake(tgChallengeKey(challengeId));
  if (
    !consumed
    || typeof consumed !== 'object'
    || consumed.sessionId !== sessionId
    || consumed.scope !== 'nocode'
    || consumed.brandCode !== ctx.brandCode
    || consumed.returnTo !== ctx.returnUrl.toString()
    || !consumed.confirmed
    || !consumed.telegramChatId
  ) {
    return helpers.json({ ok: false, status: 'expired', error: 'CHALLENGE_ALREADY_USED' }, 410);
  }

  const activeKeyName = tgActiveKey(sessionId);
  const active = await store.kvGet(activeKeyName);
  if (active && typeof active === 'object' && active.challengeId === challengeId) {
    await store.kvDelete(activeKeyName);
  }

  const chatId = String(consumed.telegramChatId);
  const email = syntheticTelegramEmail(chatId);
  const account = await resolveNoCodeAccountDo(env, ctx.brandCode, { telegramChatId: chatId });
  const existingUser = await account.getUser();
  if (!existingUser) {
    await account.markEmailVerified(email);
  }

  const redirectUrl = await issueHandoff(env, helpers, {
    brandCode: ctx.brandCode,
    email,
    returnUrl: ctx.returnUrl,
    telegramChatId: chatId,
    telegramUserId: String(consumed.telegramUserId),
    telegramName: String(consumed.telegramName || ''),
  });

  return tgBuildJsonResponse({
    ok: true,
    status: 'verified',
    needsExchange: true,
    redirect_url: redirectUrl,
    user: { email, telegram_chat_id: chatId },
  }, 200, [tgBuildFlowCookie('', 0)]);
}

// ---------- Customer course access (EdTech hidden access pages) ----------
// The Middle Worker forwards the customer's own JWT here (no INTERNAL_AUTH_SECRET is used):
//   GET  /api/auth/nc/access?brand=..&course_id=..   -> access_list entry + recent orders
//   POST /api/auth/nc/access/telegram               -> one-time invite claim (member_limit: 1)
//
// Customer login, orders, access and invoice state live 100% in the customer's
// single permanent `NOCODE_AUTH_OBJECT`; nothing on this path calls Neon.

const COURSE_ID_RE = /^[a-z0-9_-]{1,60}$/;

async function readBearerSession(request, env, helpers) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || typeof helpers.verifyJwt !== 'function') return null;
  const payload = await helpers.verifyJwt(token, env.JWT_Secret).catch(() => null);
  if (!payload || typeof payload.sub !== 'string') return null;
  const brandCode = String(payload.brand_unique_code || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return null;
  const telegramChatId = String(payload.telegram_chat_id || '').trim();
  return {
    email: helpers.normalizeEmail(payload.sub),
    brandCode,
    telegramChatId: isTelegramChatId(telegramChatId) ? telegramChatId : '',
  };
}

async function handleAccessStatus(request, env, helpers) {
  const url = new URL(request.url);
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  const courseId = String(url.searchParams.get('course_id') || '').trim().toLowerCase();
  if (!BRAND_CODE_RE.test(brandCode) || !COURSE_ID_RE.test(courseId)) {
    return helpers.json({ message: 'A valid brand and course_id are required.' }, 400);
  }
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);

  const account = await resolveNoCodeAccountDo(env, brandCode, { email: session.email, telegramChatId: session.telegramChatId });
  const access = await account.getAccess(courseId);
  const orders = await account.getOrdersList();
  return helpers.json({
    ok: true,
    course_id: courseId,
    access: access || null,
    orders: orders.slice(-20),
  }, 200);
}

// GET /api/auth/nc/orders?brand=..  -> the signed-in customer's own order list
// (invoice id, amount, status, course_id) for the No-Code dashboard.
// GET /api/auth/nc/me -> the signed-in customer's verified identity.
//
// Used by customer-read-worker / customer-write-worker: they forward the customer's own
// Bearer JWT and get back the email / telegram_chat_id / brand the token belongs to, so
// no section Worker needs a copy of JWT_Secret to verify a customer session.
async function handleSessionIdentity(request, env, helpers) {
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  return helpers.json({
    ok: true,
    email: session.email,
    telegram_chat_id: session.telegramChatId,
    brand_unique_code: session.brandCode,
  }, 200);
}

async function handleOrdersList(request, env, helpers) {
  const url = new URL(request.url);
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return helpers.json({ message: 'A valid brand is required.' }, 400);
  }
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);
  const account = await resolveNoCodeAccountDo(env, brandCode, {
    email: session.email,
    telegramChatId: session.telegramChatId,
  });
  const orders = await account.getOrdersList();
  return helpers.json({ ok: true, brand_unique_code: brandCode, orders: orders.slice(-50) }, 200);
}

async function handleTelegramClaim(request, env, helpers) {
  const body = await helpers.readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const courseId = String(body.course_id || '').trim().toLowerCase();
  if (!BRAND_CODE_RE.test(brandCode) || !COURSE_ID_RE.test(courseId)) {
    return helpers.json({ message: 'A valid brand_unique_code and course_id are required.' }, 400);
  }
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);

  const account = await resolveNoCodeAccountDo(env, brandCode, { email: session.email, telegramChatId: session.telegramChatId });
  const access = await account.getAccess(courseId);
  if (!access || access.status !== 'active') {
    return helpers.json({ message: 'This course is locked for your account.' }, 403);
  }
  if (access.tg_used === true) {
    return helpers.json({ message: 'The one-time Telegram invite was already used.' }, 409);
  }
  await account.markTelegramUsed(courseId);
  return helpers.json({ ok: true, course_id: courseId, tg_used: true }, 200);
}

// ---------- Customer orders (checkoutworker fulfillment hook) ----------
// Called server-to-server by checkoutworker after a paid invoice when
// `paylink.require_login === true`. The customer's own JWT is forwarded, so no
// INTERNAL_AUTH_SECRET / new shared secret is introduced.
//   POST /api/auth/nc/orders/record
//   { brand_unique_code, invoice_id, order_id, item_type, amount, currency,
//     course_id?, product_name?, ref?, status: "paid" }

const ORDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ORDER_STATUSES = new Set(['pending', 'paid', 'cancelled', 'refunded']);

async function handleOrderRecord(request, env, helpers) {
  const body = await helpers.readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const invoiceId = String(body.invoice_id || body.invoice_no || '').trim();
  if (!BRAND_CODE_RE.test(brandCode) || !ORDER_ID_RE.test(invoiceId)) {
    return helpers.json({ message: 'A valid brand_unique_code and invoice_id are required.' }, 400);
  }

  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);

  const status = String(body.status || 'pending').trim().toLowerCase();
  const amount = Number(body.amount);
  const courseId = String(body.course_id || '').trim().toLowerCase();
  const itemTypeInput = String(body.item_type || 'product').trim().toLowerCase();
  const itemType = ['course', 'product', 'digital', 'physical'].includes(itemTypeInput) ? itemTypeInput : 'product';

  const account = await resolveNoCodeAccountDo(env, brandCode, { email: session.email, telegramChatId: session.telegramChatId });
  const order = await account.upsertOrder({
    invoice_id: invoiceId,
    order_id: String(body.order_id || invoiceId).trim().slice(0, 128),
    item_id: String(body.item_id || '').trim().slice(0, 128),
    item_type: itemType,
    amount: Number.isFinite(amount) && amount >= 0 ? amount : 0,
    currency: String(body.currency || '').trim().toUpperCase().slice(0, 8),
    status: ORDER_STATUSES.has(status) ? status : 'pending',
    course_id: COURSE_ID_RE.test(courseId) ? courseId : '',
    product_name: String(body.product_name || '').trim().slice(0, 120),
    ref: String(body.ref || '').trim().slice(0, 200),
    created_at: new Date().toISOString(),
  });

  let access = null;
  if (order.status === 'paid' && COURSE_ID_RE.test(courseId)) {
    access = await account.setAccess({
      course_id: courseId,
      item_type: 'course',
      status: 'active',
      invoice_id: invoiceId,
    });
  }

  return helpers.json({ ok: true, invoice_id: invoiceId, order_id: order.order_id || invoiceId, access }, 201);
}

// ---------- Logged-in Web AI chat history ----------
//   GET  /api/auth/nc/web-chat-history?brand=..&limit=.. -> this customer's own last 50
//   POST /api/auth/nc/web-chat-history  { brand_unique_code, user_text?, assistant_text?, transcript? }
//        -> appends one turn (2,000-char cap per message, last 50 kept)
// Strict ownership: the account DO is resolved from the verified JWT only, and a
// brand mismatch is 403 — one customer can never read another customer's history.
async function handleWebChatHistoryRead(request, env, helpers) {
  const url = new URL(request.url);
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return helpers.json({ message: 'A valid brand is required.' }, 400);
  }
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);
  const account = await resolveNoCodeAccountDo(env, brandCode, { email: session.email, telegramChatId: session.telegramChatId });
  const messages = await account.getWebChatHistory(url.searchParams.get('limit') || 50);
  return helpers.json({ ok: true, brand_unique_code: brandCode, messages }, 200);
}

async function handleWebChatHistoryAppend(request, env, helpers) {
  const body = await helpers.readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return helpers.json({ message: 'A valid brand_unique_code is required.' }, 400);
  }
  const session = await readBearerSession(request, env, helpers);
  if (!session) return helpers.json({ message: 'Authentication required.' }, 401);
  if (session.brandCode !== brandCode) return helpers.json({ message: 'Brand mismatch.' }, 403);
  const account = await resolveNoCodeAccountDo(env, brandCode, { email: session.email, telegramChatId: session.telegramChatId });
  const messages = await account.appendWebChatTurn({
    userText: String(body.user_text || body.text || ''),
    assistantText: String(body.assistant_text || body.reply || ''),
    transcript: String(body.transcript || ''),
  });
  return helpers.json({ ok: true, brand_unique_code: brandCode, messages }, 200);
}

// ---------- Router ----------

export async function handleNoCodeAuthRoute(request, env, helpers) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // Origin policy for the No-Code routes (the caller mounts these before the global gate):
  // - GET /api/auth/nc/login is a top-level browser navigation (no Origin header) -> never gated.
  // - POST /api/auth/nc/exchange is server-to-server from a Client Worker (no Origin, no
  //   cookies) and is protected by the single-use handoff code -> never gated.
  // - Every other POST comes from the hosted login page, so a disallowed Origin is rejected
  //   while an absent Origin stays allowed (JSON-only bodies, so a plain HTML form cannot
  //   trigger these endpoints cross-site).
  if (method === 'POST' && path !== '/api/auth/nc/exchange' && typeof helpers.isOriginAllowed === 'function') {
    if (!helpers.isOriginAllowed(request, env)) {
      return helpers.json({ message: 'Requests from this origin are not allowed.' }, 403);
    }
  }

  // 1. Hosted login page linked from every No-Code site (Sign In / Sign Up / Forgot Password).
  if (method === 'GET' && path === '/api/auth/nc/login') {
    const brandCode = String(url.searchParams.get('brand') || '').trim();
    const returnUrl = parseSafeReturnTo(url.searchParams.get('return_to'));
    if (!BRAND_CODE_RE.test(brandCode) || !returnUrl) {
      return helpers.json({ message: 'Invalid brand or return_to URL.' }, 400);
    }
    const host = await verifyServiceHost(env, brandCode, returnUrl.hostname);
    if (!host.ok) return hostError(helpers.json, host.reason);
    const rawTab = String(url.searchParams.get('tab') || '').trim().toLowerCase();
    const initialTab = rawTab === 'signup' ? 'signup' : (rawTab === 'forgot' ? 'forgot' : 'signin');
    return new Response(
      renderLoginPage({ brandCode, returnTo: returnUrl.toString(), initialTab }),
      {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'same-origin',
        },
      },
    );
  }

  // 2. Lightweight hostname/brand/status probe (used by Client Workers and smoke tests).
  if (method === 'GET' && path === '/api/auth/nc/host-status') {
    const brandCode = String(url.searchParams.get('brand') || '').trim();
    const hostname = String(url.searchParams.get('host') || '').trim().toLowerCase();
    if (!BRAND_CODE_RE.test(brandCode) || !HOSTNAME_RE.test(hostname)) {
      return helpers.json({ ok: false, allowed: false }, 400);
    }
    const result = await verifyServiceHost(env, brandCode, hostname);
    return helpers.json({
      ok: true,
      allowed: result.ok,
      status: result.entry?.status || 'unknown',
      reason: result.reason || '',
    });
  }

  const postRoutes = {
    '/api/auth/nc/signup/request-code': handleSignupRequestCode,
    '/api/auth/nc/signup/verify-code': handleSignupVerifyCode,
    '/api/auth/nc/signup/set-password': handleSignupSetPassword,
    '/api/auth/nc/login': handlePasswordLogin,
    '/api/auth/nc/telegram/request-link': handleNoCodeTelegramRequestLink,
    '/api/auth/nc/telegram/verify': handleNoCodeTelegramVerify,
    '/api/auth/nc/password/forgot': handleForgotPassword,
    '/api/auth/nc/password/verify-code': handleResetVerifyCode,
    '/api/auth/nc/password/reset': handleResetPassword,
    '/api/auth/nc/exchange': handleExchange,
    '/api/auth/nc/access/telegram': handleTelegramClaim,
    '/api/auth/nc/orders/record': handleOrderRecord,
    '/api/auth/nc/web-chat-history': handleWebChatHistoryAppend,
  };

  const handler = postRoutes[path];
  if (method === 'POST' && handler) return handler(request, env, helpers);

  // Course access status is a JWT-authenticated GET (called by the Middle Worker on behalf of
  // the signed-in customer, so the DO access_list is the single source of truth).
  if (method === 'GET' && path === '/api/auth/nc/access') return handleAccessStatus(request, env, helpers);
  if (method === 'GET' && path === '/api/auth/nc/orders') return handleOrdersList(request, env, helpers);
  if (method === 'GET' && path === '/api/auth/nc/me') return handleSessionIdentity(request, env, helpers);
  if (method === 'GET' && path === '/api/auth/nc/web-chat-history') return handleWebChatHistoryRead(request, env, helpers);

  return helpers.json({ message: 'Not found.' }, 404);
}




