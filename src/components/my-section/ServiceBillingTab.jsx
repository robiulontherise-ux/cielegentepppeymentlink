import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Globe,
  Layers,
  Mail,
  ReceiptText,
  ShieldCheck,
  Smartphone,
  TrendingUp,
  Truck,
  Zap,
} from 'lucide-react';
import {
  BILLING_FEATURE_COPY,
  PRICING_CATALOG,
  SERVICE_BILLING_COUNTRIES,
  SERVICE_BILLING_LANGUAGES,
} from './shared';
import EdTechMediaPricing from '../EdTechMediaPricing.jsx';
import { USD_TO_BDT_RATE, formatBdt, usdToBdt } from '../../lib/pricingCatalog.js';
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

const FEATURE_ICONS = {
  'no-code-website': <Layers size={19} className="ms-text-indigo" />,
  'custom-domain': <Globe size={19} className="ms-text-blue" />,
  capi: <TrendingUp size={19} className="ms-text-cyan" />,
  'personal-mfs': <Smartphone size={19} className="ms-text-emerald" />,
  'local-gateway': <ShieldCheck size={19} className="ms-text-emerald" />,
  'international-gateway': <Globe size={19} className="ms-text-purple" />,
  notifications: <Bell size={19} className="ms-text-amber" />,
  courier: <Truck size={19} className="ms-text-blue" />,
  'business-email': <Mail size={19} className="ms-text-indigo" />,
};

export default function ServiceBillingTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  walletBalance = 0,
  onAddFund,
  selectedFeatureIds = [],
  setSelectedFeatureIds,
  pricingMode = 'nocode',
  setPricingMode,
  isYearly = false,
  setIsYearly,
  showToast,
}) {
  const [showAddFund, setShowAddFund] = useState(false);
  const [fundAmount, setFundAmount] = useState('');
  const [selectedCountryCode, setSelectedCountryCode] = useState('BD');
  const [language, setLanguage] = useState('en');
  // EdTech media (Stream + RealtimeKit) estimate added to the plan total.
  const [edTechEstimate, setEdTechEstimate] = useState(null);
  // My Invoices tab: real billingworker invoices + per-service expiry warnings.
  const [billingView, setBillingView] = useState('plans');
  const [invoices, setInvoices] = useState([]);
  const [serviceStates, setServiceStates] = useState([]);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState('');
  const [cancellingInvoice, setCancellingInvoice] = useState('');
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  // Global coupon box (`platform:billing-settings`). OFF = the input is never rendered.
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
        setBillingError('Sign in again to see your invoices.');
      } else {
        setBillingError(invoiceResult.data?.message || 'Invoices are unavailable right now.');
      }
      if (serviceResult.ok && serviceResult.data?.ok) {
        setServiceStates(Array.isArray(serviceResult.data.services) ? serviceResult.data.services : []);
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

  // The coupon input only appears when the Super Admin left `show_coupon_box` ON.
  useEffect(() => {
    let alive = true;
    fetchBillingPricing()
      .then((result) => {
        if (!alive) return;
        setShowCouponBox(result?.data?.show_coupon_box === true);
      })
      .catch(() => {
        if (alive) setShowCouponBox(false);
      });
    return () => { alive = false; };
  }, []);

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

  async function handleRequestPlan() {
    if (!selectedFeatures.length && !edTechEstimate) {
      showToast('Please select at least one service first.', 'error');
      return;
    }
    // EdTech media minutes are bought as a top-up from the EdTech panel, so an
    // estimate alone only produces a quote — it never creates a service invoice.
    if (!selectedFeatures.length) {
      showToast(
        `EdTech media quote prepared: ${formatBdt(combinedBdt)} ($${combinedUsd.toFixed(2)}). Buy the minutes from the EdTech top-up panel.`,
        'success',
      );
      return;
    }
    setCreatingInvoice(true);
    try {
      const result = await createServiceInvoice(
        selectedFeatures.map((feature) => feature.id),
        showCouponBox ? couponCode : '',
      );
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to create the invoice.');
      }
      const applied = result.data?.coupon;
      if (applied?.code) {
        setCouponInfo(`Coupon ${applied.code}: -৳${Number(applied.discount_amount || 0).toFixed(2)} · payable ৳${Number(applied.net_paid_amount ?? result.data?.invoice?.amount ?? 0).toFixed(2)}`);
      } else {
        setCouponInfo('');
      }
      const payUrl = billingUrl(result.data.pay_url);
      showToast(
        edTechEstimate
          ? `Invoice created (${formatBdt(combinedBdt)} incl. EdTech media). Opening the payment page…`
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
    }
  }

  const activeBrandId = String(selectedBrandId || '');
  const selectedBrand = brands.find((b) => String(b.id) === activeBrandId) || null;
  const scopedServiceStates = activeBrandId && serviceStates.some((s) => s?.brand_id)
    ? serviceStates.filter((s) => !s?.brand_id || String(s.brand_id) === activeBrandId)
    : serviceStates;
  const expiringServices = scopedServiceStates.filter((service) => service.warning === true);


  const countryObj = SERVICE_BILLING_COUNTRIES.find((c) => c.code === selectedCountryCode);
  const pricingTier = countryObj?.tier === 'tier1' ? 'tier1' : 'tier3';
  const buildFeatures = PRICING_CATALOG[pricingMode]?.[pricingTier] || PRICING_CATALOG.nocode.tier3;
  const selectedFeatures = buildFeatures.filter(
    (feature) => feature.available && selectedFeatureIds.includes(feature.id),
  );
  const monthlyTotal = selectedFeatures.reduce((total, feature) => total + feature.price, 0);
  const planTotal = isYearly ? Math.round(monthlyTotal * 12 * 0.9) : monthlyTotal;
  const mediaMonthlyUsd = edTechEstimate ? edTechEstimate.totalClientUsd : 0;
  const mediaPlanUsd = isYearly ? mediaMonthlyUsd * 12 * 0.9 : mediaMonthlyUsd;
  const combinedUsd = planTotal + mediaPlanUsd;
  const combinedBdt = usdToBdt(combinedUsd);
  const copyMap = BILLING_FEATURE_COPY[language] || BILLING_FEATURE_COPY.en;

  function handleAddFundSubmit() {
    const amount = Number(fundAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('Please enter a valid amount.', 'error');
      return;
    }
    onAddFund?.(amount);
    setFundAmount('');
    setShowAddFund(false);
    showToast(`৳${amount.toLocaleString()} added to wallet preview.`, 'success');
  }

  function handleToggleFeature(feature) {
    if (!feature.available) return;
    setSelectedFeatureIds((current) =>
      current.includes(feature.id)
        ? current.filter((id) => id !== feature.id)
        : [...current, feature.id],
    );
  }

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
          {' '}— renew from the Plans tab to keep it ON.
        </div>
      )}

      {billingView === 'plans' ? (
      <>
      <div className="ms-billing-top-card">
        <div className="ms-block-sm">
          <h3 className="ms-subheading">Wallet Balance</h3>
          <div className="ms-wallet-box">
            <div className="ms-wallet-glow" aria-hidden="true" />
            <div className="ms-wallet-inner">
              <div>
                <p className="ms-muted-sm">Available Funds</p>
                <div className="ms-wallet-amount">
                  {walletBalance > 0 ? `৳${walletBalance.toLocaleString()}.00` : '৳০.০০'}
                </div>
                <p className="ms-wallet-note">
                  Funds are automatically deducted for your monthly volume fees and plan renewals. Add funds to prevent service interruption.
                </p>
              </div>
              <div className="ms-wallet-actions">
                {showAddFund ? (
                  <div className="ms-inline-input">
                    <input
                      type="number"
                      min="1"
                      placeholder="Amount (৳)"
                      className="ms-fund-input"
                      value={fundAmount}
                      onChange={(e) => setFundAmount(e.target.value)}
                    />
                    <button type="button" className="ms-btn ms-btn-emerald" onClick={handleAddFundSubmit}>
                      Pay Now
                    </button>
                  </div>
                ) : (
                  <button type="button" className="ms-btn ms-btn-slate-lg" onClick={() => setShowAddFund(true)}>
                    + Add Fund
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <h3 className="ms-subheading">Current Plan</h3>
        <div className="ms-plan-row">
          <div>
            <p className="ms-plan-title">
              Free Trial <span className="ms-active-tag">Active</span>
            </p>
            <p className="ms-muted-sm">Expires in 2 days</p>
          </div>
          <button
            type="button"
            className="ms-btn ms-btn-slate"
            onClick={() => showToast('Plan management will connect once billing sync is active.', 'success')}
          >
            Manage
          </button>
        </div>

        <h3 className="ms-subheading ms-mt-md">Monthly Volume &amp; Fees</h3>
        <div className="ms-fees-box">
          <div className="ms-fee-line">
            <span>Monthly Volume Processed</span>
            <strong>৳০.০০</strong>
          </div>
          <div className="ms-fee-line">
            <span>Volume Fee (Percentage based)</span>
            <span>৳০.০০</span>
          </div>
          <div className="ms-fee-line">
            <span>Plan Renewal Fee</span>
            <span>৳০.০০</span>
          </div>
          <div className="ms-fee-total">
            <span>Total Next Bill</span>
            <strong>৳০.০০</strong>
          </div>
        </div>
      </div>

      <div className="ms-builder-intro">
        <div className="ms-builder-head">
          <p className="ms-kicker">Flexible service selection</p>
          <h3>Build Your Own Plan</h3>
          <p className="ms-muted-md">
            Select individual services instead of paying for features you do not need. Each card explains the use case and gives a practical example.
          </p>
        </div>

        <div className="ms-mode-pills">
          <button
            type="button"
            className={`ms-mode-btn indigo ${pricingMode === 'nocode' ? 'active' : ''}`}
            onClick={() => setPricingMode('nocode')}
          >
            No-Code Website
          </button>
          <button
            type="button"
            className={`ms-mode-btn amber ${pricingMode === 'custom' ? 'active' : ''}`}
            onClick={() => setPricingMode('custom')}
          >
            Custom Website
          </button>
        </div>

        <div className="ms-locale-controls">
          <select
            aria-label="Country"
            value={selectedCountryCode}
            onChange={(e) => setSelectedCountryCode(e.target.value)}
          >
            <option value="">Select country</option>
            {SERVICE_BILLING_COUNTRIES.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </select>
          <select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
            {SERVICE_BILLING_LANGUAGES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="ms-cycle-toggle">
          <button type="button" className={!isYearly ? 'active' : ''} onClick={() => setIsYearly(false)}>
            Monthly
          </button>
          <button type="button" className={isYearly ? 'active' : ''} onClick={() => setIsYearly(true)}>
            Yearly
          </button>
          <span className={`ms-cycle-slider ${isYearly ? 'yearly' : ''}`} aria-hidden="true" />
          <span className="ms-save-badge">Save 10%</span>
        </div>
      </div>

      <div className="ms-builder-layout">
        <div className="ms-feature-grid">
          {buildFeatures.map((feature) => {
            const selected = feature.available && selectedFeatureIds.includes(feature.id);
            const [desc, example] = copyMap[feature.id] || ['', ''];
            return (
              <button
                key={feature.id}
                type="button"
                disabled={!feature.available}
                className={`ms-feature-card ${selected ? 'selected' : ''} ${!feature.available ? 'disabled' : ''}`}
                onClick={() => handleToggleFeature(feature)}
              >
                <div className="ms-fc-top">
                  <div className="ms-fc-title-row">
                    <span className="ms-fc-icon">{FEATURE_ICONS[feature.id] || <Zap size={19} />}</span>
                    <strong>{feature.name}</strong>
                  </div>
                  <span className={`ms-fc-check ${selected ? 'selected' : ''}`}>✓</span>
                </div>
                <p className="ms-fc-desc">{desc}</p>
                <p className="ms-fc-example">
                  <strong>Example:</strong> {example}
                </p>
                <p className="ms-fc-price">
                  {feature.available
                    ? feature.price === 0
                      ? 'FREE'
                      : `$${feature.price}/mo (${formatBdt(usdToBdt(feature.price))})`
                    : 'N/A'}
                </p>
              </button>
            );
          })}
        </div>

        <aside className="ms-summary-card">
          <p className="ms-kicker">
            {selectedBrand ? `${selectedBrand.name} · ` : ''}Selected services · 1 USD = ৳{USD_TO_BDT_RATE}
          </p>
          <h3>
            {selectedFeatures.length} services{edTechEstimate ? ' + EdTech Media' : ''}
          </h3>
          <div className="ms-summary-total">
            <strong>{formatBdt(combinedBdt)}</strong>
            <span>/{isYearly ? 'year' : 'month'}</span>
          </div>
          <p className="ms-muted-sm">USD Total: ${combinedUsd.toFixed(2)} (decimal BDT rounds up +1)</p>
          <div className="ms-summary-list">
            {selectedFeatures.length > 0 || edTechEstimate ? (
              <>
                {selectedFeatures.map((feature) => {
                  const featureUsd = isYearly ? Math.round(feature.price * 12 * 0.9) : feature.price;
                  return (
                    <div key={feature.id} className="ms-summary-line">
                      <span>{feature.name}</span>
                      <span>
                        {formatBdt(usdToBdt(featureUsd))} (${featureUsd})
                      </span>
                    </div>
                  );
                })}
                {edTechEstimate && (
                  <div className="ms-summary-line">
                    <span>EdTech Video &amp; Live Media</span>
                    <span>
                      {formatBdt(usdToBdt(mediaPlanUsd))} (${mediaPlanUsd.toFixed(2)})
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
              </>
            ) : (
              <p className="ms-muted-sm">Select a service to start building your plan.</p>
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
                The discount is calculated on the server — the browser total is never trusted.
              </span>
            </div>
          )}
          <button
            type="button"
            className="ms-btn ms-btn-indigo-full"
            onClick={handleRequestPlan}
            disabled={creatingInvoice}
          >
            {creatingInvoice ? 'Creating invoice…' : 'Request this plan'}
          </button>
          <p className="ms-summary-disclaimer">
            1 USD = ৳{USD_TO_BDT_RATE} (rounded up to whole BDT). Video &amp; Live usage charges apply based on verified consumption.
          </p>
        </aside>
      </div>

      <EdTechMediaPricing
        variant="billing"
        onSelectEstimate={(estimate) => {
          setEdTechEstimate(estimate);
          showToast(
            `EdTech Media added: ${formatBdt(estimate.totalClientBdt)}/mo ($${estimate.totalClientUsd.toFixed(2)})`,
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
                        {new Date(invoice.created_at).toLocaleString()} · {invoice.currency} {Number(invoice.amount).toFixed(2)}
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
