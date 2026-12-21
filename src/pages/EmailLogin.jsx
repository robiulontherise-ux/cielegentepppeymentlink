import { useState } from 'react';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const serviceCatalog = {
  ecommerce: {
    label: 'E-Commerce',
    subtitle: 'Physical product businesses',
    audience: 'যারা Facebook, website বা inbox থেকে physical product বিক্রি করেন, তাদের জন্য order, payment, inventory ও TeleSales এক workflow-এ আনার একটি practical setup।',
    why: 'COD order confirm, payment status, customer conversation, stock movement ও sales follow-up আলাদা আলাদা খাতায় না রেখে এক dashboard-এ দেখা যায়। প্রয়োজন হলে local payment gateway, payment link, advance delivery charge এবং reporting flow যোগ করা যায়—যাতে manual ভুল কমে এবং অপারেশন দ্রুত হয়।',
    sections: [
      { title: 'Social Section', items: [['Social AI Bot (Base)', '১টি free channel, ৩,০০০ AI reply credits ও smart product catalog', '৳৪৯৯'], ['Order Mode', 'Full COD অথবা Payment Link mode + Buyer Protection', '+ ৳০ / + ৳৩৯৯'], ['Social Server-Side CAPI', 'Paid purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯'], ['Add Platform', 'FB, IG, TikTok বা Telegram-এর অতিরিক্ত channel', '+ ৳২০০ /টি'], ['Extra AI Credits', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ reply credits', '+ ৳২০০ /প্যাক']] },
      { title: 'Site Section', items: [['Site Payment', 'Payment Link বা Payment API, MFS ও local gateway-ready flow', '+ ৳৪৯৯'], ['Site CNAME Edge Cache', 'Custom domain caching ও faster page load', '+ ৳২৯৯'], ['Site Server-Side CAPI', 'Website purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯']] },
    ],
    plans: [
      { name: 'Social Base', tag: 'শুরু করার জন্য', price: '৳৪৯৯', items: ['Social AI Bot', '১টি free channel', '৩,০০০ AI reply credits', 'Product catalog'] },
      { name: 'Recommended Combo', tag: 'বেশিরভাগ business-এর জন্য', price: '৳২,৫৯৫', featured: true, items: ['Social Base', 'Payment Link', 'Social CAPI', 'Site Payment', 'Site CAPI'] },
      { name: 'Full Max Total', tag: 'সব feature একসাথে', price: '৳২,৮৯৪', items: ['Recommended Combo', 'CNAME Edge Cache', '১ channel + ৩,০০০ credits base'] },
    ],
  },
  digital: {
    label: 'Digital & Course',
    subtitle: 'Digital product and course businesses',
    audience: 'যারা course, membership, file বা digital product বিক্রি করেন, তাদের জন্য payment-এর পর controlled delivery ও customer access flow তৈরি করা যায়।',
    why: 'Payment confirm হওয়ার পর buyer access, Telegram one-time group link, anti-piracy control, payment report ও campaign attribution একসাথে রাখা যায়। Course seller-এর জন্য manual screenshot যাচাই ও access দেওয়ার ঝামেলা কমে।',
    sections: [
      { title: 'Social Section', items: [['Digital Social AI Agent (Base)', '১টি free channel, ৩,০০০ credits, catalog ও Telegram one-time link', '৳৭৯৯'], ['Social Server-Side CAPI', 'Course বা digital product purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯'], ['Add Platform', 'FB, IG, TikTok বা Telegram-এর অতিরিক্ত channel', '+ ৳২০০ /টি'], ['Extra AI Credits', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ reply credits', '+ ৳২০০ /প্যাক']] },
      { title: 'Site Section', items: [['Site Payment', 'Payment Link বা Payment API + Telegram anti-piracy one-time link', '+ ৳৪৯৯'], ['Site CNAME Edge Cache', 'Custom domain caching ও super-fast load', '+ ৳২৯৯'], ['Site Server-Side CAPI', 'Website ও course purchase event Meta ও TikTok-এ পাঠানো', '+ ৳৫৯৯']] },
    ],
    plans: [
      { name: 'Digital Base', tag: 'course শুরু করার জন্য', price: '৳৭৯৯', items: ['Digital Social Agent', '১টি free channel', '৩,০০০ AI credits', 'One-time delivery link'] },
      { name: 'Recommended Combo', tag: 'digital seller-এর জন্য', price: '৳২,৪৯৬', featured: true, items: ['Digital Base', 'Social CAPI', 'Site Payment', 'Telegram anti-piracy', 'Site CAPI'] },
      { name: 'Full Max Total', tag: 'সব feature একসাথে', price: '৳২,৭৯৫', items: ['Recommended Combo', 'CNAME Edge Cache', '১ channel + ৩,০০০ credits base'] },
    ],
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
  const [mode, setMode] = useState('signin');
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const activeCatalog = serviceCatalog[category];

  function changeMode(nextMode) { setMode(nextMode); setStep('email'); setCode(''); setPassword(''); setNotice(''); setError(''); }
  function changeCategory(nextCategory) { setCategory(nextCategory); setShowWhy(false); }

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
      if (mode === 'signup' && data.needsPassword) { setStep('password'); setNotice('Email verified. Create your password to finish signing up.'); } else setNotice('You are signed in successfully.');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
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
      <header className="auth-header">
        <button className="wordmark" type="button" onClick={() => changeMode('signin')}>Social Agent</button>
        <nav className="auth-actions" aria-label="Authentication"><button type="button" className={mode === 'signin' ? 'active' : ''} onClick={() => changeMode('signin')}>Sign In</button><button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => changeMode('signup')}>Sign Up</button></nav>
      </header>

      <section className="landing-stage" aria-labelledby="page-title">
        <div className="landing-copy">
          <p className="eyebrow">এক dashboard-এ আপনার business operation</p>
          <h1 id="page-title">Business scale করার জন্য<br /><span>সম্পূর্ণ প্রস্তুত।</span></h1>
          <p className="hero-intro">Payment, customer conversation, order, report, inventory ও TeleSales—আপনার business-এর প্রয়োজনীয় workflow এক জায়গা থেকে পরিচালনা করার জন্য তৈরি করা হয়েছে।</p>
          <div className="hero-actions"><button type="button" className="why-button" onClick={() => setShowWhy((value) => !value)}>{showWhy ? 'সংক্ষেপে বন্ধ করুন' : 'কেন আমাদের বেছে নেবেন?'}</button><span>আপনার plan বেছে নিয়ে শুরু করুন</span></div>
          {showWhy && <div className="why-panel"><strong>কাজের জায়গা এক, সিদ্ধান্ত দ্রুত।</strong><p>{activeCatalog.why}</p><div className="why-points"><span>Payment & reports</span><span>Inventory & TeleSales</span><span>Local gateway-ready</span></div></div>}

          <div className="category-tabs" role="tablist" aria-label="Service categories">{Object.entries(serviceCatalog).map(([key, item]) => <button key={key} type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} onClick={() => changeCategory(key)}><strong>{item.label}</strong><span>{item.subtitle}</span></button>)}</div>
          <p className="category-fit">{activeCatalog.audience}</p>

          <div className="plan-grid">{activeCatalog.plans.map((plan) => <article className={`plan-card ${plan.featured ? 'featured' : ''}`} key={plan.name}><div className="plan-top"><div><span className="plan-tag">{plan.tag}</span><h2>{plan.name}</h2></div>{plan.featured && <span className="recommended-badge">Recommended</span>}</div><strong className="plan-price">{plan.price}<small>/ মাস</small></strong><ul>{plan.items.map((item) => <li key={item}>{item}</li>)}</ul><button type="button" className="plan-select" onClick={() => changeMode('signup')}>এই plan দিয়ে শুরু করুন</button></article>)}</div>

          <div className="service-sections">{activeCatalog.sections.map((section) => <div className="service-section" key={section.title}><h2>{section.title}</h2>{section.items.map(([title, description, price]) => <div className="service-row" key={title}><div><strong>{title}</strong><span>{description}</span></div><b>{price}</b></div>)}</div>)}</div>
        </div>

        <div className="auth-box"><p className="form-kicker">{mode === 'signup' ? 'Create your account' : 'Welcome back'}</p><h2>{step === 'password' ? 'Set your password' : mode === 'signup' ? 'Join the platform' : 'Sign in to continue'}</h2><p className="form-intro">{step === 'password' ? 'Choose a password for your private account space.' : 'Use your email to receive a secure verification code.'}</p>
          {step === 'email' && <form onSubmit={requestCode} noValidate><label htmlFor="email">Email address</label><input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Sending code…' : mode === 'signup' ? 'Get code' : 'Send sign-in code'}</button></form>}
          {step === 'code' && <form onSubmit={verifyCode} noValidate><label htmlFor="code">Verification code</label><input id="code" type="text" autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify code'}</button><button className="text-button" type="button" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>Use a different email</button></form>}
          {step === 'password' && <form onSubmit={savePassword} noValidate><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} required /><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Finish sign up'}</button></form>}
          <div className="message-area" aria-live="polite">{error && <p className="message error">{error}</p>}{notice && <p className="message success">{notice}</p>}</div>
        </div>
      </section>
    </main>
  );
}
