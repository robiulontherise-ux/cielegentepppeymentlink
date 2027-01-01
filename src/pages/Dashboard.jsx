import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './dashboard.css';
import MySectionWorkspace from '../components/my-section/MySectionWorkspace';
import PaymentHubWorkspace from '../components/payment-hub/PaymentHubWorkspace';
import MySiteWorkspace from '../components/my-site/MySiteWorkspace';
import {
  fetchAccessMe,
  fetchInfluencerDashboard,
  fetchMyTeleSalesAccess,
  fetchTeacherMe,
} from '../components/payment-hub/accessClient';
import { isOwnerLikeAccess } from '../components/payment-hub/telesalesViewModel';
import {
  detectBrandTransitions,
  hasProcessingBrands,
  isBrandSelectable,
  pickReadyBrandId,
  readBrandsCache,
  writeBrandsCache,
} from '../lib/brandSelection';
import { useLanguage } from '../context/LanguageContext.jsx';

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
  'Digital Service',
  'Full COD Service',
  'Courier Service',
  'Notifications',
  'Transactions',
  'Transaction Analysis',
  'Analytics',
]);

const ROLE_TAB_IDS = new Set(['admin', 'influencer', 'teacher', 'telesales']);

const EMPTY_ROLE_ACCESS = {
  checkedUser: '',
  platformChecked: false,
  teleSalesCheckedKey: '',
  hasAdmin: false,
  hasInfluencer: false,
  hasTeacher: false,
  hasTeleSales: false,
  teleSalesGrant: null,
};

function isGrantedAdmin(result) {
  if (!result?.ok || result.data?.revoked === true) return false;
  const roleObj = result.data?.role;
  const roleKey = String(roleObj?.role || '').trim().toLowerCase();
  const status = String(roleObj?.status || '').trim().toLowerCase();
  return status === 'active' && (roleKey === 'super_admin' || roleKey === 'sub_admin');
}

function isGrantedInfluencer(result) {
  if (!result?.ok || result.data?.revoked === true || result.data?.ok === false) return false;
  return Array.isArray(result.data?.coupons) || Boolean(result.data?.stats);
}

function isGrantedTeacher(result) {
  if (!result?.ok || result.data?.revoked === true) return false;
  return Boolean(result.data?.teacher);
}

function isGrantedTeleSales(result) {
  if (!result?.ok || result.data?.revoked === true) return false;
  const access = result.data?.access;
  if (!access || typeof access !== 'object') return false;
  if (String(access.status || '').trim().toLowerCase() !== 'active') return false;
  if (isOwnerLikeAccess(access)) return false;
  const pageAccess = String(access.page_access || '').trim().toLowerCase();
  const hasPageAccess = pageAccess === 'view' || pageAccess === 'edit';
  const hasFields = Array.isArray(access.allowed_fields) && access.allowed_fields.length > 0;
  const hasActions = Array.isArray(access.allowed_actions) && access.allowed_actions.length > 0;
  const hasCallLog = access.call_log === true
    || (Array.isArray(access.capabilities) && access.capabilities.includes('call_log'));
  return hasPageAccess || hasFields || hasActions || hasCallLog;
}

// My Site no longer exposes the Email Service / Marketplace placeholders.
const MY_SITE_SECTION_TABS = new Set([
  'Website Builder',
  'Custom Domain Buy',
  'Integrate Custom Domain',
  'Server Side Tracking',
  'Social CAPI',
  'Web Custom Agent',
  'Social Custom Agent',
  'Web Chat History',
  'Meta Ads Control',
]);

const LOGO_SRC = '/assets/aistudio/image-Photoroom__67__e509f24d.png';
const BRAND_POLL_INTERVAL_MS = 2500;

const EMPTY_PROFILE = { name: '', telegramCountryIso: '', telegramDialCode: '', telegramNumber: '', avatarUrl: '' };

// Deep link support: `/dashboard?section=payment&sub=Service%20%26%20Billing` opens
// that tab right away. A logged-out visitor who picks a plan on /login is sent here
// after login/signup (see EmailLogin.jsx `dashboardTarget()`).
function readInitialDashboardTab() {
  try {
    const params = new URLSearchParams(window.location.search);
    const section = String(params.get('section') || '').toLowerCase();
    const sub = String(params.get('sub') || '').trim();
    if (section === 'payment' && sub === 'Platform Admin') {
      return { section: 'my', sub: 'Profile', pendingRoleTab: 'admin' };
    }
    if (section === 'payment' && sub === 'Influencer Dashboard') {
      return { section: 'my', sub: 'Profile', pendingRoleTab: 'influencer' };
    }
    if (ROLE_TAB_IDS.has(section)) {
      return { section: 'my', sub: 'Profile', pendingRoleTab: section };
    }
    if (section === 'payment' && PAYMENT_SECTION_TABS.has(sub)) return { section: 'payment', sub, pendingRoleTab: '' };
    if (section === 'site' && MY_SITE_SECTION_TABS.has(sub)) return { section: 'site', sub, pendingRoleTab: '' };
    if (section === 'my' && (sub === 'Profile' || MY_SECTION_TABS.has(sub))) return { section: 'my', sub, pendingRoleTab: '' };
  } catch {
    // ignore a malformed URL
  }
  return { section: 'my', sub: 'Profile', pendingRoleTab: '' };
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
  const [selectedBrandId, setSelectedBrandId] = useState('');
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
  const initialTabRef = useRef(null);
  if (initialTabRef.current === null) initialTabRef.current = readInitialDashboardTab();
  const [activeSection, setActiveSection] = useState(() => initialTabRef.current.section);
  const [activeSubSection, setActiveSubSection] = useState(() => initialTabRef.current.sub);
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false);
  const pendingRoleTabRef = useRef(initialTabRef.current.pendingRoleTab || '');
  const [roleAccess, setRoleAccess] = useState(EMPTY_ROLE_ACCESS);

  const {
    preference: languagePreference,
    setPreference: setLanguagePreference,
    resolvedLanguage,
    languageOption,
    languageOptions,
    guideDir,
    setCountry: setLanguageCountry,
    t,
    tGuide,
  } = useLanguage();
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
        const detectedIso = String(session.country || location.countryIso || '').trim().toUpperCase();
        setUser(session.user);
        setIpCountryIso(detectedIso);
        if (detectedIso) setLanguageCountry(detectedIso);
        setProfile({
          ...EMPTY_PROFILE,
          ...savedProfile,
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
  }, [navigate, setLanguageCountry]);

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

  // Memoize ready brand IDs (skip processing, failed, and null/empty IDs).
  const readyBrandIds = useMemo(() => {
    const seen = new Set();
    const ids = [];
    for (const brand of brands) {
      if (!isBrandSelectable(brand)) continue;
      const id = String(brand.id).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }, [brands]);
  const readyBrandIdsKey = useMemo(
    () => (readyBrandIds.length ? [...readyBrandIds].sort().join(',') : '__empty__'),
    [readyBrandIds],
  );

  // Keep the shared selectedBrandId synced to a ready brand (and fall back cleanly on delete).
  useEffect(() => {
    setSelectedBrandId((current) => {
      const next = pickReadyBrandId(brands, current);
      return next === current ? current : next;
    });
  }, [brands]);

  // Parallel non-blocking KV-backed platform role checks after user session loads.
  useEffect(() => {
    const email = userEmail.trim().toLowerCase();
    if (!email) {
      setRoleAccess(EMPTY_ROLE_ACCESS);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      const [meRes, infRes, teacherRes] = await Promise.allSettled([
        fetchAccessMe(),
        fetchInfluencerDashboard(),
        fetchTeacherMe(),
      ]);
      if (cancelled) return;
      const hasAdmin = meRes.status === 'fulfilled' && isGrantedAdmin(meRes.value);
      const hasInfluencer = infRes.status === 'fulfilled' && isGrantedInfluencer(infRes.value);
      const hasTeacher = teacherRes.status === 'fulfilled' && isGrantedTeacher(teacherRes.value);
      setRoleAccess((prev) => ({
        ...(prev.checkedUser === email ? prev : EMPTY_ROLE_ACCESS),
        checkedUser: email,
        platformChecked: true,
        hasAdmin,
        hasInfluencer,
        hasTeacher,
      }));
    })();
    return () => { cancelled = true; };
  }, [userEmail]);

  // Parallel non-blocking TeleSales checks across ready shared brands (re-runs safely when brands load).
  useEffect(() => {
    const email = userEmail.trim().toLowerCase();
    if (!email) return undefined;
    if (readyBrandIds.length === 0) {
      setRoleAccess((prev) => ({
        ...(prev.checkedUser === email ? prev : EMPTY_ROLE_ACCESS),
        checkedUser: email,
        teleSalesCheckedKey: '__empty__',
        hasTeleSales: false,
        teleSalesGrant: null,
      }));
      return undefined;
    }
    let cancelled = false;
    (async () => {
      const settled = await Promise.allSettled(
        readyBrandIds.map(async (brandId) => ({
          brandId,
          result: await fetchMyTeleSalesAccess(brandId),
        })),
      );
      if (cancelled) return;
      let grant = null;
      for (const entry of settled) {
        if (entry.status !== 'fulfilled') continue;
        const { brandId, result } = entry.value;
        if (!isGrantedTeleSales(result)) continue;
        grant = {
          brandId,
          access: result.data.access,
          accessVersion: Number(result.data?.access_version || result.data?.access?.access_version || 0),
        };
        break;
      }
      setRoleAccess((prev) => ({
        ...(prev.checkedUser === email ? prev : EMPTY_ROLE_ACCESS),
        checkedUser: email,
        teleSalesCheckedKey: readyBrandIdsKey,
        hasTeleSales: Boolean(grant),
        teleSalesGrant: grant,
      }));
    })();
    return () => { cancelled = true; };
  }, [userEmail, readyBrandIds, readyBrandIdsKey]);

  // Resolve legacy role deep-link bookmarks cleanly and guard active role tabs if revoked.
  useEffect(() => {
    const email = userEmail.trim().toLowerCase();
    if (!email || roleAccess.checkedUser !== email) return;

    const grantedMap = {
      admin: roleAccess.hasAdmin,
      influencer: roleAccess.hasInfluencer,
      teacher: roleAccess.hasTeacher,
      telesales: roleAccess.hasTeleSales,
    };

    const pending = pendingRoleTabRef.current;
    if (pending && ROLE_TAB_IDS.has(pending)) {
      const ready = pending === 'telesales'
        ? roleAccess.teleSalesCheckedKey === readyBrandIdsKey
        : roleAccess.platformChecked;
      if (ready) {
        if (grantedMap[pending]) {
          pendingRoleTabRef.current = '';
          setActiveSection(pending);
          setActiveSubSection('');
          setSectionMenuOpen(false);
        } else if (pending !== 'telesales' || (!pollingActive && readyBrandIdsKey !== '__empty__')) {
          pendingRoleTabRef.current = '';
          setActiveSection('my');
          setActiveSubSection('Profile');
        }
      }
    }

    if (ROLE_TAB_IDS.has(activeSection)) {
      const ready = activeSection === 'telesales'
        ? roleAccess.teleSalesCheckedKey === readyBrandIdsKey
        : roleAccess.platformChecked;
      if (ready && !grantedMap[activeSection]) {
        setActiveSection('my');
        setActiveSubSection('Profile');
      }
    }
  }, [activeSection, pollingActive, readyBrandIdsKey, roleAccess, userEmail]);

  async function saveProfile(event) {
    event.preventDefault();
    setMessage('');
    setError('');
    const name = profile.name.trim();
    if (!name) return setError(t('profile.nameRequired', 'Enter your name.'));

    const payload = { name };
    const storedNumber = String(profile.telegramNumber || '').replace(/\D/g, '');
    if (storedNumber.length >= 4 && profile.telegramCountryIso) {
      payload.telegramCountryIso = profile.telegramCountryIso;
      payload.telegramNumber = storedNumber;
    }

    setSaving(true);
    try {
      const result = await requestJson('/api/auth/profile', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify(payload),
      });
      setProfile((current) => ({
        ...current,
        ...(result.profile || {}),
        name,
      }));
      setMessage(t('profile.saved', 'Profile saved successfully.'));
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
      setError(t('profile.photoTypeError', 'Choose a JPG, PNG, or WebP image.'));
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError(t('profile.photoSizeError', 'Keep image size within 3 MB.'));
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
      setMessage(t('profile.photoSaved', 'Profile photo saved.'));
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
      items: ['Gateway Settings', 'Payment Links', 'Invoices', 'Tele Sales Access', 'Teacher Access', 'Digital Service', 'Full COD Service', 'Courier Service', 'Notifications', 'Transactions', 'Transaction Analysis', 'Analytics'],
    },
    {
      id: 'site',
      label: 'Site',
      fullLabel: 'My site section',
      items: ['Website Builder', 'Custom Domain Buy', 'Integrate Custom Domain', 'Server Side Tracking', 'Social CAPI', 'Web Custom Agent', 'Social Custom Agent', 'Web Chat History', 'Meta Ads Control'],
    },
    ...(roleAccess.hasAdmin ? [{ id: 'admin', label: 'Admin', fullLabel: 'Admin', isRoleTab: true, items: [] }] : []),
    ...(roleAccess.hasInfluencer ? [{ id: 'influencer', label: 'Inf', fullLabel: 'Influencer', isRoleTab: true, items: [] }] : []),
    ...(roleAccess.hasTeacher ? [{ id: 'teacher', label: 'Teach', fullLabel: 'Teacher', isRoleTab: true, items: [] }] : []),
    ...(roleAccess.hasTeleSales ? [{ id: 'telesales', label: 'Sales', fullLabel: 'TeleSales', isRoleTab: true, items: [] }] : []),
  ];
  const isRoleTabGranted = (
    (activeSection === 'admin' && roleAccess.hasAdmin)
    || (activeSection === 'influencer' && roleAccess.hasInfluencer)
    || (activeSection === 'teacher' && roleAccess.hasTeacher)
    || (activeSection === 'telesales' && roleAccess.hasTeleSales)
  );
  const isActiveRoleTab = ROLE_TAB_IDS.has(activeSection) && isRoleTabGranted;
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
                pendingRoleTabRef.current = '';
                setActiveSection(section.id);
                setActiveSubSection(section.id === 'site' ? 'Website Builder' : '');
                setSectionMenuOpen(!section.isRoleTab);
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

      <div className={`profile-dashboard-body ${isActiveRoleTab ? 'profile-dashboard-body-no-sidebar' : ''}`}>
        {!isActiveRoleTab && (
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
        )}

        {activeSection === 'my' && activeSubSection === 'Profile' ? (
          <section className="profile-content" aria-labelledby="profile-page-title">
          <div className="profile-page-heading">
            <div>
              <h1 id="profile-page-title">Account information</h1>
              <p dir={guideDir}>{tGuide('আপনার নাম, ভাষা ও ছবি এখানে সংরক্ষণ করুন।', 'Save your name, language preference, and profile photo here.')}</p>
            </div>
          </div>

          {loading ? (
            <div className="profile-card profile-loading" role="status" dir={guideDir}>{t('profile.loading', 'Loading profile…')}</div>
          ) : (
            <div className="profile-card">
              <div className="profile-avatar-area">
                <div className="profile-avatar" aria-label="Profile photo">
                  {avatarSrc ? <img src={avatarSrc} alt="Profile" /> : <span>{initials}</span>}
                </div>
                <div className="profile-avatar-copy">
                  <strong>Photo</strong>
                  <span dir={guideDir}>{t('profile.photoHint', 'JPG, PNG, or WebP · Max 3 MB')}</span>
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

              {error && <p className="profile-feedback error" role="alert" dir={guideDir}>{error}</p>}
              {message && <p className="profile-feedback success" role="status" dir={guideDir}>{message}</p>}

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
                    placeholder={t('profile.namePlaceholder', 'Your full name')}
                    value={profile.name || ''}
                    onChange={(event) => setProfile((current) => ({ ...current, name: event.target.value }))}
                    disabled={loading}
                    required
                  />
                </label>

                <div className="profile-field">
                  <label htmlFor="profile-language-select">Language</label>
                  <select
                    id="profile-language-select"
                    className="profile-language-select"
                    aria-label="Guide language"
                    value={languagePreference}
                    onChange={(event) => setLanguagePreference(event.target.value)}
                  >
                    <option value="auto">
                      Auto (Country/IP{ipCountryIso ? ` · ${ipCountryIso}` : ''}) — {languageOption.nativeName} ({languageOption.label})
                    </option>
                    {languageOptions.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.nativeName} ({opt.label})
                      </option>
                    ))}
                  </select>
                  <p className="profile-language-hint" dir={guideDir}>
                    {t(
                      'profile.languageHint',
                      'Guides, explanations, and helper notes switch live across major world languages. Core menus and button labels remain in English.',
                    )}
                  </p>
                </div>

                <div className="profile-global-notice" role="note" dir={guideDir}>
                  <strong>
                    {t('profile.globalTagline', 'Built for entrepreneurs, businesses, and freelancers worldwide.')}
                  </strong>
                </div>

                <div className="profile-region-grid">
                  <div className="profile-server-note">
                    <strong>Service location</strong>
                    <span className="profile-server-headline">Worldwide (Global Edge Network)</span>
                    <span dir={guideDir}>
                      {t(
                        'profile.serviceLocationDesc',
                        'Our interconnected global edge network delivers millisecond response times worldwide (typically 10–50 ms from nearby regions and generally under 200 ms globally) with smooth, low-latency reliability for real-time chat, live voice/video classes, and instant updates everywhere.',
                      )}
                    </span>
                    <ul className="profile-server-highlights">
                      <li>
                        <strong>Unlimited Traffic &amp; Auto-Scaling</strong>
                        <span dir={guideDir}>
                          {t(
                            'profile.unlimitedTrafficDesc',
                            'No fixed visitor cap — our global edge network automatically absorbs massive traffic spikes (even up to millions of requests per second across the network) with no server-down worries or manual scaling needed.',
                          )}
                        </span>
                      </li>
                      <li>
                        <strong>Built-in CDN &amp; DDoS Protection</strong>
                        <span dir={guideDir}>
                          {t(
                            'profile.cdnDdosDesc',
                            'Automatic edge caching (CDN) and always-on DDoS protection defend your site against malicious traffic floods and keep pages fast and online 24/7.',
                          )}
                        </span>
                      </li>
                    </ul>
                  </div>
                  <div className="profile-server-note">
                    <strong>Server locations</strong>
                    <ul className="profile-server-list">
                      <li><span>South Asia:</span> Dhaka (Bangladesh), Mumbai &amp; New Delhi (India)</li>
                      <li><span>Southeast Asia:</span> Singapore, Kuala Lumpur (Malaysia)</li>
                      <li><span>Europe:</span> Frankfurt (Germany), London (United Kingdom), Amsterdam, Paris</li>
                      <li><span>North America:</span> Ashburn, Dallas &amp; San Jose (United States), Toronto (Canada)</li>
                      <li><span>South America:</span> São Paulo (Brazil)</li>
                      <li><span>Middle East &amp; East Asia:</span> Dubai (UAE), Tokyo (Japan), Hong Kong</li>
                    </ul>
                    <span className="profile-server-footer" dir={guideDir}>
                      {t(
                        'profile.serverLocationsFooter',
                        'All server locations are interconnected on one unified global edge network and work together seamlessly.',
                      )}
                    </span>
                  </div>
                </div>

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
            selectedBrandId={selectedBrandId}
            setSelectedBrandId={setSelectedBrandId}
            refreshBrands={refreshBrands}
            brandNotice={brandNotice}
            clearBrandNotice={clearBrandNotice}
          />
        ) : isActiveRoleTab ? (
          <PaymentHubWorkspace
            roleView={activeSection}
            teleSalesGrant={roleAccess.teleSalesGrant}
            user={user}
            brands={brands}
            selectedBrandId={selectedBrandId}
            setSelectedBrandId={setSelectedBrandId}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
          />
        ) : activeSection === 'payment' && PAYMENT_SECTION_TABS.has(activeSubSection) ? (
          <PaymentHubWorkspace
            activeSubSection={activeSubSection}
            user={user}
            brands={brands}
            selectedBrandId={selectedBrandId}
            setSelectedBrandId={setSelectedBrandId}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
          />
        ) : activeSection === 'site' && (!activeSubSection || MY_SITE_SECTION_TABS.has(activeSubSection)) ? (
          <MySiteWorkspace
            activeSubSection={activeSubSection || 'Website Builder'}
            user={user}
            brands={brands}
            selectedBrandId={selectedBrandId}
            setSelectedBrandId={setSelectedBrandId}
            setBrands={setBrands}
            refreshBrands={refreshBrands}
            onOpenSocialCapiBilling={() => {
              pendingRoleTabRef.current = '';
              setActiveSection('my');
              setActiveSubSection('Service & Billing');
              setSectionMenuOpen(false);
            }}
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
