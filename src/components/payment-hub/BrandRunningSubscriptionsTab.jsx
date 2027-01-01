import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  Info,
  Loader2,
  Minus,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { fetchAdminSubscriptionsOverview, revokeAdminInvoiceService } from './accessClient';

const CATEGORY_META = [
  {
    key: 'full_payment',
    label: 'Full Payment',
    shortLabel: 'Full Pay',
    color: '#22d3ee',
    badgeClass: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
  },
  {
    key: 'influencer_discount',
    label: 'Influencer Discount (1st Month)',
    shortLabel: 'Influencer (M1)',
    color: '#a78bfa',
    badgeClass: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
  },
  {
    key: 'admin_discount',
    label: 'Admin Discount',
    shortLabel: 'Admin Disc.',
    color: '#f59e0b',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  {
    key: 'admin_full_discount',
    label: 'Admin Full Discount (Free)',
    shortLabel: 'Admin Free',
    color: '#10b981',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  },
];

function defaultMonthValue() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMoney(amount, currency = 'BDT') {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? num : 0;
  const symbol = String(currency || 'BDT').toUpperCase() === 'USD' ? '$' : '৳';
  return `${symbol}${safe.toLocaleString('en-US', { minimumFractionDigits: safe % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toISOString().slice(0, 10);
}

function DeltaBadge({ delta = 0, deltaPct = 0, trend = 'flat', suffix = '' }) {
  const isUp = trend === 'up';
  const isDown = trend === 'down';
  const cls = isUp
    ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
    : isDown
      ? 'border-rose-500/35 bg-rose-500/15 text-rose-200'
      : 'border-slate-700 bg-slate-800/70 text-slate-300';
  const Icon = isUp ? ArrowUpRight : isDown ? ArrowDownRight : Minus;
  const pctLabel = deltaPct === null
    ? 'New'
    : `${deltaPct > 0 ? '+' : ''}${Number(deltaPct).toFixed(1)}%`;
  const deltaLabel = delta > 0 ? `+${delta}${suffix}` : `${delta}${suffix}`;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums ${cls}`}>
      <Icon className="h-3 w-3 shrink-0" />
      {pctLabel} ({deltaLabel})
    </span>
  );
}

function StatusBadge({ status = 'active' }) {
  const st = String(status || 'active').toLowerCase();
  const map = {
    active: ['Active', 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'],
    expiring_soon: ['Expiring Soon', 'border-amber-500/35 bg-amber-500/15 text-amber-200'],
    lifetime: ['Lifetime', 'border-cyan-500/35 bg-cyan-500/15 text-cyan-200'],
    expired: ['Expired', 'border-rose-500/35 bg-rose-500/15 text-rose-200'],
  };
  const [label, cls] = map[st] || ['Active', 'border-slate-700 bg-slate-800 text-slate-200'];
  return (
    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
      {label}
    </span>
  );
}

function CycleBadge({ label = 'Month 1' }) {
  const l = String(label || 'Month 1');
  const cls = l === 'Lifetime'
    ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
    : l === 'Renewal'
      ? 'border-slate-600 bg-slate-800 text-slate-200'
      : 'border-violet-500/35 bg-violet-500/10 text-violet-200';
  return (
    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
      {l}
    </span>
  );
}

function GroupedComparisonChart({ categories, month, prevMonth }) {
  const rows = CATEGORY_META.map((meta) => ({
    ...meta,
    prev: Number(categories?.[meta.key]?.prev_count) || 0,
    curr: Number(categories?.[meta.key]?.current_count) || 0,
  }));
  const maxVal = Math.max(1, ...rows.flatMap((r) => [r.prev, r.curr]));
  const chartHeight = 160;
  const chartWidth = 520;
  const padLeft = 36;
  const padBottom = 34;
  const padTop = 18;
  const plotH = chartHeight - padTop - padBottom;
  const plotW = chartWidth - padLeft - 16;
  const groupW = plotW / rows.length;
  const barW = Math.min(28, groupW * 0.3);

  const ticks = [0, Math.ceil(maxVal / 2), maxVal];

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-white">Month-over-Month Brand Counts</h4>
          <p className="text-xs text-slate-400">
            Comparing {prevMonth || 'previous month'} vs {month || 'current month'}
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-600" />
            {prevMonth || 'Prev'}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-cyan-400" />
            {month || 'Current'}
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        className="h-auto w-full"
        role="img"
        aria-label="Month-over-month grouped bar chart comparing brand counts across four subscription categories"
      >
        {ticks.map((t) => {
          const y = padTop + plotH - (t / maxVal) * plotH;
          return (
            <g key={`tick-${t}`}>
              <line x1={padLeft} y1={y} x2={chartWidth - 12} y2={y} stroke="#1e293b" strokeWidth="1" />
              <text x={padLeft - 6} y={y + 4} textAnchor="end" fill="#64748b" fontSize="10">
                {t}
              </text>
            </g>
          );
        })}

        {rows.map((row, idx) => {
          const cx = padLeft + idx * groupW + groupW / 2;
          const prevH = (row.prev / maxVal) * plotH;
          const currH = (row.curr / maxVal) * plotH;
          const prevX = cx - barW - 3;
          const currX = cx + 3;
          const prevY = padTop + plotH - prevH;
          const currY = padTop + plotH - currH;
          return (
            <g key={row.key}>
              <rect x={prevX} y={prevY} width={barW} height={Math.max(prevH, 0)} rx="4" fill="#475569" />
              <rect x={currX} y={currY} width={barW} height={Math.max(currH, 0)} rx="4" fill={row.color} />
              <text x={prevX + barW / 2} y={Math.max(prevY - 4, 11)} textAnchor="middle" fill="#94a3b8" fontSize="9.5">
                {row.prev}
              </text>
              <text x={currX + barW / 2} y={Math.max(currY - 4, 11)} textAnchor="middle" fill="#f8fafc" fontSize="9.5" fontWeight="700">
                {row.curr}
              </text>
              <text x={cx} y={chartHeight - 12} textAnchor="middle" fill="#cbd5e1" fontSize="10">
                {row.shortLabel}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function CategoryDonutChart({ categories, totalBrands }) {
  const size = 156;
  const stroke = 20;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const safeTotal = Math.max(0, Number(totalBrands) || 0);

  let offset = 0;
  const segments = CATEGORY_META.map((meta) => {
    const count = Number(categories?.[meta.key]?.current_count) || 0;
    const share = safeTotal > 0 ? count / safeTotal : 0;
    const dash = share * circumference;
    const seg = {
      ...meta,
      count,
      sharePct: safeTotal > 0 ? ((count / safeTotal) * 100).toFixed(1) : '0.0',
      dash,
      offset,
    };
    offset += dash;
    return seg;
  });

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="mb-3">
        <h4 className="text-sm font-bold text-white">Category Share</h4>
        <p className="text-xs text-slate-400">Distribution of active brands this month</p>
      </div>
      <div className="flex flex-wrap items-center gap-5">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="shrink-0"
          role="img"
          aria-label="Donut chart showing share of running brands across subscription categories"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#1e293b"
            strokeWidth={stroke}
          />
          {safeTotal > 0 && segments.map((seg) => (
            seg.dash > 0 ? (
              <circle
                key={seg.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={stroke}
                strokeDasharray={`${seg.dash} ${circumference - seg.dash}`}
                strokeDashoffset={-seg.offset}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              />
            ) : null
          ))}
          <text x="50%" y="48%" textAnchor="middle" fill="#f8fafc" fontSize="22" fontWeight="800">
            {safeTotal}
          </text>
          <text x="50%" y="61%" textAnchor="middle" fill="#94a3b8" fontSize="10">
            brands
          </text>
        </svg>
        <div className="min-w-[160px] flex-1 space-y-2">
          {segments.map((seg) => (
            <div key={seg.key} className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 text-slate-300">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: seg.color }} />
                {seg.label}
              </span>
              <span className="font-semibold text-slate-100 tabular-nums">
                {seg.count} ({seg.sharePct}%)
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function BrandRunningSubscriptionsTab() {
  const [month, setMonth] = useState(() => defaultMonthValue());
  const [activeCategory, setActiveCategory] = useState('full_payment');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revokeBrandCode, setRevokeBrandCode] = useState('');
  const [revokeInvoiceId, setRevokeInvoiceId] = useState('');
  const [revokeConfirmed, setRevokeConfirmed] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeFeedback, setRevokeFeedback] = useState(null);

  const loadOverview = useCallback(async (targetMonth) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAdminSubscriptionsOverview(targetMonth || month);
      if (!res.ok) {
        setError(res.data?.message || 'Unable to load running subscriptions.');
        setData(null);
      } else {
        setData(res.data);
      }
    } catch {
      setError('Unable to load running subscriptions.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void loadOverview(month);
  }, [month, loadOverview]);

  async function handleRevokeInvoice(event) {
    event.preventDefault();
    const cleanBrand = revokeBrandCode.trim();
    const cleanInvoice = revokeInvoiceId.trim();
    if (!cleanBrand || !cleanInvoice || !revokeConfirmed) return;
    setRevokeBusy(true);
    setRevokeFeedback(null);
    try {
      const res = await revokeAdminInvoiceService({
        brand_code: cleanBrand,
        invoice_id: cleanInvoice,
        confirm: true,
      });
      if (!res.ok) {
        setRevokeFeedback({
          type: 'error',
          message: res.data?.message || res.data?.error || 'Could not revoke this invoice.',
        });
      } else {
        const list = Array.isArray(res.data?.revoked_services) && res.data.revoked_services.length
          ? res.data.revoked_services.join(', ')
          : 'none active';
        setRevokeFeedback({
          type: 'success',
          message: `Revoked ${cleanInvoice} on brand ${cleanBrand}. Cleared services: ${list}. Brand profile, posts, courses, and domain were left untouched.`,
        });
        setRevokeConfirmed(false);
        setRevokeInvoiceId('');
        await loadOverview(month);
      }
    } catch {
      setRevokeFeedback({
        type: 'error',
        message: 'Could not reach the server to revoke this invoice.',
      });
    } finally {
      setRevokeBusy(false);
    }
  }

  const summary = data?.summary || {
    current_month_total_brands: 0,
    prev_month_total_brands: 0,
    brands_delta: 0,
    brands_delta_pct: 0,
    brands_trend: 'flat',
    current_month_revenue: 0,
    prev_month_revenue: 0,
    revenue_delta: 0,
    revenue_delta_pct: 0,
    revenue_trend: 'flat',
    currency: 'BDT',
  };
  const categories = data?.categories || {};
  const activeRows = useMemo(() => {
    const list = Array.isArray(data?.by_category?.[activeCategory])
      ? data.by_category[activeCategory]
      : [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((row) => (
      String(row.brand_code || '').toLowerCase().includes(q)
      || String(row.brand_name || '').toLowerCase().includes(q)
      || String(row.coupon_code || '').toLowerCase().includes(q)
    ));
  }, [data, activeCategory, search]);

  return (
    <div className="mt-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div>
          <h3 className="text-base font-bold text-white">Brand Running Subscriptions</h3>
          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-cyan-200/85">
            <Info className="h-3.5 w-3.5 shrink-0" />
            Influencer discounts apply to Month 1 only; Month 2+ auto-bills at Full Payment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300">
            <Calendar className="h-3.5 w-3.5 text-cyan-300" />
            <input
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value || defaultMonthValue())}
              className="bg-transparent text-xs font-semibold text-white outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => void loadOverview(month)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-500/60 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Compact SuperAdmin Test Invoice Revocation Control */}
      <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
            <span>Revoke / Reset Erroneous Test Invoice</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setRevokeOpen((prev) => !prev);
              setRevokeFeedback(null);
            }}
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/20"
          >
            {revokeOpen ? 'Hide' : 'Open Tool'}
          </button>
        </div>

        {revokeOpen && (
          <form onSubmit={handleRevokeInvoice} className="mt-3 space-y-3 border-t border-amber-500/20 pt-3">
            <p className="text-xs text-amber-100/85">
              Revokes only the services activated by this invoice — does NOT delete the brand, posts, courses, or domain.
            </p>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="grid gap-1 text-[11px] font-semibold text-slate-300">
                <span>Brand Code</span>
                <input
                  type="text"
                  value={revokeBrandCode}
                  onChange={(event) => setRevokeBrandCode(event.target.value)}
                  placeholder="2-000002"
                  autoComplete="off"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 outline-none focus:border-amber-400"
                />
              </label>
              <label className="grid gap-1 text-[11px] font-semibold text-slate-300">
                <span>Invoice ID</span>
                <input
                  type="text"
                  value={revokeInvoiceId}
                  onChange={(event) => setRevokeInvoiceId(event.target.value)}
                  placeholder="BIL-20270101-88A6705C"
                  autoComplete="off"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 outline-none focus:border-amber-400"
                />
              </label>
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={revokeConfirmed}
                onChange={(event) => setRevokeConfirmed(event.target.checked)}
                className="mt-0.5 accent-amber-500"
              />
              <span>
                I confirm: mark this exact invoice as revoked and clear only the active services it granted on the specified brand.
              </span>
            </label>
            {revokeFeedback && (
              <div
                role={revokeFeedback.type === 'error' ? 'alert' : 'status'}
                className={`rounded-lg border px-3 py-2 text-xs ${
                  revokeFeedback.type === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                {revokeFeedback.message}
              </div>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={revokeBusy || !revokeBrandCode.trim() || !revokeInvoiceId.trim() || !revokeConfirmed}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {revokeBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                {revokeBusy ? 'Revoking…' : 'Revoke Invoice Services'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Total Running Brands ({data?.month || month})
          </p>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-3xl font-extrabold text-white tabular-nums">
              {summary.current_month_total_brands}
            </p>
            <DeltaBadge
              delta={summary.brands_delta}
              deltaPct={summary.brands_delta_pct}
              trend={summary.brands_trend}
            />
          </div>
          <p className="mt-1 text-xs text-slate-400 tabular-nums">
            Previous month ({data?.prev_month || '—'}): {summary.prev_month_total_brands} brands
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Net Revenue ({data?.month || month})
          </p>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-3xl font-extrabold text-white tabular-nums">
              {formatMoney(summary.current_month_revenue, summary.currency)}
            </p>
            <DeltaBadge
              delta={summary.revenue_delta}
              deltaPct={summary.revenue_delta_pct}
              trend={summary.revenue_trend}
            />
          </div>
          <p className="mt-1 text-xs text-slate-400 tabular-nums">
            Previous month ({data?.prev_month || '—'}): {formatMoney(summary.prev_month_revenue, summary.currency)}
          </p>
        </div>
      </div>

      {/* Pure Responsive Inline SVG Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <GroupedComparisonChart
          categories={categories}
          month={data?.month || month}
          prevMonth={data?.prev_month || ''}
        />
        <CategoryDonutChart
          categories={categories}
          totalBrands={summary.current_month_total_brands}
        />
      </div>

      {/* 4 Category Sub-Tabs */}
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {CATEGORY_META.map((meta) => {
          const stat = categories?.[meta.key] || { current_count: 0, count_delta: 0, count_delta_pct: 0, trend: 'flat', current_revenue: 0 };
          const active = activeCategory === meta.key;
          return (
            <button
              key={meta.key}
              type="button"
              onClick={() => setActiveCategory(meta.key)}
              className={`rounded-xl border p-3 text-left transition ${
                active
                  ? 'border-cyan-500 bg-cyan-500/10'
                  : 'border-slate-800 bg-slate-900/40 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-200">{meta.label}</span>
                <span className={`rounded-full border px-2 py-0.5 text-xs font-bold tabular-nums ${meta.badgeClass}`}>
                  {stat.current_count}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-400 tabular-nums">
                  {formatMoney(stat.current_revenue, summary.currency)}
                </span>
                <DeltaBadge
                  delta={stat.count_delta}
                  deltaPct={stat.count_delta_pct}
                  trend={stat.trend}
                />
              </div>
            </button>
          );
        })}
      </div>

      {/* Search & Brand Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-sm font-bold text-white">
            {CATEGORY_META.find((m) => m.key === activeCategory)?.label} ({activeRows.length})
          </h4>
          <label className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search brand code, name, or coupon…"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-8 pr-3 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-500"
            />
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
                <th className="py-2 pr-3">Brand</th>
                <th className="py-2 pr-3">Services</th>
                <th className="py-2 pr-3">Original</th>
                <th className="py-2 pr-3">Discount</th>
                <th className="py-2 pr-3">Net Paid</th>
                <th className="py-2 pr-3">Coupon / Source</th>
                <th className="py-2 pr-3">Cycle</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Period</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading subscription records…
                    </span>
                  </td>
                </tr>
              )}
              {!loading && activeRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    No running brands in this category for {data?.month || month}.
                  </td>
                </tr>
              )}
              {!loading && activeRows.map((row) => (
                <tr key={`${row.brand_code}-${row.category}-${row.started_at}`} className="hover:bg-slate-800/30">
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-white">{row.brand_name || row.brand_code}</div>
                    <div className="font-mono text-[11px] text-slate-400">{row.brand_code}</div>
                  </td>
                  <td className="py-2.5 pr-3 text-slate-300">
                    {Array.isArray(row.services) && row.services.length
                      ? row.services.slice(0, 3).join(', ') + (row.services.length > 3 ? ` +${row.services.length - 3}` : '')
                      : '—'}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-300 tabular-nums">
                    {formatMoney(row.original_amount, row.currency)}
                  </td>
                  <td className="py-2.5 pr-3 font-semibold text-amber-200 tabular-nums">
                    {Number(row.discount_pct) > 0 ? `${row.discount_pct}%` : '0%'}
                  </td>
                  <td className="py-2.5 pr-3 font-bold text-white tabular-nums">
                    {formatMoney(row.net_amount, row.currency)}
                  </td>
                  <td className="py-2.5 pr-3">
                    {row.coupon_code && (
                      <div className="font-mono text-[11px] font-semibold text-cyan-200">{row.coupon_code}</div>
                    )}
                    <div className="text-[11px] text-slate-400">{row.discount_source || 'Regular Price'}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <CycleBadge label={row.cycle_label} />
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="py-2.5 text-[11px] text-slate-400 tabular-nums">
                    <div>{formatDate(row.started_at)}</div>
                    <div>{row.cycle_label === 'Lifetime' ? 'No expiry' : `→ ${formatDate(row.expires_at)}`}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
