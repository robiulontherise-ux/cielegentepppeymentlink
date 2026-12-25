import { useState } from 'react';
import {
  Bell,
  Globe,
  Layers,
  Mail,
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
  const [edTechEstimate, setEdTechEstimate] = useState(null);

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
      <h2 className="ms-heading-lg">Service &amp; Billing</h2>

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
          <p className="ms-kicker">Selected services · 1 USD = ৳{USD_TO_BDT_RATE}</p>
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
          <button
            type="button"
            className="ms-btn ms-btn-indigo-full"
            onClick={() => {
              if (!selectedFeatures.length && !edTechEstimate) {
                showToast('Please select at least one service first.', 'error');
                return;
              }
              showToast(
                `Plan request prepared: ${formatBdt(combinedBdt)} ($${combinedUsd.toFixed(2)}).`,
                'success',
              );
            }}
          >
            Request this plan
          </button>
          <p className="ms-summary-disclaimer">
            1 USD = ৳{USD_TO_BDT_RATE} (rounded up to whole BDT). Cloudflare Stream &amp; RealtimeKit usage charges apply based on verified consumption.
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
    </div>
  );
}
