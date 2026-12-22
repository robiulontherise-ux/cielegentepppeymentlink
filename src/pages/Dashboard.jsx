import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './dashboard.css';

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
  const [ipCountryIso, setIpCountryIso] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [photoPreview, setPhotoPreview] = useState('');
  const [activeSection, setActiveSection] = useState('my');
  const [activeSubSection, setActiveSubSection] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const session = await requestJson('/api/auth/me');
        if (!session?.user?.email) throw Object.assign(new Error('Please sign in to continue.'), { status: 401 });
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

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const selectedCountry = COUNTRIES.find((country) => country.iso === profile.telegramCountryIso) || null;
  const detectedCountryName = (() => {
    if (!ipCountryIso) return '';
    try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(ipCountryIso) || ipCountryIso; }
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
      setMessage('প্রোফাইল ছবি R2-তে সংরক্ষণ হয়েছে।');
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
    { id: 'my', label: 'My', fullLabel: 'My section', items: ['Profile'] },
    { id: 'payment', label: 'Pay', fullLabel: 'Payment section', items: ['Payment links'] },
    { id: 'site', label: 'Site', fullLabel: 'My site section', items: ['Site settings'] },
  ];
  const activeSectionData = sections.find((section) => section.id === activeSection) || sections[0];

  return (
    <main className="profile-dashboard">
      <header className="profile-topbar">
        <a className="profile-brand" href="/" aria-label="Social Agent home">SA <span>Social Agent</span></a>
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
              }}
            >
              <span className="profile-section-short-label">{section.label}</span>
              <span className="profile-section-full-label">{section.fullLabel}</span>
            </button>
          ))}
        </nav>
        <div className="profile-top-actions">
          <span className="profile-email">{user?.email || ''}</span>
          <button className="profile-logout" type="button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <div className="profile-dashboard-body">
        <aside className="profile-sidebar" aria-label={activeSectionData.fullLabel}>
          {activeSection === 'my' ? (
            <div className="profile-account-summary">
              <div className="profile-account-avatar">
                {avatarSrc ? <img src={avatarSrc} alt="" /> : <span>{initials}</span>}
              </div>
              <div className="profile-account-copy">
                <strong>{profile.name || 'My account'}</strong>
                <span>{user?.email || ''}</span>
              </div>
            </div>
          ) : (
            <div className="profile-sidebar-section-title">{activeSectionData.fullLabel}</div>
          )}
          {activeSectionData.items.map((item) => (
            <button
              key={item}
              type="button"
              className={`profile-menu-button ${activeSubSection === item ? 'active' : ''}`}
              aria-current={activeSubSection === item ? 'page' : undefined}
              onClick={() => setActiveSubSection(item)}
            >
              <span>{item}</span>
              <span className="profile-menu-dot" aria-hidden="true" />
            </button>
          ))}
        </aside>

        {activeSection === 'my' && activeSubSection === 'Profile' ? (
          <section className="profile-content" aria-labelledby="profile-page-title">
          <div className="profile-page-heading">
            <div>
              <h1 id="profile-page-title">Account information</h1>
              <p>আপনার payment-link account-এর নাম, Telegram নম্বর ও ছবি এখানে সংরক্ষণ করুন।</p>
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
                      ? `With your IP address, the country is ${detectedCountryName}. If this is incorrect, select your country above.`
                      : 'We could not detect your country from this IP address. Please select your country above.'}
                  </div>
                  <div className="profile-server-note">
                    <strong>Service regions and server locations</strong>
                    <span>Our service products run in South Asia and South East Asia.</span>
                    <span>South Asia: Mumbai, India and Dhaka, Bangladesh. South East Asia: Singapore and Malaysia.</span>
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
        ) : (
          <section className="profile-content" aria-labelledby="section-page-title">
            <div className="profile-page-heading">
              <div>
                <h1 id="section-page-title">{activeSubSection || activeSectionData.fullLabel}</h1>
                <p>{activeSubSection ? `${activeSubSection} will open here.` : 'Choose an item from the section menu to continue.'}</p>
              </div>
            </div>
            <div className="profile-card profile-section-empty">
              {activeSubSection ? (
                <>
                  <strong>{activeSubSection}</strong>
                  <span>This section is ready for the next payment-link module.</span>
                </>
              ) : (
                <span>Use the sidebar button to open this section.</span>
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
