import { useRef, useState, useEffect } from "react";
import { showToast } from "./uiBridge";
import { localDataClient as supabase } from "./uiBridge";
import { payApi } from "../../lib/sectionApi";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from "../../lib/brandSelection";
import { Search, Trash2, Copy, Download, Eye, X, CheckCircle2, ExternalLink, Maximize2, Minimize2 } from "lucide-react";
// Invoices are read/written through `/api/pay/read|write/invoices`, which reuses the
// existing checkoutworker `InvoiceStoreObject` + `BrandInvoiceObject` Durable Objects.
// No Supabase table, no Neon.
export default function Invoices({
  brands = [],
  sharedContext,
  selectedBrandId = "",
  setSelectedBrandId,
  readOnly = false,
  showAllColumns = false,
}) {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("All Status");
  const [methodFilter, setMethodFilter] = useState("All Methods");
  const [clientGateways, setClientGateways] = useState([]);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [smsEventData, setSmsEventData] = useState(null);
  const [isLoadingSms, setIsLoadingSms] = useState(false);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState([]);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteInput, setDeleteInput] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [bulkError, setBulkError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const invoiceRootRef = useRef(null);
  const activeBrandId = sharedContext?.brandId || selectedBrandId || "";
  const isSharedReadOnly = Boolean(sharedContext && (readOnly || !sharedContext.actions.includes("edit")));
  const verifySharedAccess = async (action) => {
    if (!sharedContext) return;
    const sharedPageKey = sharedContext.pageKey === "*" ? "invoices" : sharedContext.pageKey;
    if (!["invoices", "transactions", "transaction_analysis", "analytics"].includes(sharedPageKey)) {
      throw new Error("This shared access grant is not valid for the invoice-backed page.");
    }
    const [{ data: verifiedContext, error: contextError }, { data: allowed, error: accessError }] = await Promise.all([
      supabase.rpc("get_shared_dashboard_page_context", {
        p_access_id: sharedContext.accessId,
        p_page_key: sharedPageKey
      }),
      supabase.rpc("has_dashboard_page_access", {
        p_client_id: sharedContext.clientId,
        p_brand_id: sharedContext.brandId,
        p_page_key: sharedPageKey,
        p_action: action
      })
    ]);
    if (contextError) throw contextError;
    if (accessError) throw accessError;
    const verified = typeof verifiedContext === "string" ? JSON.parse(verifiedContext) : verifiedContext;
    if (!verified || verified.access_id !== sharedContext.accessId || verified.client_id !== sharedContext.clientId || verified.brand_id !== sharedContext.brandId || verified.page_key !== sharedPageKey || allowed !== true) {
      throw new Error(`Active shared ${action} access for ${sharedPageKey} was not verified.`);
    }
  };
  const handleSelectAll = (e) => {
    if (e.target.checked) {
      setSelectedInvoiceIds(filteredInvoices.map((inv) => inv.id));
    } else {
      setSelectedInvoiceIds([]);
    }
  };
  const handleSelectSingle = (id, e) => {
    if (e.target.checked) {
      setSelectedInvoiceIds((prev) => [...prev, id]);
    } else {
      setSelectedInvoiceIds((prev) => prev.filter((item) => item !== id));
    }
  };
  const handleDeleteSelected = async () => {
    if (deleteInput.toLowerCase() !== "delete") return;
    setIsDeleting(true);
    try {
      if (isSharedReadOnly) throw new Error("This shared Invoices page is view-only.");
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Authentication required.");
      await verifySharedAccess("edit");
      const deleted = await payApi.deleteInvoices(activeBrandId, selectedInvoiceIds);
      if (!deleted.deleted) throw new Error("No matching invoices were deleted.");
      setInvoices((prev) => prev.filter((inv) => !selectedInvoiceIds.includes(inv.id)));
      setSelectedInvoiceIds([]);
      setShowDeleteModal(false);
      setDeleteInput("");
      showToast("Invoices deleted successfully", "success");
    } catch (err) {
      console.error(err);
      const message = err?.message || "Failed to delete invoices.";
      setErrorMessage(message);
      showToast(message, "error");
    } finally {
      setIsDeleting(false);
    }
  };
  useEffect(() => {
    void fetchInvoices();
    void fetchGateways();
  }, [sharedContext?.clientId, sharedContext?.brandId, sharedContext?.pageKey, activeBrandId]);
  const handleViewInvoice = async (inv) => {
    setSelectedInvoice(inv);
    setSmsEventData(null);
    let metadataObj = { note: "No transaction ID provided for this invoice." };
    if (inv.trx_id) {
      // The SMS event log lives inside the invoice metadata now (KV/DO only).
      metadataObj = inv.metadata && Object.keys(inv.metadata).length
        ? inv.metadata
        : { note: "No SMS event found for this transaction ID." };
    }
    if (inv.metadata) {
      metadataObj = { ...metadataObj, ...inv.metadata };
    }
    setSmsEventData(metadataObj);
  };
  const fetchGateways = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      await verifySharedAccess("view");
      const numbers = await payApi.listPaymentNumbers(activeBrandId);
      const unique = Array.from(new Set(numbers.map((row) => String(row.provider || "").toUpperCase()).filter(Boolean)));
      setClientGateways(unique);
    } catch (err) {
      console.error(err);
    }
  };
  const fetchInvoices = async () => {
    try {
      setLoading(true);
      setErrorMessage("");
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Authentication required.");
      await verifySharedAccess("view");
      const brandId = activeBrandId;
      const invoicesData = await payApi.listInvoices({ brandId });
      let linksData = [];
      try {
        linksData = await payApi.listPaymentLinks(brandId);
      } catch (linkError) {
        console.error("Failed to fetch payment links for mapping:", linkError);
      }
      const mergedInvoices = (invoicesData || []).map((inv) => {
        const linkInfo = (linksData || []).find((l) => l.id === inv.payment_link_id);
        return {
          ...inv,
          brand: inv.brand || (sharedContext ? { name: sharedContext.brand?.name || "" } : void 0),
          product_name: inv.product_name || linkInfo?.product_name || "N/A",
          redirect_link: inv.redirect_link || linkInfo?.redirect_link || ""
        };
      });
      setInvoices(mergedInvoices);
    } catch (err) {
      console.error(err);
      const message = err?.message || "Failed to load invoices.";
      setErrorMessage(message);
      showToast(message, "error");
    } finally {
      setLoading(false);
    }
  };
  const updateInvoiceStatus = async (invoiceId, newStatus) => {
    try {
      if (isSharedReadOnly) throw new Error("This shared Invoices page is view-only.");
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Authentication required.");
      await verifySharedAccess("edit");
      const target = invoices.find((inv) => inv.id === invoiceId) || selectedInvoice;
      const brandId = sharedContext?.brandId || target?.brand_id || activeBrandId;
      let serverStatus = newStatus;
      if (newStatus.toLowerCase() === "cancelled") {
        const res = await payApi.cancelInvoice({
          brandId,
          id: invoiceId,
          invoiceNo: target?.invoice_no || invoiceId,
          reason: "merchant_cancelled",
        });
        serverStatus = res?.status || res?.invoice?.status || "cancelled";
      } else {
        const res = await payApi.setInvoiceStatus({
          brandId,
          id: invoiceId,
          invoiceNo: target?.invoice_no || invoiceId,
          status: newStatus,
        });
        if (!res?.ok) {
          throw new Error(res?.message || "Invoice status could not be verified or updated.");
        }
        serverStatus = res?.invoice?.status || res?.status || newStatus;
      }
      setInvoices((prev) => prev.map((inv) => inv.id === invoiceId ? { ...inv, status: serverStatus } : inv));
      if (selectedInvoice && selectedInvoice.id === invoiceId) {
        setSelectedInvoice({ ...selectedInvoice, status: serverStatus });
      }
      showToast(`Status updated to ${serverStatus}!`, "success");
      if (!sharedContext && ["completed", "paid", "verified"].includes(String(serverStatus).toLowerCase())) {
        const targetInv = invoices.find((i) => i.id === invoiceId) || selectedInvoice;
        if (targetInv) {
          try {
            const { data: { session } } = await supabase.auth.getSession();
            const authHeader = session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
            supabase.functions.invoke("send-notification", {
              body: {
                action: "send_notification",
                brand_id: targetInv.brand_id,
                customer_phone: targetInv.sender_number || targetInv.customer_phone,
                customer_email: targetInv.customer_email,
                customer_name: targetInv.customer_name || "Customer",
                amount: targetInv.amount,
                trx_id: targetInv.trx_id,
                product_type: targetInv.product_type || "digital",
                invoice_no: targetInv.id,
                product_name: targetInv.product_name
              },
              headers: authHeader
            }).then(({ data, error: fnErr }) => {
              if (fnErr) {
                console.warn("Auto notification dispatch error:", fnErr);
              } else if (data?.channel) {
                showToast(`Receipt dispatched via ${data.channel.toUpperCase()}!`, "success");
              }
            });
          } catch (_e) {
          }
        }
      }
    } catch (err) {
      const message = err?.message || "Failed to update invoice status.";
      setErrorMessage(message);
      showToast(message, "error");
    }
  };
  const filteredInvoices = invoices.filter((inv) => {
    let match = true;
    if (statusFilter === "Manual Verify") {
      if (inv.status?.toLowerCase() !== "pending" || !inv.trx_id) {
        match = false;
      }
    } else if (statusFilter !== "All Status" && inv.status?.toUpperCase() !== statusFilter.toUpperCase()) {
      match = false;
    }
    if (methodFilter !== "All Methods" && inv.gateway_used?.toUpperCase() !== methodFilter.toUpperCase()) {
      match = false;
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      const searchStr = `${inv.id} ${inv.customer_email} ${inv.customer_name} ${inv.sender_number} ${inv.amount}`.toLowerCase();
      if (!searchStr.includes(term)) {
        match = false;
      }
    }
    return match;
  });
  const allInvoiceColumns = Array.from(new Set(invoices.flatMap((invoice) => Object.keys(invoice || {}))));
  const standardInvoiceColumns = /* @__PURE__ */ new Set(["sender_number", "customer_email", "product_name", "product_type", "brand", "brand_name", "gateway_used", "trx_id", "amount", "status", "created_at"]);
  const hiddenFullPageColumns = /* @__PURE__ */ new Set(["id", "brand_id", "user_id", "customer_data"]);
  const extraColumnOrder = ["invoice_number", "order_id", "customer_name", "customer_phone", "customer_address", "payment_link_id", "redirect_link", "product_type", "product_price", "total_amount", "advance_amount", "cod_due", "gateway_number", "transaction_id", "tele_sales_cod_status", "tele_sales_cod_confirmed_at", "tele_sales_cod_confirmed_by", "tele_sales_cod_note", "paid_at", "settlement_status", "settles_at", "courier_status", "courier_name", "consignment_id", "courier_tracking_code", "courier_tracking_url", "tracking_url", "courier_charge", "scheduled_courier_at", "success_url", "is_accessed", "metadata", "fb_approved", "fb_passcode"];
  const extraInvoiceColumns = showAllColumns ? [
    ...extraColumnOrder.filter((column) => allInvoiceColumns.includes(column) && !standardInvoiceColumns.has(column) && !hiddenFullPageColumns.has(column)),
    ...allInvoiceColumns.filter((column) => !standardInvoiceColumns.has(String(column)) && !hiddenFullPageColumns.has(String(column)) && !extraColumnOrder.includes(String(column)))
  ] : [];
  const customerColumns = showAllColumns ? ["customer_name", "customer_phone", "customer_address"].filter((column) => allInvoiceColumns.includes(column)) : [];
  const amountColumns = showAllColumns ? ["product_price", "total_amount", "advance_amount", "cod_due"].filter((column) => allInvoiceColumns.includes(column)) : [];
  const positionedColumns = /* @__PURE__ */ new Set([...customerColumns, ...amountColumns]);
  const actionExtraColumns = extraInvoiceColumns.filter((column) => !positionedColumns.has(String(column)));
  const formatAllColumnValue = (value) => {
    if (value === null || value === void 0 || value === "") return "\u2014";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  };
  useEffect(() => {
    const syncFullscreenState = () => setIsFullscreen(document.fullscreenElement === invoiceRootRef.current);
    document.addEventListener("fullscreenchange", syncFullscreenState);
    return () => document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === invoiceRootRef.current) {
        await document.exitFullscreen();
      } else {
        await invoiceRootRef.current?.requestFullscreen();
      }
    } catch {
      showToast("Fullscreen is not available in this browser.", "error");
    }
  };
  const isInvoicePaidVerified = (inv) => {
    const s = String(inv?.status || "").trim().toLowerCase();
    return s === "paid" || s === "verified" || s === "completed" || s === "free_grant";
  };
  const escapeInvoiceHtml = (val) => String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  const handleDownload = (inv) => {
    if (!isInvoicePaidVerified(inv)) {
      showToast("Paid receipt download unlocks only after verified payment.", "error");
      return;
    }
    const downloadInvoiceHtml = (contentHtml) => {
      const blob = new Blob([contentHtml], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `invoice-${String(inv.id || "receipt").replace(/[^a-zA-Z0-9_-]/g, "")}.html`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast("Invoice downloaded!", "success");
    };
    const safeStatus = escapeInvoiceHtml(String(inv.status || "PAID").toUpperCase());
    const html = `
      <html>
        <head>
          <title>Invoice - ${escapeInvoiceHtml(inv.id)}</title>
          <style>
            body { font-family: system-ui, sans-serif; color: #333; line-height: 1.5; padding: 40px; max-width: 800px; margin: 0 auto; }
            .header { border-bottom: 2px solid #0ea5e9; padding-bottom: 20px; margin-bottom: 30px; display: flex; justify-content: space-between; }
            .title { font-size: 24px; font-weight: bold; color: #0ea5e9; margin: 0; }
            .subtitle { color: #666; font-size: 14px; }
            .row { display: flex; justify-content: space-between; margin-bottom: 15px; }
            .col { flex: 1; }
            .label { font-size: 12px; color: #666; text-transform: uppercase; margin-bottom: 4px; }
            .value { font-size: 16px; font-weight: 500; }
            .table { border-collapse: collapse; margin-top: 30px; width: 100%; }
            .table th, .table td { padding: 12px; text-align: left; border-bottom: 1px solid #eee; }
            .table th { background: #f8fafc; font-weight: 600; color: #333; }
            .total { font-size: 20px; font-weight: bold; color: #0ea5e9; text-align: right; margin-top: 20px; }
            .badge { display: inline-block; padding: 4px 12px; border-radius: 100px; font-size: 12px; font-weight: bold; text-transform: uppercase; background: #dcfce7; color: #166534; }
          </style>
        </head>
        <body>
          <div class="header">
            <div>
              <h1 class="title">${escapeInvoiceHtml(inv.brand?.name || "Social Agent Merchant")}</h1>
              <div class="subtitle">Invoice #${escapeInvoiceHtml(inv.id)}</div>
            </div>
            <div style="text-align: right;">
              <div class="badge">${safeStatus}</div>
              <div class="subtitle" style="margin-top: 8px;">${escapeInvoiceHtml(new Date(inv.created_at).toLocaleString())}</div>
            </div>
          </div>
          
          <div class="row">
            <div class="col">
              <div class="label">Bill To</div>
              <div class="value">${escapeInvoiceHtml(inv.customer_name || "N/A")}</div>
              <div class="value">${escapeInvoiceHtml(inv.customer_email || "")}</div>
              <div class="value">${escapeInvoiceHtml(inv.customer_phone || "")}</div>
            </div>
            <div class="col">
              <div class="label">Payment Details</div>
              <div class="value">Method: ${escapeInvoiceHtml(inv.gateway_used || "N/A")}</div>
              <div class="value">Sender: ${escapeInvoiceHtml(inv.sender_number || "N/A")}</div>
              <div class="value">Txn ID: ${escapeInvoiceHtml(inv.trx_id || "N/A")}</div>
            </div>
          </div>
          
          <table class="table">
            <thead>
              <tr>
                <th>Description</th>
                <th style="text-align: right;">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${escapeInvoiceHtml(inv.product_name || "Payment for Order/Service")}</td>
                <td style="text-align: right;">BDT ${escapeInvoiceHtml(inv.amount)}</td>
              </tr>
            </tbody>
          </table>
          
          <div class="total">Total: BDT ${escapeInvoiceHtml(inv.amount)}</div>
          
          <div style="margin-top: 60px; font-size: 12px; color: #999; text-align: center;">
            This computer-generated receipt is valid without signature. Please keep it for payment reconciliation.
          </div>
        </body>
      </html>
    `;
    downloadInvoiceHtml(html);
  };
  return <div ref={invoiceRootRef} className={`max-w-6xl mx-auto space-y-6 ${isFullscreen ? "min-h-screen max-w-none overflow-auto bg-slate-950 p-4 sm:p-6" : ""}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-bold text-white mb-2">Invoice Management</h2>
        <button type="button" onClick={() => void toggleFullscreen()} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-semibold text-slate-200 hover:border-cyan-400 hover:text-white" title={isFullscreen ? "Exit fullscreen" : "Open fullscreen"}>
          {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          <span className="hidden sm:inline">{isFullscreen ? "Exit fullscreen" : "Fullscreen"}</span>
        </button>
      </div>

      {errorMessage && <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
          {errorMessage}
        </div>}

      
      
      <div className="flex flex-col sm:flex-row gap-4 items-center">
        {!sharedContext && <button className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 rounded-lg font-bold flex items-center gap-2 whitespace-nowrap transition-colors">
            <span>+</span> Create Custom Invoice
          </button>}
        <div className="flex-1 relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
    type="text"
    value={searchTerm}
    onChange={(e) => setSearchTerm(e.target.value)}
    placeholder="Search by ID, Email, Name, Sender No, or Amount..."
    className="w-full bg-slate-900/60 border border-slate-700 text-slate-200 text-sm rounded-lg pl-9 pr-4 py-2.5 focus:border-blue-500 outline-none"
  />
        </div>
        {!sharedContext && <select aria-label="Filter invoices by brand" value={activeBrandId} onChange={(e) => setSelectedBrandId?.(e.target.value)} className="bg-slate-900 border border-slate-700 text-slate-200 text-sm rounded-lg px-4 py-2.5 outline-none focus:border-cyan-400">
            <option value="">All Brands</option>
            {brands.map((b, idx) => <option key={brandOptionKey(b, idx)} value={brandOptionValue(b)} disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}>
                {brandOptionLabel(b)}
              </option>)}
          </select>}
        <select value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)} className="bg-slate-900 border border-slate-700 text-slate-300 text-sm rounded-lg px-4 py-2.5 outline-none hidden sm:block">
          <option>All Methods</option>
          {clientGateways.map((gw) => <option key={gw} value={gw}>{gw}</option>)}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="bg-slate-900 border border-slate-700 text-slate-300 text-sm rounded-lg px-4 py-2.5 outline-none hidden sm:block">
          <option>All Status</option>
          <option value="Completed">Completed</option>
          <option value="Pending">Pending</option>
          <option value="Manual Verify">Manual Verify</option>
          <option value="Failed">Failed</option>
          <option value="Cancelled">Cancelled</option>
          <option value="Cut Invoice">Cut Invoices</option>
        </select>
      </div>

      <div className={`bg-slate-900/40 border border-slate-800 rounded-xl flex flex-col ${showAllColumns ? "max-h-[calc(100vh-280px)] min-h-[220px]" : "h-[calc(100vh-280px)] min-h-[400px]"} w-full`}>
        <div className="overflow-auto flex-1 relative">
          <table className={`w-full text-left text-sm text-slate-400 min-w-[1000px] ${showAllColumns ? "[&>tbody>tr>td]:!py-2 [&>thead>tr>th]:!py-2" : ""}`}>
            <thead className="bg-slate-900 text-slate-300 uppercase font-bold text-xs sticky top-0 z-10">
              <tr>
                <th className="px-4 py-4 w-10">
                  <input
    type="checkbox"
    className="rounded border-slate-700 bg-slate-800 cursor-pointer"
    checked={filteredInvoices.length > 0 && selectedInvoiceIds.length === filteredInvoices.length}
    onChange={handleSelectAll}
  />
                </th>
                <th className="px-4 py-4">Sender No</th>
                {customerColumns.map((column) => <th key={`customer-head-${column}`} className="px-4 py-4 whitespace-nowrap">{column.replaceAll("_", " ")}</th>)}
                <th className="px-4 py-4">Customer Email</th>
                <th className="px-4 py-4">Product Name</th>
                <th className="px-4 py-4">Type</th>
                <th className="px-4 py-4">Brand Name</th>
                <th className="px-4 py-4">Method</th>
                <th className="px-4 py-4">Txn ID</th>
                <th className="px-4 py-4">Amount</th>
                {amountColumns.map((column) => <th key={`amount-head-${column}`} className="px-4 py-4 whitespace-nowrap">{column.replaceAll("_", " ")}</th>)}
                <th className="px-4 py-4">Status</th>
                <th className="px-4 py-4">Date</th>
                <th className="px-4 py-4">Action</th>
                {actionExtraColumns.map((column) => <th key={`extra-head-${String(column)}`} className="px-4 py-4 whitespace-nowrap">{String(column).replaceAll("_", " ")}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50">
              {loading ? <tr>
                  <td colSpan={10} className="px-4 py-8 text-center">Loading invoices...</td>
                </tr> : filteredInvoices.length === 0 ? <tr>
                  <td colSpan={10} className="px-4 py-8 text-center">No invoices found</td>
                </tr> : filteredInvoices.map((inv) => <tr key={inv.id} className={`${selectedInvoiceIds.includes(inv.id) ? "bg-[#00E5FF]/5" : ""} hover:bg-slate-800/20 transition-colors group`}>
                    <td className="px-4 py-4">
                      <input
    type="checkbox"
    className="rounded border-slate-700 bg-slate-800 cursor-pointer"
    checked={selectedInvoiceIds.includes(inv.id)}
    onChange={(e) => handleSelectSingle(inv.id, e)}
  />
                    </td>
                    <td className="px-4 py-4 text-white font-medium">{inv.sender_number || "N/A"}</td>
                    {customerColumns.map((column) => <td key={`${inv.id}-${column}`} className="max-w-[220px] px-4 py-4 align-top whitespace-pre-wrap break-words">{formatAllColumnValue(inv[column])}</td>)}
                    <td className="px-4 py-4">
                      <div>{inv.customer_email || inv.customer_name || "N/A"}</div>
                    </td>
                    <td className="px-4 py-4 text-slate-300 max-w-[150px] truncate" title={inv.product_name || "N/A"}>{inv.product_name || "N/A"}</td>
                    <td className="px-4 py-4">
                      {inv.is_full_cod ? <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-purple-500/10 text-purple-400 border border-purple-500/20">
                          100% COD
                        </span> : inv.product_type === "advance_cod" || inv.product_type === "physical" && inv.advance_amount && inv.advance_amount < inv.amount ? <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20">
                          Advance COD
                        </span> : inv.product_type === "physical" || inv.product_type === "physical_full" ? <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          Physical (100% Paid)
                        </span> : <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                          Digital (100% Paid)
                        </span>}
                    </td>
                    <td className="px-4 py-4">{inv.brand?.name || "Unknown"}</td>
                    <td className="px-4 py-4 font-bold uppercase text-slate-300">{inv.gateway_used || "-"}</td>
                    <td className="px-4 py-4 font-mono text-xs">{inv.trx_id || "-"}</td>
                    <td className="px-4 py-4 font-bold text-white">৳{inv.amount}</td>
                    {amountColumns.map((column) => <td key={`${inv.id}-${column}`} className="max-w-[220px] px-4 py-4 align-top whitespace-pre-wrap break-words">{formatAllColumnValue(inv[column])}</td>)}
                    <td className="px-4 py-4">
                      <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold flex items-center w-fit gap-1 ${inv.status?.toLowerCase() === "completed" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : inv.status?.toLowerCase() === "pending" ? "bg-amber-500/10 text-amber-400 border border-amber-500/20" : inv.status?.toLowerCase() === "cut invoice" ? "bg-rose-500/10 text-rose-400 border border-rose-500/20" : "bg-slate-500/10 text-slate-400 border border-slate-500/20"}`}>
                        {inv.status?.toLowerCase() === "completed" && <CheckCircle2 className="w-3 h-3" />}
                        {inv.status?.toUpperCase() || "PENDING"}
                      </span>
                    </td>
                    <td className="px-4 py-4 text-xs whitespace-nowrap">
                      {new Date(inv.created_at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-3">
                        <button
    onClick={() => {
      navigator.clipboard.writeText(`${window.location.origin}/checkout/${inv.payment_link_id}`);
      showToast("Copied!", "success");
    }}
    className="text-indigo-400 hover:text-indigo-300"
    title="Copy Link"
  ><Copy className="w-4 h-4" />
                        </button>
                        {isInvoicePaidVerified(inv) && <button
    onClick={() => handleDownload(inv)}
    className="text-emerald-400 hover:text-emerald-300"
    title="Download Paid Invoice"
  ><Download className="w-4 h-4" />
                        </button>}
                        <button
    onClick={() => handleViewInvoice(inv)}
    className="text-blue-400 hover:text-blue-300 flex items-center gap-1 font-bold text-xs"
  >
                          <Eye className="w-4 h-4" /> View
                        </button>

                      </div>
                    </td>
                    {actionExtraColumns.map((column) => <td key={`${inv.id}-extra-${String(column)}`} className="max-w-[280px] px-4 py-4 align-top whitespace-pre-wrap break-words">{formatAllColumnValue(inv[String(column)])}</td>)}
                  </tr>)}
            </tbody>
          </table>
        </div>
      </div>

      {selectedInvoice && <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setSelectedInvoice(null)} />
          
          <div className="bg-slate-900 border border-slate-700 w-full max-w-4xl rounded-2xl shadow-2xl relative z-10 flex flex-col max-h-[90vh]">
            <div className="flex justify-between items-center p-6 border-b border-slate-800 bg-slate-900/50 rounded-t-2xl">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-blue-500/20 flex items-center justify-center border border-blue-500/30">
                  <Eye className="w-4 h-4 text-blue-400" />
                </div>
                <h2 className="text-xl font-bold text-white">Invoice Details</h2>
              </div>
              <button onClick={() => setSelectedInvoice(null)} className="text-slate-400 hover:text-white transition-colors bg-slate-800 hover:bg-slate-700 p-2 rounded-full">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 overflow-y-auto space-y-6">
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                
                {
    /* Identity Card */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Invoice Identity</h3>
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Invoice ID</p>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm text-slate-200">{selectedInvoice.id}</span>
                        <button onClick={() => {
    navigator.clipboard.writeText(selectedInvoice.id);
    showToast("Copied!", "success");
  }} className="text-[10px] bg-slate-800 text-slate-300 px-2 py-1 rounded border border-slate-700 flex items-center gap-1 hover:bg-slate-700">
                          <Copy className="w-3 h-3" /> Copy
                        </button>
                      </div>
                    </div>
                    <div className="flex justify-between">
                      <div>
                        <p className="text-xs text-slate-500 mb-1">Status</p>
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold flex items-center w-fit gap-1 ${selectedInvoice.status?.toLowerCase() === "completed" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : selectedInvoice.status?.toLowerCase() === "pending" ? "bg-rose-500/10 text-rose-400 border border-rose-500/20" : "bg-slate-500/10 text-slate-400 border border-slate-500/20"}`}>
                          {selectedInvoice.status?.toLowerCase() === "completed" && <CheckCircle2 className="w-3 h-3" />}
                          {selectedInvoice.status?.toUpperCase() || "PENDING"}
                        </span>
                      </div>
                      <div>
                        <p className="text-xs text-slate-500 mb-1">Brand Name</p>
                        <p className="font-bold text-slate-200">{selectedInvoice.brand?.name || "Unknown"}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {
    /* Customer Details */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Customer Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Customer Name</p>
                      <p className="font-semibold text-slate-200 text-sm">{selectedInvoice.customer_name || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Customer Email</p>
                      <p className="font-semibold text-slate-200 text-sm">{selectedInvoice.customer_email || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Customer Phone</p>
                      <p className="font-semibold text-slate-200 text-sm">{selectedInvoice.customer_phone || "No data"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Sender Number</p>
                      <p className="font-semibold text-slate-200 text-sm">{selectedInvoice.sender_number || "N/A"}</p>
                    </div>
                  </div>
                </div>

                {
    /* Order Details */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5 md:col-span-2">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Order Details</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Product / Service Name</p>
                      <p className="font-semibold text-slate-200 text-sm">{selectedInvoice.product_name || "N/A (Form / API Order)"}</p>
                    </div>
                    {selectedInvoice.redirect_link && <div>
                        <p className="text-xs text-slate-500 mb-1">Secure Delivery Link (1-Time Access)</p>
                        <a
    href={`${window.location.origin}/access/${selectedInvoice.id}`}
    target="_blank"
    rel="noopener noreferrer"
    className="font-bold text-blue-400 hover:text-blue-300 text-sm flex items-center gap-1 w-fit break-all"
  >
                          {`${window.location.origin}/access/${selectedInvoice.id}`}
                          <ExternalLink className="w-3 h-3 flex-shrink-0" />
                        </a>
                      </div>}
                  </div>
                </div>

                {
    /* Financial Details */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Financial Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Amount</p>
                      <p className="font-bold text-white text-lg">৳ {selectedInvoice.amount}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Currency</p>
                      <p className="font-semibold text-slate-200 text-sm">BDT</p>
                    </div>
                  </div>
                </div>

                {
    /* Transaction Details */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Transaction Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Payment Method</p>
                      <p className="font-semibold text-slate-200 text-sm uppercase">{selectedInvoice.gateway_used || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Transaction ID (Txn ID)</p>
                      <p className="font-mono text-slate-200 text-sm">{selectedInvoice.trx_id || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 mb-1">Date</p>
                      <p className="font-semibold text-slate-200 text-sm">
                        {new Date(selectedInvoice.created_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </div>
                
                {
    /* JSON Data from SMS Event */
  }
                <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-5 md:col-span-2">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">JSON Data (SMS Metadata)</h3>
                  <div className="bg-slate-900 rounded-lg p-4 border border-slate-700 overflow-x-auto">
                    {isLoadingSms ? <p className="text-sm text-slate-500">Loading SMS data...</p> : smsEventData ? <pre className="text-xs text-emerald-400 font-mono whitespace-pre-wrap">
                        {JSON.stringify(smsEventData, null, 2)}
                      </pre> : <p className="text-sm text-slate-500">No metadata available.</p>}
                  </div>
                </div>
                
              </div>
            </div>
            
            <div className="p-4 border-t border-slate-800 bg-slate-900/50 rounded-b-2xl flex justify-between items-center">
              <button onClick={() => setSelectedInvoice(null)} className="px-6 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-lg transition-colors">
                Close
              </button>
              
              <div className="flex gap-3 items-center">
                {!isSharedReadOnly && selectedInvoice.status?.toLowerCase() === "pending" && <>
                    <button onClick={() => updateInvoiceStatus(selectedInvoice.id, "Cancelled")} className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-lg transition-colors border border-slate-700">
                      Cancel
                    </button>
                    <button onClick={() => updateInvoiceStatus(selectedInvoice.id, "Failed")} className="px-4 py-2.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 font-bold rounded-lg transition-colors border border-rose-500/20">
                      Mark Failed
                    </button>
                  </>}
                {!isSharedReadOnly && selectedInvoice.status?.toLowerCase() === "pending" && selectedInvoice.trx_id && <button onClick={() => updateInvoiceStatus(selectedInvoice.id, "Completed")} className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg transition-colors shadow-lg">
                    Verify Manually
                  </button>}
                {isInvoicePaidVerified(selectedInvoice) && <button onClick={() => handleDownload(selectedInvoice)} className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg transition-colors flex items-center gap-2 shadow-lg">
                  <Download className="w-4 h-4" /> Download Invoice
                </button>}
              </div>
            </div>
          </div>
        </div>}

      {
    /* Bulk Delete Modal */
  }
      {showDeleteModal && <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-slate-800">
              <h3 className="text-xl font-bold text-white mb-2">Delete Invoices</h3>
              <p className="text-slate-400 text-sm">
                You are about to delete {selectedInvoiceIds.length} invoice(s). This action cannot be undone.
              </p>
            </div>
            <div className="p-6">
              <label className="block text-sm font-medium text-slate-400 mb-2">
                Type <span className="text-rose-400 font-bold">delete</span> to confirm:
              </label>
              <input
    type="text"
    value={deleteInput}
    onChange={(e) => setDeleteInput(e.target.value)}
    className="w-full bg-slate-800 border border-slate-700 text-white rounded-lg px-4 py-3 outline-none focus:border-rose-500 transition-colors"
    placeholder="delete"
  />
            </div>
            <div className="p-6 bg-slate-800/50 flex justify-end gap-3">
              <button
    onClick={() => {
      setShowDeleteModal(false);
      setDeleteInput("");
    }}
    className="px-5 py-2.5 rounded-lg text-slate-300 font-bold hover:bg-slate-800 transition-colors"
  >
                Cancel
              </button>
              <button
    disabled={deleteInput.toLowerCase() !== "delete" || isDeleting}
    onClick={handleDeleteSelected}
    className="px-5 py-2.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-white font-bold transition-colors disabled:opacity-50 flex items-center gap-2"
  >
                {isDeleting ? "Deleting..." : "Delete Selected"}
              </button>
            </div>
          </div>
        </div>}

      {
    /* Floating Bulk Action Bar */
  }
      {selectedInvoiceIds.length > 0 && !isSharedReadOnly && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-800 border border-slate-700 p-3 sm:p-4 rounded-2xl shadow-2xl flex flex-col sm:flex-row items-center gap-4 sm:gap-6 animate-in slide-in-from-bottom-8 fade-in duration-300">
          <div className="flex items-center gap-3">
            <span className="bg-rose-500/20 text-rose-400 w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm">{selectedInvoiceIds.length}</span>
            <span className="text-slate-200 font-medium whitespace-nowrap">Invoices Selected</span>
          </div>
          
          {bulkError ? <div className="text-rose-400 font-bold text-sm bg-rose-500/10 px-3 py-1.5 rounded-lg border border-rose-500/20 animate-in fade-in zoom-in">
              {bulkError}
            </div> : <div className="w-px h-8 bg-slate-700 hidden sm:block" />}

          <button
    onClick={() => {
      const invalidSelections = invoices.filter(
        (inv) => selectedInvoiceIds.includes(inv.id) && (inv.status?.toLowerCase() === "completed" || inv.status?.toLowerCase() === "pending" && inv.trx_id && inv.trx_id.trim().length > 0)
      );
      if (invalidSelections.length > 0) {
        setBulkError("Please unselect 'Completed' and 'Pending (Manual Verify)' invoices before deleting.");
        setTimeout(() => setBulkError(""), 4e3);
        return;
      }
      setShowDeleteModal(true);
    }}
    className="px-5 py-2.5 bg-rose-500 hover:bg-rose-600 text-white font-bold rounded-xl transition-all shadow-lg shadow-rose-500/20 flex items-center gap-2"
  >
            <Trash2 className="w-4 h-4" />
            Delete Selected
          </button>
        </div>}
    </div>;
}
