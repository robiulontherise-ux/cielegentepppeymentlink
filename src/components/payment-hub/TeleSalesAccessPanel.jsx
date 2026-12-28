import { useCallback, useEffect, useMemo, useState } from "react";
import { History, Loader2, RefreshCw, ShieldCheck, UserPlus, X } from "lucide-react";
import { showToast } from "./uiBridge";
import useInvoiceLiveSync from "./useLiveInvoices";
import {
  fetchTeleSalesCallLogs,
  fetchTeleSalesInvoices,
  fetchTeleSalesMembers,
  fetchMyTeleSalesAccess,
  grantTeleSalesAccess,
  revokeTeleSalesAccess,
  runTeleSalesAction,
  saveTeleSalesCallLog,
} from "./accessClient";

// 18 invoice fields + authenticity_type for gadget orders (matches the Worker).
const FIELDS = [
  ["invoice_number", "Invoice number"],
  ["product_name", "Product name"],
  ["product_type", "Product type (physical/digital)"],
  ["customer_name", "Customer name"],
  ["customer_phone", "Customer phone"],
  ["customer_email", "Customer email"],
  ["customer_address", "Customer address"],
  ["sender_number", "Sender number"],
  ["gateway_used", "Payment gateway"],
  ["trx_id", "Transaction ID"],
  ["amount", "Amount"],
  ["total_amount", "Total amount"],
  ["product_price", "Product price"],
  ["status", "Invoice status"],
  ["created_at", "Invoice date"],
  ["is_full_cod", "Full COD order"],
  ["advance_amount", "Advance amount"],
  ["tele_sales_cod_status", "COD confirmation status"],
  ["authenticity_type", "Gadget authenticity type"],
];

const ACTIONS = [
  ["verify_manual", "Manually verify payment"],
  ["cancel_invoice", "Cancel eligible order"],
  ["mark_failed", "Mark payment failed"],
  ["confirm_full_cod", "Confirm Full COD order"],
  ["call_log", "Call log (view + save)"],
];

const CALL_STATUSES = ["called", "no_answer", "busy", "wrong_number", "follow_up", "confirmed", "cancelled"];

function fieldLabel(key) {
  return FIELDS.find(([id]) => id === key)?.[1] || key;
}

function actionLabel(key) {
  return ACTIONS.find(([id]) => id === key)?.[1] || key;
}

function invoiceKey(invoice) {
  return invoice.invoice_number || invoice.id || "";
}

export default function TeleSalesAccessPanel({ brands }) {
  const [brandId, setBrandId] = useState("");
  const [myAccess, setMyAccess] = useState(null);
  const [selfDesk, setSelfDesk] = useState(false);
  const [fullInvoice, setFullInvoice] = useState(false);
  const [memberEmail, setMemberEmail] = useState("");
  const [pageAccess, setPageAccess] = useState("none");
  const [selectedFields, setSelectedFields] = useState([]);
  const [selectedActions, setSelectedActions] = useState([]);
  const [members, setMembers] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const [callLogs, setCallLogs] = useState([]);
  const [callForm, setCallForm] = useState({ call_status: "called", called_phone: "", call_note: "", follow_up_at: "" });
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingLog, setSavingLog] = useState(false);
  const [revokingEmail, setRevokingEmail] = useState("");
  const [runningAction, setRunningAction] = useState("");

  useEffect(() => {
    if (!brandId && brands.length) setBrandId(String(brands[0].id));
  }, [brands, brandId]);

  // Self-Desk detection: a granted teammate (not the brand owner) sees ONLY
  // their desk — the grant/revoke management panel stays completely hidden.
  useEffect(() => {
    if (!brandId) return;
    let cancelled = false;
    (async () => {
      const result = await fetchMyTeleSalesAccess(brandId);
      if (cancelled) return;
      const access = result.ok ? result.data.access : null;
      setMyAccess(access);
      const ownerLike = Boolean(access && access.granted_by_email && access.member_email
        && access.granted_by_email.toLowerCase() === access.member_email.toLowerCase() && !access.id);
      setSelfDesk(Boolean(access && !ownerLike));
    })();
    return () => { cancelled = true; };
  }, [brandId]);

  const myCapabilities = useMemo(
    () => (Array.isArray(myAccess?.capabilities) ? myAccess.capabilities : []),
    [myAccess],
  );
  const canCallLog = !selfDesk || myCapabilities.includes("call_log") || myAccess?.call_log === true;
  const visibleActions = useMemo(() => {
    if (!selfDesk) return ACTIONS.filter(([key]) => key !== "call_log");
    const allowed = new Set([...(myAccess?.allowed_actions || []), ...myCapabilities]);
    return ACTIONS.filter(([key]) => key === "call_log" ? canCallLog : allowed.has(key));
  }, [selfDesk, myAccess, myCapabilities, canCallLog]);

  const loadMembers = useCallback(async (quiet = false) => {
    if (!brandId) return;
    if (selfDesk) return;
    if (!quiet) setLoadingMembers(true);
    const result = await fetchTeleSalesMembers(brandId);
    if (!quiet) setLoadingMembers(false);
    if (!result.ok) {
      if (!quiet) showToast(result.data.message || "Could not load TeleSales access.", "error");
      return;
    }
    setMembers(Array.isArray(result.data.members) ? result.data.members : []);
  }, [brandId, selfDesk]);

  const loadInvoices = useCallback(async () => {
    if (!brandId) return;
    setLoadingInvoices(true);
    const result = await fetchTeleSalesInvoices(brandId);
    setLoadingInvoices(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not load invoices.", "error");
      return;
    }
    const rows = Array.isArray(result.data.invoices) ? result.data.invoices : [];
    setInvoices(rows);
    setSelectedInvoiceId((current) => (rows.some((row) => invoiceKey(row) === current) ? current : invoiceKey(rows[0] || {})));
  }, [brandId]);

  const loadCallLogs = useCallback(async (invoiceNo, quiet = false) => {
    if (!brandId || !invoiceNo) {
      setCallLogs([]);
      return;
    }
    if (!quiet) setLoadingLogs(true);
    const result = await fetchTeleSalesCallLogs(brandId, invoiceNo);
    if (!quiet) setLoadingLogs(false);
    if (!result.ok) {
      if (!quiet) showToast(result.data.message || "Could not load call history.", "error");
      return;
    }
    setCallLogs(Array.isArray(result.data.logs) ? result.data.logs : []);
  }, [brandId]);

  useEffect(() => {
    if (!brandId) return;
    if (!selfDesk) void loadMembers();
    void loadInvoices();
  }, [brandId, loadMembers, loadInvoices, selfDesk]);

  useEffect(() => {
    if (selectedInvoiceId) void loadCallLogs(selectedInvoiceId);
  }, [selectedInvoiceId, loadCallLogs]);

  // Live sync: a paid / cancelled / full-COD-confirmed invoice or a new call log
  // arrives over the Hibernatable WebSocket and refreshes the open panel instantly.
  useInvoiceLiveSync({
    enabled: Boolean(brandId),
    scope: 'invoice',
    onEvent: (event) => {
      const type = String(event?.type || '');
      if (type === 'invoice.call_log') {
        if (event.invoice_no && event.invoice_no === selectedInvoiceId) void loadCallLogs(selectedInvoiceId, true);
        return;
      }
      if (type.startsWith('invoice.')) void loadInvoices();
    },
  });

  const selectedInvoice = useMemo(
    () => invoices.find((invoice) => invoiceKey(invoice) === selectedInvoiceId) || null,
    [invoices, selectedInvoiceId],
  );

  const activeMembers = members.filter((member) => member.status === "active");

  function toggleField(key) {
    setSelectedFields((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));
  }

  function toggleAction(key) {
    setSelectedActions((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));
  }

  function toggleFullInvoice(checked) {
    setFullInvoice(checked);
    if (checked) {
      setPageAccess("edit");
      setSelectedFields(FIELDS.map(([key]) => key));
      setSelectedActions(ACTIONS.filter(([key]) => key !== "call_log").map(([key]) => key));
    } else {
      setPageAccess("none");
      setSelectedFields([]);
      setSelectedActions([]);
    }
  }

  async function grant() {
    if (!brandId || !memberEmail.trim()) {
      showToast("Choose a brand and enter the teammate account email.", "error");
      return;
    }
    if (pageAccess === "none" && !selectedFields.length) {
      showToast("Select at least one invoice field or grant the full Invoice page.", "error");
      return;
    }
    setSaving(true);
    const result = await grantTeleSalesAccess({
      brand_id: brandId,
      member_email: memberEmail.trim(),
      page_access: pageAccess,
      allowed_fields: selectedFields,
      allowed_actions: selectedActions,
      capabilities: [...selectedActions, ...(selectedFields.length ? ["call_log"] : [])],
      full_invoice: fullInvoice,
    });
    setSaving(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not grant TeleSales access.", "error");
      return;
    }
    setMemberEmail("");
    setSelectedFields([]);
    setSelectedActions([]);
    setFullInvoice(false);
    showToast("TeleSales access saved. Revoking a field takes effect immediately.", "success");
    await loadMembers(true);
  }

  async function revoke(member) {
    setRevokingEmail(member.member_email);
    const result = await revokeTeleSalesAccess({ brand_id: brandId, member_email: member.member_email });
    setRevokingEmail("");
    if (!result.ok) {
      showToast(result.data.message || "Could not revoke access.", "error");
      return;
    }
    showToast("TeleSales access revoked.", "success");
    await loadMembers(true);
  }

  async function runAction(actionKey) {
    if (!selectedInvoice?.id) {
      showToast("Choose an invoice first.", "error");
      return;
    }
    setRunningAction(actionKey);
    const result = await runTeleSalesAction({
      brand_id: brandId,
      invoice_id: selectedInvoice.id,
      action: actionKey,
    });
    setRunningAction("");
    if (!result.ok) {
      showToast(result.data.message || result.data.error || "This action is not permitted.", "error");
      return;
    }
    showToast(`${actionLabel(actionKey)} applied.`, "success");
    await loadInvoices();
    await loadCallLogs(selectedInvoiceId, true);
  }

  async function saveLog() {
    if (!selectedInvoiceId) {
      showToast("Choose an invoice first.", "error");
      return;
    }
    setSavingLog(true);
    const result = await saveTeleSalesCallLog({
      brand_id: brandId,
      invoice_no: selectedInvoiceId,
      ...callForm,
    });
    setSavingLog(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not save the call log.", "error");
      return;
    }
    setCallForm({ call_status: "called", called_phone: "", call_note: "", follow_up_at: "" });
    showToast("Call log saved inside the client's permanent call history.", "success");
    await loadCallLogs(selectedInvoiceId, true);
  }

  return (
    <section className="mt-6 rounded-2xl border border-cyan-500/20 bg-slate-950/60 p-5 sm:p-6">
      <header className="flex items-center gap-3">
        <span className="flex items-center gap-3">
          <span className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-200"><ShieldCheck className="h-5 w-5" /></span>
          <span>
            <span className="block text-lg font-bold text-white">Tele Sales Access</span>
            <span className="mt-1 block text-sm text-slate-400">
              Email-only access. Enter the teammate's account email after they have logged in once, then choose the
              invoice fields and action buttons they may use. No Telegram chat id is collected.
            </span>
          </span>
        </span>
      </header>

      <div className="mt-6 space-y-6">
        {selfDesk && (
          <p className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-sm text-cyan-100">
            TeleSales Self-Desk — showing only the invoice fields and actions granted to you. Amounts or fields
            that are not granted stay hidden.
          </p>
        )}
        {!selfDesk && (<>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-slate-300">Brand
            <select
              value={brandId}
              onChange={(event) => setBrandId(event.target.value)}
              disabled={!brands.length}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
            >
              {brands.map((brand) => <option key={brand.id} value={String(brand.id)}>{brand.name || brand.id}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-300">Teammate account email
            <input
              type="email"
              value={memberEmail}
              onChange={(event) => setMemberEmail(event.target.value)}
              placeholder="teammate@example.com"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
            />
          </label>
        </div>

        {!brands.length && (
          <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-sm text-amber-200">
            Create a brand before granting invoice access.
          </p>
        )}

        <div className="rounded-xl border border-violet-500/20 bg-violet-500/5 p-4">
          <p className="font-semibold text-white">Full Invoice page access</p>
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-slate-200">
            <input type="checkbox" checked={fullInvoice} onChange={(event) => toggleFullInvoice(event.target.checked)} className="accent-violet-500" />
            Full Invoice — every field + every action button (quick toggle)
          </label>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex-1 text-sm text-slate-300">Access level
              <select
                value={pageAccess}
                onChange={(event) => setPageAccess(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
              >
                <option value="none">Selected fields only</option>
                <option value="view">View full Invoice page</option>
                <option value="edit">View + edit full Invoice page</option>
              </select>
            </label>
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-slate-200">Allowed invoice fields</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-sm text-slate-300">
                <input type="checkbox" checked={selectedFields.includes(key)} onChange={() => toggleField(key)} className="accent-cyan-500" />
                {label}
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Sensitive fields such as sender number, gateway and transaction ID are visible only when you explicitly select them.
            Raw metadata and passcodes are never exposed.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
          <p className="font-semibold text-white">Invoice action buttons (separate permission)</p>
          <p className="mt-1 text-xs text-slate-400">Every click is validated and logged server-side; an unauthorised click returns 403 permission_denied.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {ACTIONS.map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 px-3 py-2 text-sm text-slate-300">
                <input type="checkbox" checked={selectedActions.includes(key)} onChange={() => toggleAction(key)} className="accent-amber-500" />
                {label}
              </label>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void grant()}
          disabled={saving || !brands.length}
          className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Save access for this email
        </button>

        <div className="border-t border-slate-800 pt-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-white">Active Tele Sales teammates</h3>
              <p className="text-xs text-slate-500">Revoking access takes effect immediately in the Tele Sales view.</p>
            </div>
            <button type="button" onClick={() => void loadMembers()} disabled={loadingMembers} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
              <RefreshCw className={`h-3.5 w-3.5 ${loadingMembers ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
          {loadingMembers ? (
            <div className="flex items-center gap-2 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading access…</div>
          ) : activeMembers.length === 0 ? (
            <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">No active Tele Sales grants for this brand.</p>
          ) : (
            <div className="space-y-3">
              {activeMembers.map((member) => (
                <article key={member.id || member.member_email} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-white">{member.member_email}</p>
                      <p className="text-xs text-slate-500">
                        {member.page_access === "none" ? "Selected fields" : member.page_access === "view" ? "Full Invoice page (view)" : "Full Invoice page (view + edit)"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void revoke(member)}
                      disabled={revokingEmail === member.member_email}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-xs font-semibold text-rose-200 disabled:opacity-50"
                    >
                      {revokingEmail === member.member_email ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Revoke
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(member.allowed_fields || []).map((key) => (
                      <span key={`f-${key}`} className="rounded-full border border-cyan-500/20 bg-cyan-500/5 px-3 py-1 text-xs text-cyan-100">{fieldLabel(key)}</span>
                    ))}
                    {(member.allowed_actions || []).map((key) => (
                      <span key={`a-${key}`} className="rounded-full border border-amber-500/20 bg-amber-500/5 px-3 py-1 text-xs text-amber-100">{actionLabel(key)}</span>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
        </>)}

        <div className="border-t border-slate-800 pt-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-white">Invoice actions</h3>
              <p className="text-xs text-slate-500">Each button is enforced server-side and written to the action audit log.</p>
            </div>
            <button type="button" onClick={() => void loadInvoices()} disabled={loadingInvoices} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
              <RefreshCw className={`h-3.5 w-3.5 ${loadingInvoices ? "animate-spin" : ""}`} /> Invoices
            </button>
          </div>
          <label className="block text-sm text-slate-300">Invoice
            <select
              value={selectedInvoiceId}
              onChange={(event) => setSelectedInvoiceId(event.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
            >
              <option value="">Choose invoice</option>
              {invoices.map((invoice) => (
                <option key={invoice.id} value={invoiceKey(invoice)}>
                  {invoiceKey(invoice)} · {invoice.product_name || invoice.customer_name || "Invoice"}
                </option>
              ))}
            </select>
          </label>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {visibleActions.filter(([key]) => key !== "call_log").map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => void runAction(key)}
                disabled={!selectedInvoice || runningAction === key}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm font-semibold text-amber-100 disabled:opacity-50"
              >
                {runningAction === key ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} {label}
              </button>
            ))}
          </div>
        </div>

        {canCallLog && (<div className="border-t border-slate-800 pt-5">
          <div className="mb-3 flex items-center gap-2">
            <History className="h-4 w-4 text-cyan-300" />
            <div>
              <h3 className="font-bold text-white">Tele Sales Call History</h3>
              <p className="text-xs text-slate-500">Stored in the client's secure storage — no external query on read/write.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-slate-300">Call outcome
              <select
                value={callForm.call_status}
                onChange={(event) => setCallForm((current) => ({ ...current, call_status: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
              >
                {CALL_STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="text-sm text-slate-300">Called phone
              <input
                value={callForm.called_phone}
                onChange={(event) => setCallForm((current) => ({ ...current, called_phone: event.target.value }))}
                placeholder="01XXXXXXXXX"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
              />
            </label>
            <label className="text-sm text-slate-300 sm:col-span-2">Note
              <textarea
                value={callForm.call_note}
                onChange={(event) => setCallForm((current) => ({ ...current, call_note: event.target.value }))}
                rows={2}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
              />
            </label>
            <label className="text-sm text-slate-300">Follow-up at
              <input
                type="datetime-local"
                value={callForm.follow_up_at}
                onChange={(event) => setCallForm((current) => ({ ...current, follow_up_at: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
              />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void saveLog()}
                disabled={savingLog || !selectedInvoiceId}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2.5 text-sm font-semibold text-cyan-100 disabled:opacity-50"
              >
                {savingLog ? <Loader2 className="h-4 w-4 animate-spin" /> : <History className="h-4 w-4" />} Save call log
              </button>
            </div>
          </div>
          {loadingLogs ? (
            <div className="mt-3 flex items-center gap-2 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading call history…</div>
          ) : callLogs.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No call history for this invoice.</p>
          ) : (
            <div className="mt-3 space-y-2">
              {callLogs.map((log) => (
                <article key={log.id} className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <p className="text-sm font-semibold text-slate-200">
                    {String(log.call_status || "").replaceAll("_", " ")}
                    <span className="font-normal text-slate-500"> by {log.member_name || log.member_email || "teammate"} · {log.called_at ? new Date(log.called_at).toLocaleString() : ""}</span>
                  </p>
                  {log.called_phone && <p className="mt-1 text-xs text-cyan-200">Called number: {log.called_phone}</p>}
                  {log.call_note && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-400">{log.call_note}</p>}
                  {log.follow_up_at && <p className="mt-1 text-xs text-amber-200">Follow-up: {new Date(log.follow_up_at).toLocaleString()}</p>}
                </article>
              ))}
            </div>
          )}
        </div>)}
      </div>
    </section>
  );
}
