import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import {
  fetchBillingPricing,
  fetchBillingServices,
} from '../my-section/billingClient';
import { formatBdt, formatUsd, roundPlainBdt, bdtToUsd } from '../../lib/pricingCatalog.js';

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
  creditBalance = null,
  className = '',
}) {
  const [loading, setLoading] = useState(true);
  const [serviceEntry, setServiceEntry] = useState(null);
  const [pricingEntry, setPricingEntry] = useState(null);
  const [brandGrant, setBrandGrant] = useState(null);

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
  const includedCredits = Number(pricingEntry?.included_credits ?? serviceEntry?.included_credits ?? 0);
  const billingHref = `/dashboard?section=my&tab=billing&service=${encodeURIComponent(serviceId || '')}`;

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
            {typeof creditBalance === 'number' && Number.isFinite(creditBalance) && (
              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                creditBalance > 0
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}>
                Credits: {creditBalance.toLocaleString('en-US')}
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
                    Monthly plan:{' '}
                    <strong className="text-white">
                      {effectiveBdt <= 0 ? 'FREE' : `${formatBdt(effectiveBdt)} (${formatUsd(effectiveUsd)})`}
                    </strong>
                    {includedCredits > 0 ? ` · ${includedCredits.toLocaleString('en-US')} credits / 30 days` : ''}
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
        <a
          href={billingHref}
          className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/20"
        >
          Manage in Service &amp; Billing
          <ArrowRight className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  );
}
