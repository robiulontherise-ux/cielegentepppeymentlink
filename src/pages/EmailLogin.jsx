import { useState } from 'react';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The authentication service is not configured yet. Please try again later.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || 'The authentication service is not available yet. Please try again later.');
  }
  return data;
}

export default function EmailLogin() {
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState('email');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function changeMode(nextMode) {
    setMode(nextMode);
    setStep('email');
    setCode('');
    setNotice('');
    setError('');
  }

  async function requestCode(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      await postJson('/api/auth/request-code', { email: normalizedEmail, intent: mode });
      setStep('code');
      setNotice(mode === 'signup'
        ? 'If this address is eligible, a verification code will arrive shortly.'
        : 'If this address can sign in, a verification code will arrive shortly.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your email.');
      return;
    }
    setBusy(true);
    try {
      await postJson('/api/auth/verify-code', {
        email: email.trim().toLowerCase(),
        code,
        intent: mode,
      });
      setNotice(mode === 'signup' ? 'Your Social Agent account is ready.' : 'You are signed in successfully.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-visual" aria-label="Social Agent">
        <div className="visual-orb orb-one" />
        <div className="visual-orb orb-two" />
        <div className="visual-grid" />
        <div className="visual-content">
          <div className="agent-badge"><span className="badge-dot" /> SOCIAL AGENT</div>
          <h1>Turn every conversation into a meaningful connection.</h1>
          <p>One calm workspace for your social sales, customer conversations, and growing community.</p>
          <div className="visual-line"><span /> Built for focused teams</div>
        </div>
      </section>

      <section className="auth-panel" aria-labelledby="login-title">
        <div className="auth-panel-inner">
          <div className="mobile-brand">SOCIAL AGENT</div>
          <div className="auth-heading">
            <p className="eyebrow">WELCOME TO SOCIAL AGENT</p>
            <h2 id="login-title">{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h2>
            <p className="intro">{mode === 'signup'
              ? 'Start with your email. We will send a secure one-time code.'
              : 'Sign in with a secure one-time code sent to your email.'}</p>
          </div>

          <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
            <button type="button" role="tab" aria-selected={mode === 'signin'} className={mode === 'signin' ? 'active' : ''} onClick={() => changeMode('signin')}>Sign in</button>
            <button type="button" role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'active' : ''} onClick={() => changeMode('signup')}>Sign up</button>
          </div>

          {step === 'email' ? (
            <form onSubmit={requestCode} noValidate>
              <label htmlFor="email">Email address</label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
              <button className="primary-button" type="submit" disabled={busy}>
                {busy ? 'Sending code…' : mode === 'signup' ? 'Create account' : 'Continue with email'}
              </button>
            </form>
          ) : (
            <form onSubmit={verifyCode} noValidate>
              <label htmlFor="code">6-digit verification code</label>
              <input
                id="code"
                name="code"
                type="text"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
              <button className="primary-button" type="submit" disabled={busy}>
                {busy ? 'Verifying…' : mode === 'signup' ? 'Verify and create account' : 'Verify and sign in'}
              </button>
              <button className="text-button" type="button" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>
                Use a different email
              </button>
            </form>
          )}

          <div className="message-area" aria-live="polite">
            {error && <p className="message error">{error}</p>}
            {notice && <p className="message success">{notice}</p>}
          </div>
          <p className="privacy-note">By continuing, you confirm that you can access this email inbox.</p>
        </div>
      </section>
    </main>
  );
}
