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
import { readLastTelegramWebhookDebug } from '../telegram-login/routes.js';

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
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!kv || !HOSTNAME_RE.test(host)) return null;

  const apex = host.startsWith('www.') && host.slice(4).includes('.') ? host.slice(4) : host;
  const www = apex && apex.includes('.') ? `www.${apex}` : '';
  const hostVariants = [...new Set([host, apex, www].filter(Boolean))];

  let raw = null;
  let matchedHost = host;
  for (const candidate of hostVariants) {
    raw = (await kv.get(candidate)) || (await kv.get(`host:${candidate}`));
    if (raw) {
      matchedHost = candidate;
      break;
    }
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        hostname: matchedHost,
        brandUniqueCode: String(parsed.brand_unique_code || parsed.brand || '').trim(),
        status: String(parsed.status || 'on').trim().toLowerCase() || 'on',
      };
    }
  } catch {
    // Not JSON: fall through to the legacy bare-brand-code format.
  }
  const legacyBrand = String(raw).trim();
  return { hostname: matchedHost, brandUniqueCode: legacyBrand, status: 'on' };
}

export async function verifyServiceHost(env, brandCode, hostname) {
  const entry = await readServiceHost(env, hostname);
  if (!entry) return { ok: false, reason: 'unknown_host', entry: null };
  if (entry.brandUniqueCode !== brandCode) return { ok: false, reason: 'brand_mismatch', entry };
  if (SERVICE_STATUS_BLOCKED.has(entry.status)) return { ok: false, reason: 'site_off', entry };
  return { ok: true, reason: '', entry };
}

function safeHttpsLogoUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
}

async function readBrandBranding(env, brandCode) {
  const code = String(brandCode || '').trim();
  const kv = env?.BRAND_KV;
  if (!code || !kv || typeof kv.get !== 'function') return { name: '', logo: '' };
  try {
    const raw = await kv.get(`brand:${code}`);
    if (!raw) return { name: '', logo: '' };
    const parsed = JSON.parse(raw);
    const name = String(parsed?.brand_name || parsed?.name || parsed?.display_name || parsed?.site_name || parsed?.title || '')
      .trim()
      .slice(0, 80);
    const logo = safeHttpsLogoUrl(parsed?.logo_url || parsed?.logo || parsed?.brand_logo || parsed?.site_logo || '');
    return { name, logo };
  } catch {
    return { name: '', logo: '' };
  }
}

// Client Brand Name for the OTP subject/header. BRAND_KV `brand:{code}` is the canonical
// record; when it is missing we fall back to the brand code (never a broken email).
async function readBrandName(env, brandCode) {
  const branding = await readBrandBranding(env, brandCode);
  return branding.name;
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

// ---------- Hosted login page (exact white-labeled replica of mother site .auth-box) ----------

function resolveBackHref(returnTo) {
  try {
    const parsed = new URL(String(returnTo || ''));
    if (parsed.protocol === 'https:') {
      return parsed.pathname === '/auth/callback' ? `${parsed.origin}/` : parsed.toString();
    }
  } catch {
    // fallback below
  }
  return '/';
}

function renderLoginPage({ brandCode, returnTo, initialTab = 'signin', brandName = '', brandLogo = '' }) {
  const startTab = initialTab === 'signup' ? 'signup' : (initialTab === 'forgot' ? 'forgot' : 'signin');
  const hideClass = (name) => (startTab === name ? '' : ' class="hide"');
  const hideTgBlock = startTab === 'forgot' ? ' class="hide"' : '';
  const safeBrandName = String(brandName || '').trim().slice(0, 80);
  const safeBrandLogo = safeHttpsLogoUrl(brandLogo);
  const pageBaseTitle = startTab === 'signup' ? 'Sign Up' : (startTab === 'forgot' ? 'Reset Password' : 'Sign In');
  const pageTitle = safeBrandName ? `${pageBaseTitle} · ${escHtml(safeBrandName)}` : pageBaseTitle;
  const brandBadgeHtml = (safeBrandName || safeBrandLogo)
    ? `<div class="auth-brand-head">${safeBrandLogo ? `<img class="auth-brand-logo" src="${escHtml(safeBrandLogo)}" alt="${escHtml(safeBrandName || 'Site logo')}" />` : ''}${safeBrandName ? `<span class="auth-brand-name">${escHtml(safeBrandName)}</span>` : ''}</div>`
    : '';
  const formKicker = startTab === 'signup' ? 'Create your account' : (startTab === 'forgot' ? 'Reset password' : 'Welcome back');
  const formHeading = startTab === 'signup' ? 'Join the platform' : (startTab === 'forgot' ? 'Forgot your password?' : 'Sign in to continue');
  const formIntro = startTab === 'signup'
    ? 'Use your email to receive a secure verification code.'
    : (startTab === 'forgot'
      ? 'Enter your email to receive a password reset code.'
      : 'Sign in with your email and password.');
  const backHref = escHtml(resolveBackHref(returnTo));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>${pageTitle}</title>
<style>
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#fff;background:#061638;font-synthesis:none;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
body{min-width:320px;min-height:100vh;margin:0}
button,input{font:inherit}
button{-webkit-tap-highlight-color:transparent}
.auth-shell{position:relative;min-height:100vh;overflow:clip;display:grid;place-items:center;padding:24px 16px;background:radial-gradient(circle at 82% 12%,rgba(44,103,211,.3),transparent 24%),linear-gradient(135deg,#061638 0%,#0a2558 48%,#0b3474 100%)}
.auth-shell::before{content:'';position:absolute;inset:0;opacity:.15;pointer-events:none;background-image:linear-gradient(rgba(130,181,255,.12) 1px,transparent 1px),linear-gradient(90deg,rgba(130,181,255,.12) 1px,transparent 1px);background-size:64px 64px;mask-image:linear-gradient(120deg,transparent 5%,#000 45%,transparent 100%)}
.auth-shell::after{content:'';position:absolute;width:70vw;height:70vw;max-width:900px;max-height:900px;right:-32vw;bottom:-48vw;border:1px solid rgba(140,194,255,.14);border-radius:50%;box-shadow:0 0 0 70px rgba(140,194,255,.025),0 0 0 140px rgba(140,194,255,.018);pointer-events:none}
.auth-box{position:relative;z-index:2;width:min(360px,calc(100vw - 32px));padding:18px 20px 20px;border:1px solid rgba(177,211,251,.3);border-radius:10px;background:rgba(5,24,61,.98);box-shadow:0 18px 40px rgba(0,0,0,.35);animation:auth-dropdown-in .18s ease-out;transform-origin:top right}
.auth-brand-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid rgba(177,211,251,.16)}
.auth-brand-logo{width:34px;height:34px;border-radius:8px;object-fit:cover;flex-shrink:0;background:rgba(255,255,255,.08)}
.auth-brand-name{color:#f3f8ff;font-size:14px;font-weight:800;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.auth-box-topbar{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px}
.form-kicker{margin:0;color:#9ccaff;font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
.auth-close-btn{position:relative;overflow:hidden;display:inline-flex;align-items:center;gap:4px;padding:5px 11px;border:1px solid rgba(248,113,113,.72);border-radius:999px;color:#fee2e2;background:linear-gradient(135deg,rgba(220,38,38,.34),rgba(153,27,27,.42));box-shadow:0 0 12px rgba(239,68,68,.28);font-size:11px;font-weight:700;line-height:1;white-space:nowrap;text-decoration:none;cursor:pointer;transition:background .18s,border-color .18s,transform .15s,box-shadow .18s}
.auth-close-btn::after{content:'';position:absolute;inset:0;background:linear-gradient(110deg,transparent 22%,rgba(255,255,255,.38) 50%,transparent 78%);transform:translateX(-135%);animation:auth-close-shimmer 2.6s ease-in-out infinite;pointer-events:none}
.auth-close-btn:hover{border-color:#fca5a5;color:#fff;background:linear-gradient(135deg,rgba(239,68,68,.65),rgba(185,28,28,.72));box-shadow:0 0 16px rgba(239,68,68,.5);transform:translateY(-1px)}
@keyframes auth-close-shimmer{0%,28%{transform:translateX(-135%)}72%,100%{transform:translateX(135%)}}
@keyframes auth-dropdown-in{from{opacity:0;transform:translateY(-6px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}
.auth-box h2{margin:0;color:#f3f8ff;font-size:clamp(23px,3vw,30px);line-height:1.08;letter-spacing:-.04em}
.form-intro{margin:9px 0 21px;color:#aac3e4;font-size:12px;line-height:1.55}
.auth-shell form{display:flex;flex-direction:column;gap:10px}
.auth-shell label{color:#d9e9ff;font-size:12px;font-weight:700}
.auth-shell input{width:100%;height:43px;border:1px solid rgba(177,211,251,.3);border-radius:8px;padding:0 12px;color:#f3f8ff;background:rgba(4,19,52,.4);outline:none;transition:.15s}
.auth-shell input::placeholder{color:#7898c2}
.auth-shell input:focus{border-color:#92c4ff;background:rgba(4,19,52,.62);box-shadow:0 0 0 3px rgba(112,174,255,.15)}
.primary-button{width:100%;min-height:43px;margin-top:4px;border:0;border-radius:8px;color:#071b45;background:#cde5ff;font-size:12px;font-weight:800;cursor:pointer;transition:.15s}
.primary-button:hover:not(:disabled){background:#fff;transform:translateY(-1px)}
.auth-shell button:disabled{opacity:.6;cursor:wait}
.text-button{align-self:center;margin-top:3px;padding:5px 8px;border:0;color:#abd0fa;background:transparent;font-size:11px;font-weight:700;cursor:pointer;text-decoration:none}
.text-button:hover{color:#fff;text-decoration:underline;text-underline-offset:3px}
.telegram-button{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;min-height:44px;padding:0 16px;margin-top:10px;border:1px solid rgba(112,174,255,.45);border-radius:8px;color:#dcebff;background:rgba(112,174,255,.12);font-size:12px;font-weight:800;line-height:1;overflow:visible;cursor:pointer;transition:.15s}
.telegram-button svg{width:18px;height:18px;flex-shrink:0;display:block}
.telegram-button:hover:not(:disabled){background:rgba(112,174,255,.22)}
.auth-divider{display:flex;align-items:center;gap:8px;margin:14px 0 0;color:#7e9cc4;font-size:10px;letter-spacing:.08em;text-transform:uppercase}
.auth-divider::before,.auth-divider::after{content:'';flex:1;height:1px;background:rgba(177,211,251,.22)}
.tg-actions{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.tg-open{width:100%;min-height:40px;padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;border:1px solid rgba(112,174,255,.5);border-radius:8px;color:#dcebff;background:rgba(42,171,238,.18);font-size:12px;font-weight:700;text-decoration:none;transition:.15s}
.tg-open:hover{color:#fff;background:rgba(42,171,238,.3)}
.message-area{min-height:22px;margin-top:14px}
.message{margin:0;font-size:11px;line-height:1.45;text-align:center}
.message.error{color:#ffadad}
.message.success{color:#a6e5c7}
.hide{display:none!important}
@media (prefers-reduced-motion:reduce){.auth-box,.auth-close-btn::after{animation:none!important;transition:none!important}}
</style></head><body>
<main class="auth-shell">
<div class="auth-box">
${brandBadgeHtml}
<div class="auth-box-topbar">
<p class="form-kicker" id="formKicker">${formKicker}</p>
<a class="auth-close-btn" href="${backHref}" aria-label="Back to website"><span>Back</span><span aria-hidden="true">×</span></a>
</div>
<h2 id="formHeading">${formHeading}</h2>
<p class="form-intro" id="formIntro">${formIntro}</p>

<section id="tab-signin"${hideClass('signin')}>
<form id="signinForm">
<label for="signinEmail">Email address</label>
<input id="signinEmail" type="email" autocomplete="email" inputmode="email" required placeholder="you@example.com" />
<label for="signinPassword">Password</label>
<input id="signinPassword" type="password" autocomplete="current-password" required placeholder="Enter your password" />
<button class="primary-button" type="submit">Sign In</button>
<button class="text-button" type="button" data-tab="forgot">Forgot password?</button>
</form>
</section>

<section id="tab-signup"${hideClass('signup')}>
<form id="signupEmailForm">
<label for="signupEmail">Email address</label>
<input id="signupEmail" type="email" autocomplete="email" inputmode="email" required placeholder="you@example.com" />
<button class="primary-button" type="submit">Get code</button>
</form>
<form id="signupCodeForm" class="hide">
<label for="signupCode">Verification code</label>
<input id="signupCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="000000" />
<button class="primary-button" type="submit">Verify code</button>
<button class="text-button" type="button" id="signupDiffEmail">Use a different email</button>
</form>
<form id="signupPasswordForm" class="hide">
<label for="signupPassword">Password</label>
<input id="signupPassword" type="password" autocomplete="new-password" required minlength="8" placeholder="At least 8 characters" />
<label for="signupConfirm">Confirm password</label>
<input id="signupConfirm" type="password" autocomplete="new-password" required minlength="8" placeholder="Re-enter your password" />
<button class="primary-button" type="submit">Save password &amp; sign in</button>
</form>
</section>

<section id="tab-forgot"${hideClass('forgot')}>
<form id="forgotEmailForm">
<label for="forgotEmail">Email address</label>
<input id="forgotEmail" type="email" autocomplete="email" inputmode="email" required placeholder="you@example.com" />
<button class="primary-button" type="submit">Send reset code</button>
<button class="text-button" type="button" data-tab="signin">Back to Sign In</button>
</form>
<form id="forgotCodeForm" class="hide">
<label for="forgotCode">Verification code</label>
<input id="forgotCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="000000" />
<button class="primary-button" type="submit">Verify code</button>
<button class="text-button" type="button" id="forgotDiffEmail">Use a different email</button>
</form>
<form id="forgotPasswordForm" class="hide">
<label for="forgotPassword">New password</label>
<input id="forgotPassword" type="password" autocomplete="new-password" required minlength="8" placeholder="At least 8 characters" />
<label for="forgotConfirm">Confirm new password</label>
<input id="forgotConfirm" type="password" autocomplete="new-password" required minlength="8" placeholder="Re-enter your password" />
<button class="primary-button" type="submit">Update password &amp; sign in</button>
</form>
</section>

<div id="tgBlock"${hideTgBlock}>
<div class="auth-divider"><span>or</span></div>
<button id="tgStartBtn" class="telegram-button" type="button">
<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="width:18px;height:18px;flex-shrink:0;display:block"><path d="M21.9 4.6c.3-1.2-.8-2.1-1.9-1.7L2.9 9.5c-1.2.5-1.1 2.2.1 2.5l4.4 1.4 1.7 5.3c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9l3-14.5zM8.8 12.6l8.6-5.4c.2-.1.4.2.2.3l-7.1 6.4-.3 3.2-1.4-4.5z"/></svg>
<span>Continue with Telegram</span>
</button>
<div id="tgActions" class="tg-actions hide">
<a id="tgOpenLink" class="tg-open" href="#" target="_blank" rel="noopener noreferrer">Open the Telegram bot again</a>
</div>
</div>

<div class="message-area" aria-live="polite"><p id="msg" class="message" role="status"></p></div>
</div>
</main>
<script>
(function () {
  var BRAND = ${JSON.stringify(brandCode)};
  var RETURN_TO = ${JSON.stringify(returnTo)};
  var msg = document.getElementById('msg');
  var formKicker = document.getElementById('formKicker');
  var formHeading = document.getElementById('formHeading');
  var formIntro = document.getElementById('formIntro');
  var tgBlock = document.getElementById('tgBlock');
  var tgStartBtn = document.getElementById('tgStartBtn');
  var tgActions = document.getElementById('tgActions');
  var tgOpenLink = document.getElementById('tgOpenLink');
  var state = { signupEmail: '', signupToken: '', forgotEmail: '', forgotToken: '', tgChallengeId: '', tgLoginUrl: '', tgPollTimer: null, tgPollAttempts: 0, tgVerifying: false, tgRedirecting: false };
  var COPY = {
    signin: ['Welcome back', 'Sign in to continue', 'Sign in with your email and password.', 'Sign In'],
    signup: ['Create your account', 'Join the platform', 'Use your email to receive a secure verification code.', 'Sign Up'],
    forgot: ['Reset password', 'Forgot your password?', 'Enter your email to receive a password reset code.', 'Reset Password']
  };

  function show(text, ok) {
    msg.textContent = text || '';
    msg.className = text ? (ok ? 'message success' : 'message error') : 'message';
  }
  function setHeader(kicker, heading, intro, title) {
    if (formKicker) formKicker.textContent = kicker;
    if (formHeading) formHeading.textContent = heading;
    if (formIntro) formIntro.textContent = intro;
    if (title) document.title = title;
  }
  function showStep(prefix, step) {
    var map = { 1: 'EmailForm', 2: 'CodeForm', 3: 'PasswordForm' };
    for (var i = 1; i <= 3; i += 1) {
      var el = document.getElementById(prefix + map[i]);
      if (el) el.classList.toggle('hide', i !== step);
    }
    if (step === 3 && prefix === 'signup') {
      setHeader('Create your account', 'Set your password', 'Enter and confirm your password to save your account.', 'Sign Up');
    } else if (step === 3 && prefix === 'forgot') {
      setHeader('Reset password', 'Set a new password', 'Enter and confirm your new password.', 'Reset Password');
    } else if (step === 1 && COPY[prefix]) {
      setHeader(COPY[prefix][0], COPY[prefix][1], COPY[prefix][2], COPY[prefix][3]);
    }
  }
  function stopTelegramPoll() {
    if (state.tgPollTimer) {
      clearInterval(state.tgPollTimer);
      state.tgPollTimer = null;
    }
    state.tgPollAttempts = 0;
  }
  var tgStorageKey = 'nc_tg_pending:' + BRAND + ':' + RETURN_TO;
  var isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  function saveTgPending(challengeId, loginUrl, expiresAt) {
    try {
      sessionStorage.setItem(tgStorageKey, JSON.stringify({
        challengeId: challengeId,
        loginUrl: loginUrl,
        expiresAt: Number(expiresAt) || (Date.now() + 290000),
      }));
    } catch (e) {}
  }
  function clearTgPending() {
    try { sessionStorage.removeItem(tgStorageKey); } catch (e) {}
  }
  function loadTgPending() {
    try {
      var raw = sessionStorage.getItem(tgStorageKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.challengeId || !parsed.loginUrl) return null;
      if (parsed.loginUrl.indexOf('https://t.me/') !== 0) return null;
      if (parsed.expiresAt && parsed.expiresAt <= Date.now()) {
        clearTgPending();
        return null;
      }
      return parsed;
    } catch (e) { return null; }
  }
  function resetTelegram() {
    stopTelegramPoll();
    clearTgPending();
    state.tgChallengeId = '';
    state.tgLoginUrl = '';
    state.tgVerifying = false;
    state.tgRedirecting = false;
    if (tgActions) tgActions.classList.add('hide');
    if (tgOpenLink) tgOpenLink.setAttribute('href', '#');
    if (tgStartBtn) {
      tgStartBtn.disabled = false;
      var span = tgStartBtn.querySelector('span');
      if (span) span.textContent = 'Continue with Telegram';
    }
  }
  function switchTab(name) {
    var names = ['signin', 'signup', 'forgot'];
    for (var i = 0; i < names.length; i += 1) {
      var section = document.getElementById('tab-' + names[i]);
      if (section) section.classList.toggle('hide', names[i] !== name);
    }
    if (COPY[name]) setHeader(COPY[name][0], COPY[name][1], COPY[name][2], COPY[name][3]);
    if (tgBlock) tgBlock.classList.toggle('hide', name === 'forgot');
    show('', true);
  }
  var signupDiffEmail = document.getElementById('signupDiffEmail');
  if (signupDiffEmail) signupDiffEmail.addEventListener('click', function () { showStep('signup', 1); show('', true); });
  var forgotDiffEmail = document.getElementById('forgotDiffEmail');
  if (forgotDiffEmail) forgotDiffEmail.addEventListener('click', function () { showStep('forgot', 1); show('', true); });
  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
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

  function setTgLabel(label) {
    if (!tgStartBtn) return;
    var span = tgStartBtn.querySelector('span');
    if (span) span.textContent = label;
  }

  function checkTelegramVerify(manual) {
    if (state.tgRedirecting || state.tgVerifying) return;
    if (!state.tgChallengeId) {
      if (manual) show('Request a Telegram login link first.', false);
      return;
    }
    state.tgVerifying = true;
    if (manual && tgStartBtn) {
      tgStartBtn.disabled = true;
      setTgLabel('Verifying…');
    }
    if (manual) show('Checking Telegram confirmation...', true);
    post('/api/auth/nc/telegram/verify', {
      brand_unique_code: BRAND,
      return_to: RETURN_TO,
      challenge_id: state.tgChallengeId,
    }).then(function (result) {
      state.tgVerifying = false;
      if (state.tgRedirecting) return;
      if (result.ok && result.data.status === 'pending') {
        if (manual) {
          if (tgStartBtn) tgStartBtn.disabled = false;
          setTgLabel('I clicked Start — Verify & Sign In');
          var pendState = (result.data && (result.data.state || result.data.status)) || 'pending';
          var lastStatus = result.data && result.data.last_webhook_status ? String(result.data.last_webhook_status) : 'none';
          var lastReason = result.data && result.data.last_webhook_reason ? String(result.data.last_webhook_reason) : 'no_webhook_hit_yet';
          var pendMsg = (result.data && result.data.message)
            || ('Not confirmed yet — open the Telegram bot, tap Start, then click Verify & Sign In again. [state: ' + pendState + ' | webhook: ' + lastStatus + ' (' + lastReason + ')]');
          show(pendMsg, true);
        }
        return;
      }
      if (result.ok && result.data.redirect_url) {
        state.tgRedirecting = true;
        stopTelegramPoll();
        clearTgPending();
        finish(result);
        return;
      }
      var diag = (result.data && (result.data.state || result.data.error)) || ('HTTP_' + result.status);
      if (result.status === 401 || result.status === 410) {
        resetTelegram();
        show(((result.data && result.data.message) || 'Your Telegram login link expired. Please request a new one.') + ' [state: ' + diag + ']', false);
        return;
      }
      if (manual) {
        if (tgStartBtn) tgStartBtn.disabled = false;
        setTgLabel('I clicked Start — Verify & Sign In');
        show(((result.data && result.data.message) || 'Telegram verification failed.') + ' [state: ' + diag + ']', false);
      }
    }).catch(function () {
      state.tgVerifying = false;
      if (manual && !state.tgRedirecting) {
        if (tgStartBtn) tgStartBtn.disabled = false;
        setTgLabel('I clicked Start — Verify & Sign In');
        show('Unable to reach the server. Please try again.', false);
      }
    });
  }

  function startTelegramPoll() {
    stopTelegramPoll();
    state.tgPollTimer = setInterval(function () {
      state.tgPollAttempts += 1;
      if (state.tgPollAttempts > 40) {
        resetTelegram();
        show('Telegram confirmation timed out. Please try again.', false);
        return;
      }
      checkTelegramVerify(false);
    }, 3000);
  }

  function activatePendingTelegram(challengeId, loginUrl, expiresAt) {
    state.tgChallengeId = challengeId;
    state.tgLoginUrl = loginUrl;
    saveTgPending(challengeId, loginUrl, expiresAt);
    if (tgOpenLink) tgOpenLink.setAttribute('href', loginUrl);
    if (tgActions) tgActions.classList.remove('hide');
    if (tgStartBtn) tgStartBtn.disabled = false;
    setTgLabel('I clicked Start — Verify & Sign In');
  }

  var restoredTg = loadTgPending();
  if (restoredTg) {
    activatePendingTelegram(restoredTg.challengeId, restoredTg.loginUrl, restoredTg.expiresAt);
    show('Returned from Telegram? Click "I clicked Start — Verify & Sign In" to continue.', true);
    startTelegramPoll();
  }

  if (tgStartBtn) {
    tgStartBtn.addEventListener('click', function () {
      if (state.tgChallengeId) {
        checkTelegramVerify(true);
        return;
      }
      tgStartBtn.disabled = true;
      show('Creating your Telegram login link...', true);
      post('/api/auth/nc/telegram/request-link', {
        brand_unique_code: BRAND,
        return_to: RETURN_TO,
      }).then(function (result) {
        var loginUrl = result.data && typeof result.data.login_url === 'string' ? result.data.login_url : '';
        var challengeId = result.data && typeof result.data.challenge_id === 'string' ? result.data.challenge_id : '';
        var expiresAt = result.data && result.data.expires_at ? Number(result.data.expires_at) : 0;
        if (result.ok && challengeId && loginUrl.indexOf('https://t.me/') === 0) {
          activatePendingTelegram(challengeId, loginUrl, expiresAt);
          startTelegramPoll();
          show('Telegram opened. Tap Start in the bot, then click "I clicked Start — Verify & Sign In".', true);
          if (isMobileUa) {
            location.href = loginUrl;
          } else {
            try { window.open(loginUrl, '_blank', 'noopener,noreferrer'); } catch (e) {}
          }
          return;
        }
        resetTelegram();
        fail(result, (result.data && result.data.error) || 'Telegram login is unavailable right now.');
      }).catch(function () {
        resetTelegram();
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

async function tgReadFlowSessionDiagnostic(request, env) {
  const raw = tgReadCookie(request, TG_FLOW_COOKIE);
  if (!raw) return { sessionId: null, reason: 'cookie_missing' };
  const separator = raw.lastIndexOf('.');
  if (separator < 1) return { sessionId: null, reason: 'cookie_invalid' };
  const sessionId = raw.slice(0, separator);
  if (!TG_SESSION_ID_RE.test(sessionId)) return { sessionId: null, reason: 'cookie_invalid' };
  if (typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) return { sessionId: null, reason: 'secret_missing' };
  const expected = await tgSignFlowSession(env.JWT_Secret, sessionId);
  return timingSafeEqualText(raw.slice(separator + 1), expected)
    ? { sessionId, reason: 'ok' }
    : { sessionId: null, reason: 'cookie_invalid' };
}

async function tgReadFlowSession(request, env) {
  return (await tgReadFlowSessionDiagnostic(request, env)).sessionId;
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
    ? env.TELEGRAM_AUTH_BOT_USERNAME.trim().replace(/^@+/, '').trim()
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
  const missing = [];
  if (!botToken) missing.push('TELEGRAM_AUTH_BOT_TOKEN');
  if (!botUsername) missing.push('TELEGRAM_AUTH_BOT_USERNAME');
  if (!store) missing.push('AUTH_VERIFY_OBJECT');
  if (typeof env.JWT_Secret !== 'string' || env.JWT_Secret.length < 32) missing.push('JWT_Secret');
  if (missing.length > 0) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_LOGIN_NOT_CONFIGURED',
      missing,
      message: `Telegram login is not configured (missing: ${missing.join(', ')}).`,
    }, 503);
  }
  if (!TG_BOT_USERNAME_RE.test(botUsername)) {
    return helpers.json({
      ok: false,
      error: 'TELEGRAM_AUTH_BOT_USERNAME_INVALID',
      message: 'Telegram login bot username (TELEGRAM_AUTH_BOT_USERNAME) is invalid.',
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
    return helpers.json({ ok: false, state: 'origin_not_allowed', error: 'ORIGIN_NOT_ALLOWED' }, 403);
  }
  const flowAuth = await tgReadFlowSessionDiagnostic(request, env);
  const sessionId = flowAuth.sessionId;
  if (!sessionId) {
    return helpers.json({
      ok: false,
      status: 'expired',
      state: flowAuth.reason,
      error: 'LOGIN_FLOW_EXPIRED',
      message: `Request a new Telegram login link. [state: ${flowAuth.reason}]`,
    }, 401);
  }
  const store = tgGetFlowStore(env);
  if (!store) {
    return helpers.json({
      ok: false,
      state: 'not_configured',
      error: 'TELEGRAM_LOGIN_NOT_CONFIGURED',
      missing: ['AUTH_VERIFY_OBJECT'],
      message: 'Telegram login is not configured (missing: AUTH_VERIFY_OBJECT).',
    }, 503);
  }

  const ctx = await resolveBrandContext(request, env, helpers, { requireEmail: false });
  if (ctx.error) return ctx.error;

  const challengeId = typeof ctx.body.challenge_id === 'string' ? ctx.body.challenge_id.trim() : '';
  if (!TG_SESSION_ID_RE.test(challengeId)) {
    return helpers.json({ ok: false, state: 'invalid_challenge', error: 'INVALID_CHALLENGE' }, 400);
  }

  const challenge = await store.kvGet(tgChallengeKey(challengeId));
  if (!challenge || typeof challenge !== 'object') {
    return helpers.json({ ok: false, status: 'expired', state: 'not_found', error: 'CHALLENGE_EXPIRED', message: 'Telegram login request not found. [state: not_found]' }, 410);
  }
  if (challenge.expiresAt <= Date.now()) {
    return helpers.json({ ok: false, status: 'expired', state: 'expired', error: 'CHALLENGE_EXPIRED', message: 'Telegram login link expired. [state: expired]' }, 410);
  }
  if (challenge.sessionId !== sessionId) {
    return helpers.json({ ok: false, state: 'session_mismatch', error: 'CHALLENGE_SESSION_MISMATCH' }, 403);
  }
  if (challenge.scope !== 'nocode') {
    return helpers.json({ ok: false, state: 'wrong_scope', error: 'CHALLENGE_SCOPE_MISMATCH' }, 403);
  }
  if (challenge.brandCode !== ctx.brandCode || challenge.returnTo !== ctx.returnUrl.toString()) {
    return helpers.json({ ok: false, state: 'brand_mismatch', error: 'CHALLENGE_BRAND_MISMATCH' }, 403);
  }
  if (!challenge.confirmed || !challenge.telegramUserId || !challenge.telegramChatId) {
    const lastWebhook = await readLastTelegramWebhookDebug(env);
    const whStatus = lastWebhook?.status ? String(lastWebhook.status) : 'none';
    const whReason = lastWebhook?.reason || 'no_webhook_hit_yet';
    const diagState = `pending | webhook: ${whStatus} (${whReason})`;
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
    return helpers.json({ ok: false, status: 'expired', state: 'already_used', error: 'CHALLENGE_ALREADY_USED' }, 410);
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
    state: 'verified',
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
    const branding = await readBrandBranding(env, brandCode);
    return new Response(
      renderLoginPage({
        brandCode,
        returnTo: returnUrl.toString(),
        initialTab,
        brandName: branding.name,
        brandLogo: branding.logo,
      }),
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




