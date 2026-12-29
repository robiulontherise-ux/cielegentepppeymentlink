import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './dashboard.css';
import MySectionWorkspace from '../components/my-section/MySectionWorkspace';
import PaymentHubWorkspace from '../components/payment-hub/PaymentHubWorkspace';
import MySiteWorkspace from '../components/my-site/MySiteWorkspace';
import {
  detectBrandTransitions,
  hasProcessingBrands,
  readBrandsCache,
  writeBrandsCache,
} from '../lib/brandSelection';

const MY_SECTION_TABS = new Set([
  'Dashboard',
  'Brand',
  'Service & Billing',
  'Webhook Settings',
  'Apps',
  'WordPress Plugin',
  'Documentation Docs',
]);

const PAYMENT_SECTION_TABS = new Set([
  'Gateway Settings',
  'Payment Links',
  'Invoices',
  'Tele Sales Access',
  'Teacher Access',
  'Influencer Dashboard',
  'Platform Admin',
  'Digital Service',
  'Full COD Service',
  'Courier Service',
  'Notifications',
  'Transactions',
  'Transaction Analysis',
  'Analytics',
]);

// My Site no longer exposes the Email Service / Marketplace placeholders.
const MY_SITE_SECTION_TABS = new Set([
  'Website Builder',
  'Custom Domain Buy',
  'Integrate Custom Domain',
  'Server Side Tracking',
  'Web Custom Agent',
  'Social Custom Agent',
  'Web Chat History',
  'Meta Ads Control',
]);

const LOGO_SRC = '/assets/aistudio/image-Photoroom__67__e509f24d.png';
const BRAND_POLL_INTERVAL_MS = 2500;

const COUNTRIES = [
  { iso: 'BD', flag: '🇧🇩', name: 'Bangladesh', dialCode: '+880' },
  { iso: 'PK', flag: '🇵🇰', name: 'Pakistan', dialCode: '+92' },
  { iso: 'IN', flag: '🇮🇳', name: 'India', dialCode: '+91' },
  { iso: 'NP', flag: '🇳🇵', name: 'Nepal', dialCode: '+977' },
  { iso: 'LK', flag: '🇱🇰', name: 'Sri Lanka', dialCode: '+94' },
  { iso: 'MY', flag: '🇲🇾', name: 'Malaysia', dialCode: '+60' },
  { iso: 'VN', flag: '🇻🇳', name: 'Vietnam', dialCode: '+84' },
  { iso: 'PH', flag: '🇵🇭', name: 'Philippines', dialCode: '+63' },
  { iso: 'ID', flag: '🇮🇩', name: 'Indonesia', dialCode: '+62' },
];

const EMPTY_PROFILE = { name: '', telegramCountryIso: '', telegramDialCode: '', telegramNumber: '', avatarUrl: '' };

// Deep link support: `/dashboard?section=payment&sub=Service%20%26%20Billing` opens
// that tab right away. A logged-out visitor who picks a plan on /login is sent here
// after login/signup (see EmailLogin.jsx `dashboardTarget()`).
function readInitialDashboardTab() {
  try {
    const params = new URLSearchParams(window.location.search);
    const section = String(params.get('section') || '').toLowerCase();
    const sub = String(params.get('sub') || '').trim();
    if (section === 'payment' && PAYMENT_SECTION_TABS.has(sub)) return { section: 'payment', sub };
    if (section === 'site' && MY_SITE_SECTION_TABS.has(sub)) return { section: 'site', sub };
    if (section === 'my' && (sub === 'Profile' || MY_SECTION_TABS.has(sub))) return { section: 'my', sub };
  } catch {
    // ignore a malformed URL
  }
  return { section: 'my', sub: 'Profile' };
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  });
  const payload = response.headers.get('content-type')?.includes('application/json')
    ? await response.json().catch(() => ({}))
    : {};
  if (!response.ok) {
    const error = new Error(payload.message || 'Unable to complete the request. Please try again.');
    error.status = response.status;
    throw error;
  }
  return payload;
}

export default function Dashboard() {
  const navigate = useNavigate();
  const photoInput = useRef(null);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [brands, setBrandsState] = useState([]);
  const [brandNotice, setBrandNotice] = useState(null);
  const brandsRef = useRef([]);
  const brandsFetchedForRef = useRef('');
  const [ipCountryIso, setIpCountryIso] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [photoPreview, setPhotoPreview] = useState('');
  const [activeSection, setActiveSection] = useState(() => readInitialDashboardTab().section);
  const [activeSubSection, setActiveSubSection] = useState(() => readInitialDashboardTab().sub);
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false);

  const userEmail = user?.email || '';

  const clearBrandNotice = useCallback(() => {
    setBrandNotice(null);
  }, []);

  const applyBrandsUpdate = useCallback((updater, emailForCache = '') => {
    const targetEmail = (emailForCache || userEmail || '').trim().toLowerCase();
    setBrandsState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : (Array.isArray(updater) ? updater : []);
      const events = detectBrandTransitions(prev, next);
      if (events.length) {
        const latest = events[events.length - 1];
        setBrandNotice({
          id: Date.now(),
          type: latest.type === 'completed' ? 'success' : 'error',
          message: latest.message,
          brandName: latest.brand?.name || '',
        });
      }
      brandsRef.current = next;
      if (targetEmail) writeBrandsCache(targetEmail, next);
      return next;
    });
  }, [userEmail]);

  const setBrands = useCallback((updater) => {
    applyBrandsUpdate(updater);
  }, [applyBrandsUpdate]);

  const refreshBrands = useCallback(async (emailOverride = '') => {
    const targetEmail = (emailOverride || userEmail || '').trim().toLowerCase();
    if (!targetEmail) return [];
    try {
      const payload = await requestJson('/api/brands');
      const list = Array.isArray(payload.brands) ? payload.brands : [];
      applyBrandsUpdate(list, targetEmail);
      return list;
    } catch {
      return brandsRef.current;
    }
  }, [applyBrandsUpdate, userEmail]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const session = await requestJson('/api/auth/me');
        if (!session?.user?.email) throw Object.assign(new Error('Please sign in to continue.'), { status: 401 });
        const email = session.user.email.trim().toLowerCase();
        // Hydrate cached brands immediately for zero flash before GET /api/brands resolves.
        const cached = readBrandsCache(email);
        if (active && cached.length) {
          brandsRef.current = cached;
          setBrandsState(cached);
        }
        const [result, location] = await Promise.all([
          requestJson('/api/auth/profile'),
          requestJson('/api/auth/profile/location').catch(() => ({ countryIso: '' })),
        ]);
        if (!active) return;
        const savedProfile = result.profile || {};
        const detectedIso = typeof location.countryIso === 'string' ? location.countryIso.toUpperCase() : '';
        const detectedCountry = COUNTRIES.find((country) => country.iso === detectedIso);
        setUser(session.user);
        setIpCountryIso(detectedIso);
        setProfile({
          ...EMPTY_PROFILE,
          ...savedProfile,
          telegramCountryIso: savedProfile.telegramCountryIso || detectedCountry?.iso || '',
          telegramDialCode: savedProfile.telegramDialCode || detectedCountry?.dialCode || '',
        });
      } catch (requestError) {
        if (requestError.status === 401) {
          navigate('/login', { replace: true });
          return;
        }
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [navigate]);

  // Fetch GET /api/brands ONCE per login/refresh; tabs consume shared React state.
  useEffect(() => {
    const email = userEmail.trim().toLowerCase();
    if (!email) {
      brandsFetchedForRef.current = '';
      brandsRef.current = [];
      setBrandsState([]);
      return;
    }
    if (brandsFetchedForRef.current === email) return;
    brandsFetchedForRef.current = email;
    void refreshBrands(email);
  }, [userEmail, refreshBrands]);

  // Poll GET /api/brands every 2.5s ONLY while at least one brand is processing.
  const pollingActive = Boolean(userEmail) && hasProcessingBrands(brands);
  useEffect(() => {
    if (!pollingActive) return undefined;
    const timer = window.setInterval(() => {
      void refreshBrands();
    }, BRAND_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [pollingActive, refreshBrands]);

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const selectedCountry = COUNTRIES.find((country) => country.iso === profile.telegramCountryIso) || null;
  const detectedCountryName = (() => {
    if (!ipCountryIso) return '';
    try { return new Intl.DisplayNames(['bn'], { type: 'region' }).of(ipCountryIso) || ipCountryIso; }
    catch { return ipCountryIso; }
  })();

  async function saveProfile(event) {
    event.preventDefault();
    setMessage('');
    setError('');
    const name = profile.name.trim();
    const number = profile.telegramNumber.replace(/\D/g, '');
    if (!name) return setError('আপনার নাম লিখুন।');
    if (!selectedCountry) return setError('দেশের country code নির্বাচন করুন।');
    if (number.length < 4) return setError('সঠিক Telegram নম্বর লিখুন।');
    const fullDigits = `${selectedCountry.dialCode.replace(/\D/g, '')}${number}`;
    if (fullDigits.length > 15) return setError('নম্বরটি ১৫ ডিজিটের মধ্যে রাখুন।');

    setSaving(true);
    try {
      const result = await requestJson('/api/auth/profile', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify({ name, telegramCountryIso: selectedCountry.iso, telegramNumber: number }),
      });
      setProfile((current) => ({ ...current, ...(result.profile || {}), name }));
      setMessage('প্রোফাইল সফলভাবে সংরক্ষণ হয়েছে।');
    } catch (requestError) {
      if (requestError.status === 401) navigate('/login', { replace: true });
      else setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  async function uploadPhoto(file) {
    if (!file) return;
    setMessage('');
    setError('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('JPG, PNG অথবা WebP ছবি নির্বাচন করুন।');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('ছবির আকার ৩ MB-এর মধ্যে রাখুন।');
      return;
    }
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoPreview(URL.createObjectURL(file));
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await requestJson('/api/auth/profile/avatar', {
        method: 'PUT',
        headers: { 'x-requested-with': 'fetch' },
        body: form,
      });
      setProfile((current) => ({ ...current, avatarUrl: result.avatarUrl || '/api/auth/profile/avatar' }));
      setPhotoPreview('');
      setMessage('প্রোফাইল ছবি সংরক্ষণ হয়েছে।');
    } catch (requestError) {
      if (requestError.status === 401) navigate('/login', { replace: true });
      else setError(requestError.message);
    } finally {
      setUploading(false);
    }
  }

  async function signOut() {
    try {
      await requestJson('/api/auth/logout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: '{}',
      });
    } finally {
      navigate('/login', { replace: true });
    }
  }

  const avatarSrc = photoPreview || (profile.avatarUrl ? `${profile.avatarUrl}${profile.avatarUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(profile.avatarUpdatedAt || 'current')}` : '');
  const initials = (profile.name || user?.email || 'U').trim().charAt(0).toUpperCase();
  const sections = [
    {
      id: 'my',
      label: 'My',
      fullLabel: 'My section',
      items: ['Profile', 'Dashboard', 'Brand', 'Service & Billing', 'Webhook Settings', 'Apps', 'WordPress Plugin', 'Documentation Docs'],
    },
    {
      id: 'payment',
      label: 'Pay',
      fullLabel: 'Payment section',
      items: ['Gateway Settings', 'Payment Links', 'Invoices', 'Tele Sales Access', 'Teacher Access', 'Influencer Dashboard', 'Platform Admin', 'Digital Service', 'Full COD Service', 'Courier Service', 'Notifications', 'Transactions', 'Transaction Analysis', 'Analytics'],
    },
    {
      id: 'site',
      label: 'Site',
      fullLabel: 'My site section',
      items: ['Website Builder', 'Custom Domain Buy', 'Integrate Custom Domain', 'Server Side Tracking', 'Web Custom Agent', 'Social Custom Agent', 'Web Chat History', 'Meta Ads Control'],
    },
  ];
  const activeSectionData = sections.find((section) => section.id === activeSection) || sections[0];

  return (
    <main className="profile-dashboard">
      <header className="profile-topbar">
        <a className="profile-brand" href="/" aria-label="Social Agent home">
          <span className="profile-brand-logo-wrap" aria-hidden="true">
            <img src={LOGO_SRC} alt="" />
          </span>
          <span>Social Agent</span>
        </a>
        <nav className="profile-main-nav" aria-label="Dashboard sections">
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={`profile-main-tab ${activeSection === section.id ? 'active' : ''}`}
              aria-label={section.fullLabel}
              aria-current={activeSection === section.id ? 'page' : undefined}
              onClick={() => {
                setActiveSection(section.id);
                setActiveSubSection('');
                setSectionMenuOpen(true);
              }}
            >
              <span className="profile-section-short-label">{section.label}</span>
              <span className="profile-section-full-label">{section.fullLabel}</span>
            </button>
          ))}
        </nav>
        <div className="profile-top-actions">
          <button className="profile-logout" type="button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <div className="profile-dashboard-body">
        <aside className={`profile-sidebar ${sectionMenuOpen ? '' : 'profile-sidebar-collapsed'}`} aria-label={activeSectionData.fullLabel}>
          {activeSectionData.items.map((item) => (
            <button
              key={item}
              type="button"
              className={`profile-menu-button ${activeSubSection === item ? 'active' : ''}`}
              aria-current={activeSubSection === item ? 'page' : undefined}
              onClick={() => {
                setActiveSubSection(item);
                setSectionMenuOpen(false);
              }}
            >
              <span>{item}</span>
            </button>
          ))}
        </aside>

        {activeSection === 'my' && activeSubSection === 'Profile' ? (
          <section className="profile-content" aria-labelledby="profile-page-title">
          <div className="profile-page-heading">
            <div>
              <h1 id="profile-page-title">Account information</h1>
              <p>আপনার নাম, Telegram নম্বর ও ছবি এখানে সংরক্ষণ করুন।</p>
            </div>
          </div>

          {loading ? (
            <div className="profile-card profile-loading" role="status">প্রোফাইল লোড হচ্ছে…</div>
          ) : (
            <div className="profile-card">
              <div className="profile-avatar-area">
                <div className="profile-avatar" aria-label="Profile photo">
                  {avatarSrc ? <img src={avatarSrc} alt="Profile" /> : <span>{initials}</span>}
                </div>
                <div className="profile-avatar-copy">
                  <strong>Photo</strong>
                  <span>JPG, PNG অথবা WebP · সর্বোচ্চ ৩ MB</span>
                  <input
                    ref={photoInput}
                    className="profile-file-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(event) => { void uploadPhoto(event.target.files?.[0]); event.target.value = ''; }}
                  />
                  <button type="button" className="profile-upload-button" onClick={() => photoInput.current?.click()} disabled={uploading || loading}>
                    {uploading ? 'Uploading…' : profile.avatarUrl ? 'Change photo' : 'Upload photo'}
                  </button>
                </div>
              </div>

              {error && <p className="profile-feedback error" role="alert">{error}</p>}
              {message && <p className="profile-feedback success" role="status">{message}</p>}

              <form className="profile-form" onSubmit={saveProfile}>
                <label className="profile-field">
                  <span>Email</span>
                  <input
                    className="profile-readonly-input"
                    type="email"
                    value={user?.email || ''}
                    readOnly
                  />
                </label>

                <label className="profile-field">
                  <span>Name</span>
                  <input
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    placeholder="আপনার নাম"
                    value={profile.name || ''}
                    onChange={(event) => setProfile((current) => ({ ...current, name: event.target.value }))}
                    disabled={loading}
                    required
                  />
                </label>

                <label className="profile-field">
                  <span>Telegram number</span>
                  <div className="telegram-number-control">
                    <select
                      aria-label="Telegram country code"
                      value={profile.telegramCountryIso || ''}
                      onChange={(event) => {
                        const country = COUNTRIES.find((item) => item.iso === event.target.value);
                        if (!country) return;
                        setProfile((current) => ({ ...current, telegramCountryIso: country.iso, telegramDialCode: country.dialCode }));
                      }}
                      disabled={loading}
                    >
                      <option value="" disabled>Select country</option>
                      {COUNTRIES.map((country) => (
                        <option key={country.iso} value={country.iso}>{country.flag} {country.name} ({country.dialCode})</option>
                      ))}
                    </select>
                    <span className="telegram-dial-code">{selectedCountry?.dialCode || '+--'}</span>
                    <input
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={15}
                      placeholder="নম্বরের বাকি ডিজিট"
                      value={profile.telegramNumber || ''}
                      onChange={(event) => setProfile((current) => ({ ...current, telegramNumber: event.target.value.replace(/\D/g, '').slice(0, 15) }))}
                      disabled={loading}
                      required
                    />
                  </div>
                  <div className="profile-ip-note" role="status">
                    {detectedCountryName
                      ? `আমরা আপনার IP address detect করেছি যে এটি ${detectedCountryName}। আপনি যদি এটি incorrect মনে করেন, তাহলে উপরের তালিকা থেকে আপনার দেশ select করুন।`
                      : 'আমরা আপনার IP address থেকে দেশ detect করতে পারিনি। অনুগ্রহ করে উপরের তালিকা থেকে আপনার দেশ select করুন।'}
                  </div>
                  <div className="profile-region-grid">
                    <div className="profile-server-note">
                      <strong>Service regions</strong>
                      <span>South Asia</span>
                      <span>South East Asia</span>
                    </div>
                    <div className="profile-server-note">
                      <strong>Server locations</strong>
                      <span>South Asia: Mumbai (India), Dhaka (Bangladesh)</span>
                      <span>South East Asia: Singapore &amp; Malaysia</span>
                    </div>
                  </div>
                </label>

                <div className="profile-save-row">
                  <button className="profile-save-button" type="submit" disabled={saving || loading}>
                    {saving ? 'Saving…' : 'Save profile'}
                  </button>
                </div>
              </form>
            </div>
          )}
          </section>
        ) : activeSection === 'my' && MY_SECTION_TABS.has(activeSubSection) ? (
          <MySectionWorkspace
            activeSubSection={activeSubSection}
            user={user}
            brands={brands}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
            brandNotice={brandNotice}
            clearBrandNotice={clearBrandNotice}
          />
        ) : activeSection === 'payment' && PAYMENT_SECTION_TABS.has(activeSubSection) ? (
          <PaymentHubWorkspace
            activeSubSection={activeSubSection}
            user={user}
            brands={brands}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
          />
        ) : activeSection === 'site' && MY_SITE_SECTION_TABS.has(activeSubSection) ? (
          <MySiteWorkspace
            activeSubSection={activeSubSection}
            user={user}
            brands={brands}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
          />
        ) : activeSubSection ? (
          <section className="profile-content" aria-labelledby="module-page-title">
            <div className="profile-page-heading">
              <div>
                <h1 id="module-page-title">{activeSubSection}</h1>
              </div>
            </div>
            <div className="profile-card profile-module-panel">
              <strong>{activeSubSection}</strong>
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}
