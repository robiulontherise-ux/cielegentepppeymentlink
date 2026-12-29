import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, X, AlertCircle } from 'lucide-react';
import DashboardTab from './DashboardTab';
import BrandTab from './BrandTab';
import ServiceBillingTab from './ServiceBillingTab';
import WebhookSettingsTab from './WebhookSettingsTab';
import AppsTab from './AppsTab';
import WordPressPluginTab from './WordPressPluginTab';
import DocumentationDocsTab from './DocumentationDocsTab';
import { createInitialWorkspaceState } from './shared';
import './my-section.css';

function getStorageKey(userEmail) {
  const safe = (userEmail || 'guest').trim().toLowerCase();
  return `sa_my_section_v1:${safe}`;
}

function loadState(userEmail) {
  const fallback = createInitialWorkspaceState(userEmail);
  try {
    const raw = window.localStorage.getItem(getStorageKey(userEmail));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      ...fallback,
      ...parsed,
      brands: [],
      forwarderSettings: {
        ...fallback.forwarderSettings,
        ...(parsed.forwarderSettings || {}),
      },
    };
  } catch {
    return fallback;
  }
}

export default function MySectionWorkspace({
  activeSubSection,
  user,
  brands = [],
  setBrands,
  selectedBrandId = '',
  setSelectedBrandId,
  refreshBrands,
  brandNotice = null,
  clearBrandNotice,
}) {
  const userEmail = user?.email || '';
  const [state, setState] = useState(() => loadState(userEmail));
  const [toast, setToast] = useState(null);

  useEffect(() => {
    setState(loadState(userEmail));
  }, [userEmail]);

  useEffect(() => {
    try {
      window.localStorage.setItem(getStorageKey(userEmail), JSON.stringify({ ...state, brands: [] }));
    } catch {
      // Ignore storage quota errors
    }
  }, [state, userEmail]);

  const showToast = useCallback((message, type = 'success') => {
    const id = Date.now();
    setToast({ id, message, type });
    window.setTimeout(() => {
      setToast((current) => (current && current.id === id ? null : current));
    }, 3500);
  }, []);

  useEffect(() => {
    if (!brandNotice?.message) return;
    showToast(brandNotice.message, brandNotice.type || 'success');
  }, [brandNotice, showToast]);

  const setWebhooks = useCallback((updater) => {
    setState((prev) => ({
      ...prev,
      webhooks: typeof updater === 'function' ? updater(prev.webhooks) : updater,
    }));
  }, []);

  const setDevices = useCallback((updater) => {
    setState((prev) => ({
      ...prev,
      devices: typeof updater === 'function' ? updater(prev.devices) : updater,
    }));
  }, []);

  const setHmacSecret = useCallback((nextSecret) => {
    setState((prev) => ({ ...prev, hmacSecret: nextSecret }));
  }, []);

  const setSelectedFeatureIds = useCallback((updater) => {
    setState((prev) => ({
      ...prev,
      selectedFeatureIds: typeof updater === 'function' ? updater(prev.selectedFeatureIds) : updater,
    }));
  }, []);

  const setPricingMode = useCallback((mode) => {
    setState((prev) => ({ ...prev, pricingMode: mode }));
  }, []);

  const setIsYearly = useCallback((value) => {
    setState((prev) => ({ ...prev, isYearly: value }));
  }, []);

  const handleAddFund = useCallback((amount) => {
    setState((prev) => ({ ...prev, walletBalance: (Number(prev.walletBalance) || 0) + amount }));
  }, []);

  const handleDeleteBrandCleanup = useCallback((brandId) => {
    setState((prev) => ({
      ...prev,
      webhooks: prev.webhooks.filter((w) => String(w.brand_id) !== String(brandId)),
    }));
  }, []);

  let content = null;
  if (activeSubSection === 'Dashboard') {
    content = (
      <DashboardTab
        devices={state.devices}
        gatewayNumbers={state.gatewayNumbers}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Brand') {
    content = (
      <BrandTab
        brands={brands}
        setBrands={setBrands}
        refreshBrands={refreshBrands}
        brandNotice={brandNotice}
        clearBrandNotice={clearBrandNotice}
        onDeleteBrandCleanup={handleDeleteBrandCleanup}
        showToast={showToast}
      />
    );
  } else if (activeSubSection === 'Service & Billing') {
    content = (
      <ServiceBillingTab
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        walletBalance={state.walletBalance}
        onAddFund={handleAddFund}
        selectedFeatureIds={state.selectedFeatureIds}
        setSelectedFeatureIds={setSelectedFeatureIds}
        pricingMode={state.pricingMode}
        setPricingMode={setPricingMode}
        isYearly={state.isYearly}
        setIsYearly={setIsYearly}
        showToast={showToast}
      />
    );
  } else if (activeSubSection === 'Webhook Settings') {
    content = (
      <WebhookSettingsTab
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        webhooks={state.webhooks}
        setWebhooks={setWebhooks}
        showToast={showToast}
      />
    );
  } else if (activeSubSection === 'Apps') {
    content = (
      <AppsTab
        user={user}
        brands={brands}
        devices={state.devices}
        setDevices={setDevices}
        hmacSecret={state.hmacSecret}
        setHmacSecret={setHmacSecret}
        forwarderSettings={state.forwarderSettings}
        showToast={showToast}
      />
    );
  } else if (activeSubSection === 'WordPress Plugin') {
    content = <WordPressPluginTab showToast={showToast} />;
  } else if (activeSubSection === 'Documentation Docs') {
    content = <DocumentationDocsTab showToast={showToast} />;
  }

  return (
    <section className="profile-content ms-workspace" aria-label={activeSubSection}>
      {content}
      {toast && (
        <div className={`ms-toast ${toast.type}`} role="status" aria-live="polite">
          {toast.type === 'error' ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
          <span>{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <X size={15} />
          </button>
        </div>
      )}
    </section>
  );
}
