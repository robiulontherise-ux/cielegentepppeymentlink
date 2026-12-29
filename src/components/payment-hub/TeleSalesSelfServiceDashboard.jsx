import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { showToast } from './uiBridge';
import useInvoiceLiveSync from './useLiveInvoices';
import {
  fetchMyTeleSalesAccess,
  fetchTeleSalesCallLogs,
  fetchTeleSalesInvoices,
  runTeleSalesAction,
  saveTeleSalesCallLog,
} from './accessClient';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import {
  REVOKED_MESSAGE,
  actionLabel,
  allowedActionButtons,
  deriveVisibleInvoiceFields,
  fieldHeading,
  filterInvoicesClientSide,
  formatInvoiceValue,
  isRevokedResponse,
  shouldApplyAccessVersion,
} from './telesalesViewModel';

const CALL_STATUSES = ['called', 'no_answer', 'busy', 'wrong_number', 'follow_up', 'confirmed', 'cancelled'];

function invoiceKey(invoice) {
  return invoice?.invoice_number || invoice?.id || '';
}

export default function TeleSalesSelfServiceDashboard({
  brands = [],
  user = null,
  initialBrandId = '',
  initialAccess = null,
  initialAccessVersion = 0,
}) {
  const [brandId, setBrandId] = useState(() => pickReadyBrandId(brands, initialBrandId));
  const [access, setAccess] = useState(initialAccess);
  const [accessVersion, setAccessVersion] = useState(
    Number(initialAccessVersion || initialAccess?.access_version || 0),
  );
  const versionRef = useRef(Number(initialAccessVersion || initialAccess?.access_version || 0));
  const [revoked, setRevoked] = useState(initialAccess?.status === 'revoked');
  const [invoices, setInvoices] = useState([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState('');
  const [callLogs, setCallLogs] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [callForm, setCallForm] = useState({
    call_status: 'called',
    called_phone: '',
    call_note: '',
    follow_up_at: '',
  });
  const [loadingAccess, setLoadingAccess] = useState(false);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [runningAction, setRunningAction] = useState('');
  const [savingLog, setSavingLog] = useState(false);

  // Sync brand selection with shared Dashboard `brands` state (zero /api/brands fetch).
  useEffect(() => {
    setBrandId((prev) => pickReadyBrandId(brands, prev || initialBrandId));
  }, [brands, initialBrandId]);

  const applyRevokedState = useCallback((incomingVersion = 0) => {
    const nextVer = Number(incomingVersion) || 0;
    if (nextVer > versionRef.current) {
      versionRef.current = nextVer;
      setAccessVersion(nextVer);
    }
    setRevoked(true);
    setAccess((prev) => (prev ? { ...prev, status: 'revoked', allowed_actions: [], allowed_fields: [], call_log: false } : null));
    setInvoices([]);
    setSelectedInvoiceId('');
    setCallLogs([]);
  }, []);

  const syncVersionAndAccess = useCallback((nextAccess, rawVersion) => {
    const incoming = Number(rawVersion || nextAccess?.access_version || 0);
    if (!shouldApplyAccessVersion(versionRef.current, incoming)) return false;
    if (incoming > 0) {
      versionRef.current = incoming;
      setAccessVersion(incoming);
    }
    if (nextAccess) {
      setAccess(nextAccess);
      if (nextAccess.status === 'revoked') {
        applyRevokedState(incoming);
        return false;
      }
      setRevoked(false);
    }
    return true;
  }, [applyRevokedState]);

  const loadAccess = useCallback(async (targetBrandId = brandId) => {
    if (!targetBrandId) return null;
    setLoadingAccess(true);
    const result = await fetchMyTeleSalesAccess(targetBrandId);
    setLoadingAccess(false);
    if (isRevokedResponse(result)) {
      applyRevokedState(result.data?.access_version || result.data?.access?.access_version);
      return null;
    }
    if (!result.ok) {
      showToast(result.data?.message || 'Could not verify your TeleSales access.', 'error');
      return null;
    }
    const nextAccess = result.data?.access || null;
    syncVersionAndAccess(nextAccess, result.data?.access_version);
    return nextAccess;
  }, [brandId, applyRevokedState, syncVersionAndAccess]);

  const loadInvoices = useCallback(async (targetBrandId = brandId) => {
    if (!targetBrandId || revoked) return;
    setLoadingInvoices(true);
    const result = await fetchTeleSalesInvoices(targetBrandId);
    setLoadingInvoices(false);
    if (isRevokedResponse(result)) {
      applyRevokedState(result.data?.access_version || result.data?.access?.access_version);
      return;
    }
    if (!result.ok) {
      showToast(result.data?.message || 'Could not load invoices.', 'error');
      return;
    }
    if (!syncVersionAndAccess(result.data?.access || null, result.data?.access_version)) return;
    const rows = Array.isArray(result.data?.invoices) ? result.data.invoices : [];
    setInvoices(rows);
    setSelectedInvoiceId((current) => (rows.some((row) => invoiceKey(row) === current) ? current : invoiceKey(rows[0] || {})));
  }, [brandId, revoked, applyRevokedState, syncVersionAndAccess]);

  const loadCallLogs = useCallback(async (invoiceNo, quiet = false) => {
    if (!brandId || !invoiceNo || revoked) {
      setCallLogs([]);
      return;
    }
    if (!quiet) setLoadingLogs(true);
    const result = await fetchTeleSalesCallLogs(brandId, invoiceNo);
    if (!quiet) setLoadingLogs(false);
    if (isRevokedResponse(result)) {
      applyRevokedState(result.data?.access_version || result.data?.access?.access_version);
      return;
    }
    if (!result.ok) {
      if (!quiet) showToast(result.data?.message || 'Could not load call history.', 'error');
      return;
    }
    setCallLogs(Array.isArray(result.data?.logs) ? result.data.logs : []);
  }, [brandId, revoked, applyRevokedState]);

  useEffect(() => {
    if (!brandId || revoked) return;
    void loadAccess(brandId);
    void loadInvoices(brandId);
  }, [brandId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedInvoiceId || revoked) {
      setCallLogs([]);
      return;
    }
    void loadCallLogs(selectedInvoiceId);
  }, [selectedInvoiceId, revoked, loadCallLogs]);

  const isActive = Boolean(access && access.status === 'active' && !revoked);
  const canEdit = isActive && access.page_access === 'edit';
  const canCallLog = isActive && (
    access.call_log === true
    || (Array.isArray(access.capabilities) && access.capabilities.includes('call_log'))
  );

  // Live socket strictly for active TeleSales sessions; closes immediately on logout or revoke.
  useInvoiceLiveSync({
    enabled: Boolean(user?.email) && isActive && Boolean(brandId),
    scope: 'invoice',
    onEvent: (event) => {
      const type = String(event?.type || '');
      if (type === 'invoice.call_log') {
        if (event.invoice_no && event.invoice_no === selectedInvoiceId) void loadCallLogs(selectedInvoiceId, true);
        return;
      }
      if (type.startsWith('invoice.')) void loadInvoices(brandId);
    },
  });

  const activeBrand = useMemo(
    () => brands.find((b) => String(b?.id || '') === String(brandId)) || null,
    [brands, brandId],
  );
  const visibleColumns = useMemo(() => deriveVisibleInvoiceFields(invoices), [invoices]);
  const actionButtons = useMemo(
    () => (isActive ? allowedActionButtons(access?.allowed_actions || []) : []),
    [isActive, access],
  );
  const statusOptions = useMemo(() => {
    const out = new Set();
    for (const row of invoices) {
      if (row?.status) out.add(String(row.status));
    }
    return [...out].sort();
  }, [invoices]);
  const filteredInvoices = useMemo(
    () => filterInvoicesClientSide(invoices, { search, statusFilter, dateFilter }),
    [invoices, search, statusFilter, dateFilter],
  );
  const selectedInvoice = useMemo(
    () => filteredInvoices.find((row) => invoiceKey(row) === selectedInvoiceId)
      || invoices.find((row) => invoiceKey(row) === selectedInvoiceId)
      || null,
    [filteredInvoices, invoices, selectedInvoiceId],
  );

  async function handleAction(actionKey) {
    if (!isActive || !selectedInvoice?.id) return;
    setRunningAction(actionKey);
    const result = await runTeleSalesAction({
      brand_id: brandId,
      invoice_id: selectedInvoice.id,
      action: actionKey,
    });
    setRunningAction('');
    if (isRevokedResponse(result)) {
      applyRevokedState(result.data?.access_version);
      return;
    }
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'This action is not permitted.', 'error');
      return;
    }
    showToast(`${actionLabel(actionKey)} applied.`, 'success');
    await loadInvoices(brandId);
    await loadCallLogs(selectedInvoiceId, true);
  }

  async function handleSaveLog() {
    if (!isActive || !canEdit || !canCallLog || !selectedInvoiceId) return;
    setSavingLog(true);
    const result = await saveTeleSalesCallLog({
      brand_id: brandId,
      invoice_no: selectedInvoiceId,
      ...callForm,
    });
    setSavingLog(false);
    if (isRevokedResponse(result)) {
      applyRevokedState(result.data?.access_version);
      return;
    }
    if (!result.ok) {
      showToast(result.data?.message || 'Could not save the call log.', 'error');
      return;
    }
    setCallForm({ call_status: 'called', called_phone: '', call_note: '', follow_up_at: '' });
    showToast('Call log saved.', 'success');
    await loadCallLogs(selectedInvoiceId, true);
  }

  async function handleRefresh() {
    await loadAccess(brandId);
    if (!revoked) await loadInvoices(brandId);
  }

  return (
    <section className="mt-6 rounded-2xl border border-cyan-500/20 bg-slate-950/60 p-5 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className={`rounded-xl p-2.5 ${revoked ? 'bg-rose-500/15 text-rose-300' : 'bg-cyan-500/10 text-cyan-200'}`}>
            {revoked ? <ShieldAlert className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}
          </span>
          <div>
            <h2 className="text-lg font-bold text-white">TeleSales Desk</h2>
            <p className="mt-0.5 text-sm text-slate-400">
              Showing only the invoice fields, actions, and call logs granted to your account.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {brands.length > 0 && (
            <select
              value={brandId}
              onChange={(event) => {
                setRevoked(false);
                setBrandId(event.target.value);
              }}
              aria-label="Select brand"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
            >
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
          )}
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loadingAccess || loadingInvoices || !brandId || revoked}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingAccess || loadingInvoices ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      {/* Access Summary Card */}
      <div className="mt-5 grid gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <span className="block text-xs text-slate-400">Brand</span>
          <strong className="text-sm text-white">{activeBrand?.name || brandId || '—'}</strong>
        </div>
        <div>
          <span className="block text-xs text-slate-400">Status</span>
          <strong className={`text-sm ${revoked ? 'text-rose-300' : 'text-emerald-300'}`}>
            {revoked ? 'Revoked' : isActive ? 'Active' : 'Unavailable'}
          </strong>
        </div>
        <div>
          <span className="block text-xs text-slate-400">Page Access</span>
          <strong className="text-sm text-white">
            {revoked ? 'none' : (access?.page_access || 'none')}
          </strong>
        </div>
        <div>
          <span className="block text-xs text-slate-400">Access Version</span>
          <strong className="text-sm text-cyan-200">v{accessVersion || 0}</strong>
        </div>
        <div>
          <span className="block text-xs text-slate-400">Last Updated</span>
          <strong className="text-sm text-slate-200">
            {access?.updated_at ? new Date(access.updated_at).toLocaleString() : '—'}
          </strong>
        </div>
        <div>
          <span className="block text-xs text-slate-400">Account Email</span>
          <strong className="truncate text-sm text-slate-200">{user?.email || access?.member_email || '—'}</strong>
        </div>
      </div>

      {revoked ? (
        <div role="alert" className="mt-6 flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-5 text-sm font-semibold text-rose-200">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{REVOKED_MESSAGE}</span>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {/* Filters */}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="relative text-sm text-slate-300">
              <span className="sr-only">Search invoices</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search invoices…"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-9 pr-3 text-sm text-white"
              />
            </label>
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              aria-label="Filter by status"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
            >
              <option value="">All statuses</option>
              {statusOptions.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
            <input
              type="date"
              value={dateFilter}
              onChange={(event) => setDateFilter(event.target.value)}
              aria-label="Filter by date"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
            />
          </div>

          {/* Invoice List — strictly backend-stripped fields */}
          {loadingInvoices ? (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading invoices…
            </div>
          ) : filteredInvoices.length === 0 ? (
            <p className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
              No matching invoices available.
            </p>
          ) : (
            <>
              {/* Desktop compact table */}
              <div className="hidden overflow-x-auto rounded-xl border border-slate-800 md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-900/90 text-slate-300">
                    <tr>
                      {visibleColumns.map((col) => (
                        <th key={col} className="whitespace-nowrap px-3 py-2.5 font-semibold">{fieldHeading(col)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredInvoices.map((row) => {
                      const key = invoiceKey(row);
                      const isSelected = key === selectedInvoiceId;
                      return (
                        <tr
                          key={row.id || key}
                          onClick={() => setSelectedInvoiceId(key)}
                          className={`cursor-pointer ${isSelected ? 'bg-cyan-500/10' : 'hover:bg-slate-900/60'}`}
                        >
                          {visibleColumns.map((col) => (
                            <td key={col} className="whitespace-nowrap px-3 py-2.5 text-slate-200">
                              {formatInvoiceValue(col, row[col])}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile card layout */}
              <div className="space-y-3 md:hidden">
                {filteredInvoices.map((row) => {
                  const key = invoiceKey(row);
                  const isSelected = key === selectedInvoiceId;
                  return (
                    <button
                      type="button"
                      key={row.id || key}
                      onClick={() => setSelectedInvoiceId(key)}
                      className={`w-full rounded-xl border p-4 text-left ${isSelected ? 'border-cyan-500/50 bg-cyan-500/10' : 'border-slate-800 bg-slate-900/50'}`}
                    >
                      <div className="grid gap-1.5 text-xs">
                        {visibleColumns.map((col) => (
                          <div key={col} className="flex justify-between gap-3">
                            <span className="text-slate-400">{fieldHeading(col)}</span>
                            <span className="truncate font-medium text-slate-100">{formatInvoiceValue(col, row[col])}</span>
                          </div>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* Action Buttons — strictly from backend allowed_actions */}
          {actionButtons.length > 0 && (
            <div className="border-t border-slate-800 pt-5">
              <h3 className="text-sm font-bold text-white">Invoice Actions</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Selected invoice: <strong className="text-cyan-200">{selectedInvoiceId || 'None'}</strong>
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {actionButtons.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void handleAction(key)}
                    disabled={!selectedInvoice || !isActive || runningAction === key}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm font-semibold text-amber-100 disabled:opacity-50"
                  >
                    {runningAction === key ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Call-log section: view = read-only, edit = save call log */}
          {canCallLog && (
            <div className="border-t border-slate-800 pt-5">
              <div className="mb-3 flex items-center gap-2">
                <History className="h-4 w-4 text-cyan-300" />
                <div>
                  <h3 className="text-sm font-bold text-white">Call Log History</h3>
                  <p className="text-xs text-slate-400">
                    {canEdit ? 'View and save call status, note, and follow-up.' : 'Read-only call log history.'}
                  </p>
                </div>
              </div>

              {canEdit && (
                <div className="mb-4 grid gap-3 sm:grid-cols-2">
                  <label className="text-sm text-slate-300">
                    Call status
                    <select
                      value={callForm.call_status}
                      onChange={(event) => setCallForm((prev) => ({ ...prev, call_status: event.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                    >
                      {CALL_STATUSES.map((st) => (
                        <option key={st} value={st}>{st.replaceAll('_', ' ')}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm text-slate-300">
                    Called phone
                    <input
                      value={callForm.called_phone}
                      onChange={(event) => setCallForm((prev) => ({ ...prev, called_phone: event.target.value }))}
                      placeholder="01XXXXXXXXX"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                    />
                  </label>
                  <label className="text-sm text-slate-300 sm:col-span-2">
                    Note
                    <textarea
                      rows={2}
                      value={callForm.call_note}
                      onChange={(event) => setCallForm((prev) => ({ ...prev, call_note: event.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                    />
                  </label>
                  <label className="text-sm text-slate-300">
                    Follow-up
                    <input
                      type="datetime-local"
                      value={callForm.follow_up_at}
                      onChange={(event) => setCallForm((prev) => ({ ...prev, follow_up_at: event.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                    />
                  </label>
                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={() => void handleSaveLog()}
                      disabled={!isActive || savingLog || !selectedInvoiceId}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-100 disabled:opacity-50"
                    >
                      {savingLog ? <Loader2 className="h-4 w-4 animate-spin" /> : <History className="h-4 w-4" />}
                      Save call log
                    </button>
                  </div>
                </div>
              )}

              {loadingLogs ? (
                <div className="flex items-center gap-2 text-sm text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading call logs…
                </div>
              ) : callLogs.length === 0 ? (
                <p className="text-sm text-slate-500">No call logs for this invoice.</p>
              ) : (
                <div className="space-y-2">
                  {callLogs.map((log) => (
                    <article key={log.id} className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-sm font-semibold text-slate-200">
                        {String(log.call_status || '').replaceAll('_', ' ')}
                        <span className="font-normal text-slate-500">
                          {' '}by {log.member_name || log.member_email || 'teammate'}
                          {log.called_at ? ` · ${new Date(log.called_at).toLocaleString()}` : ''}
                        </span>
                      </p>
                      {log.called_phone && <p className="mt-1 text-xs text-cyan-200">Phone: {log.called_phone}</p>}
                      {log.call_note && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-400">{log.call_note}</p>}
                      {log.follow_up_at && (
                        <p className="mt-1 text-xs text-amber-200">
                          Follow-up: {new Date(log.follow_up_at).toLocaleString()}
                        </p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
