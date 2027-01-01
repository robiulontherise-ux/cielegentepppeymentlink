import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import WebsiteBuilderHub from './WebsiteBuilderHub';
import CustomDomainBuy from './CustomDomainBuy';
import IntegrateCustomDomain from './IntegrateCustomDomain';
import ServerSideTrackingSettings from './ServerSideTrackingSettings';
import WebCustomAgent from './WebCustomAgent';
import SocialCustomAgent from './SocialCustomAgent';
import MetaAdsControl from './MetaAdsControl';
import WebChatHistory from './WebChatHistory';
import { setSiteSectionUser } from './siteBridge';
import '../payment-hub/payment-hub.css';
import './my-site.css';

export default function MySiteWorkspace({
  activeSubSection,
  user,
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  setBrands,
  refreshBrands,
  onOpenSocialCapiBilling,
}) {
  const [toast, setToast] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);

  // Ensure active user stays synced across Dashboard sections
  useEffect(() => {
    setSiteSectionUser(user);
  }, [user, activeSubSection]);

  // Listen for toast notifications dispatched by any My Site tab
  useEffect(() => {
    let timerId = null;
    const handleToast = (event) => {
      const detail = event.detail || {};
      const id = Date.now();
      setToast({ id, msg: detail.msg || '', type: detail.type || 'success' });
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        setToast((current) => (current && current.id === id ? null : current));
      }, 3400);
    };
    window.addEventListener('ph-toast', handleToast);
    return () => {
      window.removeEventListener('ph-toast', handleToast);
      if (timerId) window.clearTimeout(timerId);
    };
  }, []);

  // Listen for in-app confirm dialogs (replaces native window.confirm)
  useEffect(() => {
    const handleShowConfirm = (event) => {
      setConfirmDialog(event.detail);
    };
    window.addEventListener('show-confirm', handleShowConfirm);
    return () => window.removeEventListener('show-confirm', handleShowConfirm);
  }, []);

  function closeConfirm(result) {
    setConfirmDialog(null);
    window.dispatchEvent(new CustomEvent('confirm-response', { detail: result }));
  }

  let content = null;
  if (activeSubSection === 'Custom Domain Buy') {
    content = <CustomDomainBuy user={user} brands={brands} />;
  } else if (activeSubSection === 'Integrate Custom Domain') {
    content = (
      <IntegrateCustomDomain
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        setBrands={setBrands}
        refreshBrands={refreshBrands}
      />
    );
  } else if (activeSubSection === 'Server Side Tracking' || activeSubSection === 'Social CAPI') {
    content = (
      <ServerSideTrackingSettings
        mode={activeSubSection === 'Social CAPI' ? 'social' : 'site'}
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        onOpenSocialCapiBilling={onOpenSocialCapiBilling}
      />
    );
  } else if (activeSubSection === 'Web Custom Agent') {
    content = (
      <WebCustomAgent
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Social Custom Agent') {
    content = (
      <SocialCustomAgent
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Web Chat History') {
    content = (
      <WebChatHistory
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Meta Ads Control') {
    content = (
      <MetaAdsControl
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else {
    content = (
      <WebsiteBuilderHub
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        setBrands={setBrands}
        refreshBrands={refreshBrands}
      />
    );
  }

  return (
    <section className="profile-content ph-scope ms-scope" aria-label={activeSubSection || 'Website Builder'}>
      {content}

      {confirmDialog && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-6 max-w-md w-full shadow-2xl">
            <h3 className="text-xl font-bold text-red-400 mb-3 flex items-center gap-2">
              Confirm Action
            </h3>
            <p className="text-slate-300 text-sm mb-5">
              {typeof confirmDialog === 'string' ? confirmDialog : confirmDialog.msg}
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-bold cursor-pointer border-0"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => closeConfirm(true)}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold cursor-pointer border-0"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            right: '1.25rem',
            bottom: '1.25rem',
            zIndex: 1500,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.55rem',
            padding: '0.75rem 1rem',
            borderRadius: '0.75rem',
            fontSize: '0.85rem',
            fontWeight: 600,
            boxShadow: '0 18px 40px rgba(0, 0, 0, 0.45)',
            background: '#0f172a',
            border: `1px solid ${toast.type === 'error' ? 'rgba(244, 63, 94, 0.5)' : toast.type === 'info' ? 'rgba(56, 189, 248, 0.5)' : 'rgba(16, 185, 129, 0.5)'}`,
            color: toast.type === 'error' ? '#fda4af' : toast.type === 'info' ? '#7dd3fc' : '#6ee7b7',
          }}
        >
          {toast.type === 'error' ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
          <span>{toast.msg}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            style={{ background: 'transparent', border: 0, color: 'inherit', cursor: 'pointer', display: 'inline-flex', padding: '0.1rem' }}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </section>
  );
}
