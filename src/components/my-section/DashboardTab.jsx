import { Globe, Smartphone } from 'lucide-react';

// Personal MFS limits (per number, per UTC day / month). Values follow the published
// Bangladesh wallet limits and are only used for the tracker/warnings — the hard limits
// enforced at payment time live in ClientMfsObject (`daily_limit` / `monthly_limit`).
export const PROVIDER_LIMITS = {
  bkash: { dailyCount: 100, dailyAmt: 50000, monthlyCount: 250, monthlyAmt: 300000 },
  nagad: { dailyCount: 50, dailyAmt: 50000, monthlyCount: 100, monthlyAmt: 300000 },
  upay: { dailyCount: 100, dailyAmt: 50000, monthlyCount: 1000, monthlyAmt: 300000 },
  // Rocket keeps its transaction-count limits (1,00,000 / 10,00,000) as documented.
  rocket: { dailyCount: 100000, dailyAmt: 50000, monthlyCount: 1000000, monthlyAmt: 300000 },
  cellfin: { dailyCount: 50, dailyAmt: 25000, monthlyCount: 300, monthlyAmt: 200000 },
  islamic_wallet: { dailyCount: 20, dailyAmt: 25000, monthlyCount: 100, monthlyAmt: 100000 },
  mcash: { dailyCount: 50, dailyAmt: 25000, monthlyCount: 200, monthlyAmt: 150000 },
  ok_wallet: { dailyCount: 50, dailyAmt: 30000, monthlyCount: 300, monthlyAmt: 200000 },
  pathao_pay: { dailyCount: 50, dailyAmt: 25000, monthlyCount: 300, monthlyAmt: 200000 },
  tap: { dailyCount: 100, dailyAmt: 100000, monthlyCount: 1000, monthlyAmt: 1000000 },
};

export const DEFAULT_LIMITS = { dailyCount: 100, dailyAmt: 30000, monthlyCount: 100, monthlyAmt: 300000 };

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
  rocket: 'Rocket: 1,00,000 daily / 10,00,000 monthly transactions (config-driven)',
  cellfin: 'CellFin: per-wallet limit, confirm with the app before a big campaign',
  islamic_wallet: 'Islamic Wallet: 20 transactions / day',
  mcash: 'mCash: per-wallet limit, confirm with the app',
  ok_wallet: 'OK Wallet: per-wallet limit, confirm with the app',
  pathao_pay: 'Pathao Pay: per-wallet limit, confirm with the app',
  tap: 'TAP: 1,00,000 daily / 10,00,000 monthly transactions',
};

export function providerLabel(key) {
  const id = String(key || '').trim().toLowerCase();
  return PROVIDER_LABELS[id] || String(key || 'Gateway').toUpperCase();
}

export function providerLimits(key, overrides = null) {
  const id = String(key || '').trim().toLowerCase();
  const base = PROVIDER_LIMITS[id] || DEFAULT_LIMITS;
  const custom = overrides && typeof overrides === 'object' ? overrides[id] : null;
  return custom && typeof custom === 'object' ? { ...base, ...custom } : base;
}

export default function DashboardTab({ devices = [], gatewayNumbers = [], brands = [], providerLimitsConfig = null }) {
  const warnings = [];
  gatewayNumbers.forEach((gw) => {
    const isPersonal = gw.type === 'personal' || !gw.type;
    if (!isPersonal || !gw.brand_id) return;

    const providerName = providerLabel(gw.provider);
    const matchedBrand = brands.find((b) => String(b.id) === String(gw.brand_id));
    const bName = gw.brand_name || matchedBrand?.name || 'Unknown Brand';
    const lim = providerLimits(gw.provider, providerLimitsConfig);

    const maxPerc = Math.max(
      (Number(gw.daily_count) || 0) / lim.dailyCount,
      (Number(gw.daily_amount) || 0) / lim.dailyAmt,
      (Number(gw.monthly_count) || 0) / lim.monthlyCount,
      (Number(gw.monthly_volume) || 0) / lim.monthlyAmt,
    );
    const hasNumber2 = Boolean(gw.number_2);
    const hasNumber3 = Array.isArray(gw.additional_numbers) && gw.additional_numbers.length > 0;
    const currentLevel = Math.floor(maxPerc);
    const percInLevel = maxPerc - currentLevel;

    if (currentLevel === 0) {
      if (percInLevel >= 0.8) {
        warnings.push({
          brand: bName,
          msg: !hasNumber2
            ? `${providerName} at ${(percInLevel * 100).toFixed(0)}%. Please add a 2nd Number!`
            : `${providerName} at ${(percInLevel * 100).toFixed(0)}%. Ensure 2nd Number is online.`,
        });
      }
    } else if (currentLevel === 1) {
      if (!hasNumber2) {
        warnings.push({
          brand: bName,
          msg: `${providerName} Limit Reached (100%). Please add a 2nd Number immediately!`,
        });
      } else if (percInLevel >= 0.8) {
        warnings.push({
          brand: bName,
          msg: !hasNumber3
            ? `${providerName} 2nd NM at ${(percInLevel * 100).toFixed(0)}%. Please add a 3rd Number!`
            : `${providerName} 2nd NM at ${(percInLevel * 100).toFixed(0)}%. Ensure 3rd Number is online.`,
        });
      } else if (percInLevel === 0 && maxPerc === 1) {
        warnings.push({
          brand: bName,
          msg: `${providerName} routed to 2nd Number. Ensure it is online.`,
        });
      } else {
        warnings.push({
          brand: bName,
          msg: `${providerName} routed to 2nd Number.`,
        });
      }
    } else if (!hasNumber2) {
      warnings.push({
        brand: bName,
        msg: `${providerName} Limit Reached! Please add a 2nd Number immediately!`,
      });
    } else if (!hasNumber3) {
      warnings.push({
        brand: bName,
        msg: `${providerName} 2nd Limit Reached! Please add a 3rd Number immediately!`,
      });
    } else if (percInLevel >= 0.8) {
      warnings.push({
        brand: bName,
        msg: `${providerName} 3rd NM at ${(percInLevel * 100).toFixed(0)}%.`,
      });
    } else {
      warnings.push({
        brand: bName,
        msg: `${providerName} routed to 3rd Number.`,
      });
    }
  });

  const groupedGateways = gatewayNumbers
    .filter((gw) => gw.brand_id)
    .reduce((acc, gw) => {
      const matchedBrand = brands.find((b) => String(b.id) === String(gw.brand_id));
      const brandName = gw.brand_name || matchedBrand?.name || 'Unknown Brand';
      if (!acc[brandName]) acc[brandName] = [];
      acc[brandName].push(gw);
      return acc;
    }, {});

  return (
    <div className="ms-container ms-narrow">
      <div className="ms-block">
        <h2 className="ms-heading-lg">Device Status ({devices.length} Added)</h2>
        {devices.length === 0 ? (
          <div className="ms-empty-box">
            No devices added yet. Go to Apps to connect your device.
          </div>
        ) : (
          <div className="ms-stack-sm">
            {devices.map((dev, idx) => {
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

      <div className="ms-block">
        <h2 className="ms-heading-lg">Gateway Tracker (Volume &amp; Count)</h2>
        {warnings.length > 0 && (
          <div className="ms-warning-list">
            {warnings.map((w, i) => (
              <span key={i} className="ms-warning-chip">
                ⚠️ <strong className="ms-text-white">[{w.brand}]</strong> {w.msg}
              </span>
            ))}
          </div>
        )}

        {Object.keys(groupedGateways).length === 0 ? (
          <div className="ms-empty-box">No gateways configured yet.</div>
        ) : (
          <div className="ms-stack-md">
            {Object.entries(groupedGateways).map(([brandName, gateways]) => (
              <div key={brandName} className="ms-card-table">
                <div className="ms-card-table-head">
                  <h3>
                    <Globe size={19} className="ms-text-blue" />
                    {brandName}
                  </h3>
                  <span className="ms-count-badge">{gateways.length} Gateways</span>
                </div>
                <div className="ms-table-scroll">
                  <table className="ms-table">
                    <thead>
                      <tr>
                        <th>Gateway</th>
                        <th>Number</th>
                        <th className="ms-align-right">Daily Trx</th>
                        <th className="ms-align-right">Daily Vol (৳)</th>
                        <th className="ms-align-right">Monthly Trx</th>
                        <th className="ms-align-right">Monthly Vol (৳)</th>
                        <th className="ms-align-center">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gateways.map((gw, idx) => {
                        const monthlyVol = Number(gw.monthly_volume) || 0;
                        const dailyVol = Number(gw.daily_amount) || 0;
                        const monthlyCount = Number(gw.monthly_count) || 0;
                        const dailyCount = Number(gw.daily_count) || 0;
                        const isPersonal = gw.type === 'personal' || !gw.type;
                        const lim = providerLimits(gw.provider, providerLimitsConfig);

                        const limitDailyCount = isPersonal ? lim.dailyCount : 999999;
                        const limitDailyAmount = isPersonal ? lim.dailyAmt : 9999999;
                        const limitMonthlyCount = isPersonal ? lim.monthlyCount : 999999;
                        const limitMonthlyAmount = isPersonal ? lim.monthlyAmt : 9999999;

                        const percDailyCount = (dailyCount / limitDailyCount) * 100;
                        const percDailyAmount = (dailyVol / limitDailyAmount) * 100;
                        const percMonthlyCount = (monthlyCount / limitMonthlyCount) * 100;
                        const percMonthlyAmount = (monthlyVol / limitMonthlyAmount) * 100;
                        const isNearLimit =
                          percDailyCount >= 80 ||
                          percDailyAmount >= 80 ||
                          percMonthlyCount >= 80 ||
                          percMonthlyAmount >= 80;
                        const isCrossed =
                          percDailyCount >= 100 ||
                          percDailyAmount >= 100 ||
                          percMonthlyCount >= 100 ||
                          percMonthlyAmount >= 100;
                        const maxPerc = Math.max(percDailyCount, percDailyAmount, percMonthlyCount, percMonthlyAmount);

                        return (
                          <tr key={gw.id || idx} className={isNearLimit && !isCrossed ? 'ms-row-alert' : ''}>
                            <td>
                              <div className="ms-provider-cell">
                                <span title={PROVIDER_NOTES[String(gw.provider || '').toLowerCase()] || ''}>
                                  {providerLabel(gw.provider)}
                                </span>
                                {!isPersonal && <span className="ms-merchant-tag">MERCHANT</span>}
                              </div>
                            </td>
                            <td>
                              <div className="ms-number-stack">
                                <div className="ms-number-line">
                                  <span className={isCrossed ? 'ms-strike' : 'ms-text-white'}>{gw.number}</span>
                                  {!isCrossed ? (
                                    <span className="ms-badge-emerald">✅ ACTIVE</span>
                                  ) : (
                                    <span className="ms-badge-red">LIMIT REACHED</span>
                                  )}
                                </div>
                                {gw.number_2 && (
                                  <div className="ms-number-line">
                                    <span className={isCrossed ? 'ms-text-white' : 'ms-muted-text'}>{gw.number_2}</span>
                                    {isCrossed ? (
                                      <span className="ms-badge-emerald">✅ ACTIVE</span>
                                    ) : (
                                      <span className="ms-badge-slate">STANDBY</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${percDailyCount >= 80 ? 'danger' : ''}`}>
                              {dailyCount}{' '}
                              <span className="ms-limit-sub">
                                / {isPersonal ? (limitDailyCount >= 100000 ? `${limitDailyCount / 100000}L` : limitDailyCount.toLocaleString()) : '∞'}
                              </span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${percDailyAmount >= 80 ? 'danger' : ''}`}>
                              {dailyVol.toLocaleString()}{' '}
                              <span className="ms-limit-sub">/ {isPersonal ? `${limitDailyAmount / 1000}k` : '∞'}</span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${percMonthlyCount >= 80 ? 'danger' : ''}`}>
                              {monthlyCount}{' '}
                              <span className="ms-limit-sub">
                                / {isPersonal ? (limitMonthlyCount >= 100000 ? `${limitMonthlyCount / 100000}L` : limitMonthlyCount.toLocaleString()) : '∞'}
                              </span>
                            </td>
                            <td className={`ms-align-right ms-num-cell ${percMonthlyAmount >= 80 ? 'danger' : ''}`}>
                              {monthlyVol.toLocaleString()}{' '}
                              <span className="ms-limit-sub">/ {isPersonal ? `${limitMonthlyAmount / 100000}L` : '∞'}</span>
                            </td>
                            <td className="ms-align-center">
                              <div className="ms-progress-wrap">
                                <div className="ms-progress-track">
                                  <div
                                    className={`ms-progress-fill ${isNearLimit ? 'danger' : 'ok'}`}
                                    style={{ width: `${Math.min(maxPerc, 100)}%` }}
                                  />
                                </div>
                                <span className={`ms-progress-label ${isNearLimit ? 'danger' : ''}`}>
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
        <p className="ms-muted-xs">
          Limits shown here are the Bangladesh wallet placeholders used for the tracker. Rocket keeps{' '}
          <strong>1,00,000 daily / 10,00,000 monthly</strong> transactions, and every number&apos;s real
          limit comes from the device config (ClientMfsObject <code>daily_limit</code> /{' '}
          <code>monthly_limit</code>) — not from this table.
        </p>
      </div>

      <h2 className="ms-heading-lg">Dashboard Overview</h2>
      <div className="ms-overview-grid">
        <div className="ms-kpi-card">
          <p className="ms-kpi-label">Today&apos;s Volume</p>
          <p className="ms-kpi-value">৳ 0</p>
        </div>
        <div className="ms-kpi-card">
          <p className="ms-kpi-label">Pending Invoices</p>
          <p className="ms-kpi-value">0</p>
        </div>
      </div>
    </div>
  );
}
