import { useEffect, useMemo, useRef, useState } from 'react';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const money = (amount) => `৳${new Intl.NumberFormat('bn-BD').format(amount)}`;

const serviceCatalog = {
  ecommerce: {
    label: 'E-Commerce',
    subtitle: 'Physical product businesses',
    base: { title: 'Social AI Bot (Base)', description: '১টি free channel, ৩,০০০ AI reply credits ও smart product catalog', price: 499 },
    audience: 'Facebook, website বা inbox থেকে physical product বিক্রি করেন—তাদের জন্য catalog, order, payment, inventory ও TeleSales এক workflow-এ।',
    orderModes: [['cod', 'Full COD Mode', 'শুধু নাম-ঠিকানা নিয়ে COD order', 0], ['link', 'Payment Link Mode', 'Advance / delivery charge + Full COD এবং Buyer Protection', 399]],
    options: [
      ['socialCapi', 'Social Server-Side CAPI', 'Paid purchase event Meta ও TikTok-এ পাঠাবে', 599],
      ['sitePayment', 'Site Payment', 'Payment Link বা Payment API, MFS ও local gateway-ready flow', 499],
      ['cname', 'Site CNAME Edge Cache', 'Custom domain caching ও faster page load', 299],
      ['siteCapi', 'Site Server-Side CAPI', 'Website purchase event Meta ও TikTok-এ পাঠাবে', 599],
      ['extraCredits', 'Extra AI Reply Credits', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ reply credits', 200],
    ],
    sections: [['Social Section', 'Social AI Bot, Order Mode, Social CAPI, Add Platform ও Extra Credits'], ['Site Section', 'Site Payment, CNAME Edge Cache ও Site CAPI']],
  },
  digital: {
    label: 'Digital & Course',
    subtitle: 'Digital product and course businesses',
    base: { title: 'Digital Social AI Agent (Base)', description: '১টি free channel, ৩,০০০ credits, catalog ও Telegram one-time link', price: 799 },
    audience: 'Course, membership, file বা digital product বিক্রি করেন—তাদের জন্য payment-এর পর controlled delivery ও customer access flow।',
    orderModes: null,
    options: [
      ['socialCapi', 'Social Server-Side CAPI', 'Course বা digital product purchase event Meta ও TikTok-এ পাঠাবে', 599],
      ['sitePayment', 'Site Payment', 'Payment Link বা Payment API + Telegram anti-piracy one-time link', 499],
      ['cname', 'Site CNAME Edge Cache', 'Custom domain caching ও super-fast load', 299],
      ['siteCapi', 'Site Server-Side CAPI', 'Website ও course purchase event Meta ও TikTok-এ পাঠাবে', 599],
      ['extraCredits', 'Extra AI Reply Credits', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ reply credits', 200],
    ],
    sections: [['Social Section', 'Digital Social Agent, Social CAPI, Add Platform ও Extra Credits'], ['Site Section', 'Site Payment, Telegram Anti-Piracy, CNAME Edge Cache ও Site CAPI']],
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
  const [showWhy, setShowWhy] = useState(false);
  const [mode, setMode] = useState(null);
  const authHideTimer = useRef(null);
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [orderMode, setOrderMode] = useState('cod');
  const [extraChannels, setExtraChannels] = useState(0);
  const [enabled, setEnabled] = useState({ socialCapi: false, sitePayment: false, cname: false, siteCapi: false, extraCredits: false });
  const activeCatalog = serviceCatalog[category];

  useEffect(() => () => clearTimeout(authHideTimer.current), []);

  const total = useMemo(() => activeCatalog.base.price + (activeCatalog.orderModes?.find(([key]) => key === orderMode)?.[3] || 0) + extraChannels * 200 + activeCatalog.options.reduce((sum, [, , , price], index) => sum + (enabled[activeCatalog.options[index][0]] ? price : 0), 0), [activeCatalog, enabled, extraChannels, orderMode]);

  function changeMode(nextMode) { setMode(nextMode); setStep('email'); setCode(''); setPassword(''); setNotice(''); setError(''); }
  function keepAuthOpen() { clearTimeout(authHideTimer.current); }
  function scheduleAuthHide() {
    clearTimeout(authHideTimer.current);
    if (!mode) return;
    authHideTimer.current = setTimeout(() => setMode(null), 2000);
  }
  function openAuth(nextMode) {
    changeMode(nextMode);
    keepAuthOpen();
    clearTimeout(authHideTimer.current);
    authHideTimer.current = setTimeout(() => setMode(null), 2000);
  }
  function changeCategory(nextCategory) { setCategory(nextCategory); setOrderMode('cod'); setExtraChannels(0); setEnabled({ socialCapi: false, sitePayment: false, cname: false, siteCapi: false, extraCredits: false }); setShowWhy(false); }
  function toggleOption(key) { setEnabled((current) => ({ ...current, [key]: !current[key] })); }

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
    try { const data = await postJson('/api/auth/verify-code', { email: email.trim().toLowerCase(), code, intent: mode }); if (mode === 'signup' && data.needsPassword) { setStep('password'); setNotice('Email verified. Create your password to finish signing up.'); } else setNotice('You are signed in successfully.'); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function savePassword(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    setBusy(true);
    try { await postJson('/api/auth/set-password', { email: email.trim().toLowerCase(), password }); setNotice('Your account is ready.'); setStep('email'); setMode('signin'); setPassword(''); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <main className="auth-shell">
      <header className="auth-header"><button className="wordmark" type="button" onClick={() => openAuth('signin')}>Social Agent</button><nav className="auth-actions" aria-label="Authentication" onPointerEnter={keepAuthOpen} onPointerLeave={scheduleAuthHide} onPointerDown={keepAuthOpen} onFocus={keepAuthOpen}><button type="button" className={mode === 'signin' ? 'active' : ''} onClick={() => openAuth('signin')}>Sign In</button><button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => openAuth('signup')}>Sign Up</button></nav>{mode && <div className="auth-box" onPointerEnter={keepAuthOpen} onPointerLeave={scheduleAuthHide} onPointerDown={keepAuthOpen} onFocus={keepAuthOpen} onInput={keepAuthOpen}><p className="form-kicker">{mode === 'signup' ? 'Create your account' : 'Welcome back'}</p><h2>{step === 'password' ? 'Set your password' : mode === 'signup' ? 'Join the platform' : 'Sign in to continue'}</h2><p className="form-intro">{step === 'password' ? 'Choose a password for your private account space.' : 'Use your email to receive a secure verification code.'}</p>{step === 'email' && <form onSubmit={requestCode} noValidate><label htmlFor="email">Email address</label><input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Sending code…' : mode === 'signup' ? 'Get code' : 'Send sign-in code'}</button></form>}{step === 'code' && <form onSubmit={verifyCode} noValidate><label htmlFor="code">Verification code</label><input id="code" type="text" autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify code'}</button><button className="text-button" type="button" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>Use a different email</button></form>}{step === 'password' && <form onSubmit={savePassword} noValidate><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Finish sign up'}</button></form>}<div className="message-area" aria-live="polite">{error && <p className="message error">{error}</p>}{notice && <p className="message success">{notice}</p>}</div></div>}</header>

      <section className="landing-stage" aria-labelledby="page-title">
        <div className="landing-copy">
          <p className="eyebrow">এক dashboard-এ business operation</p>
          <h1 id="page-title">Social Agent</h1>
          <p className="hero-intro">Catalog পাঠানো থেকে payment, invoice, report, inventory ও TeleSales—আপনার business-এর প্রয়োজনীয় workflow এক জায়গা থেকে পরিচালনা করুন।</p>
          <div className="hero-actions"><button type="button" className="why-button" onClick={() => setShowWhy((value) => !value)}>{showWhy ? 'সংক্ষেপে বন্ধ করুন' : 'কেন আমাদের বেছে নেবেন?'}</button><span>আপনার প্রয়োজন অনুযায়ী feature অন করুন</span></div>
          {showWhy && <div className="why-panel"><strong>একটি fixed plan নয়—আপনার business-এর প্রয়োজন অনুযায়ী builder।</strong><p>Social Agent catalog ও sales conversation থেকে payment confirmation, invoice/report, inventory এবং TeleSales follow-up পর্যন্ত workflow এক dashboard-এ সাজায়। আপনি যে feature চান শুধু সেটি অন করবেন, আর monthly total সঙ্গে সঙ্গে দেখবেন।</p><div className="why-points"><span>Catalog & sales close</span><span>Payment & reports</span><span>Inventory & TeleSales</span></div></div>}

          <div className="category-tabs" role="tablist" aria-label="Service categories">{Object.entries(serviceCatalog).map(([key, item]) => <button key={key} type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} onClick={() => changeCategory(key)}><strong>{item.label}</strong><span>{item.subtitle}</span></button>)}</div>
          <p className="category-fit">{activeCatalog.audience}</p>

          <div className="builder-shell">
            <div className="builder-header"><div><span>Tick / Untick Builder</span><h2>{activeCatalog.label}</h2></div><div className="builder-total"><small>Current monthly total</small><strong>{money(total)}</strong></div></div>
            <div className="builder-section"><h3>Social Section</h3><div className="builder-row base-row"><span className="tick checked">✓</span><div><strong>{activeCatalog.base.title}</strong><small>{activeCatalog.base.description}</small></div><b>{money(activeCatalog.base.price)}</b></div>
              {activeCatalog.orderModes && <div className="choice-block"><div className="choice-title">Order Mode <small>যেকোনো ১টি select করুন</small></div><div className="choice-grid">{activeCatalog.orderModes.map(([key, title, description, price]) => <label className={`choice-card ${orderMode === key ? 'selected' : ''}`} key={key}><input type="radio" name="order-mode" checked={orderMode === key} onChange={() => setOrderMode(key)} /><span><strong>{title}</strong><small>{description}</small></span><b>{price ? `+ ${money(price)}` : '+ ৳০'}</b></label>)}</div></div>}
              {activeCatalog.options.slice(0, 1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} />)}
              <BuilderToggle active={extraChannels > 0} onClick={() => setExtraChannels((value) => value > 0 ? 0 : 1)} title="Additional Social Channel" description="FB, IG, TikTok বা Telegram-এর অতিরিক্ত channel" price={200} suffix={extraChannels > 0 ? <span className="stepper"><button type="button" onClick={(event) => { event.stopPropagation(); setExtraChannels((value) => Math.max(0, value - 1)); }}>−</button><b>{extraChannels}</b><button type="button" onClick={(event) => { event.stopPropagation(); setExtraChannels((value) => value + 1); }}>+</button></span> : null} />
              {activeCatalog.options.slice(-1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} />)}
            </div>
            <div className="builder-section"><h3>Site Section</h3>{activeCatalog.options.slice(1, -1).map(([key, title, description, price]) => <BuilderToggle key={key} active={enabled[key]} onClick={() => toggleOption(key)} title={title} description={description} price={price} />)}</div>
            <div className="dashboard-strip"><strong>One Dashboard</strong><span>Catalog & Agent Sales</span><span>Payment / Invoice / Report</span><span>Inventory</span><span>TeleSales</span><small>Modules can be turned on/off as your operation grows.</small></div>
            <button type="button" className="continue-button" onClick={() => openAuth('signup')}>এই setup দিয়ে শুরু করুন · {money(total)} / মাস</button>
          </div>
        </div>

      </section>
    </main>
  );
}

function BuilderToggle({ active, onClick, title, description, price, suffix }) {
  return <button type="button" className={`builder-row toggle-row ${active ? 'selected' : ''}`} onClick={onClick}><span className={`tick ${active ? 'checked' : ''}`}>{active ? '✓' : ''}</span><span className="builder-label"><strong>{title}</strong><small>{description}</small></span>{suffix || <b>+ {money(price)}</b>}</button>;
}
