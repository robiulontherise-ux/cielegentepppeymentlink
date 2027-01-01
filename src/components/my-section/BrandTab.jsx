import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Edit,
  Info,
  Loader2,
  MoreVertical,
  Plus,
  Save,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { copyToClipboard, EMPTY_BRAND_FORM } from './shared';
import { getSiteSettings } from '../../lib/siteStore';
import { useLanguage } from '../../context/LanguageContext.jsx';

function normalizeBrandUrl(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .split('/')[0]
    .split('?')[0]
    .split(':')[0]
    .trim();
}

const ALERT_NOTE = 'এমন Telegram অ্যাকাউন্ট কানেক্ট করুন যেটা সবসময় আপনার সাথে থাকে।';
const ALERT_POLL_INTERVAL_MS = 3000;
const ALERT_POLL_MAX_MS = 5 * 60 * 1000;

export default function BrandTab({
  brands,
  setBrands,
  brandNotice = null,
  clearBrandNotice,
  onDeleteBrandCleanup,
  showToast,
}) {
  const { t, tGuide, guideDir } = useLanguage();
  const logoInputRef = useRef(null);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [activeDropdown, setActiveDropdown] = useState(null);
  const dropdownRef = useRef(null);
  const triggerRefs = useRef(new Map());
  const [brandForm, setBrandForm] = useState(EMPTY_BRAND_FORM);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [editingConnectedDomain, setEditingConnectedDomain] = useState('');
  const [editingOriginalUrl, setEditingOriginalUrl] = useState('');
  const [deleteConnectedDomain, setDeleteConnectedDomain] = useState('');
  const [checkingDomainLock, setCheckingDomainLock] = useState(false);
  const [pendingStep, setPendingStep] = useState(1);
  const [alertStatus, setAlertStatus] = useState(null);
  const [alertLoading, setAlertLoading] = useState(false);
  const [alertConnecting, setAlertConnecting] = useState(false);
  const alertPollRef = useRef(null);

  const processingBrands = brands.filter((brand) => brand.status === 'processing');
  const failedBrands = brands.filter((brand) => brand.status === 'failed');
  const hasBrandOperation = processingBrands.length > 0;

  useEffect(() => {
    if (!hasBrandOperation) {
      setPendingStep(1);
      return undefined;
    }
    setPendingStep(1);
    const timer = window.setTimeout(() => setPendingStep(2), 1200);
    return () => window.clearTimeout(timer);
  }, [hasBrandOperation]);

  useEffect(() => {
    if (!activeDropdown) return undefined;
    const handlePointerDown = (event) => {
      const target = event.target;
      if (dropdownRef.current?.contains(target)) return;
      const triggerEl = triggerRefs.current.get(activeDropdown.key);
      if (triggerEl?.contains(target)) return;
      setActiveDropdown(null);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setActiveDropdown(null);
    };
    const handleViewportChange = () => setActiveDropdown(null);

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [activeDropdown]);

  function getBrandRowKey(brand, index = 0) {
    return String(brand?.id || brand?.request_id || `brand-${index}`);
  }

  function toggleDropdown(event, brand, rowKey) {
    if (activeDropdown?.key === rowKey) {
      setActiveDropdown(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const menuWidth = 196;
    const menuHeight = 96;
    const pad = 8;
    const left = Math.min(
      Math.max(pad, rect.right - menuWidth),
      Math.max(pad, window.innerWidth - menuWidth - pad),
    );
    const openUp = rect.bottom + 6 + menuHeight > window.innerHeight - pad && rect.top - menuHeight - 6 >= pad;
    const top = openUp ? rect.top - menuHeight - 6 : rect.bottom + 6;
    setActiveDropdown({ key: rowKey, brand, top, left });
  }

  // Service-alert Telegram status (tier 1 of the alert priority).
  const loadAlertStatus = useCallback(async (quiet = true) => {
    if (!quiet) setAlertLoading(true);
    try {
      const response = await fetch('/api/alerts/telegram/status', {
        credentials: 'same-origin',
        headers: { 'x-requested-with': 'sa-alerts' },
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data?.ok) {
        setAlertStatus(data);
        return data;
      }
      if (!quiet) showToast(data?.message || 'Could not read the Telegram alert status.', 'error');
      return null;
    } catch {
      if (!quiet) showToast('Could not read the Telegram alert status.', 'error');
      return null;
    } finally {
      if (!quiet) setAlertLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAlertStatus();
    return () => {
      if (alertPollRef.current) window.clearInterval(alertPollRef.current);
    };
  }, [loadAlertStatus]);

  // One-click deep link: open t.me/<AlertBot>?start=link_<token>, then poll the status
  // for at most five minutes so the card flips to `Connected: @username` by itself.
  async function connectAlertTelegram() {
    setAlertConnecting(true);
    try {
      const response = await fetch('/api/alerts/telegram/connect-link', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-alerts' },
        body: JSON.stringify({}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok || !data?.connect_url) {
        showToast(data?.message || 'Could not create the Telegram connect link.', 'error');
        return;
      }
      window.open(data.connect_url, '_blank', 'noopener,noreferrer');
      showToast('Press Start in Telegram to finish connecting.', 'success');

      if (alertPollRef.current) window.clearInterval(alertPollRef.current);
      const startedAt = Date.now();
      alertPollRef.current = window.setInterval(async () => {
        const status = await loadAlertStatus();
        if (status?.connected || Date.now() - startedAt > ALERT_POLL_MAX_MS) {
          window.clearInterval(alertPollRef.current);
          alertPollRef.current = null;
          if (status?.connected) {
            showToast('Telegram connected for service alerts.', 'success');
          }
        }
      }, ALERT_POLL_INTERVAL_MS);
    } catch {
      showToast('Could not create the Telegram connect link.', 'error');
    } finally {
      setAlertConnecting(false);
    }
  }

  function openCreate() {
    setEditingId(null);
    setEditingConnectedDomain('');
    setEditingOriginalUrl('');
    setBrandForm({ ...EMPTY_BRAND_FORM });
    setShowModal(true);
  }

  async function resolveBrandConnectedDomain(brand) {
    const fallback = normalizeBrandUrl(brand?.custom_domain || brand?.hostname || '');
    if (!brand?.user_id || !brand?.id) return fallback;
    try {
      const result = await getSiteSettings({ clientId: brand.user_id, brandId: brand.id });
      const liveDomain = normalizeBrandUrl(result?.exists ? result?.settings?.domain : '');
      return liveDomain || fallback;
    } catch {
      return fallback;
    }
  }

  function openEdit(brand) {
    setActiveDropdown(null);
    if (!brand?.id) {
      showToast('This failed brand was not saved yet. Delete it and try adding it again.', 'error');
      return;
    }
    setEditingId(brand.id);
    setEditingOriginalUrl(brand.website_url || '');
    setEditingConnectedDomain(normalizeBrandUrl(brand?.custom_domain || brand?.hostname || ''));
    const links = brand.redirect_links || {};
    setBrandForm({
      ...EMPTY_BRAND_FORM,
      name: brand.name || '',
      website_url: brand.website_url || '',
      logo_url: brand.logo_url || '',
      support_email: brand.support_email || '',
      support_phone: brand.support_phone || '',
      whatsapp_number: brand.whatsapp_number || '',
      whatsapp_username: brand.whatsapp_username || '',
      support_page_url: brand.support_page_url || '',
      facebook_page_url: brand.facebook_page_url || '',
      telegram_number: brand.telegram_number || '',
      telegram_username: brand.telegram_username || '',
      allow_telegram: Boolean(links.allow_telegram),
      allow_tally: Boolean(links.allow_tally),
      allow_facebook: Boolean(links.allow_facebook),
      allow_drive: Boolean(links.allow_drive),
      allow_whatsapp: Boolean(links.allow_whatsapp),
      allow_youtube: Boolean(links.allow_youtube),
      personal_api: Boolean(brand.personal_api),
      merchant_api: Boolean(brand.merchant_api),
      international_api: Boolean(brand.international_api),
      verify_trx_id: Boolean(links.verify_trx_id),
      verify_phone: Boolean(links.verify_phone),
    });
    setShowModal(true);
    setCheckingDomainLock(true);
    resolveBrandConnectedDomain(brand)
      .then((domain) => setEditingConnectedDomain(domain))
      .finally(() => setCheckingDomainLock(false));
  }

  async function handleSave() {
    const trimmedName = brandForm.name.trim();
    if (!trimmedName) {
      showToast('Please enter a Brand Name.', 'error');
      return;
    }
    const duplicate = brands.some(
      (b) => b.name.trim().toLowerCase() === trimmedName.toLowerCase() && String(b.id) !== String(editingId || ''),
    );
    if (duplicate) {
      showToast('A brand with this name already exists.', 'error');
      return;
    }
    if (brandForm.personal_api && !brandForm.verify_trx_id && !brandForm.verify_phone) {
      showToast('Please select at least one verification method for Personal MFS.', 'error');
      return;
    }
    if (
      editingId
      && editingConnectedDomain
      && normalizeBrandUrl(brandForm.website_url) !== normalizeBrandUrl(editingOriginalUrl)
    ) {
      showToast('Disconnect the custom domain in My Site → Custom Domain before changing the primary URL.', 'error');
      return;
    }

    const payload = {
      name: trimmedName,
      website_url: brandForm.website_url.trim(),
      logo_url: brandForm.logo_url,
      support_email: brandForm.support_email.trim(),
      support_phone: brandForm.support_phone.trim(),
      whatsapp_number: brandForm.whatsapp_number.trim(),
      whatsapp_username: brandForm.whatsapp_username.trim(),
      support_page_url: brandForm.support_page_url.trim(),
      facebook_page_url: brandForm.facebook_page_url.trim(),
      telegram_number: brandForm.telegram_number.trim(),
      telegram_username: brandForm.telegram_username.trim(),
      personal_api: Boolean(brandForm.personal_api),
      merchant_api: Boolean(brandForm.merchant_api),
      international_api: Boolean(brandForm.international_api),
      redirect_links: {
        allow_telegram: brandForm.allow_telegram,
        allow_tally: brandForm.allow_tally,
        allow_facebook: brandForm.allow_facebook,
        allow_drive: brandForm.allow_drive,
        verify_trx_id: brandForm.personal_api ? brandForm.verify_trx_id : false,
        verify_phone: brandForm.personal_api ? brandForm.verify_phone : false,
        merchant_api: brandForm.merchant_api,
        personal_api: brandForm.personal_api,
        international_api: brandForm.international_api,
      },
    };

    setIsSaving(true);
    const isUpdate = Boolean(editingId);
    try {
      const response = await fetch(isUpdate ? `/api/brands/${encodeURIComponent(editingId)}` : '/api/brands', {
        method: isUpdate ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!isUpdate && (result.brand?.id || result.brand?.request_id)) setBrands((prev) => [...prev, result.brand]);
        throw new Error(result.message || 'Unable to save Brand.');
      }
      const savedBrand = result.brand;
      if (!savedBrand || (isUpdate ? !savedBrand.id : !(savedBrand.id || savedBrand.request_id))) {
        throw new Error('The server returned an invalid Brand response.');
      }
      setBrands((prev) => isUpdate
        ? prev.map((item) => (String(item.id) === String(editingId) ? savedBrand : item))
        : [...prev, savedBrand]);
      if (isUpdate) {
        showToast('Brand updated.', 'success');
      } else if (savedBrand.status === 'completed' && savedBrand.id) {
        showToast('Brand created successfully!', 'success');
      } else {
        showToast('Creating your brand…', 'success');
      }
      setShowModal(false);
      setEditingId(null);
    } catch (error) {
      showToast(error.message || 'Unable to save Brand.', 'error');
    } finally {
      setIsSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || isDeleting) return;
    if (deleteConnectedDomain) {
      showToast('Disconnect the custom domain in My Site → Custom Domain before deleting this brand.', 'error');
      return;
    }
    const targetId = deleteTarget.id ? String(deleteTarget.id) : '';
    const targetRequestId = deleteTarget.request_id ? String(deleteTarget.request_id) : '';
    const endpoint = targetId
      ? `/api/brands/${encodeURIComponent(targetId)}`
      : targetRequestId
        ? `/api/brands/requests/${encodeURIComponent(targetRequestId)}`
        : '';
    if (!endpoint) {
      showToast('Unable to identify this Brand for deletion.', 'error');
      return;
    }

    setIsDeleting(true);
    try {
      const response = await fetch(endpoint, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-requested-with': 'fetch' },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result?.ok) {
        throw new Error(result?.message || 'Unable to delete Brand.');
      }
      setBrands((prev) => prev.filter((item) => {
        if (targetId && item.id) return String(item.id) !== targetId;
        if (targetRequestId && item.request_id) return String(item.request_id) !== targetRequestId;
        return item !== deleteTarget;
      }));
      if (targetId) {
        onDeleteBrandCleanup?.(targetId);
      }
      setDeleteTarget(null);
      setActiveDropdown(null);
      showToast('Brand deleted successfully.', 'success');
    } catch (error) {
      showToast(error?.message || 'Unable to delete Brand.', 'error');
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleCopyApiKey(apiKey) {
    if (!apiKey) {
      showToast('Not found!', 'error');
      return;
    }
    const ok = await copyToClipboard(apiKey);
    showToast(ok ? 'Copied!' : 'Failed to copy!', ok ? 'success' : 'error');
  }

  return (
    <div className="ms-container ms-full">
      <div className="ms-header-row">
        <h2 className="ms-heading-xl">My Brands</h2>
        <button type="button" className="ms-btn ms-btn-blue" onClick={openCreate} disabled={hasBrandOperation}>
          <Plus size={18} />
          Add New Brand
        </button>
      </div>

      <div className="ms-note-amber" role="note" dir={guideDir}>
        <h3>
          {brands.length === 0
            ? t('brand.createFirstTitle', 'Create a Brand before starting services')
            : t('brand.rulesTitle', 'Brand & service rules')}
        </h3>
        <p>
          {brands.length === 0
            ? t('brand.createFirstDesc', 'Create a Brand first. Your purchased services, devices, and settings are managed under that Brand.')
            : t('brand.multiRulesDesc', 'Each Brand operates independently. Purchase services from Service & Billing for the Brand you want to activate.')}
        </p>
        <p>
          {tGuide(
            'Brand তৈরি করার পর Service & Billing থেকে সার্ভিস কিনুন; কেনা সার্ভিসটি এই Brand-এর জন্য চালু হবে। চাইলে একাধিক Brand তৈরি করতে পারবেন।',
            'After creating a Brand, purchase services from Service & Billing to activate them for that Brand. You can create multiple Brands.',
          )}
        </p>
      </div>

      <div className="ms-note-amber" role="note">
        <h3>
          <BellRing size={18} /> Service Alert Telegram
        </h3>
        <p>
          Status:{' '}
          <strong>
            {alertStatus
              ? (alertStatus.connected ? alertStatus.status_text : 'Not connected')
              : (alertLoading ? 'Checking…' : 'Not connected')}
          </strong>
        </p>
        <p dir={guideDir}>{t('brand.alertNote', ALERT_NOTE)}</p>
        <p>
          Service expiry (7 / 3 / 1 day), low-stock and order alerts are delivered in this order:
          this connected Telegram account, then your Telegram login account, then your email address.
        </p>
        <button
          type="button"
          className="ms-btn ms-btn-blue"
          onClick={connectAlertTelegram}
          disabled={alertConnecting}
        >
          {alertConnecting
            ? <Loader2 size={16} className="ms-spin" />
            : (alertStatus?.connected ? <Send size={16} /> : <BellRing size={16} />)}
          {alertStatus?.connected ? 'Change Telegram' : 'Connect Telegram for Service Alert'}
        </button>
      </div>

      {brandNotice?.message && (
        <div
          className={`ms-brand-banner ${brandNotice.type === 'error' ? 'error' : 'success'}`}
          role={brandNotice.type === 'error' ? 'alert' : 'status'}
        >
          <span className="ms-brand-banner-main">
            {brandNotice.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
            <span>{brandNotice.message}</span>
          </span>
          <button type="button" onClick={() => clearBrandNotice?.()} aria-label="Dismiss status message">
            <X size={16} />
          </button>
        </div>
      )}

      {processingBrands.length > 0 && (
        <div className="ms-brand-pending-card" role="status" aria-live="polite">
          <div className="ms-brand-pending-head">
            <Loader2 size={18} className="ms-spin" />
            <span>Setting up {processingBrands[0]?.name || 'your brand'}</span>
          </div>
          <div className="ms-brand-pending-steps">
            <div className={`ms-brand-step ${pendingStep >= 1 ? 'active' : ''}`}>
              {pendingStep > 1
                ? <CheckCircle2 size={16} />
                : <Loader2 size={16} className="ms-spin" />}
              <span>Checking your brand name for conflicts…</span>
            </div>
            <div className={`ms-brand-step ${pendingStep >= 2 ? 'active' : ''}`}>
              {pendingStep >= 2
                ? <Loader2 size={16} className="ms-spin" />
                : <Clock size={16} />}
              <span>Creating your brand…</span>
            </div>
          </div>
          <div className="ms-brand-pulse-bar" aria-hidden="true">
            <div className="ms-brand-pulse-fill" />
          </div>
        </div>
      )}

      {failedBrands.length > 0 && !brandNotice?.message && (
        <div className="ms-brand-banner error" role="alert">
          <span className="ms-brand-banner-main">
            <AlertCircle size={18} />
            <span>
              {failedBrands[0]?.error || `Could not create "${failedBrands[0]?.name || 'your brand'}". Please try again.`}
            </span>
          </span>
        </div>
      )}

      <div className="ms-card-table">
        <div className="ms-table-scroll ms-min-table">
          <table className="ms-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Brand Name</th>
                <th>Brand Key/API Key (For Website)</th>
                <th>Status</th>
                <th className="ms-align-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {brands.length === 0 ? (
                <tr>
                  <td colSpan={5} className="ms-table-empty">
                    No brands created yet. Click &ldquo;Add New Brand&rdquo; to get started.
                  </td>
                </tr>
              ) : (
                brands.map((brand, index) => {
                  const rowKey = getBrandRowKey(brand, index);
                  return (
                  <tr key={rowKey} className={brand.status === 'processing' ? 'ms-opacity-dim' : ''}>
                    <td className="ms-muted-text">{index + 1}</td>
                    <td>
                      <div className="ms-brand-cell">
                        {brand.logo_url ? (
                          <img src={brand.logo_url} alt={brand.name} className="ms-brand-logo" />
                        ) : (
                          <div className="ms-brand-logo-fallback">
                            {brand.name ? brand.name.charAt(0).toUpperCase() : 'B'}
                          </div>
                        )}
                        <div className="ms-brand-meta">
                          <strong>{brand.name}</strong>
                          <small className="ms-muted-text">
                            SN {brand.serial || '—'} · Unique Code {brand.brand_unique_code || '—'} · v{brand.version || 1}
                          </small>
                          {brand.status === 'failed' && brand.error && (
                            <small className="ms-brand-row-error" role="alert">
                              <AlertCircle size={13} />
                              <span>{brand.error}</span>
                            </small>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="ms-api-cell">
                        <span className="ms-mono-mask">***************</span>
                        <button
                          type="button"
                          className="ms-icon-btn"
                          title="Copy API Key"
                          onClick={() => handleCopyApiKey(brand.api_key)}
                        >
                          <Copy size={16} />
                        </button>
                      </div>
                    </td>
                    <td>
                      <span
                        title={brand.status === 'failed' && brand.error ? brand.error : undefined}
                        className={`ms-status-pill ${
                          brand.status === 'processing'
                            ? 'processing'
                            : brand.status === 'failed'
                              ? 'failed'
                              : 'completed'
                        }`}
                      >
                        {brand.status === 'processing' && <Clock size={14} className="ms-spin" />}
                        {brand.status === 'processing'
                          ? 'Processing'
                          : brand.status === 'failed'
                            ? 'Failed'
                            : 'Completed'}
                      </span>
                    </td>
                    <td className="ms-align-right ms-action-cell">
                      <button
                        type="button"
                        ref={(el) => {
                          if (el) triggerRefs.current.set(rowKey, el);
                          else triggerRefs.current.delete(rowKey);
                        }}
                        disabled={brand.status === 'processing'}
                        className="ms-icon-btn"
                        aria-label={`Actions for ${brand.name}`}
                        aria-expanded={activeDropdown?.key === rowKey}
                        aria-haspopup="menu"
                        onClick={(event) => toggleDropdown(event, brand, rowKey)}
                      >
                        <MoreVertical size={18} />
                      </button>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="ms-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ms-modal-panel ms-modal-lg">
            <div className="ms-modal-head">
              <h2>
                <Save size={19} className="ms-text-blue" />
                {editingId ? 'Update Brand' : 'Add a New Brand'}
              </h2>
              <button type="button" className="ms-icon-btn" onClick={() => setShowModal(false)} aria-label="Close">
                <X size={22} />
              </button>
            </div>

            <div className="ms-modal-body">
              <div className="ms-brand-form-grid">
                <div className="ms-form-col">
                  <h3 className="ms-section-subhead">Basic Information</h3>
                  <label className="ms-field">
                    <span>
                      Brand Name <em className="ms-req">*</em>
                    </span>
                    <input
                      type="text"
                      value={brandForm.name}
                      onChange={(e) => setBrandForm({ ...brandForm, name: e.target.value })}
                      placeholder="e.g., My Store"
                    />
                  </label>
                  <label className="ms-field">
                    <span>Primary Website URL</span>
                    <input
                      type="text"
                      value={brandForm.website_url}
                      disabled={Boolean(editingId && editingConnectedDomain)}
                      onChange={(e) => setBrandForm({ ...brandForm, website_url: e.target.value })}
                      placeholder="e.g. https://yourwebsite.com"
                    />
                    {editingId && editingConnectedDomain && (
                      <small style={{ color: '#f59e0b', display: 'block', marginTop: '6px' }}>
                        Locked while custom domain <strong>{editingConnectedDomain}</strong> is connected. Disconnect it in <strong>My Site → Custom Domain</strong> before changing this URL.
                      </small>
                    )}
                  </label>
                  <div className="ms-field">
                    <span>Platform Links (Allow Delivery Options)</span>
                    <div className="ms-checkbox-list">
                      <label className="ms-check-row">
                        <input
                          type="checkbox"
                          checked={brandForm.allow_telegram}
                          onChange={(e) => setBrandForm({ ...brandForm, allow_telegram: e.target.checked })}
                        />
                        <span>Telegram</span>
                        <code>t.me</code>
                      </label>
                      <label className="ms-check-row">
                        <input
                          type="checkbox"
                          checked={brandForm.allow_tally}
                          onChange={(e) => setBrandForm({ ...brandForm, allow_tally: e.target.checked })}
                        />
                        <span>Tally Forms</span>
                        <code>tally.so</code>
                      </label>
                      <label className="ms-check-row">
                        <input
                          type="checkbox"
                          checked={brandForm.allow_facebook}
                          onChange={(e) => setBrandForm({ ...brandForm, allow_facebook: e.target.checked })}
                        />
                        <span>Facebook</span>
                        <code>facebook.com</code>
                      </label>
                      <label className="ms-check-row">
                        <input
                          type="checkbox"
                          checked={brandForm.allow_drive}
                          onChange={(e) => setBrandForm({ ...brandForm, allow_drive: e.target.checked })}
                        />
                        <span>Google Drive</span>
                        <code>drive.google.com</code>
                      </label>
                      <small className="ms-hint-text">
                        Select the platforms you want to allow for payment links under this brand.
                      </small>
                    </div>
                  </div>
                  <div className="ms-field">
                    <span>Brand Logo URL or Upload</span>
                    <div className="ms-inline-input">
                      <input
                        type="text"
                        value={brandForm.logo_url}
                        onChange={(e) => setBrandForm({ ...brandForm, logo_url: e.target.value })}
                        placeholder="Paste image URL or click upload"
                      />
                      <input
                        type="file"
                        ref={logoInputRef}
                        accept="image/jpeg,image/png,image/webp"
                        hidden
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onloadend = () => {
                            setBrandForm((prev) => ({ ...prev, logo_url: String(reader.result || '') }));
                          };
                          reader.readAsDataURL(file);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        className="ms-btn ms-btn-teal"
                        onClick={() => logoInputRef.current?.click()}
                      >
                        <Upload size={15} /> Upload File
                      </button>
                    </div>
                    {brandForm.logo_url && (
                      <div className="ms-logo-preview">
                        <img src={brandForm.logo_url} alt="Logo preview" />
                        <span>Logo selected</span>
                        <button
                          type="button"
                          className="ms-link-danger"
                          onClick={() => setBrandForm({ ...brandForm, logo_url: '' })}
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="ms-form-col ms-col-span-2">
                  <h3 className="ms-section-subhead">Contact Details</h3>
                  <div className="ms-two-col-grid">
                    <label className="ms-field">
                      <span>Support Email</span>
                      <input
                        type="email"
                        value={brandForm.support_email}
                        onChange={(e) => setBrandForm({ ...brandForm, support_email: e.target.value })}
                        placeholder="support@example.com"
                      />
                    </label>
                    <label className="ms-field">
                      <span>Support Phone</span>
                      <input
                        type="tel"
                        className="ms-mono"
                        value={brandForm.support_phone}
                        onChange={(e) => setBrandForm({ ...brandForm, support_phone: e.target.value })}
                        placeholder="+8801XXXXXXXXX"
                      />
                    </label>
                    <label className="ms-field">
                      <span>WhatsApp Number</span>
                      <input
                        type="tel"
                        className="ms-mono"
                        value={brandForm.whatsapp_number}
                        onChange={(e) => setBrandForm({ ...brandForm, whatsapp_number: e.target.value })}
                        placeholder="+8801XXXXXXXXX (optional)"
                      />
                    </label>
                    <label className="ms-field">
                      <span>WhatsApp Username</span>
                      <input
                        type="text"
                        value={brandForm.whatsapp_username}
                        onChange={(e) => setBrandForm({ ...brandForm, whatsapp_username: e.target.value })}
                        placeholder="Username (optional)"
                      />
                    </label>
                    <label className="ms-field">
                      <span>Support Page Link</span>
                      <input
                        type="url"
                        value={brandForm.support_page_url}
                        onChange={(e) => setBrandForm({ ...brandForm, support_page_url: e.target.value })}
                        placeholder="https://example.com/support"
                      />
                    </label>
                    <label className="ms-field">
                      <span>Facebook Page Link</span>
                      <input
                        type="url"
                        value={brandForm.facebook_page_url}
                        onChange={(e) => setBrandForm({ ...brandForm, facebook_page_url: e.target.value })}
                        placeholder="https://facebook.com/yourpage"
                      />
                    </label>
                    <label className="ms-field">
                      <span>Telegram Number</span>
                      <input
                        type="tel"
                        className="ms-mono"
                        value={brandForm.telegram_number}
                        onChange={(e) => setBrandForm({ ...brandForm, telegram_number: e.target.value })}
                        placeholder="+8801XXXXXXXXX (optional)"
                      />
                    </label>
                    <label className="ms-field">
                      <span>Telegram Username</span>
                      <input
                        type="text"
                        value={brandForm.telegram_username}
                        onChange={(e) => setBrandForm({ ...brandForm, telegram_username: e.target.value })}
                        placeholder="@support_username (optional)"
                      />
                    </label>
                  </div>
                  <small dir={guideDir} className="ms-hint-text">
                    {tGuide(
                      'WhatsApp/Telegram-এর ক্ষেত্রে number, username—যেকোনো একটি বা দুটোই দিতে পারবেন।',
                      'For WhatsApp/Telegram, provide a phone number, a username, or both.',
                    )}
                  </small>
                </div>
              </div>

              <div className="ms-divider-block">
                <div className="ms-subhead-flex">
                  <h3 className="ms-section-subhead ms-no-border">Payment &amp; Theme Settings</h3>
                  <ChevronDown size={19} className="ms-text-blue" />
                </div>

                <div className="ms-subhead-meta">
                  <h4>API Gateway Selection</h4>
                  <span>Optional (Select as needed)</span>
                </div>
                <p dir={guideDir} className="ms-hint-text ms-mb-sm">
                  {tGuide(
                    'Brand তৈরি করতে Gateway নির্বাচন বাধ্যতামূলক নয়। তবে Payment Gateway ব্যবহার করতে চাইলে যে Gateway ব্যবহার করবেন, সেটি এখান থেকে select করে প্রয়োজনীয় configuration সম্পন্ন করতে হবে।',
                    'Selecting a gateway is optional when creating a Brand. To accept payments, select and configure the gateway you want to use.',
                  )}
                </p>

                <div className="ms-three-col-grid">
                  <button
                    type="button"
                    className={`ms-gateway-toggle purple ${brandForm.personal_api ? 'active' : ''}`}
                    onClick={() =>
                      setBrandForm((prev) => {
                        const next = !prev.personal_api;
                        return {
                          ...prev,
                          personal_api: next,
                          ...(next && !prev.verify_trx_id && !prev.verify_phone
                            ? { verify_trx_id: false, verify_phone: true }
                            : {}),
                        };
                      })
                    }
                  >
                    <div className="ms-gt-top">
                      <span className="ms-gt-title">
                        <CheckCircle2 size={16} /> Personal MFS
                      </span>
                      <span className="ms-gt-state">{brandForm.personal_api ? 'ON' : 'OFF'}</span>
                    </div>
                    <small>Android MFS Forwarder</small>
                  </button>

                  <button
                    type="button"
                    className={`ms-gateway-toggle emerald ${brandForm.merchant_api ? 'active' : ''}`}
                    onClick={() => setBrandForm({ ...brandForm, merchant_api: !brandForm.merchant_api })}
                  >
                    <div className="ms-gt-top">
                      <span className="ms-gt-title">
                        <CheckCircle2 size={16} /> Local Gateway
                      </span>
                      <span className="ms-gt-state">{brandForm.merchant_api ? 'ON' : 'OFF'}</span>
                    </div>
                    <small>bKash/Nagad PGW</small>
                  </button>

                  <button
                    type="button"
                    className={`ms-gateway-toggle blue ${brandForm.international_api ? 'active' : ''}`}
                    onClick={() => setBrandForm({ ...brandForm, international_api: !brandForm.international_api })}
                  >
                    <div className="ms-gt-top">
                      <span className="ms-gt-title">
                        <CheckCircle2 size={16} /> International Gateway
                      </span>
                      <span className="ms-gt-state">{brandForm.international_api ? 'ON' : 'OFF'}</span>
                    </div>
                    <small>Stripe/PayPal/Global Cards</small>
                  </button>
                </div>

                {brandForm.personal_api && (
                  <div className="ms-verify-box">
                    <div className="ms-subhead-meta">
                      <div>
                        <h4>Verification Methods</h4>
                        <small dir={guideDir} className="ms-hint-text">
                          {tGuide(
                            'যেকোনো একটি বা দুটোই নির্বাচন করতে পারবেন; তবে Personal MFS চালু থাকলে অন্তত একটি verification method tick থাকতে হবে।',
                            'Choose one or both options; when Personal MFS is enabled, at least one verification method must remain checked.',
                          )}
                        </small>
                      </div>
                      <span className="ms-info-chip">
                        <Info size={13} /> Info
                      </span>
                    </div>
                    <div className="ms-two-col-grid">
                      <button
                        type="button"
                        className={`ms-verify-card ${brandForm.verify_trx_id ? 'active' : ''}`}
                        onClick={() => setBrandForm((prev) => ({ ...prev, verify_trx_id: !prev.verify_trx_id }))}
                      >
                        <div className="ms-gt-top">
                          <strong>Transaction ID (24 Hours Window)</strong>
                          <span className="ms-gt-state">{brandForm.verify_trx_id ? 'Selected' : 'Off'}</span>
                        </div>
                        <small>Customer inputs TrxID. System matches SMS received within 24 hours.</small>
                      </button>
                      <button
                        type="button"
                        className={`ms-verify-card ${brandForm.verify_phone ? 'active' : ''}`}
                        onClick={() => setBrandForm((prev) => ({ ...prev, verify_phone: !prev.verify_phone }))}
                      >
                        <div className="ms-gt-top">
                          <strong>Phone Number (10 Min Live Session)</strong>
                          <span className="ms-gt-state">{brandForm.verify_phone ? 'Selected' : 'Off'}</span>
                        </div>
                        <small>10-minute real-time live session. Auto-verifies SMS sent from sender phone.</small>
                      </button>
                    </div>
                  </div>
                )}

                <div className="ms-theme-block">
                  <span className="ms-field-label">Theme</span>
                  <span className="ms-demo-link">
                    <Info size={13} /> View Demo Themes
                  </span>
                  <select value="professional" disabled className="ms-select-half">
                    <option value="professional">Professional</option>
                  </select>
                  <small className="ms-hint-text">Professional theme is used for this Brand.</small>
                </div>
              </div>
            </div>

            <div className="ms-modal-foot">
              <button type="button" className="ms-btn ms-btn-slate" onClick={() => setShowModal(false)} disabled={isSaving}>
                Cancel
              </button>
              <button type="button" className="ms-btn ms-btn-blue" onClick={handleSave} disabled={isSaving}>
                <Save size={16} /> {isSaving ? 'Saving...' : editingId ? 'Update Brand' : 'Save Brand'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="ms-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ms-modal-panel ms-modal-sm">
            <div className="ms-modal-body">
              <h3 className="ms-danger-title">⚠️ Danger Zone</h3>
              <p className="ms-muted-md">
                Are you sure you want to delete brand <strong>{deleteTarget.name}</strong>? Associated webhooks will also be removed.
              </p>
              {deleteConnectedDomain && (
                <p style={{ color: '#f59e0b', marginTop: '10px', fontSize: '13px' }}>
                  Deletion locked: custom domain <strong>{deleteConnectedDomain}</strong> is connected. Disconnect it in <strong>My Site → Custom Domain</strong> before deleting this brand.
                </p>
              )}
            </div>
            <div className="ms-modal-foot">
              <button
                type="button"
                className="ms-btn ms-btn-slate"
                disabled={isDeleting}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteConnectedDomain('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ms-btn ms-btn-danger"
                disabled={isDeleting || checkingDomainLock || Boolean(deleteConnectedDomain)}
                onClick={confirmDelete}
              >
                {isDeleting ? (
                  <>
                    <Loader2 size={15} className="ms-spin" /> Deleting...
                  </>
                ) : (
                  'Delete Brand'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {activeDropdown && typeof document !== 'undefined' && createPortal(
        <div
          ref={dropdownRef}
          className="ms-dropdown-menu"
          role="menu"
          style={{ top: `${activeDropdown.top}px`, left: `${activeDropdown.left}px` }}
        >
          <button
            type="button"
            role="menuitem"
            disabled={activeDropdown.brand.status === 'processing'}
            onClick={() => openEdit(activeDropdown.brand)}
          >
            <Edit size={15} /> Edit Brand Settings
          </button>
          <button
            type="button"
            role="menuitem"
            className="danger"
            disabled={activeDropdown.brand.status === 'processing'}
            onClick={() => {
              const target = activeDropdown.brand;
              setDeleteTarget(target);
              setDeleteConnectedDomain(normalizeBrandUrl(target?.custom_domain || target?.hostname || ''));
              setActiveDropdown(null);
              setCheckingDomainLock(true);
              resolveBrandConnectedDomain(target)
                .then((domain) => setDeleteConnectedDomain(domain))
                .finally(() => setCheckingDomainLock(false));
            }}
          >
            <Trash2 size={15} /> Delete Brand
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
