import { useEffect, useMemo, useState } from 'react';
import { BarChart3, Loader2 } from 'lucide-react';
import { payApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';
import {
  computeTransactionStats,
  createDefaultPeriodFilter,
  filterInvoicesByPeriod,
  formatBdt,
  getAvailableYears,
  getLocalTimeZone,
} from './transactionStats';

const PERIOD_MODES = [
  { id: 'all', label: 'All Time' },
  { id: 'day', label: 'Daily' },
  { id: 'month', label: 'Monthly' },
  { id: 'year', label: 'Yearly' },
  { id: 'range', label: 'Custom Range' },
];

const TREND_MODES = [
  { id: 'daily', label: '7 Days' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'yearly', label: 'Yearly' },
];

const STATUS_COLORS = {
  completed: '#10b981',
  pending: '#f59e0b',
  failed: '#f43f5e',
};

const TYPE_COLORS = {
  Physical: '#10b981',
  Digital: '#06b6d4',
  'Course / EdTech': '#6366f1',
  'Full COD': '#a855f7',
  Other: '#64748b',
};

function StatusDonutChart({ completed, pending, failed, totalCount }) {
  const radius = 58;
  const stroke = 16;
  const circumference = 2 * Math.PI * radius;
  const segments = [
    { key: 'completed', label: 'Completed', color: STATUS_COLORS.completed, ...completed },
    { key: 'pending', label: 'Pending', color: STATUS_COLORS.pending, ...pending },
    { key: 'failed', label: 'Failed / Cancelled', color: STATUS_COLORS.failed, ...failed },
  ];

  let offset = 0;
  return (
    <div className="flex flex-col sm:flex-row items-center gap-6">
      <div className="relative w-40 h-40 shrink-0">
        <svg viewBox="0 0 160 160" className="w-full h-full -rotate-90" role="img" aria-label="Invoice status breakdown">
          <circle cx="80" cy="80" r={radius} fill="none" stroke="rgba(148,163,184,0.16)" strokeWidth={stroke} />
          {totalCount > 0 && segments.map((seg) => {
            const pct = seg.count / totalCount;
            const dash = pct * circumference;
            const currentOffset = offset;
            offset += dash;
            if (dash <= 0) return null;
            return (
              <circle
                key={seg.key}
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={stroke}
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={-currentOffset}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
          <span className="text-2xl font-bold text-white">{totalCount}</span>
          <span className="text-[11px] text-slate-400">Invoices</span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-3">
        {segments.map((seg) => {
          const pct = totalCount > 0 ? ((seg.count / totalCount) * 100).toFixed(1) : '0.0';
          return (
            <div key={seg.key} className="space-y-1">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="flex items-center gap-2 text-slate-200 font-medium">
                  <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: seg.color }} />
                  {seg.label}
                </span>
                <span className="text-slate-300 font-semibold">
                  {seg.count} ({pct}%) · {formatBdt(seg.amount)}
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${totalCount > 0 ? (seg.count / totalCount) * 100 : 0}%`, backgroundColor: seg.color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TrendBarChart({ points = [], compact = false }) {
  const maxAmount = Math.max(1, ...points.map((p) => p.amount));
  const maxCount = Math.max(1, ...points.map((p) => p.count));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm inline-block bg-emerald-500" />
          Completed (৳)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm inline-block bg-amber-500" />
          Pending (৳)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm inline-block bg-rose-500" />
          Failed (৳)
        </span>
      </div>

      <div className="overflow-x-auto pb-2">
        <div
          className={`${compact ? 'min-w-[640px]' : 'min-w-[420px]'} grid gap-1.5 items-end h-56 pt-4 px-1`}
          style={{ gridTemplateColumns: `repeat(${points.length || 1}, minmax(0, 1fr))` }}
        >
          {points.map((point) => {
            const totalPct = point.amount > 0
              ? Math.max(6, (point.amount / maxAmount) * 100)
              : (point.count > 0 ? Math.max(6, (point.count / maxCount) * 20) : 0);
            const completedShare = point.amount > 0 ? (point.completedAmount / point.amount) * 100 : 0;
            const pendingShare = point.amount > 0 ? (point.pendingAmount / point.amount) * 100 : 0;
            const failedShare = point.amount > 0 ? (point.failedAmount / point.amount) * 100 : 0;
            const title = `${point.label}: ${point.count} invoice(s), ${formatBdt(point.amount)} (Paid ${formatBdt(point.completedAmount)}, Pending ${formatBdt(point.pendingAmount)})`;
            const displayLabel = compact ? point.key : point.label;

            return (
              <div key={point.key} className="flex flex-col items-center justify-end h-full gap-1.5" title={title}>
                <span className="text-[10px] text-slate-400 font-medium tabular-nums">
                  {point.count > 0 ? point.count : ''}
                </span>
                <div className="w-full max-w-[38px] h-40 rounded-md bg-slate-800/70 flex flex-col justify-end overflow-hidden">
                  {totalPct > 0 && (
                    <div className="w-full flex flex-col justify-end transition-all duration-300" style={{ height: `${totalPct}%` }}>
                      {failedShare > 0 && <div style={{ height: `${failedShare}%`, backgroundColor: STATUS_COLORS.failed }} />}
                      {pendingShare > 0 && <div style={{ height: `${pendingShare}%`, backgroundColor: STATUS_COLORS.pending }} />}
                      {completedShare > 0 && <div style={{ height: `${completedShare}%`, backgroundColor: STATUS_COLORS.completed }} />}
                    </div>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 whitespace-nowrap">{displayLabel}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function AnalyticsTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  periodFilter: controlledPeriod,
  setPeriodFilter: setControlledPeriod,
  timeZone: providedTimeZone = '',
}) {
  const timeZone = useMemo(() => providedTimeZone || getLocalTimeZone(), [providedTimeZone]);
  const [localPeriod, setLocalPeriod] = useState(() => createDefaultPeriodFilter(timeZone));
  const periodFilter = controlledPeriod || localPeriod;
  const setPeriodFilter = setControlledPeriod || setLocalPeriod;

  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [trendMode, setTrendMode] = useState('daily');

  const activeBrandId = String(selectedBrandId || '');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        setLoading(true);
        setErrorMessage('');
        const rows = await payApi.listInvoices({ brandId: activeBrandId });
        if (!active) return;
        setInvoices(Array.isArray(rows) ? rows : []);
      } catch (err) {
        if (!active) return;
        setErrorMessage(err?.message || 'Failed to load analytics data.');
        setInvoices([]);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [activeBrandId]);

  const availableYears = useMemo(
    () => getAvailableYears(invoices, timeZone),
    [invoices, timeZone],
  );

  const filteredInvoices = useMemo(
    () => filterInvoicesByPeriod(invoices, periodFilter, timeZone),
    [invoices, periodFilter, timeZone],
  );

  const stats = useMemo(
    () => computeTransactionStats(filteredInvoices, brands, timeZone),
    [filteredInvoices, brands, timeZone],
  );

  const isDayMode = periodFilter.mode === 'day';
  const activeTrendPoints = isDayMode
    ? stats.series.hourly
    : (stats.series[trendMode] || stats.series.daily);

  const topProducts = stats.byProduct.slice(0, 8);
  const maxProductAmount = Math.max(1, ...topProducts.map((p) => p.totalAmount));
  const maxTypeAmount = Math.max(1, ...stats.byProductType.map((t) => t.amount));
  const maxBrandAmount = Math.max(1, ...stats.byBrand.map((b) => b.totalAmount));

  const updatePeriod = (patch) => {
    setPeriodFilter((prev) => ({ ...(prev || createDefaultPeriodFilter(timeZone)), ...patch }));
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-white">Analytics &amp; Transaction Analysis</h2>
            <p className="text-sm text-slate-400 mt-1">
              Visual revenue, status, product, and brand breakdowns powered by live invoices.
            </p>
          </div>
          <span className="text-[11px] text-slate-400 whitespace-nowrap">
            Local time: <strong className="text-slate-300">{timeZone}</strong>
          </span>
        </div>

        {/* Shared Brand & Period Selector Bar */}
        <div className="flex flex-wrap items-center gap-3 bg-slate-900/50 border border-slate-800 rounded-xl p-3">
          <select
            aria-label="Filter analytics by brand"
            value={activeBrandId}
            onChange={(e) => setSelectedBrandId?.(e.target.value)}
            className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3.5 py-2 outline-none focus:border-cyan-400 min-w-[180px]"
          >
            <option value="">All Brands</option>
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

          <select
            aria-label="Select period mode"
            value={periodFilter.mode}
            onChange={(e) => updatePeriod({ mode: e.target.value })}
            className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3.5 py-2 outline-none focus:border-cyan-400"
          >
            {PERIOD_MODES.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>

          {periodFilter.mode === 'day' && (
            <input
              type="date"
              aria-label="Select day"
              value={periodFilter.date || ''}
              onChange={(e) => updatePeriod({ date: e.target.value })}
              className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-cyan-400"
            />
          )}

          {periodFilter.mode === 'month' && (
            <input
              type="month"
              aria-label="Select month"
              value={periodFilter.month || ''}
              onChange={(e) => updatePeriod({ month: e.target.value })}
              className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-cyan-400"
            />
          )}

          {periodFilter.mode === 'year' && (
            <select
              aria-label="Select year"
              value={periodFilter.year || ''}
              onChange={(e) => updatePeriod({ year: e.target.value })}
              className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3.5 py-2 outline-none focus:border-cyan-400"
            >
              {availableYears.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          )}

          {periodFilter.mode === 'range' && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Start date"
                value={periodFilter.fromDate || ''}
                onChange={(e) => updatePeriod({ fromDate: e.target.value })}
                className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-cyan-400"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                aria-label="End date"
                value={periodFilter.toDate || ''}
                onChange={(e) => updatePeriod({ toDate: e.target.value })}
                className="bg-slate-950 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-cyan-400"
              />
            </div>
          )}
        </div>
      </div>

      {errorMessage && (
        <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
          {errorMessage}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-6 text-sm text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
          Loading analytics…
        </div>
      ) : filteredInvoices.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-12 text-center">
          <BarChart3 className="w-9 h-9 text-slate-500 mx-auto mb-3" />
          <p className="text-base font-semibold text-white">No invoice data in this period</p>
          <p className="text-sm text-slate-400 mt-1">
            {activeBrandId
              ? 'No invoices match the selected brand and period.'
              : 'No invoices match the selected period.'}
          </p>
        </div>
      ) : (
        <>
          {/* Compact KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Selected Total</p>
              <p className="text-xl font-bold text-white mt-1.5">{formatBdt(stats.totalAmount)}</p>
              <p className="text-xs text-slate-400 mt-1">{stats.totalCount} invoice(s)</p>
            </div>
            <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-300">Paid Revenue</p>
              <p className="text-xl font-bold text-emerald-200 mt-1.5">{formatBdt(stats.completed.amount)}</p>
              <p className="text-xs text-emerald-300/80 mt-1">{stats.completed.count} completed</p>
            </div>
            <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-300">Pending Value</p>
              <p className="text-xl font-bold text-amber-200 mt-1.5">{formatBdt(stats.pending.amount)}</p>
              <p className="text-xs text-amber-300/80 mt-1">{stats.pending.count} pending</p>
            </div>
            <div className="bg-rose-500/5 border border-rose-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-rose-300">Failed / Cancelled</p>
              <p className="text-xl font-bold text-rose-200 mt-1.5">{formatBdt(stats.failed.amount)}</p>
              <p className="text-xs text-rose-300/80 mt-1">{stats.failed.count} failed</p>
            </div>
          </div>

          {/* Status Donut + Trend Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            <div className="lg:col-span-2 bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Status Breakdown</h3>
              <StatusDonutChart
                completed={stats.completed}
                pending={stats.pending}
                failed={stats.failed}
                totalCount={stats.totalCount}
              />
            </div>

            <div className="lg:col-span-3 bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                  {isDayMode ? `Hourly Breakdown (00–23 ${timeZone})` : 'Revenue & Count Trend'}
                </h3>
                {!isDayMode && (
                  <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                    {TREND_MODES.map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => setTrendMode(mode.id)}
                        className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                          trendMode === mode.id
                            ? 'bg-cyan-500 text-slate-950'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <TrendBarChart points={activeTrendPoints} compact={isDayMode} />
            </div>
          </div>

          {/* Top Products + Product Types */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Top Products</h3>
              <div className="space-y-3">
                {topProducts.map((item) => {
                  const totalWidth = item.totalAmount > 0 ? Math.max(4, (item.totalAmount / maxProductAmount) * 100) : 0;
                  const paidShare = item.totalAmount > 0 ? (item.completedAmount / item.totalAmount) * 100 : 0;
                  const pendingShare = item.totalAmount > 0 ? (item.pendingAmount / item.totalAmount) * 100 : 0;
                  return (
                    <div key={item.key} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-200 font-medium truncate" title={item.productName}>
                          {item.productName} <span className="text-slate-500">({item.productType})</span>
                        </span>
                        <span className="text-slate-300 font-semibold whitespace-nowrap">
                          {formatBdt(item.totalAmount)} · {item.totalCount}
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${totalWidth}%` }}>
                          {paidShare > 0 && <div style={{ width: `${paidShare}%`, backgroundColor: STATUS_COLORS.completed }} />}
                          {pendingShare > 0 && <div style={{ width: `${pendingShare}%`, backgroundColor: STATUS_COLORS.pending }} />}
                          {paidShare + pendingShare < 99.9 && (
                            <div className="flex-1" style={{ backgroundColor: STATUS_COLORS.failed }} />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Product Type Breakdown</h3>
              <div className="space-y-3">
                {stats.byProductType.map((item) => {
                  const pctWidth = item.amount > 0 ? Math.max(4, (item.amount / maxTypeAmount) * 100) : 0;
                  return (
                    <div key={item.productType} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-200 font-medium">{item.productType}</span>
                        <span className="text-slate-300 font-semibold whitespace-nowrap">
                          {formatBdt(item.amount)} · {item.count} invoice(s)
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${pctWidth}%`, backgroundColor: TYPE_COLORS[item.productType] || TYPE_COLORS.Other }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Brand Comparison Chart (shown only when "All Brands" is selected) */}
          {!activeBrandId && stats.byBrand.length > 0 && (
            <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Brand Comparison</h3>
              <div className="space-y-3">
                {stats.byBrand.map((row) => {
                  const totalWidth = row.totalAmount > 0 ? Math.max(4, (row.totalAmount / maxBrandAmount) * 100) : 0;
                  const paidShare = row.totalAmount > 0 ? (row.completedAmount / row.totalAmount) * 100 : 0;
                  const pendingShare = row.totalAmount > 0 ? (row.pendingAmount / row.totalAmount) * 100 : 0;
                  return (
                    <div key={row.brandId} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-white font-semibold truncate">{row.brandName}</span>
                        <span className="text-slate-300 font-semibold whitespace-nowrap">
                          {formatBdt(row.totalAmount)} · {row.totalCount} ({row.completedCount} paid / {row.pendingCount} pending / {row.failedCount} failed)
                        </span>
                      </div>
                      <div className="h-3 rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${totalWidth}%` }}>
                          {paidShare > 0 && <div style={{ width: `${paidShare}%`, backgroundColor: STATUS_COLORS.completed }} />}
                          {pendingShare > 0 && <div style={{ width: `${pendingShare}%`, backgroundColor: STATUS_COLORS.pending }} />}
                          {paidShare + pendingShare < 99.9 && (
                            <div className="flex-1" style={{ backgroundColor: STATUS_COLORS.failed }} />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
