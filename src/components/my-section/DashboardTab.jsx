import { useEffect, useState } from 'react';
import { Globe, Smartphone } from 'lucide-react';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';
import { useLanguage } from '../../context/LanguageContext.jsx';

// Bangladesh MFS limits. These are the PLATFORM DEFAULTS (`platform:mfs-providers`,
// first phase = 7 wallets ON). The live values always come from the Durable Object
// (ClientMfsObject) through `/api/app/bootstrap` — this table is only the fallback and
// the source of the progress-bar denominators.
export const PROVIDER_LIMITS = {
  bkash: { dailyCount: 100, dailyAmt: 50000, monthlyCount: 250, monthlyAmt: 300000 },
  nagad: { dailyCount: 50, dailyAmt: 50000, monthlyCount: 250, monthlyAmt: 300000 },
  upay: { dailyCount: 50, dailyAmt: 50000, monthlyCount: 1000, monthlyAmt: 300000 },
  rocket: { dailyCount: 50, dailyAmt: 50000, monthlyCount: 100, monthlyAmt: 300000 },
  cellfin: { dailyCount: 20, dailyAmt: 30000, monthlyCount: 50, monthlyAmt: 100000 },
  tap: { dailyCount: 1000, dailyAmt: 50000, monthlyCount: 6000, monthlyAmt: 300000 },
  mcash: { dailyCount: 25, dailyAmt: 50000, monthlyCount: 50, monthlyAmt: 200000 },
  // Disabled by default in the first phase (Super Admin can switch them ON later).
  pathao_pay: { dailyCount: 50, dailyAmt: 25000, monthlyCount: 300, monthlyAmt: 200000 },
  ok_wallet: { dailyCount: 50, dailyAmt: 30000, monthlyCount: 300, monthlyAmt: 200000 },
  islamic_wallet: { dailyCount: 20, dailyAmt: 25000, monthlyCount: 100, monthlyAmt: 100000 },
};

export const FIRST_PHASE_PROVIDER_IDS = ['bkash', 'nagad', 'upay', 'rocket', 'tap', 'mcash', 'cellfin'];

// Backwards-compatible alias (older builds imported BIG4_PROVIDER_IDS).
export const BIG4_PROVIDER_IDS = FIRST_PHASE_PROVIDER_IDS;

// Yearly Personal MFS auto-lock (৳3,00,000 warning / ৳4,00,000 permanent disable).
export const PERSONAL_MFS_WARNING_LIMIT = 300000;
export const PERSONAL_MFS_YEARLY_LIMIT = 400000;

export const DEFAULT_LIMITS = { dailyCount: 100, dailyAmt: 50000, monthlyCount: 250, monthlyAmt: 300000 };

// Clean labels for every Bangladesh provider (the table + the warnings use them).
export const PROVIDER_LABELS = {
  bkash: 'bKash',
  nagad: 'Nagad',
  upay: 'Upay',
  rocket: 'Rocket',
  cellfin: 'CellFin',
  islamic_wallet: 'Islamic Wallet',
  mcash: 'mCash',
  ok_wallet: 'OK Wallet',
  pathao_pay: 'Pathao Pay',
  tap: 'TAP',
};

// Shown as the cell tooltip so a client knows the number is a placeholder/config value.
export const PROVIDER_NOTES = {
  bkash: 'bKash: ৳50,000 / 100 daily · ৳3,00,000 / 250 monthly',
  nagad: 'Nagad: ৳50,000 / 50 daily · ৳3,00,000 / 250 monthly',
  upay: 'Upay: ৳50,000 / 50 daily · ৳3,00,000 / 1,000 monthly',
  rocket: 'Rocket: ৳50,000 / 50 daily · ৳3,00,000 / 100 monthly',
  cellfin: 'CellFin: ৳30,000 / 20 daily · ৳1,00,000 / 50 monthly',
  tap: 'TAP: ৳50,000 / 1,000 daily · ৳3,00,000 / 6,000 monthly',
  mcash: 'mCash: ৳50,000 / 25 daily · ৳2,00,000 / 50 monthly (amount editable in Super Admin)',
  pathao_pay: 'Pathao Pay: disabled by default — enable it in Super Admin → MFS Providers',
  ok_wallet: 'OK Wallet: disabled by default — enable it in Super Admin → MFS Providers',
  islamic_wallet: 'Islamic Wallet: disabled by default — enable it in Super Admin → MFS Providers',
};

export function providerLabel(key) {
  const id = String(key || '').trim().toLowerCase();
  return PROVIDER_LABELS[id] || String(key || 'Gateway').toUpperCase();
}

// `platform:mfs-providers` entry -> { dailyCount, dailyAmt, monthlyCount, monthlyAmt }.
export function providerLimitsFromDoc(doc, key) {
  const id = String(key || '').trim().toLowerCase();
  const list = Array.isArray(doc?.providers) ? doc.providers : [];
  const entry = list.find((row) => String(row?.provider || '').toLowerCase() === id);
  if (!entry) return null;
  return {
    dailyCount: Number(entry.daily_count_limit) || 0,
    dailyAmt: Number(entry.daily_amount_limit) || 0,
    monthlyCount: Number(entry.monthly_count_limit) || 0,
    monthlyAmt: Number(entry.monthly_amount_limit) || 0,
  };
}

export function providerLimits(key, overrides = null) {
  const id = String(key || '').trim().toLowerCase();
  const base = PROVIDER_LIMITS[id] || DEFAULT_LIMITS;
  const fromDoc = providerLimitsFromDoc(overrides, id);
  if (fromDoc) {
    return {
      dailyCount: fromDoc.dailyCount || base.dailyCount,
      dailyAmt: fromDoc.dailyAmt || base.dailyAmt,
      monthlyCount: fromDoc.monthlyCount || base.monthlyCount,
      monthlyAmt: fromDoc.monthlyAmt || base.monthlyAmt,
    };
  }
  const custom = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides[id] : null;
  return custom && typeof custom === 'object' ? { ...base, ...custom } : base;
}

// Only the wallets switched ON in Super Admin are shown to the client.
export function enabledProviderIds(doc = null) {
  const list = Array.isArray(doc?.providers) ? doc.providers : [];
  if (!list.length) return [...BIG4_PROVIDER_IDS];
  return list.filter((row) => row?.enabled === true).map((row) => String(row.provider || '').toLowerCase());
}

function percentOf(used, limit) {
  const max = Number(limit) || 0;
  if (max <= 0) return 0;
  return Math.min((Number(used) || 0) / max * 100, 100);
}


function formatMoney(value) {
  return Number(value || 0).toLocaleString('en-US');
}

export default function DashboardTab({
  devices = [],
  gatewayNumbers = [],
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  providerLimitsConfig = null,
}) {
  const { t, tGuide, guideDir } = useLanguage();
  const [platform, setPlatform] = useState(null);
  const [liveDevices, setLiveDevices] = useState([]);
  // Per-brand KV + DO service state: yearly Personal MFS total + permanent lock.
  const [brandServices, setBrandServices] = useState([]);
  const [loaded, setLoaded] = useState(false);

  // Live used/limit (amount + count) and the active 1st/2nd number come from the
  // client's Durable Object through authworker `/api/app/bootstrap`.
  useEffect(() => {
    let active = true;
    fetch('/api/app/bootstrap', {
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'x-requested-with': 'sa-app' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setPlatform(data.mfs_providers || null);
        setLiveDevices(Array.isArray(data.devices) ? data.devices : []);
        setBrandServices(Array.isArray(data.brand_services) ? data.brand_services : []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => { active = false; };
  }, []);

  const doc = platform || providerLimitsConfig;
  const enabledIds = enabledProviderIds(doc);
  const isEnabled = (provider) => {
    const id = String(provider || '').trim().toLowerCase();
    if (!id) return false;
    return enabledIds.length === 0 ? true : enabledIds.includes(id);
  };

  const brandNameOf = (brandId, fallback) => fallback
    || brands.find((brand) => String(brand.id) === String(brandId))?.name
    || 'Unknown Brand';

  const activeBrandId = String(selectedBrandId || '');
  const visibleDevices = activeBrandId && devices.some((d) => d && typeof d === 'object' && d.brand_id)
    ? devices.filter((d) => d && typeof d === 'object' && String(d.brand_id) === activeBrandId)
    : devices;
  const visibleBrandServices = activeBrandId
    ? brandServices.filter((entry) => String(entry?.brand_id) === activeBrandId)
    : brandServices;

  // 1) LIVE rows — ClientMfsObject already applied the provider ON/OFF + auto-failover.
  const liveRows = [];
  for (const device of liveDevices) {
    if (activeBrandId && String(device?.brand_id || '') !== activeBrandId) continue;
    for (const number of Array.isArray(device?.numbers) ? device.numbers : []) {
      if (!number?.number) continue;
      if (number.provider_enabled === false || !isEnabled(number.provider)) continue;
      liveRows.push({
        key: `live-${device.brand_id}-${number.number}`,
        live: true,
        brand_id: device.brand_id,
        device_id: device.device_id,
        online: device.online === true,
        provider: number.provider,
        number: number.number,
        slot: Number(number.slot) || 1,
        active: number.active === true,
        limit_reached: number.limit_reached === true,
        limit_reason: number.limit_reason || '',
        daily_amount_used: Number(number.daily_amount_used) || 0,
        daily_count_used: Number(number.daily_count_used) || 0,
        monthly_amount_used: Number(number.monthly_amount_used) || 0,
        monthly_count_used: Number(number.monthly_count_used) || 0,
        daily_amount_limit: Number(number.daily_amount_limit) || 0,
        daily_count_limit: Number(number.daily_count_limit) || 0,
        monthly_amount_limit: Number(number.monthly_amount_limit) || 0,
        monthly_count_limit: Number(number.monthly_count_limit) || 0,
      });
    }
  }
  const liveKeys = new Set(liveRows.map((row) => `${row.brand_id}|${String(row.provider || '').toLowerCase()}|${row.number}`));

  // 2) Fallback rows — a saved gateway row whose device has not reported yet.
  const fallbackRows = gatewayNumbers
    .filter((gw) => gw.brand_id && isEnabled(gw.provider))
    .filter((gw) => !activeBrandId || String(gw.brand_id) === activeBrandId)
    .filter((gw) => !liveKeys.has(`${gw.brand_id}|${String(gw.provider || '').toLowerCase()}|${gw.number}`))
    .map((gw, index) => {
      const lim = providerLimits(gw.provider, doc);
      return {
        key: `saved-${gw.id || index}`,
        live: false,
        brand_id: gw.brand_id,
        brand_name: gw.brand_name,
        provider: gw.provider,
        number: gw.number,
        slot: 1,
        active: true,
        limit_reached: false,
        limit_reason: '',
        daily_amount_used: Number(gw.daily_amount) || 0,
        daily_count_used: Number(gw.daily_count) || 0,
        monthly_amount_used: Number(gw.monthly_volume) || 0,
        monthly_count_used: Number(gw.monthly_count) || 0,
        daily_amount_limit: lim.dailyAmt,
        daily_count_limit: lim.dailyCount,
        monthly_amount_limit: lim.monthlyAmt,
        monthly_count_limit: lim.monthlyCount,
      };
    });
  const rows = [...liveRows, ...fallbackRows];

  // Warnings: a full number needs a 2nd number (or another provider).
  const warnings = [];
  for (const row of rows) {
    if (row.limit_reached) {
      warnings.push({
        brand: brandNameOf(row.brand_id, row.brand_name),
        msg: `${providerLabel(row.provider)} ${row.slot === 2 ? '2nd' : '1st'} number limit reached (${row.limit_reason || 'limit'}). Add another number or switch provider.`,
      });
      continue;
    }
    const maxPerc = Math.max(
      percentOf(row.daily_amount_used, row.daily_amount_limit),
      percentOf(row.daily_count_used, row.daily_count_limit),
      percentOf(row.monthly_amount_used, row.monthly_amount_limit),
      percentOf(row.monthly_count_used, row.monthly_count_limit),
    );
    if (maxPerc >= 80) {
      warnings.push({
        brand: brandNameOf(row.brand_id, row.brand_name),
        msg: `${providerLabel(row.provider)} ${row.slot === 2 ? '2nd' : '1st'} number at ${maxPerc.toFixed(0)}% — keep the next number online.`,
      });
    }
  }

  const grouped = rows.reduce((acc, row) => {
    const name = brandNameOf(row.brand_id, row.brand_name);
    if (!acc[name]) acc[name] = [];
    acc[name].push(row);
    return acc;
  }, {});


  return (
    <div className="ms-container ms-narrow">
      <div className="ms-block">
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

      <div className="ms-block">
        <h2 className="ms-heading-lg">Device Status ({visibleDevices.length} Added)</h2>
        {visibleDevices.length === 0 ? (
          <div className="ms-empty-box">
            No devices added yet. Go to Apps to connect your device.
          </div>
        ) : (
          <div className="ms-stack-sm">
            {visibleDevices.map((dev, idx) => {
              const deviceId = typeof dev === 'string' ? dev : dev.device_id || dev.name;
              const isConnected =
                typeof dev === 'object' &&
                (dev.connected ||
                  (dev.last_heartbeat_at && Date.now() - new Date(dev.last_heartbeat_at).getTime() < 120000));
              return (
                <div key={deviceId || idx} className="ms-device-status-row">
                  <div className="ms-row-left">
                    <div className="ms-icon-chip">
                      <Smartphone size={19} />
                    </div>
                    <div>
                      <p className="ms-strong-white">{deviceId}</p>
                      <p className="ms-muted-xs">ID: {deviceId}</p>
                    </div>
                  </div>
                  <div className="ms-status-inline">
                    <span className={`ms-status-dot ${isConnected ? 'online' : 'offline'}`} />
                    <span className={`ms-status-text ${isConnected ? 'online' : 'offline'}`}>
                      {isConnected ? 'Connected' : 'Disconnected'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {visibleBrandServices.length > 0 && (
        <div className="ms-block">
          <h2 className="ms-heading-lg">Yearly Personal MFS (৳4,00,000 Auto-Lock)</h2>
          <p dir={guideDir} className="ms-muted-xs">
            {t('mfsCap.desc', 'Combined yearly total of Personal MFS and Personal QR (Business QR and local merchant gateways are excluded). At ৳3,00,000 a warning alert is sent; at ৳4,00,000 Personal MFS is disabled permanently while Business QR remains active.')}
          </p>
          <div className="ms-stack-sm">
            {visibleBrandServices.map((entry) => {
              const p = entry.personal_mfs || {};
              const total = Number(p.yearly_personal_mfs_total) || 0;
              const limit = Number(p.yearly_limit) || PERSONAL_MFS_YEARLY_LIMIT;
              const warningLimit = Number(p.warning_limit) || PERSONAL_MFS_WARNING_LIMIT;
              const percent = limit > 0 ? Math.min(total / limit * 100, 100) : 0;
              const disabled = p.permanently_disabled === true;
              const warning = !disabled && total >= warningLimit;
              const service = entry.service || {};
              return (
                <div key={entry.brand_id} className="ms-device-status-row" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div className="ms-row-left">
                    <div className="ms-icon-chip"><Globe size={19} /></div>
                    <div>
                      <p className="ms-strong-white">{brandNameOf(entry.brand_id)}</p>
                      <p className="ms-muted-xs">
                        ৳{formatMoney(total)} / ৳{formatMoney(limit)}
                        {disabled
                          ? tGuide(' · Personal MFS বন্ধ (স্থায়ী)', ' · Personal MFS permanently disabled')
                          : (warning ? tGuide(' · ⚠️ লোকাল মার্চেন্ট গেটওয়ে কানেক্ট করুন', ' · ⚠️ Connect a local merchant gateway') : '')}
                      </p>
                      {service.effective_expires_at ? (
                        <p className="ms-muted-xs">
                          Service expiry: {String(service.effective_expires_at).slice(0, 10)}
                          {Number(service.expiry_extension_ms) > 0
                            ? ` (+${Math.round(Number(service.expiry_extension_ms) / 60000)} min pause extension)`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div style={{ minWidth: 220, flex: 1 }}>
                    <div className="ms-progress-track">
                      <div
                        className={`ms-progress-fill ${disabled ? 'danger' : (warning ? 'warn' : 'ok')}`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                    <span className={`ms-progress-label ${disabled ? 'danger' : (warning ? 'warn' : '')}`}>
                      {percent.toFixed(1)}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="ms-block">
        <h2 className="ms-heading-lg">Gateway Tracker (Live Amount &amp; Count)</h2>
        <p className="ms-muted-xs">
          Live from ClientMfsObject: Asia/Dhaka daily &amp; monthly amount + count, the active
          1st/2nd number, and automatic failover the moment any limit is full. Only the wallets
          enabled in Super Admin → MFS Providers are shown.
        </p>
        {warnings.length > 0 && (
          <div className="ms-warning-list">
            {warnings.map((w, i) => (
              <span key={i} className="ms-warning-chip">
                ⚠️ <strong className="ms-text-white">[{w.brand}]</strong> {w.msg}
              </span>
            ))}
          </div>
        )}

        {!loaded && rows.length === 0 ? (
          <div className="ms-empty-box">Loading the live MFS state…</div>
        ) : Object.keys(grouped).length === 0 ? (
          <div className="ms-empty-box">No enabled gateway configured yet.</div>
        ) : (
          <div className="ms-stack-md">
            {Object.entries(grouped).map(([brandName, gateways]) => (
              <div key={brandName} className="ms-card-table">
                <div className="ms-card-table-head">
                  <h3>
                    <Globe size={19} className="ms-text-blue" />
                    {brandName}
                  </h3>
                  <span className="ms-count-badge">{gateways.length} Numbers</span>
                </div>
                <div className="ms-table-scroll">
                  <table className="ms-table">
                    <thead>
                      <tr>
                        <th>Gateway</th>
                        <th>Number</th>
                        <th className="ms-align-right">Daily Vol (৳)</th>
                        <th className="ms-align-right">Daily Count</th>
                        <th className="ms-align-right">Monthly Vol (৳)</th>
                        <th className="ms-align-right">Monthly Count</th>
                        <th className="ms-align-center">Usage</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gateways.map((row) => {
                        const dAmtPct = percentOf(row.daily_amount_used, row.daily_amount_limit);
                        const dCntPct = percentOf(row.daily_count_used, row.daily_count_limit);
                        const mAmtPct = percentOf(row.monthly_amount_used, row.monthly_amount_limit);
                        const mCntPct = percentOf(row.monthly_count_used, row.monthly_count_limit);
                        const maxPerc = Math.max(dAmtPct, dCntPct, mAmtPct, mCntPct);
                        const isFull = row.limit_reached === true || maxPerc >= 100;
                        const isWarn = !isFull && maxPerc >= 80;
                        const tone = isFull ? 'danger' : (isWarn ? 'warn' : 'ok');
                        const metricTone = (pct) => (pct >= 100 ? 'danger' : (pct >= 80 ? 'warn' : ''));
                        return (
                          <tr key={row.key} className={isFull ? 'ms-row-alert' : (isWarn ? 'ms-row-warn' : '')}>
                            <td>
                              <div className="ms-provider-cell">
                                <span title={PROVIDER_NOTES[String(row.provider || '').toLowerCase()] || ''}>
                                  {providerLabel(row.provider)}
                                </span>
                                <span className="ms-merchant-tag">{row.slot === 2 ? '2ND' : '1ST'}</span>
                              </div>
                            </td>
                            <td>
                              <div className="ms-number-stack">
                                <div className="ms-number-line">
                                  <span className={isFull ? 'ms-strike' : 'ms-text-white'}>{row.number}</span>
                                  {isFull ? (
                                    <span className="ms-badge-red">LIMIT REACHED</span>
                                  ) : isWarn ? (
                                    <span className="ms-badge-amber">⚠️ {maxPerc.toFixed(0)}% WARN</span>
                                  ) : row.active ? (
                                    <span className="ms-badge-emerald">✅ ACTIVE</span>
                                  ) : (
                                    <span className="ms-badge-slate">STANDBY</span>
                                  )}
                                </div>
                                <span className="ms-muted-xs">
                                  {row.live ? 'Live' : 'Saved (device has not reported yet)'}
                                </span>
                              </div>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${metricTone(dAmtPct)}`}>
                              {formatMoney(row.daily_amount_used)}{' '}
                              <span className="ms-limit-sub">/ {formatMoney(row.daily_amount_limit)}</span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${metricTone(dCntPct)}`}>
                              {row.daily_count_used}{' '}
                              <span className="ms-limit-sub">/ {row.daily_count_limit}</span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${metricTone(mAmtPct)}`}>
                              {formatMoney(row.monthly_amount_used)}{' '}
                              <span className="ms-limit-sub">/ {formatMoney(row.monthly_amount_limit)}</span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${metricTone(mCntPct)}`}>
                              {row.monthly_count_used}{' '}
                              <span className="ms-limit-sub">/ {row.monthly_count_limit}</span>
                            </td>
                            <td className="ms-align-center">
                              <div className="ms-progress-wrap">
                                <div className="ms-progress-track">
                                  <div
                                    className={`ms-progress-fill ${tone}`}
                                    style={{ width: `${maxPerc}%` }}
                                  />
                                </div>
                                <span className={`ms-progress-label ${tone === 'ok' ? '' : tone}`}>
                                  {maxPerc.toFixed(1)}%
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <h2 className="ms-heading-lg">Dashboard Overview</h2>
      <div className="ms-overview-grid">
        <div className="ms-kpi-card">
          <p className="ms-kpi-label">Today&apos;s Volume</p>
          <p className="ms-kpi-value">
            ৳ {formatMoney(rows.reduce((sum, row) => sum + (row.live ? row.daily_amount_used : 0), 0))}
          </p>
        </div>
        <div className="ms-kpi-card">
          <p className="ms-kpi-label">Active Numbers</p>
          <p className="ms-kpi-value">{rows.filter((row) => row.active && !row.limit_reached).length}</p>
        </div>
      </div>
    </div>
  );
}

