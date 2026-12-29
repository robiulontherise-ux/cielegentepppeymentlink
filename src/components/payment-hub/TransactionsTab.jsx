import { useEffect, useMemo, useState } from 'react';
import { Loader2, ReceiptText } from 'lucide-react';
import { payApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';
import {
  classifyProductType,
  computeTransactionStats,
  createDefaultPeriodFilter,
  filterInvoicesByPeriod,
  formatBdt,
  formatInvoiceDateTime,
  getAvailableYears,
  getInvoiceAmount,
  getLocalTimeZone,
  normalizeStatus,
  parseUtcTimestamp,
  resolveInvoiceBrandName,
  resolveInvoiceProductName,
} from './transactionStats';

const STATUS_BADGE_CLASSES = {
  completed: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  pending: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  failed: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
};

const TYPE_BADGE_CLASSES = {
  Physical: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20',
  Digital: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20',
  'Course / EdTech': 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20',
  'Full COD': 'bg-purple-500/10 text-purple-300 border-purple-500/20',
  Other: 'bg-slate-500/10 text-slate-300 border-slate-500/20',
};

const PERIOD_MODES = [
  { id: 'all', label: 'All Time' },
  { id: 'day', label: 'Daily' },
  { id: 'month', label: 'Monthly' },
  { id: 'year', label: 'Yearly' },
  { id: 'range', label: 'Custom Range' },
];

export default function TransactionsTab({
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
        setErrorMessage(err?.message || 'Failed to load transactions.');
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

  const sortedInvoices = useMemo(
    () =>
      [...filteredInvoices].sort((a, b) => {
        const ta = parseUtcTimestamp(a?.created_at)?.getTime() || 0;
        const tb = parseUtcTimestamp(b?.created_at)?.getTime() || 0;
        return tb - ta;
      }),
    [filteredInvoices],
  );

  const updatePeriod = (patch) => {
    setPeriodFilter((prev) => ({ ...(prev || createDefaultPeriodFilter(timeZone)), ...patch }));
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-white">Transactions Ledger</h2>
            <p className="text-sm text-slate-400 mt-1">
              Read-only accounting totals and per-brand / per-product breakdowns.
            </p>
          </div>
          <span className="text-[11px] text-slate-400 whitespace-nowrap">
            Local time: <strong className="text-slate-300">{timeZone}</strong>
          </span>
        </div>

        {/* Shared Brand & Period Selector Bar */}
        <div className="flex flex-wrap items-center gap-3 bg-slate-900/50 border border-slate-800 rounded-xl p-3">
          <select
            aria-label="Filter transactions by brand"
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
          Loading transactions…
        </div>
      ) : (
        <>
          {/* Top Status Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Total Transactions</p>
              <p className="text-2xl font-bold text-white mt-2">{formatBdt(stats.totalAmount)}</p>
              <p className="text-xs text-slate-400 mt-1">{stats.totalCount} invoice(s)</p>
            </div>
            <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-300">Completed (Paid)</p>
              <p className="text-2xl font-bold text-emerald-200 mt-2">{formatBdt(stats.completed.amount)}</p>
              <p className="text-xs text-emerald-300/80 mt-1">{stats.completed.count} invoice(s)</p>
            </div>
            <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-300">Pending</p>
              <p className="text-2xl font-bold text-amber-200 mt-2">{formatBdt(stats.pending.amount)}</p>
              <p className="text-xs text-amber-300/80 mt-1">{stats.pending.count} invoice(s)</p>
            </div>
            <div className="bg-rose-500/5 border border-rose-500/20 rounded-xl p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-rose-300">Failed / Cancelled</p>
              <p className="text-2xl font-bold text-rose-200 mt-2">{formatBdt(stats.failed.amount)}</p>
              <p className="text-xs text-rose-300/80 mt-1">{stats.failed.count} invoice(s)</p>
            </div>
          </div>

          {/* Time Totals */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              { label: `Today (${timeZone})`, data: stats.today },
              { label: 'This Month', data: stats.thisMonth },
              { label: 'This Year', data: stats.thisYear },
            ].map((item) => (
              <div key={item.label} className="bg-slate-900/50 border border-slate-800 rounded-xl p-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{item.label}</p>
                  <span className="text-xs font-medium text-slate-400">{item.data.count} total</span>
                </div>
                <p className="text-xl font-bold text-white mt-2">{formatBdt(item.data.amount)}</p>
                <div className="flex flex-wrap gap-3 text-xs mt-2">
                  <span className="text-emerald-300">
                    Paid: {item.data.completed.count} ({formatBdt(item.data.completed.amount)})
                  </span>
                  <span className="text-amber-300">
                    Pending: {item.data.pending.count} ({formatBdt(item.data.pending.amount)})
                  </span>
                </div>
              </div>
            ))}
          </div>

          {filteredInvoices.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-10 text-center">
              <ReceiptText className="w-8 h-8 text-slate-500 mx-auto mb-3" />
              <p className="text-base font-semibold text-white">No transactions in this period</p>
              <p className="text-sm text-slate-400 mt-1">
                {activeBrandId
                  ? 'No invoices match the selected brand and period.'
                  : 'No invoices match the selected period.'}
              </p>
            </div>
          ) : (
            <>
              {/* Per Brand Breakdown */}
              <div className="bg-slate-900/40 border border-slate-800 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-800">
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">Per Brand Breakdown</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm text-slate-300">
                    <thead className="bg-slate-900 text-slate-400 text-xs uppercase font-bold">
                      <tr>
                        <th className="px-4 py-3">Brand</th>
                        <th className="px-4 py-3 text-right">Total</th>
                        <th className="px-4 py-3 text-right">Pending</th>
                        <th className="px-4 py-3 text-right">Completed</th>
                        <th className="px-4 py-3 text-right">Failed</th>
                        <th className="px-4 py-3 text-right">Amount (৳)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {stats.byBrand.map((row) => (
                        <tr key={row.brandId}>
                          <td className="px-4 py-3 font-semibold text-white">{row.brandName}</td>
                          <td className="px-4 py-3 text-right">{row.totalCount}</td>
                          <td className="px-4 py-3 text-right text-amber-300">{row.pendingCount}</td>
                          <td className="px-4 py-3 text-right text-emerald-300">{row.completedCount}</td>
                          <td className="px-4 py-3 text-right text-rose-300">{row.failedCount}</td>
                          <td className="px-4 py-3 text-right font-bold text-white">{formatBdt(row.totalAmount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Per Product & Per Product Type */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 bg-slate-900/40 border border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-800">
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">Per Product Breakdown</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-slate-300">
                      <thead className="bg-slate-900 text-slate-400 text-xs uppercase font-bold">
                        <tr>
                          <th className="px-4 py-3">Product</th>
                          <th className="px-4 py-3">Type</th>
                          <th className="px-4 py-3 text-right">Total</th>
                          <th className="px-4 py-3 text-right">Pending</th>
                          <th className="px-4 py-3 text-right">Completed</th>
                          <th className="px-4 py-3 text-right">Amount (৳)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {stats.byProduct.map((row) => (
                          <tr key={row.key}>
                            <td className="px-4 py-3 font-medium text-white max-w-[200px] truncate" title={row.productName}>
                              {row.productName}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${TYPE_BADGE_CLASSES[row.productType] || TYPE_BADGE_CLASSES.Other}`}>
                                {row.productType}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">{row.totalCount}</td>
                            <td className="px-4 py-3 text-right text-amber-300">{row.pendingCount}</td>
                            <td className="px-4 py-3 text-right text-emerald-300">{row.completedCount}</td>
                            <td className="px-4 py-3 text-right font-bold text-white">{formatBdt(row.totalAmount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-slate-900/40 border border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-800">
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">Per Product Type</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-slate-300">
                      <thead className="bg-slate-900 text-slate-400 text-xs uppercase font-bold">
                        <tr>
                          <th className="px-4 py-3">Type</th>
                          <th className="px-4 py-3 text-right">Count</th>
                          <th className="px-4 py-3 text-right">Amount (৳)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {stats.byProductType.map((row) => (
                          <tr key={row.productType}>
                            <td className="px-4 py-3 font-medium text-white">{row.productType}</td>
                            <td className="px-4 py-3 text-right">{row.count}</td>
                            <td className="px-4 py-3 text-right font-bold text-white">{formatBdt(row.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Compact Read-Only Transaction List */}
              <div className="bg-slate-900/40 border border-slate-800 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">All Transactions (Read-Only)</h3>
                  <span className="text-xs text-slate-400">{sortedInvoices.length} record(s)</span>
                </div>
                <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                  <table className="w-full text-left text-xs text-slate-300 min-w-[920px]">
                    <thead className="bg-slate-900 text-slate-400 uppercase font-bold sticky top-0 z-10">
                      <tr>
                        <th className="px-4 py-3">Invoice No</th>
                        <th className="px-4 py-3">Brand</th>
                        <th className="px-4 py-3">Customer</th>
                        <th className="px-4 py-3">Product</th>
                        <th className="px-4 py-3">Method / Trx ID</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {sortedInvoices.map((inv, idx) => {
                        const statusKey = normalizeStatus(inv.status);
                        const productType = classifyProductType(inv);
                        const invNo = inv.invoice_no || inv.invoice_number || inv.id || `INV-${idx + 1}`;
                        const customer = inv.customer_name || inv.customer_email || inv.sender_number || inv.customer_phone || 'N/A';
                        return (
                          <tr key={String(inv.id || invNo || idx)}>
                            <td className="px-4 py-3 font-mono text-white whitespace-nowrap">{String(invNo).slice(0, 18)}</td>
                            <td className="px-4 py-3 whitespace-nowrap">{resolveInvoiceBrandName(inv, brands)}</td>
                            <td className="px-4 py-3 max-w-[160px] truncate" title={customer}>{customer}</td>
                            <td className="px-4 py-3 max-w-[180px]">
                              <div className="truncate text-slate-200" title={resolveInvoiceProductName(inv)}>
                                {resolveInvoiceProductName(inv)}
                              </div>
                              <div className="text-[10px] text-slate-500">{productType}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="uppercase font-semibold text-slate-200">{inv.gateway_used || '—'}</div>
                              <div className="font-mono text-[10px] text-slate-400">{inv.trx_id || '—'}</div>
                            </td>
                            <td className="px-4 py-3 text-right font-bold text-white whitespace-nowrap">
                              {formatBdt(getInvoiceAmount(inv))}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${STATUS_BADGE_CLASSES[statusKey]}`}>
                                {inv.status || statusKey}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                              {formatInvoiceDateTime(inv.created_at, timeZone)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
