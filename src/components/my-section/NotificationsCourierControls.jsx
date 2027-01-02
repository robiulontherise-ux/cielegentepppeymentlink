import { useCallback, useEffect, useState } from 'react';
import { Bell, Lock, Mail, MessageCircle, RefreshCw, Send, Truck } from 'lucide-react';
import { payApi } from '../../lib/sectionApi';
import { fetchBillingServices } from './billingClient';
import { showToast } from '../payment-hub/uiBridge';

export const LOCK_GUIDANCE_TEXT = 'Activate / add credits in Service & Billing to turn this ON.';
export const COURIER_PHYSICAL_ONLY_NOTE = 'Courses and digital items are excluded — Courier automation only runs for physical e-commerce products based on product_type.';

function isServiceEntryActive(entry, brandGrant) {
  if (!entry && !brandGrant) return false;
  const state = String(entry?.state || '').trim().toLowerCase();
  if (state === 'disabled') return false;
  const isFreeGrant = Boolean(brandGrant?.is_free || Number(brandGrant?.discount_pct) >= 100);
  if (isFreeGrant) return true;
  if (state === 'active' || state === 'expiring_soon' || state === 'lifetime') return true;
  if (entry?.status === 'on' && state !== 'expired' && state !== 'paused') return true;
  return false;
}

function parseCreditBalance(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const nested = payload.credits;
  if (nested && typeof nested === 'object') {
    const val = Number(nested.credits);
    return Number.isFinite(val) ? val : null;
  }
  const direct = Number(nested);
  return Number.isFinite(direct) ? direct : null;
}

export function useAutomationEligibility({ brandCode = '', serviceStates = [] } = {}) {
  const [loading, setLoading] = useState(false);
  const [services, setServices] = useState([]);
  const [brandGrant, setBrandGrant] = useState(null);
  const [creditsBalance, setCreditsBalance] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [servicesRes, creditsRes] = await Promise.all([
        fetchBillingServices(brandCode).catch(() => null),
        brandCode
          ? fetch(`/api/ai/credits?brand=${encodeURIComponent(brandCode)}`, {
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          })
            .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
            .catch(() => null)
          : Promise.resolve(null),
      ]);
      if (servicesRes?.ok && Array.isArray(servicesRes.data?.services)) {
        setServices(servicesRes.data.services);
        setBrandGrant(servicesRes.data?.brand_grant || null);
      } else {
        setServices([]);
        setBrandGrant(null);
      }
      setCreditsBalance(parseCreditBalance(creditsRes));
    } finally {
      setLoading(false);
    }
  }, [brandCode]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const effectiveServices = services.length > 0 ? services : (Array.isArray(serviceStates) ? serviceStates : []);
  const findService = (serviceId) => effectiveServices.find(
    (item) => String(item?.id || item?.service_id || '').trim().toLowerCase() === serviceId,
  ) || null;

  const hasCredits = creditsBalance !== null && creditsBalance > 0;
  const buildGate = (serviceId) => {
    const entry = findService(serviceId);
    const active = isServiceEntryActive(entry, brandGrant);
    const canEnable = active && hasCredits;
    return {
      loading,
      active,
      credits: creditsBalance,
      hasCredits,
      canEnable,
      state: String(entry?.state || (active ? 'active' : 'expired')),
    };
  };

  return {
    loading,
    creditsBalance,
    refresh,
    notifications: buildGate('notifications'),
    courier: buildGate('courier'),
  };
}

export default function NotificationsCourierControls({
  brandId = '',
  brandCode = '',
  brand = null,
  serviceStates = [],
  onUpdated,
}) {
  const [settings, setSettings] = useState(null);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingKey, setSavingKey] = useState('');
  const [courierFlags, setCourierFlags] = useState({
    fullCod: Boolean(brand?.auto_courier_on_full_cod),
    advance: Boolean(brand?.auto_courier_on_advance),
    prepaid: Boolean(brand?.auto_courier_on_prepaid),
  });

  const eligibility = useAutomationEligibility({ brandCode, serviceStates });

  const loadState = useCallback(async () => {
    if (!brandId) {
      setSettings(null);
      setCourierFlags({ fullCod: false, advance: false, prepaid: false });
      return;
    }
    setLoadingSettings(true);
    try {
      const [notifyRes, gatewaysRes] = await Promise.all([
        payApi.getNotifications(brandId).catch(() => null),
        payApi.getGateways(brandId).catch(() => null),
      ]);
      if (notifyRes && typeof notifyRes === 'object') {
        setSettings(notifyRes);
      }
      const liveBrand = gatewaysRes?.brand || brand || null;
      if (liveBrand && typeof liveBrand === 'object') {
        setCourierFlags({
          fullCod: liveBrand.auto_courier_on_full_cod === true,
          advance: liveBrand.auto_courier_on_advance === true,
          prepaid: liveBrand.auto_courier_on_prepaid === true,
        });
      }
    } finally {
      setLoadingSettings(false);
    }
  }, [brandId, brand]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const notifyEmail = settings?.order_notification_email === true;
  const notifyWhatsapp = settings?.whatsapp_notifications_enabled === true;
  const notifyTelegram = settings?.order_notification_telegram === true;
  const courierOn = courierFlags.fullCod || courierFlags.advance || courierFlags.prepaid;

  async function toggleNotificationChannel(field, label) {
    if (!brandId) {
      showToast('Select a brand first.', 'error');
      return;
    }
    const current = Boolean(settings?.[field]);
    const nextValue = !current;
    if (nextValue && !eligibility.notifications.canEnable) {
      showToast(LOCK_GUIDANCE_TEXT, 'error');
      return;
    }
    setSavingKey(field);
    try {
      const payload = {
        ...(settings || {}),
        [field]: nextValue,
        whatsapp_enabled: false,
        fallback_to_sms: false,
        international_sms_enabled: false,
      };
      const saved = await payApi.saveNotifications(brandId, payload);
      setSettings(saved || payload);
      showToast(`${label} notifications turned ${nextValue ? 'ON' : 'OFF'}.`, 'success');
      if (typeof onUpdated === 'function') onUpdated();
    } catch (error) {
      showToast(error?.message || `Unable to update ${label} notifications.`, 'error');
    } finally {
      setSavingKey('');
    }
  }

  async function toggleCourierAutomation() {
    if (!brandId) {
      showToast('Select a brand first.', 'error');
      return;
    }
    const nextValue = !courierOn;
    if (nextValue && !eligibility.courier.canEnable) {
      showToast(LOCK_GUIDANCE_TEXT, 'error');
      return;
    }
    setSavingKey('courier');
    try {
      const patch = {
        auto_courier_on_full_cod: nextValue,
        auto_courier_on_advance: nextValue,
        auto_courier_on_prepaid: nextValue,
      };
      await payApi.saveBrandSettings(brandId, patch);
      setCourierFlags({
        fullCod: nextValue,
        advance: nextValue,
        prepaid: nextValue,
      });
      showToast(`Courier automation turned ${nextValue ? 'ON' : 'OFF'}.`, 'success');
      if (typeof onUpdated === 'function') onUpdated();
    } catch (error) {
      showToast(error?.message || 'Unable to update courier automation.', 'error');
    } finally {
      setSavingKey('');
    }
  }

  const notifyChannels = [
    {
      field: 'order_notification_email',
      label: 'Email',
      checked: notifyEmail,
      Icon: Mail,
    },
    {
      field: 'whatsapp_notifications_enabled',
      label: 'WhatsApp',
      checked: notifyWhatsapp,
      Icon: MessageCircle,
    },
    {
      field: 'order_notification_telegram',
      label: 'Telegram',
      checked: notifyTelegram,
      Icon: Send,
    },
  ];

  const notifyLocked = !eligibility.notifications.canEnable;
  const courierLocked = !eligibility.courier.canEnable;

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/35">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
        <h4 className="m-0 text-sm font-bold text-sky-200">Notifications &amp; Courier</h4>
        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          {eligibility.creditsBalance !== null && (
            <span>
              Credits: <strong className={eligibility.creditsBalance > 0 ? 'text-emerald-300' : 'text-amber-300'}>
                {Number(eligibility.creditsBalance).toLocaleString()}
              </strong>
            </span>
          )}
          <button
            type="button"
            onClick={() => { void eligibility.refresh(); void loadState(); }}
            disabled={loadingSettings || eligibility.loading}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${(loadingSettings || eligibility.loading) ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
        {/* Notifications Card */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 text-sky-300">
                <Bell className="h-4 w-4" />
              </span>
              <span className="text-sm font-bold text-white">Notifications</span>
            </div>
            <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${
              !notifyLocked
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
            }`}>
              {eligibility.loading ? 'Checking…' : (!notifyLocked ? 'Ready' : 'Locked')}
            </span>
          </div>

          <div className="space-y-2">
            {notifyChannels.map(({ field, label, checked, Icon }) => {
              const disabled = !brandId || savingKey === field || (!checked && notifyLocked);
              return (
                <label
                  key={field}
                  className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs transition-colors ${
                    checked
                      ? 'border-sky-400/50 bg-sky-500/10 text-white'
                      : 'border-slate-800 bg-slate-900/50 text-slate-300'
                  } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-slate-600'}`}
                >
                  <span className="flex items-center gap-2 font-semibold">
                    <Icon className="h-3.5 w-3.5 text-sky-300" />
                    {label}
                  </span>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => void toggleNotificationChannel(field, label)}
                    className="h-4 w-4 accent-sky-400 disabled:cursor-not-allowed"
                  />
                </label>
              );
            })}
          </div>

          {notifyLocked && (
            <p className="m-0 flex items-start gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-200">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{LOCK_GUIDANCE_TEXT}</span>
            </p>
          )}
        </div>

        {/* Courier Automation Card */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 text-emerald-300">
                <Truck className="h-4 w-4" />
              </span>
              <span className="text-sm font-bold text-white">Courier Automation</span>
            </div>
            <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${
              !courierLocked
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
            }`}>
              {eligibility.loading ? 'Checking…' : (!courierLocked ? 'Ready' : 'Locked')}
            </span>
          </div>

          <label
            className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-xs transition-colors ${
              courierOn
                ? 'border-emerald-400/50 bg-emerald-500/10 text-white'
                : 'border-slate-800 bg-slate-900/50 text-slate-300'
            } ${(!brandId || savingKey === 'courier' || (!courierOn && courierLocked)) ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-slate-600'}`}
          >
            <span className="font-semibold">
              Auto-book physical orders ({courierOn ? 'ON' : 'OFF'})
            </span>
            <input
              type="checkbox"
              checked={courierOn}
              disabled={!brandId || savingKey === 'courier' || (!courierOn && courierLocked)}
              onChange={() => void toggleCourierAutomation()}
              className="h-4 w-4 accent-emerald-400 disabled:cursor-not-allowed"
            />
          </label>

          {courierLocked && (
            <p className="m-0 flex items-start gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-200">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{LOCK_GUIDANCE_TEXT}</span>
            </p>
          )}

          <p className="m-0 text-[11px] leading-relaxed text-slate-400">
            Courses and digital items are excluded — Courier automation only runs for physical e-commerce products based on{' '}
            <code className="rounded bg-slate-900 px-1 py-0.5 text-slate-200">product_type</code>.
          </p>
        </div>
      </div>
    </div>
  );
}
