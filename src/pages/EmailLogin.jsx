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
    throw new Error('The sign-in service is not configured yet. Please try again later.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || 'The sign-in service is not available yet. Please try again later.');
  }
  return data;
}

export default function EmailLogin() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState('email');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function requestCode(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!EMAIL_RE.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      await postJson('/api/auth/request-code', { email: email.trim().toLowerCase() });
      setStep('code');
      setNotice('If this address can sign in, a verification code will arrive shortly.');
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
      await postJson('/api/auth/verify-code', { email: email.trim().toLowerCase(), code });
      setNotice('Email verified successfully.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell">
      <section className="login-card" aria-labelledby="login-title">
        <div className="brand-mark" aria-hidden="true"><span /></div>
        <p className="eyebrow">ACCOUNT ACCESS</p>
        <h1 id="login-title">Sign in with email</h1>
        <p className="intro">Use a one-time verification code. No password or social account is required.</p>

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
            <button type="submit" disabled={busy}>
              {busy ? 'Sending code…' : 'Continue with email'}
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
            <button type="submit" disabled={busy}>
              {busy ? 'Verifying…' : 'Verify and sign in'}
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
      </section>
      <footer>Secure email verification</footer>
    </main>
  );
}
