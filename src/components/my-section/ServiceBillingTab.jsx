import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CreditCard,
  Globe,
  Layers,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import EdTechMediaPricing from '../EdTechMediaPricing.jsx';
import {
  PLATFORM_SERVICES,
  SOCIAL_AGENT_PLANS,
  USD_TO_BDT,
  bdtToUsd,
  formatBdt,
  formatUsd,
  roundPlainBdt,
  usdToBdt,
} from '../../lib/pricingCatalog.js';
import {
  billingUrl,
  cancelBillingInvoice,
  createServiceInvoice,
  fetchBillingInvoices,
  fetchBillingPricing,
  fetchBillingServices,
} from './billingClient';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';

const SERVICE_ICONS = {
  social_bot_base: <Bot size={18} className="ms-text-indigo" />,
  digital_social_base: <Sparkles size={18} className="ms-text-indigo" />,
  order_mode_full_cod: <ShieldCheck size={18} className="ms-text-emerald" />,
  order_mode_payment_link: <CreditCard size={18} className="ms-text-emerald" />,
  social_capi: <TrendingUp size={18} className="ms-text-cyan" />,
  extra_channel: <Layers size={18} className="ms-text-blue" />,
  extra_ai_credits_3k: <Zap size={18} className="ms-text-amber" />,
  ai_ad_guard: <ShieldCheck size={18} className="ms-text-amber" />,
  site_payment: <CreditCard size={18} className="ms-text-emerald" />,
  web_ai_agent_widget: <Bot size={18} className="ms-text-purple" />,
  cname_edge_cache: <Globe size={18} className="ms-text-blue" />,
  site_capi: <TrendingUp size={18} className="ms-text-cyan" />,
};

const CATEGORY_ADDONS = {
  ecommerce: {
    baseId: 'social_bot_base',
    orderModeIds: ['order_mode_full_cod', 'order_mode_payment_link'],
    socialAddonIds: ['social_capi', 'extra_channel', 'extra_ai_credits_3k', 'ai_ad_guard'],
    siteAddonIds: ['site_payment', 'web_ai_agent_widget', 'cname_edge_cache', 'site_capi'],
  },
  digital: {
    baseId: 'digital_social_base',
    orderModeIds: [],
    socialAddonIds: ['social_capi', 'extra_channel', 'extra_ai_credits_3k', 'ai_ad_guard'],
    siteAddonIds: ['site_payment', 'web_ai_agent_widget', 'cname_edge_cache', 'site_capi'],
  },
};

const SERVICE_COPY = {
  social_bot_base: '১টি free channel, ৩,০০০ AI reply credits ও smart product catalog',
  digital_social_base: '১টি free channel, ৩,০০০ credits, catalog ও Telegram one-time link',
  order_mode_full_cod: 'শুধু নাম-ঠিকানা নিয়ে Full COD order নেওয়া',
  order_mode_payment_link: 'Advance / delivery charge + Full COD এবং Buyer Protection',
  social_capi: 'Paid purchase event server-side পাঠায় (CNAME লাগে না)',
  extra_channel: 'FB, IG বা Telegram-এর অতিরিক্ত channel',
  extra_ai_credits_3k: 'প্রতি pack-এ অতিরিক্ত ৩,০০০ AI reply credits',
  ai_ad_guard: '৬-ঘণ্টা অন্তর ads audit ও Telegram সতর্কবার্তা',
  site_payment: 'Payment Link বা API, Personal MFS ও local gateway flow',
  web_ai_agent_widget: 'No-Code সাইট ও Custom Website-এ embeddable AI chat widget',
  cname_edge_cache: 'Custom domain caching ও দ্রুত page load',
  site_capi: 'Website purchase server-side tracking (CNAME Edge Cache আবশ্যক)',
};

function formatDate(iso) {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Date(parsed).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function resolveDualPrice(rawAmount, currency = 'BDT', priceUsdHint = undefined, priceBdtHint = undefined) {
  const curr = String(currency || 'BDT').toUpperCase();
  const num = Number(rawAmount) || 0;
  const hasUsdHint = priceUsdHint !== undefined && priceUsdHint !== null && Number.isFinite(Number(priceUsdHint));
  const hasBdtHint = priceBdtHint !== undefined && priceBdtHint !== null && Number.isFinite(Number(priceBdtHint));
  if (hasUsdHint && hasBdtHint) {
    return {
      usd: Math.max(0, Number(priceUsdHint)),
      bdt: roundPlainBdt(priceBdtHint),
    };
  }
  if (curr === 'USD') {
    const usd = Math.max(0, num);
    return { usd, bdt: usdToBdt(usd) };
  }
  const bdt = roundPlainBdt(num);
  return { usd: bdtToUsd(bdt), bdt };
}

function formatDualPrice(itemOrAmount, currency = 'BDT', priceUsdHint = undefined, priceBdtHint = undefined) {
  const isObj = itemOrAmount && typeof itemOrAmount === 'object';
  const dual = isObj
    ? resolveDualPrice(itemOrAmount.price, itemOrAmount.currency, itemOrAmount.priceUsd, itemOrAmount.priceBdt)
    : resolveDualPrice(itemOrAmount, currency, priceUsdHint, priceBdtHint);
  if (dual.bdt <= 0 && dual.usd <= 0) return 'FREE (৳0 / $0.00)';
  return `${formatBdt(dual.bdt)} (${formatUsd(dual.usd)})`;
}

function priceInBdt(amount, currency, priceBdtHint = undefined) {
  if (priceBdtHint !== undefined && priceBdtHint !== null && Number.isFinite(Number(priceBdtHint))) {
    return roundPlainBdt(priceBdtHint);
  }
  const num = Number(amount) || 0;
  return String(currency || 'BDT').toUpperCase() === 'USD' ? usdToBdt(num) : roundPlainBdt(num);
}

function priceInUsd(amount, currency, priceUsdHint = undefined) {
  if (priceUsdHint !== undefined && priceUsdHint !== null && Number.isFinite(Number(priceUsdHint))) {
    return Math.max(0, Number(priceUsdHint));
  }
  const num = Number(amount) || 0;
  return String(currency || 'BDT').toUpperCase() === 'USD' ? Math.max(0, num) : bdtToUsd(roundPlainBdt(num));
}

export default function ServiceBillingTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  showToast,
}) {
  const [category, setCategory] = useState('ecommerce');
  const [orderModeId, setOrderModeId] = useState('order_mode_full_cod');
  const [selectedAddonIds, setSelectedAddonIds] = useState([]);
  const [edTechEstimate, setEdTechEstimate] = useState(null);

  const [billingView, setBillingView] = useState('plans');
  const [invoices, setInvoices] = useState([]);
  const [serviceStates, setServiceStates] = useState([]);
  const [serverPricingMap, setServerPricingMap] = useState({});
  const [serverCurrency, setServerCurrency] = useState('BDT');
  const [billingSource, setBillingSource] = useState('');
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState('');
  const [cancellingInvoice, setCancellingInvoice] = useState('');
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [renewingServiceId, setRenewingServiceId] = useState('');

  // Global coupon box (`platform:billing-settings`). OFF = input is never rendered.
  const [showCouponBox, setShowCouponBox] = useState(false);
  const [couponCode, setCouponCode] = useState('');
  const [couponInfo, setCouponInfo] = useState('');

  const loadBilling = useCallback(async () => {
    setBillingLoading(true);
    setBillingError('');
    try {
      const [invoiceResult, serviceResult] = await Promise.all([
        fetchBillingInvoices(100),
        fetchBillingServices(),
      ]);
      if (invoiceResult.ok && invoiceResult.data?.ok) {
        setInvoices(Array.isArray(invoiceResult.data.invoices) ? invoiceResult.data.invoices : []);
      } else if (invoiceResult.status === 401) {
        setBillingError('Sign in again to view your billing status and invoices.');
      } else {
        setBillingError(invoiceResult.data?.message || 'Invoices are unavailable right now.');
      }
      if (serviceResult.ok && serviceResult.data?.ok) {
        setServiceStates(Array.isArray(serviceResult.data.services) ? serviceResult.data.services : []);
        if (serviceResult.data.currency) setServerCurrency(String(serviceResult.data.currency).toUpperCase());
      }
    } catch {
      setBillingError('The billing service is unreachable right now.');
    } finally {
      setBillingLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  useEffect(() => {
    let alive = true;
    fetchBillingPricing()
      .then((result) => {
        if (!alive) return;
        const data = result?.data || {};
        setShowCouponBox(data.show_coupon_box === true);
        if (data.currency) setServerCurrency(String(data.currency).toUpperCase());
        if (data.source) setBillingSource(String(data.source));
        if (Array.isArray(data.services)) {
          const map = {};
          for (const svc of data.services) {
            const id = String(svc?.id || '').trim().toLowerCase();
            if (id) map[id] = svc;
          }
          setServerPricingMap(map);
        }
      })
      .catch(() => {
        if (alive) setShowCouponBox(false);
      });
    return () => { alive = false; };
  }, []);

  const resolvedCatalog = useMemo(() => {
    const map = {};
    for (const def of PLATFORM_SERVICES) {
      const override = serverPricingMap[def.id];
      const hasOverride = Boolean(override && typeof override === 'object');
      const entryCurrency = hasOverride
        ? String(override.currency || serverCurrency || 'BDT').toUpperCase()
        : String(def.currency || 'BDT').toUpperCase();
      const dual = hasOverride
        ? resolveDualPrice(override.price ?? def.price, entryCurrency, override.price_usd, override.price_bdt)
        : resolveDualPrice(def.price, entryCurrency, def.priceUsd, def.price);
      const available = hasOverride ? override.available !== false && override.visible !== false : def.visible !== false;
      map[def.id] = {
        id: def.id,
        name: (hasOverride && override.name) || def.name,
        price: dual.bdt,
        priceBdt: dual.bdt,
        priceUsd: dual.usd,
        available,
        days: hasOverride && Number(override.days) ? Number(override.days) : 30,
        currency: 'BDT',
        sourceCurrency: entryCurrency,
        fromServer: hasOverride,
        description: SERVICE_COPY[def.id] || '',
      };
    }
    return map;
  }, [serverPricingMap, serverCurrency]);

  const activeCategoryConfig = CATEGORY_ADDONS[category] || CATEGORY_ADDONS.ecommerce;
  const activePlanMeta = SOCIAL_AGENT_PLANS[category] || SOCIAL_AGENT_PLANS.ecommerce;

  const selectedServiceItems = useMemo(() => {
    const ids = [activeCategoryConfig.baseId];
    if (activeCategoryConfig.orderModeIds.includes(orderModeId)) {
      ids.push(orderModeId);
    }
    for (const id of selectedAddonIds) {
      if (
        (activeCategoryConfig.socialAddonIds.includes(id) || activeCategoryConfig.siteAddonIds.includes(id))
        && !ids.includes(id)
      ) {
        ids.push(id);
      }
    }
    return ids
      .map((id) => resolvedCatalog[id])
      .filter((item) => item && item.available);
  }, [activeCategoryConfig, orderModeId, selectedAddonIds, resolvedCatalog]);

  const planTotalBdt = useMemo(
    () => roundPlainBdt(selectedServiceItems.reduce((sum, item) => sum + priceInBdt(item.price, item.currency, item.priceBdt), 0)),
    [selectedServiceItems],
  );
  const planTotalUsd = useMemo(
    () => Math.round(selectedServiceItems.reduce((sum, item) => sum + priceInUsd(item.price, item.currency, item.priceUsd), 0) * 100) / 100,
    [selectedServiceItems],
  );
  const mediaMonthlyUsd = edTechEstimate ? Number(edTechEstimate.totalClientUsd) || 0 : 0;
  const mediaMonthlyBdt = edTechEstimate ? usdToBdt(mediaMonthlyUsd) : 0;
  const combinedBdt = planTotalBdt + mediaMonthlyBdt;
  const combinedUsd = Math.round((planTotalUsd + mediaMonthlyUsd) * 100) / 100;

  const activeBrandId = String(selectedBrandId || '');
  const selectedBrand = brands.find((b) => String(b.id) === activeBrandId) || null;
  const scopedServiceStates = useMemo(() => {
    if (activeBrandId && serviceStates.some((s) => s?.brand_id)) {
      return serviceStates.filter((s) => !s?.brand_id || String(s.brand_id) === activeBrandId);
    }
    return serviceStates;
  }, [activeBrandId, serviceStates]);

  // Show real active or previously purchased/expiring subscriptions from GET /api/services.
  const myServices = useMemo(
    () => scopedServiceStates.filter((svc) => svc?.status === 'on' || Boolean(svc?.invoice_no) || svc?.warning === true),
    [scopedServiceStates],
  );
  const expiringServices = useMemo(
    () => myServices.filter((svc) => svc.warning === true),
    [myServices],
  );

  function toggleAddon(serviceId) {
    const item = resolvedCatalog[serviceId];
    if (!item || !item.available) return;
    setSelectedAddonIds((current) => {
      if (current.includes(serviceId)) {
        return current.filter((id) => id !== serviceId);
      }
      // Helpful client-side sync: adding Site CAPI also reminds/selects CNAME Edge Cache.
      if (serviceId === 'site_capi' && !current.includes('cname_edge_cache')) {
        const cnameItem = resolvedCatalog.cname_edge_cache;
        const cnameActive = myServices.some(
          (svc) => (svc.service_id === 'cname_edge_cache' || svc.service_id === 'custom-domain') && svc.status === 'on',
        );
        if (!cnameActive && cnameItem?.available) {
          showToast('Site CAPI requires CNAME Edge Cache — both have been selected.', 'success');
          return [...current, 'cname_edge_cache', 'site_capi'];
        }
      }
      return [...current, serviceId];
    });
  }

  async function submitInvoice(serviceIds, { renewId = '' } = {}) {
    if (renewId) setRenewingServiceId(renewId);
    else setCreatingInvoice(true);
    try {
      const result = await createServiceInvoice(serviceIds, showCouponBox ? couponCode : '');
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to create the invoice.');
      }
      const applied = result.data?.coupon;
      if (applied?.code) {
        setCouponInfo(
          `Coupon ${applied.code}: -৳${Number(applied.discount_amount || 0).toFixed(2)} · payable ৳${Number(applied.net_paid_amount ?? result.data?.invoice?.amount ?? 0).toFixed(2)}`,
        );
      } else {
        setCouponInfo('');
      }
      const payUrl = billingUrl(result.data.pay_url);
      showToast(
        renewId
          ? `Renewal invoice created for ${renewId}. Opening payment page…`
          : edTechEstimate
            ? `Invoice created (${formatBdt(planTotalBdt)} plan; EdTech media quote ${formatBdt(mediaMonthlyBdt)}/mo separate). Opening payment page…`
            : 'Invoice created. Opening the payment page…',
        'success',
      );
      setBillingView('invoices');
      await loadBilling();
      window.open(payUrl, '_blank', 'noopener,noreferrer');
    } catch (error) {
      showToast(error?.message || 'Unable to create the invoice.', 'error');
    } finally {
      setCreatingInvoice(false);
      setRenewingServiceId('');
    }
  }

  function handleRequestPlan() {
    if (!selectedServiceItems.length) {
      showToast('Please select at least one available service first.', 'error');
      return;
    }
    void submitInvoice(selectedServiceItems.map((item) => item.id));
  }

  async function handleCancelInvoice(invoiceNo) {
    setCancellingInvoice(invoiceNo);
    try {
      const result = await cancelBillingInvoice(invoiceNo);
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to cancel this invoice.');
      }
      showToast(`Invoice ${invoiceNo} cancelled.`, 'success');
      await loadBilling();
    } catch (error) {
      showToast(error?.message || 'Unable to cancel this invoice.', 'error');
    } finally {
      setCancellingInvoice('');
    }
  }

  function renderServiceCard(serviceId) {
    const item = resolvedCatalog[serviceId];
    if (!item) return null;
    const selected = item.available && selectedAddonIds.includes(serviceId);
    const displayPrice = formatDualPrice(item);
    return (
      <button
        key={serviceId}
        type="button"
        disabled={!item.available}
        className={`ms-feature-card ${selected ? 'selected' : ''} ${!item.available ? 'disabled' : ''}`}
        onClick={() => toggleAddon(serviceId)}
      >
        <div className="ms-fc-top">
          <div className="ms-fc-title-row">
            <span className="ms-fc-icon">{SERVICE_ICONS[serviceId] || <Zap size={18} />}</span>
            <strong>{item.name}</strong>
          </div>
          <span className={`ms-fc-check ${selected ? 'selected' : ''}`}>✓</span>
        </div>
        <p className="ms-fc-desc">{item.description}</p>
        <p className="ms-fc-price">
          {item.available ? (item.priceBdt === 0 ? 'FREE (৳0 / $0.00)' : `${displayPrice} / ${item.days}d`) : 'Unavailable'}
        </p>
      </button>
    );
  }

  const baseItem = resolvedCatalog[activeCategoryConfig.baseId];

  return (
    <div className="ms-container ms-wide">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h2 className="ms-heading-lg">Service &amp; Billing</h2>
        <div className="ms-mode-pills" role="tablist" aria-label="Billing views">
          <button
            type="button"
            role="tab"
            aria-selected={billingView === 'plans'}
            className={`ms-mode-btn indigo ${billingView === 'plans' ? 'active' : ''}`}
            onClick={() => setBillingView('plans')}
          >
            Plans
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={billingView === 'invoices'}
            className={`ms-mode-btn amber ${billingView === 'invoices' ? 'active' : ''}`}
            onClick={() => {
              setBillingView('invoices');
              loadBilling();
            }}
          >
            <ReceiptText size={15} style={{ marginRight: 6, verticalAlign: '-2px' }} />
            My Invoices
          </button>
        </div>
      </div>

      <div className="ms-block-sm">
        <label className="ms-field">
          <span>Active Brand</span>
          <select
            aria-label="Select Brand"
            className="ms-select-half"
            value={activeBrandId}
            onChange={(e) => setSelectedBrandId?.(e.target.value)}
          >
            <option value="">Select a brand</option>
            {brands.map((b, idx) => (
              <option
                key={brandOptionKey(b, idx)}
                value={brandOptionValue(b)}
                disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
              >
                {brandOptionLabel(b)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {expiringServices.length > 0 && (
        <div
          role="alert"
          style={{
            margin: '10px 0 16px',
            padding: '10px 14px',
            borderRadius: 12,
            border: '1px solid #f59e0b',
            background: 'rgba(245,158,11,0.12)',
            color: '#fbbf24',
            fontSize: 13,
          }}
        >
          <strong>Service expiry warning:</strong>{' '}
          {expiringServices.map((service) => (
            service.status === 'on'
              ? `${service.name} expires in ${service.days_left} day(s)`
              : `${service.name} has expired`
          )).join(' · ')}
          {' '}— click Renew below to keep it active.
        </div>
      )}

      {billingView === 'plans' ? (
        <>
          {/* Real Active Plans / Services from GET /api/services */}
          <div className="ms-billing-top-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
              <div>
                <h3 className="ms-subheading" style={{ marginBottom: 2 }}>My Active Plans &amp; Services</h3>
                <p className="ms-muted-sm">
                  Live subscription status synced directly from the billing service (30-day cycle per service).
                </p>
              </div>
              <button type="button" className="ms-btn ms-btn-slate" onClick={loadBilling} disabled={billingLoading}>
                <RefreshCw size={14} style={{ marginRight: 6, verticalAlign: '-2px' }} />
                {billingLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>

            {billingError && (
              <p role="alert" style={{ marginBottom: 10, color: '#fca5a5', fontSize: 13 }}>{billingError}</p>
            )}

            {billingLoading && myServices.length === 0 ? (
              <p className="ms-muted-sm">Loading active services…</p>
            ) : myServices.length === 0 ? (
              <div
                style={{
                  border: '1px dashed rgba(148,163,184,0.3)',
                  borderRadius: 12,
                  padding: '16px 18px',
                  background: 'rgba(15,23,42,0.45)',
                }}
              >
                <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#e2e8f0' }}>
                  No active services yet
                </p>
                <p className="ms-muted-sm" style={{ marginTop: 4 }}>
                  Pick either <strong>F &amp; E-Commerce</strong> or <strong>Digital &amp; Course (EdTech)</strong> below and click “Request this plan” to activate services for your account.
                </p>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {myServices.map((svc) => {
                  const isActive = svc.status === 'on';
                  const isWarn = svc.warning === true;
                  const badgeColor = !isActive ? '#f87171' : (isWarn ? '#fbbf24' : '#34d399');
                  const badgeLabel = !isActive ? 'Expired / Off' : (isWarn ? `Expiring (${svc.days_left}d)` : `Active (${svc.days_left}d left)`);
                  return (
                    <div
                      key={svc.service_id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                        border: `1px solid ${isWarn ? 'rgba(245,158,11,0.45)' : 'rgba(148,163,184,0.2)'}`,
                        borderRadius: 12,
                        padding: '12px 14px',
                        background: 'rgba(15,23,42,0.55)',
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          {isActive && !isWarn ? (
                            <CheckCircle2 size={15} style={{ color: '#34d399' }} />
                          ) : (
                            <AlertTriangle size={15} style={{ color: badgeColor }} />
                          )}
                          <strong style={{ fontSize: 14, color: '#f8fafc' }}>{svc.name || svc.service_id}</strong>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: badgeColor,
                              border: `1px solid ${badgeColor}`,
                              borderRadius: 999,
                              padding: '1px 8px',
                            }}
                          >
                            {badgeLabel}
                          </span>
                        </div>
                        <p className="ms-muted-sm" style={{ marginTop: 4 }}>
                          {isActive ? `Expires: ${formatDate(svc.expires_at)}` : 'Expired — renew to restore access'}
                          {svc.invoice_no ? ` · Invoice ${svc.invoice_no}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="ms-btn ms-btn-emerald"
                        disabled={renewingServiceId === svc.service_id}
                        onClick={() => void submitInvoice([svc.service_id], { renewId: svc.service_id })}
                      >
                        {renewingServiceId === svc.service_id ? 'Creating…' : 'Renew'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Unified two-category catalog matching EmailLogin.jsx */}
          <div className="ms-builder-intro">
            <div className="ms-builder-head">
              <p className="ms-kicker">
                Unified pricing catalog · 30-day cycle · 1 USD = ৳{USD_TO_BDT}
                {billingSource === 'kv' ? ' · Server synced' : ''}
              </p>
              <h3>Choose Your Plan</h3>
              <p className="ms-muted-md">
                {activePlanMeta.audience}
              </p>
            </div>

            <div className="ms-mode-pills" role="tablist" aria-label="Service categories">
              <button
                type="button"
                role="tab"
                aria-selected={category === 'ecommerce'}
                className={`ms-mode-btn indigo ${category === 'ecommerce' ? 'active' : ''}`}
                onClick={() => {
                  setCategory('ecommerce');
                  setOrderModeId('order_mode_full_cod');
                }}
              >
                {SOCIAL_AGENT_PLANS.ecommerce.label}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={category === 'digital'}
                className={`ms-mode-btn amber ${category === 'digital' ? 'active' : ''}`}
                onClick={() => {
                  setCategory('digital');
                  setOrderModeId('');
                }}
              >
                {SOCIAL_AGENT_PLANS.digital.label}
              </button>
            </div>
          </div>

          <div className="ms-builder-layout">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* Base Plan */}
              {baseItem && (
                <div>
                  <h4 className="ms-subheading" style={{ marginBottom: 8 }}>Base Plan (Included)</h4>
                  <div
                    className="ms-feature-card selected"
                    style={{ cursor: 'default', width: '100%' }}
                  >
                    <div className="ms-fc-top">
                      <div className="ms-fc-title-row">
                        <span className="ms-fc-icon">{SERVICE_ICONS[baseItem.id] || <Bot size={18} />}</span>
                        <strong>{baseItem.name}</strong>
                      </div>
                      <span className="ms-fc-check selected">✓</span>
                    </div>
                    <p className="ms-fc-desc">{baseItem.description}</p>
                    <p className="ms-fc-price">
                      {baseItem.available ? `${formatDualPrice(baseItem)} / ${baseItem.days}d` : 'Unavailable'}
                    </p>
                  </div>
                </div>
              )}

              {/* Order Mode (F & E-Commerce) */}
              {activeCategoryConfig.orderModeIds.length > 0 && (
                <div>
                  <h4 className="ms-subheading" style={{ marginBottom: 8 }}>Order Mode (Select 1)</h4>
                  <div className="ms-feature-grid">
                    {activeCategoryConfig.orderModeIds.map((id) => {
                      const item = resolvedCatalog[id];
                      if (!item) return null;
                      const selected = orderModeId === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          disabled={!item.available}
                          className={`ms-feature-card ${selected ? 'selected' : ''} ${!item.available ? 'disabled' : ''}`}
                          onClick={() => setOrderModeId(id)}
                        >
                          <div className="ms-fc-top">
                            <div className="ms-fc-title-row">
                              <span className="ms-fc-icon">{SERVICE_ICONS[id] || <ShieldCheck size={18} />}</span>
                              <strong>{item.name}</strong>
                            </div>
                            <span className={`ms-fc-check ${selected ? 'selected' : ''}`}>✓</span>
                          </div>
                          <p className="ms-fc-desc">{item.description}</p>
                          <p className="ms-fc-price">
                            {item.priceBdt === 0 ? 'FREE (৳0 / $0.00)' : `+ ${formatDualPrice(item)} / ${item.days}d`}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Social Section Add-ons */}
              <div>
                <h4 className="ms-subheading" style={{ marginBottom: 8 }}>Social Section Add-ons</h4>
                <div className="ms-feature-grid">
                  {activeCategoryConfig.socialAddonIds.map((id) => renderServiceCard(id))}
                </div>
              </div>

              {/* Site Section Add-ons */}
              <div>
                <h4 className="ms-subheading" style={{ marginBottom: 8 }}>Site Section Add-ons</h4>
                <div className="ms-feature-grid">
                  {activeCategoryConfig.siteAddonIds.map((id) => renderServiceCard(id))}
                </div>
              </div>
            </div>

            <aside className="ms-summary-card">
              <p className="ms-kicker">
                {selectedBrand ? `${selectedBrand.name} · ` : ''}
                {activePlanMeta.label} · 30-day cycle
              </p>
              <h3>
                {selectedServiceItems.length} service{selectedServiceItems.length === 1 ? '' : 's'}
                {edTechEstimate ? ' + EdTech Media Quote' : ''}
              </h3>
              <div className="ms-summary-total">
                <strong>{formatBdt(combinedBdt)}</strong>
                <span>{formatUsd(combinedUsd)} / 30 days</span>
              </div>
              <p className="ms-muted-sm">
                Plan invoice total: {formatBdt(planTotalBdt)} ({formatUsd(planTotalUsd)})
                {edTechEstimate ? ` · EdTech media estimate: ${formatBdt(mediaMonthlyBdt)} (${formatUsd(mediaMonthlyUsd)})/mo` : ''}
              </p>

              <div className="ms-summary-list">
                {selectedServiceItems.map((item) => (
                  <div key={item.id} className="ms-summary-line">
                    <span>{item.name}</span>
                    <span>{item.priceBdt === 0 ? 'FREE (৳0 / $0.00)' : formatDualPrice(item)}</span>
                  </div>
                ))}
                {edTechEstimate && (
                  <div className="ms-summary-line">
                    <span>EdTech Video &amp; Live Quote</span>
                    <span>
                      {formatBdt(mediaMonthlyBdt)} ({formatUsd(mediaMonthlyUsd)})
                      <button
                        type="button"
                        className="ml-2 text-xs text-rose-400 hover:underline"
                        onClick={() => setEdTechEstimate(null)}
                      >
                        Remove
                      </button>
                    </span>
                  </div>
                )}
              </div>

              {showCouponBox && (
                <div className="ms-summary-line" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  <label htmlFor="sa-coupon" className="ms-muted-sm">Influencer coupon code (optional)</label>
                  <input
                    id="sa-coupon"
                    type="text"
                    value={couponCode}
                    onChange={(event) => setCouponCode(event.target.value.toUpperCase())}
                    placeholder="SAVE10"
                    autoComplete="off"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                  {couponInfo && <span className="text-xs text-emerald-400">{couponInfo}</span>}
                  <span className="text-[11px] text-slate-500">
                    Discount is validated server-side when generating the invoice.
                  </span>
                </div>
              )}

              <button
                type="button"
                className="ms-btn ms-btn-indigo-full"
                onClick={handleRequestPlan}
                disabled={creatingInvoice || !selectedServiceItems.length}
              >
                {creatingInvoice ? 'Creating invoice…' : 'Request this plan'}
              </button>
              <p className="ms-summary-disclaimer">
                Prices are validated server-side from <code>platform:pricing</code>. Final invoice amount always matches server pricing.
              </p>
            </aside>
          </div>

          <EdTechMediaPricing
            variant="billing"
            onSelectEstimate={(estimate) => {
              setEdTechEstimate(estimate);
              showToast(
                `EdTech Media estimate added: ${formatBdt(estimate.totalClientBdt)}/mo ($${estimate.totalClientUsd.toFixed(2)})`,
                'success',
              );
            }}
          />
        </>
      ) : (
        <div className="ms-billing-top-card" style={{ padding: 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h3 className="ms-subheading" style={{ marginBottom: 2 }}>My Invoices</h3>
              <p className="ms-muted-sm">
                Every service invoice is kept for 30 days. Pending invoices can be cancelled within 15 minutes.
              </p>
            </div>
            <button type="button" className="ms-btn ms-btn-slate" onClick={loadBilling} disabled={billingLoading}>
              {billingLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          {billingError && (
            <p role="alert" style={{ marginTop: 12, color: '#fca5a5', fontSize: 13 }}>{billingError}</p>
          )}

          {billingLoading && invoices.length === 0 && (
            <p className="ms-muted-sm" style={{ marginTop: 14 }}>Loading invoices…</p>
          )}

          {!billingLoading && invoices.length === 0 && !billingError && (
            <p className="ms-muted-sm" style={{ marginTop: 14 }}>
              No invoices yet. Select services in the Plans tab and press “Request this plan”.
            </p>
          )}

          <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
            {invoices.map((invoice) => {
              const statusColor = invoice.status === 'paid'
                ? '#34d399'
                : (invoice.status === 'pending' ? '#fbbf24' : '#94a3b8');
              const deadline = Date.parse(invoice.cancel_deadline || invoice.expires_at || '');
              const minutesLeft = Number.isFinite(deadline)
                ? Math.max(0, Math.ceil((deadline - Date.now()) / 60000))
                : 0;
              return (
                <div
                  key={invoice.invoice_no}
                  style={{
                    border: '1px solid rgba(148,163,184,0.25)',
                    borderRadius: 12,
                    padding: '12px 14px',
                    background: 'rgba(15,23,42,0.55)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <strong style={{ fontSize: 14 }}>{invoice.invoice_no}</strong>
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          textTransform: 'uppercase',
                          letterSpacing: '.05em',
                          color: statusColor,
                          border: `1px solid ${statusColor}`,
                          borderRadius: 999,
                          padding: '1px 8px',
                        }}
                      >
                        {invoice.status}
                      </span>
                      <p className="ms-muted-sm" style={{ marginTop: 4 }}>
                        {new Date(invoice.created_at).toLocaleString()} · {formatDualPrice(invoice.amount, invoice.currency)}
                        {invoice.kind === 'edtech_topup' ? ' · EdTech top-up' : ''}
                      </p>
                      {Array.isArray(invoice.items) && invoice.items.length > 0 && (
                        <p className="ms-muted-sm">
                          {invoice.items.map((item) => item.name || item.service_id).join(', ')}
                        </p>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                      {invoice.status === 'pending' && invoice.pay_url && (
                        <a
                          className="ms-btn ms-btn-emerald"
                          href={billingUrl(invoice.pay_url)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Pay / View
                        </a>
                      )}
                      {invoice.can_cancel && (
                        <button
                          type="button"
                          className="ms-btn ms-btn-slate"
                          onClick={() => handleCancelInvoice(invoice.invoice_no)}
                          disabled={cancellingInvoice === invoice.invoice_no}
                        >
                          {cancellingInvoice === invoice.invoice_no
                            ? 'Cancelling…'
                            : `Cancel (${minutesLeft}m)`}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
