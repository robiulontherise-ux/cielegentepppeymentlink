import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, CreditCard, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import {
  billingUrl,
  createServiceInvoice,
  fetchBillingPricing,
  fetchBillingServices,
} from '../my-section/billingClient';
import { formatBdt, formatUsd, roundPlainBdt, bdtToUsd } from '../../lib/pricingCatalog.js';
import { showToast } from './uiBridge';

function formatExpiry(iso) {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Date(parsed).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function statusMeta(state, isFreeGrant) {
  if (state === 'disabled') {
    return {
      label: 'Disabled',
      badge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
      panel: 'border-rose-500/30 bg-rose-500/5',
      Icon: XCircle,
    };
  }
  if (isFreeGrant || state === 'lifetime') {
    return {
      label: isFreeGrant ? 'Free Grant' : 'Lifetime',
      badge: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
      panel: 'border-cyan-500/25 bg-cyan-500/5',
      Icon: ShieldCheck,
    };
  }
  if (state === 'expiring_soon') {
    return {
      label: 'Expiring Soon',
      badge: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
      panel: 'border-amber-500/30 bg-amber-500/5',
      Icon: AlertTriangle,
    };
  }
  if (state === 'active') {
    return {
      label: 'Active',
      badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
      panel: 'border-emerald-500/25 bg-emerald-500/5',
      Icon: CheckCircle2,
    };
  }
  return {
    label: 'Expired',
    badge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
    panel: 'border-rose-500/25 bg-rose-500/5',
    Icon: Clock,
  };
}

export default function ServiceSubscriptionStrip({
  serviceId,
  title,
  brandCode = '',
  inactiveNote = '',
  className = '',
}) {
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [serviceEntry, setServiceEntry] = useState(null);
  const [pricingEntry, setPricingEntry] = useState(null);
  const [brandGrant, setBrandGrant] = useState(null);
  const [payNotice, setPayNotice] = useState(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const [servicesRes, pricingRes] = await Promise.all([
        fetchBillingServices(brandCode),
        fetchBillingPricing(),
      ]);
      if (servicesRes?.ok && Array.isArray(servicesRes.data?.services)) {
        const found = servicesRes.data.services.find((s) => s.id === serviceId) || null;
        setServiceEntry(found);
        setBrandGrant(servicesRes.data?.brand_grant || null);
      }
      if (pricingRes?.ok && Array.isArray(pricingRes.data?.services)) {
        const found = pricingRes.data.services.find((s) => s.id === serviceId) || null;
        setPricingEntry(found);
      }
    } catch {
      // Keep UI calm and fall back to default state display.
    } finally {
      setLoading(false);
    }
  }, [serviceId, brandCode]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const rawState = serviceEntry?.state
    || (pricingEntry?.global_enabled === false ? 'disabled' : 'expired');
  const isGlobalDisabled = pricingEntry?.global_enabled === false || rawState === 'disabled';
  const isFreeGrant = Boolean(brandGrant?.is_free || Number(brandGrant?.discount_pct) >= 100);
  const hasDiscountGrant = !isFreeGrant && Number(brandGrant?.discount_pct) > 0;
  const displayState = isGlobalDisabled ? 'disabled' : (isFreeGrant ? 'lifetime' : rawState);
  const meta = statusMeta(displayState, isFreeGrant);
  const StatusIcon = meta.Icon;

  const baseBdt = roundPlainBdt(pricingEntry?.price ?? serviceEntry?.price ?? 250);
  const baseUsd = Number(pricingEntry?.price_usd ?? serviceEntry?.price_usd ?? bdtToUsd(baseBdt));
  const discountPct = hasDiscountGrant ? Number(brandGrant.discount_pct) : 0;
  const effectiveBdt = isFreeGrant ? 0 : roundPlainBdt(baseBdt * (1 - discountPct / 100));
  const effectiveUsd = isFreeGrant ? 0 : Number((baseUsd * (1 - discountPct / 100)).toFixed(2));
  const expiresAt = serviceEntry?.expires_at || '';
  const daysLeft = serviceEntry?.days_left;

  async function handlePayMonthly() {
    if (isGlobalDisabled) {
      showToast('This service is currently paused globally.', 'error');
      return;
    }
    setPaying(true);
    setPayNotice(null);
    try {
      const result = await createServiceInvoice([serviceId], '', { brand_code: brandCode || undefined });
      if (!result?.ok) {
        const msg = result?.data?.error === 'service_disabled'
          ? 'This service is currently paused globally and cannot be purchased right now.'
          : (result?.data?.message || result?.data?.error || 'Could not create the monthly invoice.');
        setPayNotice({ type: 'error', text: msg });
        showToast(msg, 'error');
        return;
      }
      const invoice = result.data?.invoice || {};
      const payPath = result.data?.pay_url || invoice.pay_url || '';
      if (Number(invoice.amount ?? 1) === 0 || String(invoice.status || '').toLowerCase() === 'paid') {
        setPayNotice({ type: 'success', text: `${title} activated with your grant.` });
        showToast(`${title} activated!`, 'success');
        await loadState();
        return;
      }
      if (payPath) {
        const target = billingUrl(payPath);
        setPayNotice({
          type: 'link',
          text: `Invoice ${invoice.invoice_no || ''} created — complete payment to activate.`,
          url: target,
        });
        showToast(`Invoice created for ${title}.`, 'success');
      }
    } catch (error) {
      const msg = error?.message || 'Could not start monthly payment.';
      setPayNotice({ type: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      setPaying(false);
    }
  }

  return (
    <div className={`rounded-2xl border p-4 ${meta.panel} ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-white">{title}</span>
            <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase ${meta.badge}`}>
              <StatusIcon className="h-3 w-3" />
              {loading ? 'Checking…' : meta.label}
            </span>
            {hasDiscountGrant && (
              <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-semibold text-cyan-200">
                {discountPct}% Brand Discount
              </span>
            )}
          </div>
          <p className="text-xs text-slate-300">
            {isGlobalDisabled
              ? 'This service is temporarily paused globally. Existing history remains readable.'
              : isFreeGrant
                ? 'Active via Free Grant (৳0 / lifetime).'
                : (
                  <>
                    Monthly price:{' '}
                    <strong className="text-white">
                      {effectiveBdt <= 0 ? 'FREE' : `${formatBdt(effectiveBdt)} (${formatUsd(effectiveUsd)})`}
                    </strong>
                    {' · '}
                    Expires: <strong className="text-white">{formatExpiry(expiresAt)}</strong>
                    {typeof daysLeft === 'number' && daysLeft > 0 ? ` (${daysLeft} day${daysLeft === 1 ? '' : 's'} left)` : ''}
                  </>
                )}
          </p>
          {!isGlobalDisabled && displayState === 'expired' && inactiveNote && (
            <p className="text-[11px] text-amber-200/90">{inactiveNote}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handlePayMonthly()}
          disabled={paying || loading || isGlobalDisabled}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {paying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}
          {isFreeGrant ? 'Grant Active' : (paying ? 'Preparing…' : 'Pay Monthly / Renew Now')}
        </button>
      </div>
      {payNotice && (
        <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
          payNotice.type === 'error'
            ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
        }`}>
          <span>{payNotice.text}</span>
          {payNotice.url && (
            <a
              href={payNotice.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md bg-emerald-600 px-3 py-1 font-bold text-white hover:bg-emerald-500"
            >
              Open Payment Page
            </a>
          )}
        </div>
      )}
    </div>
  );
}
