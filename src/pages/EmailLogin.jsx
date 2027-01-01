import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import DynamicHeroShowcase from '../components/DynamicHeroShowcase.jsx';
import EdTechMediaPricing from '../components/EdTechMediaPricing.jsx';
import {
  EDTECH_EXAM_RATES,
  EXTRA_CHANNEL_PRICE_USD,
  NOCODE_WEBSITE_FEATURES,
  SOCIAL_AGENT_PLANS,
  USD_TO_BDT,
  bdtToUsd,
  formatBdt,
  formatUsd,
  usdToBdt,
} from '../lib/pricingCatalog.js';

const LOGO_SRC = '/assets/aistudio/image-Photoroom__67__e509f24d.png';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const money = (usd) => formatBdt(usdToBdt(usd));
const serviceCatalog = SOCIAL_AGENT_PLANS;

async function postJson(path, body, token) {
  const headers = {
    'content-type': 'application/json',
    'x-requested-with': 'fetch',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method: 'POST',
    headers,
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.message || 'The authentication service is not available yet.');
    err.status = response.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

const PENDING_BILLING_KEY = 'sa_pending_billing';
const BILLING_TARGET = '/dashboard?section=payment&sub=Service%20%26%20Billing';

// A logged-out visitor who picks a plan on this page lands on Dashboard ->
// Billing & Service right after login/signup (not on the Profile tab).
function dashboardTarget() {
  try {
    if (window.localStorage.getItem(PENDING_BILLING_KEY) === '1') {
      window.localStorage.removeItem(PENDING_BILLING_KEY);
      return BILLING_TARGET;
    }
    const next = new URLSearchParams(window.location.search).get('next') || '';
    // Same-origin path only (never `//host` or an absolute URL).
    if (next.startsWith('/') && !next.startsWith('//')) return next;
  } catch {
    // ignore storage / URL errors
  }
  return '/dashboard';
}

export default function EmailLogin() {
  const navigate = useNavigate();
  const [category, setCategory] = useState('ecommerce');
  const [showWhy, setShowWhy] = useState(false);
  const [mode, setMode] = useState(null);
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [currentUser, setCurrentUser] = useState(null);
  const [showSignInHint, setShowSignInHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  // Telegram login (authworker `/api/auth/telegram/*`, bot `AgentofAuth_bot`).
  const [tgChallenge, setTgChallenge] = useState('');
  const [tgUrl, setTgUrl] = useState('');
  const [tgStatus, setTgStatus] = useState('');
  const [tgVerifying, setTgVerifying] = useState(false);
  const tgVerifyingRef = useRef(false);
  const tgVerifiedRef = useRef(false);
  const [orderMode, setOrderMode] = useState('cod');
  const [extraChannels, setExtraChannels] = useState(0);
  const [enabled, setEnabled] = useState({ socialCapi: false, nocodeWebsite: false, sitePayment: false, cname: false, siteCapi: false, extraCredits: false });
  const [serverPricing, setServerPricing] = useState({});

  useEffect(() => {
    let active = true;
    fetch('/api/billing/pricing', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !Array.isArray(data?.services)) return;
        const map = {};
        for (const svc of data.services) {
          const id = String(svc?.id || '').trim().toLowerCase();
          if (id) map[id] = svc;
        }
        setServerPricing(map);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const livePriceUsd = (serviceId, fallbackUsd) => {
    const entry = serverPricing[serviceId];
    if (!entry) return fallbackUsd;
    if (entry.price_usd !== undefined && Number.isFinite(Number(entry.price_usd)) && Number(entry.price_usd) >= 0) {
      return Number(entry.price_usd);
    }
    const raw = Number(entry.price_bdt ?? entry.price);
    if (Number.isFinite(raw) && raw >= 0) {
      return String(entry.currency || 'BDT').toUpperCase() === 'USD' ? raw : bdtToUsd(raw);
    }
    return fallbackUsd;
  };

  const extraChannelPriceUsd = livePriceUsd('extra_channel', EXTRA_CHANNEL_PRICE_USD);

  const activeCatalog = useMemo(() => {
    const raw = serviceCatalog[category];
    const baseId = category === 'digital' ? 'digital_social_base' : 'social_bot_base';
    const orderMap = { cod: 'order_mode_full_cod', link: 'order_mode_payment_link' };
    const optionMap = {
      socialCapi: 'social_capi',
      nocodeWebsite: 'nocode_website',
      sitePayment: 'site_payment',
      cname: 'cname_edge_cache',
      siteCapi: 'site_capi',
      extraCapiEvents: 'extra_capi_events_100k',
      extraCredits: 'extra_ai_credits_3k',
    };
    return {
      ...raw,
      base: { ...raw.base, priceUsd: livePriceUsd(baseId, raw.base.priceUsd) },
      orderModes: raw.orderModes
        ? raw.orderModes.map(([key, title, description, price]) => [key, title, description, livePriceUsd(orderMap[key], price)])
        : null,
      options: raw.options.map(([key, title, description, price]) => [key, title, description, livePriceUsd(optionMap[key], price)]),
    };
  }, [category, serverPricing]);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((res) => {
        const type = res.headers.get('content-type') || '';
        return res.ok && type.includes('application/json') ? res.json() : null;
      })
      .then((data) => {
        if (active && data?.user?.email) {
          setCurrentUser(data.user);
          navigate(dashboardTarget(), { replace: true });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [navigate]);

  async function verifyTelegramLogin(manual = false) {
    if (!tgChallenge || tgVerifyingRef.current || tgVerifiedRef.current) return;
    tgVerifyingRef.current = true;
    if (manual) {
      setError('');
      setNotice('');
      setTgVerifying(true);
      setTgStatus('Checking Telegram confirmation…');
    }
    try {
      const response = await fetch('/api/auth/telegram/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        credentials: 'same-origin',
        body: JSON.stringify({ challenge_id: tgChallenge }),
      });
      const data = await response.json().catch(() => ({}));
      if (tgVerifiedRef.current) return;
      if (response.ok && data.status === 'verified' && data.user?.email) {
        tgVerifiedRef.current = true;
        setTgChallenge('');
        setTgStatus('');
        if (data.token) setAuthToken(data.token);
        setCurrentUser(data.user);
        setMode(null);
        setNotice('Signed in with Telegram.');
        navigate(dashboardTarget(), { replace: true });
        return;
      }
      if (response.ok && data.status === 'verified' && !data.user?.email) {
        if (manual) {
          setError('Telegram verification returned an incomplete user payload. [state: missing_user]');
          setTgStatus('');
        }
        return;
      }
      if (response.ok && data.status === 'pending') {
        if (manual) {
          const pendState = data.state || data.status || 'pending';
          const lastStatus = data.last_webhook_status ? String(data.last_webhook_status) : 'none';
          const lastReason = data.last_webhook_reason || 'no_webhook_hit_yet';
          const fallbackMsg = `Not confirmed yet — open the Telegram bot, tap Start, then click Verify & Sign In again. [state: ${pendState}, webhook: ${lastStatus} (${lastReason})]`;
          const msg = data.message && String(data.message).includes('webhook:') ? data.message : fallbackMsg;
          setTgStatus(msg);
        }
        return;
      }
      const diag = data.state || data.error || `HTTP_${response.status}`;
      const diagTag = ` [state: ${diag}]`;
      if (data.status === 'expired' || response.status === 401 || response.status === 410) {
        setTgChallenge('');
        setTgStatus('');
        const baseMsg = data.message || 'The Telegram login link expired. Please request a new one.';
        setError(baseMsg.includes('[state:') ? baseMsg : `${baseMsg}${diagTag}`);
        return;
      }
      if (manual) {
        const baseMsg = data.message || `Telegram verification failed (HTTP ${response.status}).`;
        setError(baseMsg.includes('[state:') ? baseMsg : `${baseMsg}${diagTag}`);
        setTgStatus('');
      }
    } catch (err) {
      if (manual) {
        setError(err?.message || 'Could not reach the server to verify Telegram login. Please try again.');
        setTgStatus('');
      }
    } finally {
      tgVerifyingRef.current = false;
      if (manual) setTgVerifying(false);
    }
  }

  // Poll the live authworker verify endpoint until the Telegram bot confirms /start.
  // Users can also click "I clicked Start — Verify & Sign In" at any time.
  useEffect(() => {
    if (!tgChallenge) return undefined;
    let active = true;
    let attempts = 0;
    const timer = window.setInterval(async () => {
      attempts += 1;
      if (attempts > 40) {
        window.clearInterval(timer);
        if (active && !tgVerifiedRef.current) {
          setTgChallenge('');
          setTgStatus('');
          setError('Telegram confirmation timed out. Please try again.');
        }
        return;
      }
      if (!active || tgVerifyingRef.current || tgVerifiedRef.current) return;
      tgVerifyingRef.current = true;
      try {
        const response = await fetch('/api/auth/telegram/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({ challenge_id: tgChallenge }),
        });
        const data = await response.json().catch(() => ({}));
        if (!active || tgVerifiedRef.current) return;
        if (response.ok && data.status === 'verified' && data.user?.email) {
          tgVerifiedRef.current = true;
          window.clearInterval(timer);
          setTgChallenge('');
          setTgStatus('');
          if (data.token) setAuthToken(data.token);
          setCurrentUser(data.user);
          setMode(null);
          setNotice('Signed in with Telegram.');
          navigate(dashboardTarget(), { replace: true });
          return;
        }
        if (data.status === 'expired' || response.status === 401 || response.status === 410) {
          window.clearInterval(timer);
          setTgChallenge('');
          setTgStatus('');
          setError(data.message || data.error || 'The Telegram login link expired. Please request a new one.');
        }
      } catch {
        // keep polling: a transient network error must not cancel the login
      } finally {
        tgVerifyingRef.current = false;
      }
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [tgChallenge, navigate]);

  const totalUsd = useMemo(
    () =>
      activeCatalog.base.priceUsd +
      (activeCatalog.orderModes?.find(([key]) => key === orderMode)?.[3] || 0) +
      extraChannels * extraChannelPriceUsd +
      activeCatalog.options.reduce(
        (sum, [key, , , priceUsd]) => sum + (enabled[key] ? priceUsd : 0),
        0,
      ),
    [activeCatalog, enabled, extraChannels, extraChannelPriceUsd, orderMode],
  );
  const totalBdt = useMemo(() => usdToBdt(totalUsd), [totalUsd]);

  function changeMode(nextMode) {
    setMode(nextMode);
    setStep(nextMode === 'signin' ? 'credentials' : 'email');
    setCode('');
    setPassword('');
    setConfirmPassword('');
    setSetupToken('');
    setShowSignInHint(false);
    setNotice('');
    setError('');
  }
  function openAuth(nextMode) {
    changeMode(nextMode);
  }
  function closeAuth() {
    setMode(null);
    setError('');
    setNotice('');
  }
  function changeCategory(nextCategory) { setCategory(nextCategory); setOrderMode(nextCategory === 'digital' ? 'none' : 'cod'); setExtraChannels(0); setEnabled({ socialCapi: false, nocodeWebsite: false, sitePayment: false, cname: false, siteCapi: false, extraCredits: false }); setShowWhy(false); }
  function toggleOption(key) { setEnabled((current) => ({ ...current, [key]: !current[key] })); }

  async function signInWithPassword(event) {
    event.preventDefault(); setError(''); setNotice(''); setShowSignInHint(false);
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalizedEmail)) return setError('Enter a valid email address.');
    if (!password) return setError('Enter your password.');
    setBusy(true);
    try {
      const data = await postJson('/api/auth/login', { email: normalizedEmail, password });
      if (data.token) setAuthToken(data.token);
      setCurrentUser(data.user || { email: normalizedEmail });
      setPassword('');
      setMode(null);
      setNotice('You are signed in successfully.');
      navigate(dashboardTarget(), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function requestCode(event) {
    event.preventDefault(); setError(''); setNotice(''); setShowSignInHint(false);
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalizedEmail)) return setError('Enter a valid email address.');
    const intent = mode === 'forgot' ? 'reset' : 'signup';
    setBusy(true);
    try {
      await postJson('/api/auth/request-code', { email: normalizedEmail, intent });
      setStep('code');
      setNotice(
        intent === 'reset'
          ? 'If an account exists for this email, a reset code has been sent.'
          : 'A verification code has been sent to your email.',
      );
    } catch (err) {
      setError(err.message);
      if (err.code === 'ACCOUNT_EXISTS' || err.status === 409) {
        setShowSignInHint(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit verification code.');
    const intent = mode === 'forgot' ? 'reset' : 'signup';
    setBusy(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const data = await postJson('/api/auth/verify-code', { email: normalizedEmail, code, intent });
      if (data.needsPassword) {
        setSetupToken(data.setupToken || '');
        setStep('password');
        setNotice(
          intent === 'reset'
            ? 'Code verified. Enter your new password twice.'
            : 'Email verified. Enter your password twice to finish signing up.',
        );
      } else {
        if (data.token) setAuthToken(data.token);
        setCurrentUser(data.user || { email: normalizedEmail });
        setMode(null);
        setNotice('You are signed in successfully.');
        navigate(dashboardTarget(), { replace: true });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function savePassword(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    const intent = mode === 'forgot' ? 'reset' : 'signup';
    setBusy(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const data = await postJson('/api/auth/set-password', {
        email: normalizedEmail,
        password,
        confirmPassword,
        setupToken,
        intent,
      });
      if (data.token) setAuthToken(data.token);
      setCurrentUser(data.user || { email: normalizedEmail });
      setPassword('');
      setConfirmPassword('');
      setSetupToken('');
      setMode(null);
      setStep('done');
      setNotice(intent === 'reset' ? 'Password updated and you are signed in.' : 'Your account is ready and you are signed in.');
      navigate(dashboardTarget(), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function startTelegramLogin() {
    setError(''); setNotice(''); setTgStatus('');
    tgVerifiedRef.current = false;
    tgVerifyingRef.current = false;
    setBusy(true);
    try {
      const data = await postJson('/api/auth/telegram/request-link', {});
      if (!data?.login_url || !data?.challenge_id) {
        throw new Error(data?.message || data?.error || 'Telegram login is not available right now.');
      }
      setTgChallenge(data.challenge_id);
      setTgUrl(data.login_url);
      setTgStatus('Telegram opened. Tap “Start” in the bot, then click “I clicked Start — Verify & Sign In” below.');
      window.open(data.login_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err.message || 'Telegram login is not available right now.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await postJson('/api/auth/logout', {}, authToken);
    } catch {
      // Clear local session state even if network request fails.
    } finally {
      setAuthToken('');
      setCurrentUser(null);
      setMode(null);
      setStep('credentials');
      setCode('');
      setPassword('');
      setConfirmPassword('');
      setSetupToken('');
      setShowSignInHint(false);
      setNotice('');
      setError('');
      setBusy(false);
    }
  }

  const formKicker = mode === 'signup' ? 'Create your account' : mode === 'forgot' ? 'Reset password' : 'Welcome back';
  const formHeading = step === 'password'
    ? (mode === 'forgot' ? 'Set a new password' : 'Set your password')
    : mode === 'signup'
      ? 'Join the platform'
      : mode === 'forgot'
        ? 'Forgot your password?'
        : 'Sign in to continue';
  const formIntro = step === 'password'
    ? (mode === 'forgot' ? 'Enter and confirm your new password.' : 'Enter and confirm your password to save your account.')
    : mode === 'signin'
      ? 'Sign in with your email and password.'
      : mode === 'forgot'
        ? 'Enter your email to receive a password reset code.'
        : 'Use your email to receive a secure verification code.';

  return (
    <main className="auth-shell">
      <header className="auth-header">
        <button className="wordmark" type="button" onClick={() => openAuth('signin')}>
          <span className="wordmark-logo-wrap" aria-hidden="true">
            <img src={LOGO_SRC} alt="" />
          </span>
          <span>Social Agent</span>
        </button>
        <nav className="auth-actions" aria-label="Authentication">
          {currentUser ? (
            <button type="button" disabled={busy} onClick={signOut}>Sign Out</button>
          ) : (
            <>
              <button type="button" className={mode === 'signin' || mode === 'forgot' ? 'active' : ''} onClick={() => openAuth('signin')}>Sign In</button>
              <button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => openAuth('signup')}>Sign Up</button>
            </>
          )}
        </nav>
        {mode && !currentUser && (
          <div className="auth-box">
            <div className="auth-box-topbar">
              <p className="form-kicker">{formKicker}</p>
              <button type="button" className="auth-close-btn" onClick={closeAuth} aria-label="ফর্মটি বন্ধ করুন">
                <span>বন্ধ করুন</span>
                <span aria-hidden="true">×</span>
              </button>
            </div>
            <h2>{formHeading}</h2>
            <p className="form-intro">{formIntro}</p>
            {mode === 'signin' && step === 'credentials' && (
              <form onSubmit={signInWithPassword} noValidate>
                <label htmlFor="email">Email address</label>
                <input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
                <label htmlFor="login-password">Password</label>
                <input id="login-password" type="password" autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required />
                <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign In'}</button>
                <button className="text-button" type="button" onClick={() => changeMode('forgot')}>Forgot password?</button>
              </form>
            )}
            {(mode === 'signup' || mode === 'forgot') && step === 'email' && (
              <form onSubmit={requestCode} noValidate>
                <label htmlFor="email">Email address</label>
                <input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
                <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Sending code…' : mode === 'forgot' ? 'Send reset code' : 'Get code'}</button>
                {mode === 'forgot' && (
                  <button className="text-button" type="button" onClick={() => changeMode('signin')}>Back to Sign In</button>
                )}
              </form>
            )}
            {(mode === 'signup' || mode === 'forgot') && step === 'code' && (
              <form onSubmit={verifyCode} noValidate>
                <label htmlFor="code">Verification code</label>
                <input id="code" type="text" autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required />
                <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify code'}</button>
                <button className="text-button" type="button" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>Use a different email</button>
              </form>
            )}
            {(mode === 'signup' || mode === 'forgot') && step === 'password' && (
              <form onSubmit={savePassword} noValidate>
                <label htmlFor="password">{mode === 'forgot' ? 'New password' : 'Password'}</label>
                <input id="password" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} required />
                <label htmlFor="confirm-password">{mode === 'forgot' ? 'Confirm new password' : 'Confirm password'}</label>
                <input id="confirm-password" type="password" autoComplete="new-password" placeholder="Re-enter your password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required />
                <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : mode === 'forgot' ? 'Update password & sign in' : 'Save password & sign in'}</button>
              </form>
            )}
            <div className="auth-divider"><span>or</span></div>
            <button
              className="telegram-button"
              type="button"
              onClick={() => (tgChallenge ? void verifyTelegramLogin(true) : void startTelegramLogin())}
              disabled={busy || tgVerifying}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ width: 18, height: 18, flexShrink: 0, display: 'block' }}>
                <path d="M21.9 4.6c.3-1.2-.8-2.1-1.9-1.7L2.9 9.5c-1.2.5-1.1 2.2.1 2.5l4.4 1.4 1.7 5.3c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9l3-14.5zM8.8 12.6l8.6-5.4c.2-.1.4.2.2.3l-7.1 6.4-.3 3.2-1.4-4.5z" />
              </svg>
              <span>
                {tgVerifying
                  ? 'Verifying…'
                  : tgChallenge
                    ? 'I clicked Start — Verify & Sign In'
                    : 'Continue with Telegram'}
              </span>
            </button>
            {tgUrl && (
              <button
                className="text-button"
                type="button"
                onClick={() => window.open(tgUrl, '_blank', 'noopener,noreferrer')}
              >
                Open the Telegram bot again
              </button>
            )}
            {tgStatus && <p className="message success">{tgStatus}</p>}
            <div className="message-area" aria-live="polite">
              {error && <p className="message error">{error}</p>}
              {showSignInHint && (
                <button className="text-button" type="button" onClick={() => changeMode('signin')}>Go to Sign In</button>
              )}
              {notice && <p className="message success">{notice}</p>}
            </div>
          </div>
        )}
      </header>

      <section className="landing-stage" aria-labelledby="page-title">
        <div className="landing-copy">
          <DynamicHeroShowcase />

          <p className="eyebrow showcase-below-eyebrow">এক dashboard-এ business operation</p>
          <p className="hero-intro">Catalog পাঠানো থেকে payment, invoice, report, inventory ও TeleSales—আপনার business-এর প্রয়োজনীয় workflow এক জায়গা থেকে পরিচালনা করুন।</p>

          <div className="category-tabs" role="tablist" aria-label="Service categories">{Object.entries(serviceCatalog).map(([key, item]) => <button key={key} type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} onClick={() => changeCategory(key)}><strong>{item.label}</strong><span>{item.subtitle}</span></button>)}</div>
          <p className="category-fit">{activeCatalog.audience}</p>

          <div className="builder-shell">
            <div className="builder-header"><div><span>Choose your own plan · 1 USD = ৳{USD_TO_BDT}</span><h2>{activeCatalog.label}</h2></div><div className="builder-total"><small>Current monthly total ({formatUsd(totalUsd)})</small><strong>{formatBdt(totalBdt)}</strong></div></div>
            <div className="builder-section"><h3>Site Section</h3>{activeCatalog.options.slice(1, -1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} features={key === 'nocodeWebsite' ? NOCODE_WEBSITE_FEATURES : undefined} />)}</div>
            <div className="builder-section"><h3>Social Section</h3><div className="builder-row base-row"><span className="tick checked">✓</span><div><strong>{activeCatalog.base.title}</strong><small>{activeCatalog.base.description}</small></div><b>{money(activeCatalog.base.priceUsd)} <small>({formatUsd(activeCatalog.base.priceUsd)})</small></b></div>
              {activeCatalog.orderModes && <div className="choice-block"><div className="choice-title">Order Mode <small>যেকোনো ১টি select করুন</small></div><div className="choice-grid">{activeCatalog.orderModes.map(([key, title, description, price]) => <label className={`choice-card ${orderMode === key ? 'selected' : ''}`} key={key}><input type="radio" name="order-mode" checked={orderMode === key} onChange={() => setOrderMode(key)} /><span><strong>{title}</strong><small>{description}</small></span><b>{price ? `+ ${money(price)} (${formatUsd(price)})` : '+ ৳০ ($0.00)'}</b></label>)}</div></div>}
              {activeCatalog.options.slice(0, 1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} />)}
              <BuilderToggle active={extraChannels > 0} onClick={() => setExtraChannels((value) => value > 0 ? 0 : 1)} title="Additional Social Channel" description={category === 'digital' ? 'FB, IG বা Telegram-এর অতিরিক্ত channel' : 'FB বা IG-এর অতিরিক্ত channel'} price={extraChannelPriceUsd} suffix={extraChannels > 0 ? <span className="stepper"><button type="button" onClick={(event) => { event.stopPropagation(); setExtraChannels((value) => Math.max(0, value - 1)); }}>−</button><b>{extraChannels}</b><button type="button" onClick={(event) => { event.stopPropagation(); setExtraChannels((value) => value + 1); }}>+</button></span> : null} />
              {activeCatalog.options.slice(-1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} />)}
            </div>
            <div className="builder-section">
              <h3>Automation Add-ons</h3>
              <div className="builder-row">
                <span className="tick">+</span>
                <div>
                  <strong>Courier Automation</strong>
                  <small>Auto-books confirmed physical orders on both E-commerce &amp; EdTech sites (digital &amp; courses excluded).</small>
                </div>
                <b>{money(livePriceUsd('courier', 2.0))} <small>({formatUsd(livePriceUsd('courier', 2.0))}/mo)</small></b>
              </div>
              <div className="builder-row">
                <span className="tick">+</span>
                <div>
                  <strong>Order &amp; Alert Notifications</strong>
                  <small>WhatsApp / Telegram / Messenger / IG DM alerts. Free Email receipts stay active always.</small>
                </div>
                <b>{money(livePriceUsd('notifications', 2.0))} <small>({formatUsd(livePriceUsd('notifications', 2.0))}/mo)</small></b>
              </div>
            </div>
            <div className="dashboard-strip"><strong>One Dashboard</strong><span>Catalog & Agent Sales</span><span>Payment / Invoice / Report</span><span>Inventory</span><span>TeleSales</span><small>Modules can be turned on/off as your operation grows.</small></div>
            <button type="button" className="continue-button" onClick={() => { try { window.localStorage.setItem(PENDING_BILLING_KEY, '1'); } catch { /* ignore */ } openAuth('signup'); }}>এই setup দিয়ে শুরু করুন · {formatBdt(totalBdt)} ({formatUsd(totalUsd)}) / মাস</button>
          </div>

          {category === 'digital' && (
            <>
              <div className="builder-shell mt-4">
                <div className="builder-section">
                  <h3>EdTech Exams &amp; Courses</h3>
                  <div className="builder-row">
                    <span className="tick checked">✓</span>
                    <div>
                      <strong>Online MCQ Quota</strong>
                      <small>{Number(serverPricing.edtech_mcq_extra_exam?.free_quota ?? EDTECH_EXAM_RATES.mcqFreeExamsPerMonth)} free exams / month · Unlimited students · extra exam starting #11</small>
                    </div>
                    <b>{formatUsd(livePriceUsd('edtech_mcq_extra_exam', EDTECH_EXAM_RATES.mcqExtraExamUsd))} <small>/ extra</small></b>
                  </div>
                  <div className="builder-row">
                    <span className="tick">+</span>
                    <div>
                      <strong>Offline OMR Evaluation</strong>
                      <small>Automated bubble-sheet grading per submitted page</small>
                    </div>
                    <b>{formatUsd(livePriceUsd('edtech_omr_page', EDTECH_EXAM_RATES.omrPerPageUsd))} <small>/ page</small></b>
                  </div>
                  <div className="builder-row">
                    <span className="tick">+</span>
                    <div>
                      <strong>Offline CQ / Written Evaluation</strong>
                      <small>Written script grading per submitted page</small>
                    </div>
                    <b>{formatUsd(livePriceUsd('edtech_cq_page', EDTECH_EXAM_RATES.cqPerPageUsd))} <small>/ page</small></b>
                  </div>
                </div>
              </div>
              <EdTechMediaPricing variant="landing" />
            </>
          )}

          <div className="hero-actions bottom-actions"><button type="button" className="why-button" onClick={() => setShowWhy((value) => !value)}>{showWhy ? 'সংক্ষেপে বন্ধ করুন' : 'কেন আমাদের বেছে নেবেন?'}</button><span>আপনার প্রয়োজন অনুযায়ী feature অন করুন</span></div>
          {showWhy && <div className="why-panel"><strong>একটি fixed plan নয়—আপনার business-এর প্রয়োজন অনুযায়ী builder।</strong><p>Social Agent catalog ও sales conversation থেকে payment confirmation, invoice/report, inventory এবং TeleSales follow-up পর্যন্ত workflow এক dashboard-এ সাজায়। আপনি যে feature চান শুধু সেটি অন করবেন, আর monthly total সঙ্গে সঙ্গে দেখবেন।</p><div className="why-points"><span>Catalog & sales close</span><span>Payment & reports</span><span>Inventory & TeleSales</span></div></div>}
        </div>
      </section>
      <footer className="mt-10 border-t border-white/10 py-6 text-center text-xs text-slate-400">
        <div className="flex flex-wrap items-center justify-center gap-5">
          <Link to="/privacy" className="hover:text-white transition">Privacy Policy</Link>
          <Link to="/terms" className="hover:text-white transition">Terms of Service</Link>
          <Link to="/data-deletion" className="hover:text-white transition">Data Deletion</Link>
        </div>
      </footer>
    </main>
  );
}

function BuilderToggle({ active, onClick, title, description, price, suffix, features }) {
  const hasFeatures = Array.isArray(features) && features.length > 0;
  return (
    <button type="button" className={`builder-row toggle-row ${active ? 'selected' : ''}`} onClick={onClick}>
      <span className={`tick ${active ? 'checked' : ''}`}>{active ? '✓' : ''}</span>
      <span className="builder-label">
        <strong>{title}</strong>
        {hasFeatures ? (
          <span className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">
            {features.map((feat) => (
              <span key={feat} className="flex items-center gap-1.5 text-[11.5px] font-medium leading-snug text-sky-200/90">
                <span aria-hidden="true" className="text-emerald-400">✓</span>
                <span>{feat}</span>
              </span>
            ))}
          </span>
        ) : (
          <small>{description}</small>
        )}
      </span>
      {suffix || <b>+ {money(price)} <small>({formatUsd(price)})</small></b>}
    </button>
  );
}
