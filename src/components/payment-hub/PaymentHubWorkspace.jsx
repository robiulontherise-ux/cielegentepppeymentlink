import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import GatewaySettings from './GatewaySettings';
import PaymentLinks from './PaymentLinks';
import Invoices from './Invoices';
import TeleSalesAccessPanel from './TeleSalesAccessPanel';
import TeleSalesSelfServiceDashboard from './TeleSalesSelfServiceDashboard';
import TeacherAccessPanel from './TeacherAccessPanel';
import InfluencerDashboard from './InfluencerDashboard';
import SuperAdminPanel from './SuperAdminPanel';
import DigitalService from './DigitalServiceTelegram';
import FullCodService from './FullCodService';
import CourierService from './CourierService';
import NotificationsSettings from './NotificationsSettings';
import TransactionsTab from './TransactionsTab';
import AnalyticsTab from './AnalyticsTab';
import { setPaymentHubUser } from './uiBridge';
import { fetchAccessMe, fetchMyTeleSalesAccess } from './accessClient';
import { pickReadyBrandId } from '../../lib/brandSelection';
import { createDefaultPeriodFilter, getLocalTimeZone } from './transactionStats';
import { REVOKED_MESSAGE, resolveTeleSalesRoute } from './telesalesViewModel';
import './payment-hub.css';

export default function PaymentHubWorkspace({
  activeSubSection = '',
  roleView = '',
  teleSalesGrant = null,
  user,
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
}) {
  const userEmail = user?.email || '';
  const [toast, setToast] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [confirmInput, setConfirmInput] = useState('');
  const [confirmCheckbox, setConfirmCheckbox] = useState(false);
  const [telesalesRoute, setTelesalesRoute] = useState({ status: 'idle', view: 'loading', access: null, brandId: '', accessVersion: 0 });
  const timeZone = useMemo(() => getLocalTimeZone(), []);
  const [periodFilter, setPeriodFilter] = useState(() => createDefaultPeriodFilter(timeZone));

  // Sync active user context for localDataClient
  useEffect(() => {
    setPaymentHubUser(user);
  }, [user, activeSubSection]);

  // Role-aware Tele Sales Access routing (management vs self-service vs access-denied).
  useEffect(() => {
    if (activeSubSection !== 'Tele Sales Access') return undefined;
    let cancelled = false;
    const readyBrandId = pickReadyBrandId(brands, selectedBrandId);
    setTelesalesRoute((prev) => (prev.status === 'ready' && prev.brandId === readyBrandId ? prev : {
      status: 'loading',
      view: 'loading',
      access: null,
      brandId: readyBrandId,
      accessVersion: 0,
    }));
    (async () => {
      const meResult = await fetchAccessMe();
      const meData = meResult.ok ? meResult.data : {};
      const roleKey = String(meData?.role?.role || '').trim().toLowerCase();
      let accessResult = null;
      if (readyBrandId && roleKey !== 'super_admin' && roleKey !== 'teacher' && roleKey !== 'influencer') {
        accessResult = await fetchMyTeleSalesAccess(readyBrandId);
      }
      if (cancelled) return;
      const resolved = resolveTeleSalesRoute({ meData, accessResult });
      setTelesalesRoute({
        status: 'ready',
        view: resolved.view,
        access: resolved.access,
        brandId: readyBrandId,
        accessVersion: Number(accessResult?.data?.access_version || meData?.access_version || 0),
      });
    })();
    return () => { cancelled = true; };
  }, [activeSubSection, brands, selectedBrandId, userEmail]);

  // Listen for toast notifications dispatched by any Payment Hub tab
  useEffect(() => {
    let timerId = null;
    const handleToast = (event) => {
      const detail = event.detail || {};
      const id = Date.now();
      setToast({ id, msg: detail.msg || '', type: detail.type || 'success' });
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        setToast((current) => (current && current.id === id ? null : current));
      }, 3200);
    };
    window.addEventListener('ph-toast', handleToast);
    return () => {
      window.removeEventListener('ph-toast', handleToast);
      if (timerId) window.clearTimeout(timerId);
    };
  }, []);

  // Listen for custom confirmation dialogs (replaces window.confirm cleanly)
  useEffect(() => {
    const handleShowConfirm = (event) => {
      const options = event.detail;
      setConfirmInput('');
      setConfirmCheckbox(
        typeof options === 'object' && options?.defaultCheckbox ? Boolean(options.defaultCheckbox) : false,
      );
      setConfirmDialog(options);
    };
    window.addEventListener('show-confirm', handleShowConfirm);
    return () => window.removeEventListener('show-confirm', handleShowConfirm);
  }, []);

  function closeConfirm(result) {
    setConfirmDialog(null);
    setConfirmInput('');
    setConfirmCheckbox(false);
    window.dispatchEvent(new CustomEvent('confirm-response', { detail: result }));
  }

  const confirmOptions = typeof confirmDialog === 'object' && confirmDialog ? confirmDialog : null;
  const requireTypeText = confirmOptions?.requireType || '';
  const confirmReady = !requireTypeText || confirmInput.trim().toLowerCase() === requireTypeText.toLowerCase();

  let content = null;
  if (roleView === 'admin') {
    content = <SuperAdminPanel />;
  } else if (roleView === 'influencer') {
    content = <InfluencerDashboard />;
  } else if (roleView === 'teacher') {
    content = (
      <TeacherAccessPanel
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (roleView === 'telesales') {
    content = (
      <TeleSalesSelfServiceDashboard
        brands={brands}
        user={user}
        initialBrandId={teleSalesGrant?.brandId || ''}
        initialAccess={teleSalesGrant?.access || null}
        initialAccessVersion={teleSalesGrant?.accessVersion || 0}
      />
    );
  } else if (activeSubSection === 'Gateway Settings') {
    content = (
      <GatewaySettings
        brands={brands}
        isAdmin={false}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Payment Links') {
    content = <PaymentLinks brands={brands} />;
  } else if (activeSubSection === 'Invoices') {
    content = (
      <Invoices
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Tele Sales Access') {
    if (telesalesRoute.status !== 'ready') {
      content = (
        <div className="mt-6 flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/60 p-6 text-sm text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
          Checking TeleSales access…
        </div>
      );
    } else if (telesalesRoute.view === 'manager') {
      content = (
        <TeleSalesAccessPanel
          brands={brands}
          userId={user?.id || userEmail || 'local-owner'}
          selectedBrandId={selectedBrandId}
          setSelectedBrandId={setSelectedBrandId}
        />
      );
    } else if (telesalesRoute.view === 'telesales') {
      content = (
        <TeleSalesSelfServiceDashboard
          brands={brands}
          user={user}
          initialBrandId={telesalesRoute.brandId}
          initialAccess={telesalesRoute.access}
          initialAccessVersion={telesalesRoute.accessVersion}
        />
      );
    } else {
      content = (
        <div
          role="alert"
          className="mt-6 flex items-start gap-3 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-6 text-sm text-rose-200"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-bold text-white">
              {telesalesRoute.view === 'revoked' ? REVOKED_MESSAGE : 'Access denied'}
            </p>
            <p className="mt-1 text-slate-300">
              {telesalesRoute.view === 'revoked'
                ? 'Please contact the brand owner or Super Admin to restore access.'
                : 'Your account does not have Tele Sales access for this brand.'}
            </p>
          </div>
        </div>
      );
    }
  } else if (activeSubSection === 'Teacher Access') {
    content = (
      <TeacherAccessPanel
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Digital Service') {
    content = (
      <DigitalService
        brands={brands}
        user={user}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Full COD Service') {
    content = (
      <FullCodService
        brands={brands}
        user={user}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Courier Service') {
    content = (
      <CourierService
        brands={brands}
        user={user}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Notifications' || activeSubSection === 'SMS + WhatsApp Service') {
    content = (
      <NotificationsSettings
        user={user}
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
      />
    );
  } else if (activeSubSection === 'Transactions') {
    content = (
      <TransactionsTab
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        periodFilter={periodFilter}
        setPeriodFilter={setPeriodFilter}
        timeZone={timeZone}
      />
    );
  } else if (activeSubSection === 'Transaction Analysis' || activeSubSection === 'Analytics') {
    content = (
      <AnalyticsTab
        brands={brands}
        selectedBrandId={selectedBrandId}
        setSelectedBrandId={setSelectedBrandId}
        periodFilter={periodFilter}
        setPeriodFilter={setPeriodFilter}
        timeZone={timeZone}
      />
    );
  }

  const ariaLabel = roleView
    ? ({ admin: 'Admin', influencer: 'Influencer', teacher: 'Teacher', telesales: 'TeleSales' }[roleView] || roleView)
    : activeSubSection;

  return (
    <section className="profile-content ph-scope" aria-label={ariaLabel}>
      {content}

      {confirmDialog && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-6 max-w-md w-full shadow-2xl">
            <h3 className="text-xl font-bold text-red-400 mb-3 flex items-center gap-2">
              ⚠️ Danger Zone
            </h3>
            <p className="text-slate-300 text-sm mb-5">
              {typeof confirmDialog === 'string' ? confirmDialog : confirmDialog.msg}
            </p>

            {confirmOptions?.checkboxLabel && (
              <label className="flex items-center gap-3 mb-5 p-3 bg-red-500/10 border border-red-500/20 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmCheckbox}
                  onChange={(e) => setConfirmCheckbox(e.target.checked)}
                />
                <span className="text-xs text-red-200">{confirmOptions.checkboxLabel}</span>
              </label>
            )}

            {requireTypeText && (
              <div className="mb-5">
                <label className="block text-xs text-slate-400 mb-2">
                  Type <strong className="text-red-400">{requireTypeText}</strong> to confirm:
                </label>
                <input
                  type="text"
                  value={confirmInput}
                  onChange={(e) => setConfirmInput(e.target.value)}
                  placeholder={requireTypeText}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white"
                />
              </div>
            )}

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
                disabled={!confirmReady}
                onClick={() =>
                  closeConfirm(
                    confirmOptions?.checkboxLabel
                      ? { confirmed: true, checked: confirmCheckbox }
                      : true,
                  )
                }
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold cursor-pointer border-0 disabled:opacity-50 disabled:cursor-not-allowed"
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
            border: `1px solid ${toast.type === 'error' ? 'rgba(244, 63, 94, 0.5)' : 'rgba(16, 185, 129, 0.5)'}`,
            color: toast.type === 'error' ? '#fda4af' : '#6ee7b7',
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
