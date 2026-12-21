import { useState } from 'react';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const serviceCatalog = {
  ecommerce: {
    label: 'E-Commerce',
    subtitle: 'Physical products',
    base: '৳৪৯৯ / মাস',
    sections: [
      {
        title: 'Social Section',
        items: [
          ['Social AI Bot (Base)', '১টি ফ্রি চ্যানেল + ৩,০০০ AI reply credits + product catalog', '৳৪৯৯'],
          ['Order Mode', 'Full COD included অথবা Payment Link mode + Buyer Protection', '+ ৳০ / + ৳৩৯৯'],
          ['Social Server-Side CAPI', 'Meta CAPI ও TikTok Events API-তে paid purchase event', '+ ৳৫৯৯'],
          ['Add Platform', 'FB, IG, TikTok বা Telegram-এর অতিরিক্ত channel', '+ ৳২০০ /টি'],
        ],
      },
      {
        title: 'Site Section',
        items: [
          ['Site Payment', 'Payment Link বা Payment API, MFS ও local gateway', '+ ৳৪৯৯'],
          ['Site CNAME Edge Cache', 'Cloudflare Edge caching ও faster load', '+ ৳২৯৯'],
          ['Site Server-Side CAPI', 'Website purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯'],
        ],
      },
    ],
    recommended: '৳২,৫৯৫ / মাস',
    maximum: '৳২,৮৯৪ / মাস',
  },
  digital: {
    label: 'Digital & Course',
    subtitle: 'Digital products and courses',
    base: '৳৭৯৯ / মাস',
    sections: [
      {
        title: 'Social Section',
        items: [
          ['Digital Social AI Agent (Base)', '১টি ফ্রি channel + ৩,০০০ credits + catalog + Telegram one-time link', '৳৭৯৯'],
          ['Social Server-Side CAPI', 'Course বা digital product purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯'],
          ['Add Platform', 'FB, IG, TikTok বা Telegram-এর অতিরিক্ত channel', '+ ৳২০০ /টি'],
        ],
      },
      {
        title: 'Site Section',
        items: [
          ['Site Payment', 'Payment Link বা Payment API + Telegram anti-piracy one-time link', '+ ৳৪৯৯'],
          ['Site CNAME Edge Cache', 'Custom domain caching ও super-fast load', '+ ৳২৯৯'],
          ['Site Server-Side CAPI', 'Website ও course purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯'],
        ],
      },
    ],
    recommended: '৳২,৪৯৬ / মাস',
    maximum: '৳২,৭৯৫ / মাস',
  },
};

async function postJson(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'The authentication service is not available yet.');
  return data;
}

export default function EmailLogin() {
  const [category, setCategory] = useState('ecommerce');
  const [mode, setMode] = useState('signin');
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const activeCatalog = serviceCatalog[category];

  function changeMode(nextMode) {
    setMode(nextMode); setStep('email'); setCode(''); setPassword(''); setNotice(''); setError('');
  }

  async function requestCode(event) {
    event.preventDefault(); setError(''); setNotice('');
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalizedEmail)) return setError('Enter a valid email address.');
    setBusy(true);
    try { await postJson('/api/auth/request-code', { email: normalizedEmail, intent: mode }); setStep('code'); setNotice('A verification code has been sent to your email.'); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function verifyCode(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit verification code.');
    setBusy(true);
    try {
      const data = await postJson('/api/auth/verify-code', { email: email.trim().toLowerCase(), code, intent: mode });
      if (mode === 'signup' && data.needsPassword) { setStep('password'); setNotice('Email verified. Create your password to finish signing up.'); }
      else setNotice('You are signed in successfully.');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function savePassword(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    setBusy(true);
    try { await postJson('/api/auth/set-password', { email: email.trim().toLowerCase(), password }); setNotice('Your Social Agent account is ready.'); setStep('email'); setMode('signin'); setPassword(''); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <main className="auth-shell">
      <header className="auth-header">
        <button className="wordmark" type="button" onClick={() => changeMode('signin')}>social agent</button>
        <nav className="auth-actions" aria-label="Authentication">
          <button type="button" className={mode === 'signin' ? 'active' : ''} onClick={() => changeMode('signin')}>Sign In</button>
          <button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => changeMode('signup')}>Sign Up</button>
        </nav>
      </header>

      <section className="auth-stage" aria-labelledby="social-agent-title">
        <div className="catalog-column">
          <div className="brand-heading">
            <p className="eyebrow">SOCIAL AGENT</p>
            <h1 id="social-agent-title">Social Agent</h1>
            <p>আপনার business-এর জন্য প্রয়োজনীয় service বেছে নিন।</p>
          </div>
          <div className="category-tabs" role="tablist" aria-label="Service categories">
            {Object.entries(serviceCatalog).map(([key, item]) => (
              <button key={key} type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} onClick={() => setCategory(key)}>
                <strong>{item.label}</strong><span>{item.subtitle}</span>
              </button>
            ))}
          </div>
          <div className="service-summary"><span>Starting from</span><strong>{activeCatalog.base}</strong></div>
          <div className="service-sections">
            {activeCatalog.sections.map((section) => (
              <div className="service-section" key={section.title}>
                <h2>{section.title}</h2>
                {section.items.map(([title, description, price]) => (
                  <div className="service-row" key={title}><div><strong>{title}</strong><span>{description}</span></div><b>{price}</b></div>
                ))}
              </div>
            ))}
          </div>
          <div className="catalog-totals"><span>Recommended combo <b>{activeCatalog.recommended}</b></span><span>Full max total <b>{activeCatalog.maximum}</b></span></div>
        </div>

        <div className="auth-box">
          <p className="form-kicker">{mode === 'signup' ? 'Create your account' : 'Welcome back'}</p>
          <h2>{step === 'password' ? 'Set your password' : mode === 'signup' ? 'Join Social Agent' : 'Sign in to continue'}</h2>
          <p className="form-intro">{step === 'password' ? 'Choose a password for your private account space.' : 'Use your email to receive a secure verification code.'}</p>
          {step === 'email' && <form onSubmit={requestCode} noValidate><label htmlFor="email">Email address</label><input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Sending code…' : mode === 'signup' ? 'Get code' : 'Send sign-in code'}</button></form>}
          {step === 'code' && <form onSubmit={verifyCode} noValidate><label htmlFor="code">Verification code</label><input id="code" type="text" autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify code'}</button><button className="text-button" type="button" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>Use a different email</button></form>}
          {step === 'password' && <form onSubmit={savePassword} noValidate><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Finish sign up'}</button></form>}
          <div className="message-area" aria-live="polite">{error && <p className="message error">{error}</p>}{notice && <p className="message success">{notice}</p>}</div>
        </div>
      </section>
    </main>
  );
}
