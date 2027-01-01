import { useState, useEffect } from "react";
import { localDataClient as supabase } from "./uiBridge";
import { showToast } from "./uiBridge";
import { showConfirm } from "./uiBridge";
import { payApi } from "../../lib/sectionApi";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from "../../lib/brandSelection";
import { Copy, ExternalLink, Edit, Trash2, Plus, X } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext.jsx";
// Payment links live in KV `section:pay:{client}:payment_links` and sync to
// canonical `BRAND_KV` `paylink:{brand_unique_code}:{link_id}` with HMAC-signed URLs.
const PRODUCT_TYPE_LABELS = {
  digital: "Digital / Course (Full Payment)",
  physical_cod: "Full COD / Collect Details Only",
  physical_advance: "Advance Payment (+ COD)",
  physical_full_payment: "Full Payment (Prepaid)",
};
const DEFAULT_CUSTOMER_FIELDS = [
  { name: "Name", type: "text", required: true },
  { name: "Phone", type: "tel", required: true },
  { name: "Address", type: "textarea", required: true }
];
const DEFAULT_SUCCESS_PAGE = {
  show_brand_info: true,
  heading: "Payment successful!",
  message: "Thank you for your order. Your invoice is ready to download below.",
  accent_color: "#10b981",
  text_color: "#e2e8f0",
  bold: false,
  animation: "fade",
};
const SUCCESS_ANIMATION_OPTIONS = [
  { value: "none", label: "None" },
  { value: "fade", label: "Fade" },
  { value: "slide", label: "Slide" },
  { value: "celebrate", label: "Celebrate" },
];
export default function PaymentLinks({ brands, sharedContext }) {
  const { tGuide } = useLanguage();
  const [links, setLinks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const isSharedReadOnly = Boolean(sharedContext && !sharedContext.actions.includes("edit"));
  const [editId, setEditId] = useState("");
  const [linkId, setLinkId] = useState("");
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [redirectLink, setRedirectLink] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  const [productType, setProductType] = useState("digital");
  const [productCategory, setProductCategory] = useState("ecommerce");
  const [paymentModes, setPaymentModes] = useState(["full_payment"]);
  const [advanceType, setAdvanceType] = useState("fixed");
  const [advanceValue, setAdvanceValue] = useState("");
  const [courseId, setCourseId] = useState("");
  const [requireLogin, setRequireLogin] = useState(false);
  const [verifyPhone, setVerifyPhone] = useState(false);
  const [verifyTrxId, setVerifyTrxId] = useState(false);
  const [syncToSocialAgent, setSyncToSocialAgent] = useState(true);
  const [customFields, setCustomFields] = useState(DEFAULT_CUSTOMER_FIELDS.map((f) => ({ ...f })));
  const [showSuccessDesigner, setShowSuccessDesigner] = useState(false);
  const [successPage, setSuccessPage] = useState({ ...DEFAULT_SUCCESS_PAGE });
  const verifySharedAccess = async (action) => {
    if (!sharedContext) return;
    const { data, error } = await supabase.rpc("has_dashboard_page_access", {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: "payment_links",
      p_action: action
    });
    if (error) throw error;
    if (data !== true) throw new Error(`Active shared ${action} access for Payment Links was not verified.`);
  };
  const fetchLinks = async () => {
    try {
      setLoading(true);
      setErrorMessage("");
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Authentication required.");
      await verifySharedAccess("view");
      const rows = await payApi.listPaymentLinks(sharedContext?.brandId || "");
      setLinks(rows);
      return true;
    } catch (err) {
      console.error(err);
      const message = err?.message || "Failed to load payment links.";
      setErrorMessage(message);
      showToast(message, "error");
      return false;
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (sharedContext) setSelectedBrandId(sharedContext.brandId);
    else if (brands.length > 0 && !selectedBrandId) setSelectedBrandId(brands[0].id);
    void fetchLinks();
  }, [brands, sharedContext?.clientId, sharedContext?.brandId]);
  const handleCreateOrUpdate = async () => {
    const isDigitalOrCourse = productType === "digital" || (productCategory === "edtech" && !productType.startsWith("physical_")) || Boolean(courseId.trim());
    const activeModes = isDigitalOrCourse ? ["full_payment"] : (paymentModes.length > 0 ? paymentModes : ["full_payment"]);
    const isCodOnly = !isDigitalOrCourse && activeModes.length === 1 && activeModes[0] === "full_cod";
    if (!title || (!isCodOnly && !amount) || !selectedBrandId) {
      showToast(isCodOnly ? "Please enter a product name and select a brand!" : "Please fill all fields!", "error");
      return;
    }
    const priceNum = parseFloat(amount) || 0;
    const advNum = parseFloat(advanceValue) || 0;
    if (!isDigitalOrCourse && activeModes.includes("advance_cod")) {
      if (!(advNum > 0)) {
        showToast("Advance amount / percentage must be greater than 0.", "error");
        return;
      }
      if (advanceType === "percent" && advNum >= 100) {
        showToast("Advance percentage must be less than 100%.", "error");
        return;
      }
      if (advanceType === "fixed" && priceNum > 0 && advNum >= priceNum) {
        showToast("Fixed advance must be less than the total product price.", "error");
        return;
      }
    }
    if (sharedContext && selectedBrandId !== sharedContext.brandId) {
      showToast("Only the shared brand can be used for Payment Links.", "error");
      return;
    }
    const selectedBrand = brands.find((b) => b.id === selectedBrandId);
    if (selectedBrand && redirectLink) {
      const rl = redirectLink.toLowerCase();
      let isValid = false;
      if (selectedBrand.website_url && rl.includes(selectedBrand.website_url.toLowerCase().replace(/^https?:\/\//, ""))) isValid = true;
      if (selectedBrand.redirect_links?.allow_telegram && rl.includes("t.me/")) isValid = true;
      if (selectedBrand.redirect_links?.allow_facebook && rl.includes("facebook.com/")) isValid = true;
      if (selectedBrand.redirect_links?.allow_tally && rl.includes("tally.so/")) isValid = true;
      if (selectedBrand.redirect_links?.allow_drive && (rl.includes("drive.google.com/") || rl.includes("docs.google.com/"))) isValid = true;
      if (!isValid) {
        showToast("The provided link domain is not allowed. Please check Brand settings or use a valid allowed platform.", "error");
        return;
      }
    }
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Authentication required.");
      await verifySharedAccess("edit");
      const brandId = sharedContext?.brandId || selectedBrandId;
      const payload = {
        id: editId || undefined,
        link_id: linkId || undefined,
        brand_id: brandId,
        product_name: title,
        price: isCodOnly ? (parseFloat(amount) || 0) : parseFloat(amount),
        product_image: imageUrl || "https://i.postimg.cc/qqKpCcqV/BCO-3cfd8d70-7be6-4f9d-bcbe-c113f06c17da.png",
        redirect_link: redirectLink,
        success_url: redirectLink,
        payment_note: paymentNote,
        description: paymentNote,
        product_type: isDigitalOrCourse ? "digital" : (activeModes.includes("full_payment") ? "physical_full_payment" : (activeModes.includes("advance_cod") ? "physical_advance" : "physical_cod")),
        payment_modes: activeModes,
        advance_type: !isDigitalOrCourse && activeModes.includes("advance_cod") ? advanceType : "fixed",
        advance_value: !isDigitalOrCourse && activeModes.includes("advance_cod") ? advNum : 0,
        advance_amount: !isDigitalOrCourse && activeModes.includes("advance_cod") && advanceType === "fixed" ? advNum : 0,
        product_category: productCategory,
        course_id: courseId.trim(),
        require_login: requireLogin,
        verify_phone: verifyPhone,
        verify_trx_id: verifyTrxId,
        sync_to_social_agent: syncToSocialAgent,
        custom_fields: customFields,
        success_page: showSuccessDesigner ? {
          show_brand_info: successPage.show_brand_info !== false,
          heading: String(successPage.heading || "").trim().slice(0, 120) || DEFAULT_SUCCESS_PAGE.heading,
          message: String(successPage.message || "").trim().slice(0, 500) || DEFAULT_SUCCESS_PAGE.message,
          accent_color: /^#[0-9a-fA-F]{6}$/.test(successPage.accent_color || "") ? successPage.accent_color : DEFAULT_SUCCESS_PAGE.accent_color,
          text_color: /^#[0-9a-fA-F]{6}$/.test(successPage.text_color || "") ? successPage.text_color : DEFAULT_SUCCESS_PAGE.text_color,
          bold: Boolean(successPage.bold),
          animation: ["none", "fade", "slide", "celebrate"].includes(successPage.animation) ? successPage.animation : "none",
        } : undefined
      };
      if (editId) {
        await payApi.savePaymentLink(payload);
      } else {
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Math.random().toString(36).substring(2, 6);
        await payApi.savePaymentLink({ ...payload, slug });
      }
      setIsCreating(false);
      const refreshed = await fetchLinks();
      if (!refreshed) return;
      showToast(editId ? "Updated successfully!" : "Created successfully!", "success");
    } catch (err) {
      console.error("Create error:", err);
      const message = err?.message || "Failed to save payment link.";
      setErrorMessage(message);
      showToast(message, "error");
    }
  };
  const openCreateForm = () => {
    setIsCreating(true);
    setEditId("");
    setLinkId("");
    setTitle("");
    setAmount("");
    setImageUrl("");
    setRedirectLink("");
    setPaymentNote("");
    setProductType("digital");
    const defaultBrand = brands.find((b) => b.id === (sharedContext?.brandId || brands[0]?.id));
    setProductCategory(defaultBrand?.site_type === "edtech" ? "edtech" : "ecommerce");
    setCourseId("");
    setRequireLogin(false);
    setVerifyPhone(false);
    setVerifyTrxId(false);
    setSyncToSocialAgent(true);
    if (brands.length > 0) setSelectedBrandId(sharedContext?.brandId || brands[0].id);
    setCustomFields(DEFAULT_CUSTOMER_FIELDS.map((f) => ({ ...f })));
    setShowSuccessDesigner(false);
    setSuccessPage({ ...DEFAULT_SUCCESS_PAGE });
  };
  const handleEditClick = (link) => {
    setIsCreating(true);
    setEditId(link.id);
    setLinkId(link.link_id || link.id || "");
    setTitle(link.product_name);
    setAmount(link.price.toString());
    setImageUrl(link.product_image || "");
    setSelectedBrandId(link.brand_id);
    setRedirectLink(link.redirect_link || link.success_url || "");
    setPaymentNote(link.payment_note || link.description || "");
    const nextType = link.product_type || "digital";
    const nextCat = link.product_category || "ecommerce";
    setProductType(nextType);
    setProductCategory(nextCat);
    if (Array.isArray(link.payment_modes) && link.payment_modes.length > 0 && nextType !== "digital") {
      setPaymentModes(link.payment_modes);
    } else if (nextType === "physical_cod") {
      setPaymentModes(["full_cod"]);
    } else if (nextType === "physical_advance") {
      setPaymentModes(["advance_cod"]);
    } else {
      setPaymentModes(["full_payment"]);
    }
    setAdvanceType(link.advance_type === "percent" ? "percent" : "fixed");
    setAdvanceValue(String(link.advance_value ?? link.advance_amount ?? ""));
    setCourseId(link.course_id || "");
    setRequireLogin(Boolean(link.require_login));
    setVerifyPhone(Boolean(link.verify_phone));
    setVerifyTrxId(Boolean(link.verify_trx_id));
    setSyncToSocialAgent(link.sync_to_social_agent !== false);
    if (link.custom_fields && Array.isArray(link.custom_fields) && link.custom_fields.length > 0) {
      setCustomFields(link.custom_fields.map((f) => ({ ...f })));
    } else {
      setCustomFields(DEFAULT_CUSTOMER_FIELDS.map((f) => ({ ...f })));
    }
    if (link.success_page && typeof link.success_page === "object") {
      setShowSuccessDesigner(true);
      setSuccessPage({
        ...DEFAULT_SUCCESS_PAGE,
        ...link.success_page,
        show_brand_info: link.success_page.show_brand_info !== false,
        bold: Boolean(link.success_page.bold),
      });
    } else {
      setShowSuccessDesigner(false);
      setSuccessPage({ ...DEFAULT_SUCCESS_PAGE });
    }
  };
  const addPresetField = (preset) => {
    const exists = customFields.some((f) => f.name.trim().toLowerCase() === preset.name.toLowerCase());
    if (exists) return;
    setCustomFields([...customFields, { ...preset }]);
  };
  const addCustomField = () => {
    setCustomFields([...customFields, { name: "", type: "text", required: true }]);
  };
  const updateCustomField = (index, key, value) => {
    const updated = [...customFields];
    updated[index][key] = value;
    setCustomFields(updated);
  };
  const removeCustomField = (index) => {
    const updated = [...customFields];
    updated.splice(index, 1);
    setCustomFields(updated);
  };
  const getCheckoutUrl = (link) => link?.pay_url || `${window.location.origin}/pay/${link?.slug || ""}`;
  const getDisplayPath = (link) => {
    if (link?.pay_url) {
      try {
        return new URL(link.pay_url).pathname;
      } catch {
        return `/pay/${link.brand_unique_code || ""}/${link.link_id || link.slug || ""}`.replace(/\/+/g, "/");
      }
    }
    return `/${link?.slug || ""}`;
  };
  const copyToClipboard = (link) => {
    const url = getCheckoutUrl(link);
    navigator.clipboard.writeText(url);
    showToast("Copied!", "success");
  };
  const handleDeleteLink = async (id) => {
    if (sharedContext && !sharedContext.actions.includes("edit")) {
      showToast("This shared Payment Links page is view-only.", "error");
      return;
    }
    const res = await showConfirm({
      msg: "Are you sure you want to delete this payment link? Your past transaction records will be kept safe.",
      requireType: "delete"
    });
    if (res && res.confirmed) {
      try {
        setLoading(true);
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error("Authentication required.");
        await verifySharedAccess("edit");
        const linkBrandId = sharedContext?.brandId || links.find((link) => link.id === id)?.brand_id;
        if (!linkBrandId) throw new Error("Could not determine the payment link brand.");
        // The Worker also clears `payment_link_id` on the past invoices (history kept).
        await payApi.deletePaymentLink(linkBrandId, id);
        setLinks(links.filter((l) => l.id !== id));
        showToast("Deleted successfully!", "success");
      } catch (err) {
        const message = err?.message || "Failed to delete payment link.";
        setErrorMessage(message);
        showToast(message, "error");
      } finally {
        setLoading(false);
      }
    }
  };
  return <div className="max-w-6xl mx-auto">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-bold text-white">Payment Links</h2>
        {!isCreating && !isSharedReadOnly && <button
    onClick={openCreateForm}
    className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg font-bold flex items-center gap-2 transition-colors"
  >
            + Create Link
          </button>}
      </div>
      <div className="mb-5 rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-4 text-xs leading-relaxed text-slate-200">
        <div className="font-bold text-cyan-200 mb-2">
          {tGuide('কোন অপশনটি ব্যবহার করবেন?', 'Which option should you use?')}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="font-semibold text-white mb-1">Social Media Only (no website)</div>
            <p className="text-slate-400">
              {tGuide(
                'এখান থেকে Payment Link তৈরি করুন এবং "Sync to Social Agent" চালু রাখুন।',
                'Create Payment Links here and keep "Sync to Social Agent" enabled.',
              )}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="font-semibold text-white mb-1">No-Code Website</div>
            <p className="text-slate-400">
              {tGuide(
                'এখানে ডুপ্লিকেট লিংক তৈরি করবেন না — Website Builder → Posts & Pages থেকে প্রোডাক্ট/কোর্স তৈরি করুন (এটি অটোমেটিক Payment Links ও Social Agent-এ সিঙ্ক হবে)।',
                'Do not duplicate links here — create your product/course inside Website Builder → Posts & Pages (it syncs automatically to Payment Links & Social Agent).',
              )}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="font-semibold text-white mb-1">Custom Website</div>
            <p className="text-slate-400">
              {tGuide(
                'অর্ডার ডেটা পাঠিয়ে pre-filled Checkout URL পেতে API / Webhook integration ব্যবহার করুন।',
                'Use the API / Webhook integration to send order data and receive a pre-filled Checkout URL.',
              )}
            </p>
          </div>
        </div>
      </div>

      {errorMessage && <div role="alert" className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
          {errorMessage}
        </div>}

      {!isCreating ? <div className="bg-slate-900/40 border border-slate-800 rounded-xl flex flex-col h-[calc(100vh-250px)] min-h-[400px] w-full">
<div className="overflow-auto flex-1 relative">
            <table className="w-full text-left text-sm text-slate-300">
              <thead className="bg-[#0f1523] text-xs font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800">
                <tr>
                  <th className="px-6 py-4">PRODUCT</th>
                  <th className="px-6 py-4">BRAND</th>
                  <th className="px-6 py-4">PAYMENT LINK / PRICE</th>
                  <th className="px-6 py-4 text-right">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {loading ? <tr><td colSpan={4} className="px-6 py-8 text-center text-slate-500">Loading...</td></tr> : links.length === 0 ? <tr>
                    <td colSpan={4} className="px-6 py-8 text-center text-slate-500">
                      No payment links created yet. Click "Create Link" to setup.
                    </td>
                  </tr> : links.map((link) => {
    const brandObj = brands.find((b) => b.id === link.brand_id);
    const checkoutUrl = getCheckoutUrl(link);
    const displayPath = getDisplayPath(link);
    const typeLabel = PRODUCT_TYPE_LABELS[link.product_type] || PRODUCT_TYPE_LABELS.digital;
    return <tr key={link.id} className="hover:bg-slate-800/30 transition-colors">
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-4">
                            {link.product_image && link.product_image.trim() !== "" ? <img src={link.product_image} alt={link.product_name} className="w-10 h-10 rounded-lg object-cover bg-slate-800" /> : <img src="https://i.postimg.cc/qqKpCcqV/BCO-3cfd8d70-7be6-4f9d-bcbe-c113f06c17da.png" alt="Default Product" className="w-10 h-10 rounded-lg object-cover bg-slate-800" />}
                            <div>
                              <div className="font-bold text-white text-base truncate max-w-[120px] sm:max-w-[200px] md:max-w-xs">{link.product_name}</div>
                              <div className="text-xs text-slate-500 mt-0.5">{typeLabel}{link.course_id ? ` · ${link.course_id}` : ""}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4 text-slate-400">
                          {brandObj?.name || "Unknown"}
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-emerald-400 font-bold mb-1">৳ {link.price}</div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs text-slate-400 font-mono bg-slate-900 px-2 py-1 rounded inline-block truncate max-w-[220px]" title={checkoutUrl}>
                              {displayPath}
                            </span>
                            {link.pay_url && <span className="text-[11px] font-medium text-emerald-300/90">Signed</span>}
                            {link.sync_to_social_agent !== false && <span className="text-[11px] font-medium text-indigo-300/90">Social Agent</span>}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex justify-end gap-2">
                            <button
      onClick={() => copyToClipboard(link)}
      className="p-2 text-slate-400 hover:text-blue-400 transition-colors"
      title={link.pay_url ? "Copy Signed Checkout Link" : "Copy Link"}
    >
                              <Copy className="w-4 h-4" />
                            </button>
                            <a
      href={checkoutUrl}
      target="_blank"
      rel="noreferrer"
      className="p-2 text-slate-400 hover:text-emerald-400 transition-colors"
      title={link.pay_url ? "Open Signed Checkout Link" : "Open Link"}
    >
                              <ExternalLink className="w-4 h-4" />
                            </a>
                            {!isSharedReadOnly && <>
                              <button
      onClick={() => handleEditClick(link)}
      className="p-2 text-slate-400 hover:text-amber-400 transition-colors"
      title="Edit Link"
    >
                                <Edit className="w-4 h-4" />
                              </button>
                              <button
      onClick={() => handleDeleteLink(link.id)}
      className="p-2 text-slate-400 hover:text-red-400 transition-colors"
      title="Delete Link"
    >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>}
                          </div>
                        </td>
                      </tr>;
  })}
              </tbody>
            </table>
</div>
</div> : <div>
          <button
    onClick={() => {
      setIsCreating(false);
      showToast("Cancelled", "error");
    }}
    className="text-slate-400 hover:text-white mb-6 text-sm flex items-center gap-2"
  >
            ← Back to Payment Links
          </button>

          <div className="bg-[#1a2234] border border-slate-800 rounded-xl p-6 mb-8 max-w-2xl">
            <h3 className="text-xl font-bold text-white mb-6">{editId ? "Edit Payment Link" : "Create New Payment Link"}</h3>

            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Product Name *</label>
                  <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none" placeholder="e.g. Premium Plan" />
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Price (BDT) *</label>
                  <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none" placeholder="0.00" />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Brand *</label>
                    <select value={selectedBrandId} onChange={(e) => setSelectedBrandId(e.target.value)} disabled={Boolean(sharedContext)} className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-70">
                    {Array.isArray(brands) && brands.map((b, idx) => (
                      <option
                        key={brandOptionKey(b, idx)}
                        value={brandOptionValue(b)}
                        disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                      >
                        {brandOptionLabel(b)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Image URL</label>
                  <input type="url" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none" placeholder="https://..." />
                </div>
              </div>

              <div>
                <label className="block text-sm text-slate-300 mb-1">Payment Note (max 500 character)</label>
                <textarea
    placeholder="Any special instruction or details for the customer..."
    maxLength={500}
    rows={4}
    value={paymentNote}
    onChange={(e) => setPaymentNote(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none placeholder-slate-600 resize-none"
  />
              </div>

              <div className="pt-4 border-t border-slate-800 space-y-4">
                <h4 className="text-[#0ea5e9] font-bold">Checkout Options (Optional)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm text-slate-300 mb-1">Payment Mode / Product Type</label>
                    <select
    value={productType}
    onChange={(e) => {
      const next = e.target.value;
      setProductType(next);
      if (next === "digital") setPaymentModes(["full_payment"]);
      else if (next === "physical_cod") setPaymentModes(["full_cod"]);
      else if (next === "physical_advance") setPaymentModes(["advance_cod"]);
      else setPaymentModes(["full_payment"]);
    }}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none"
  >
                      <option value="digital">Digital / Course (Full Payment Only)</option>
                      <option value="physical_full_payment">Physical · Full Payment (Prepaid)</option>
                      <option value="physical_advance">Physical · Advance Payment (+ COD)</option>
                      <option value="physical_cod">Physical · Full COD / Collect Details Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm text-slate-300 mb-1">Category</label>
                    <select
    value={productCategory}
    onChange={(e) => {
      const nextCat = e.target.value;
      setProductCategory(nextCat);
      if (nextCat === "edtech" && !productType.startsWith("physical_")) {
        setPaymentModes(["full_payment"]);
      }
    }}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none"
  >
                      <option value="ecommerce">E-commerce</option>
                      <option value="edtech">EdTech</option>
                    </select>
                  </div>
                </div>
                {productType.startsWith("physical_") && !courseId.trim() ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                        Enabled E-commerce Payment Modes (select 1, 2, or all 3)
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-3">
                      {[
                        { id: "full_payment", label: "Full Payment (100% Online)" },
                        { id: "advance_cod", label: "Advance COD (Partial Online)" },
                        { id: "full_cod", label: "Full COD (100% on Delivery)" },
                      ].map((mode) => {
                        const checked = paymentModes.includes(mode.id);
                        return (
                          <label key={mode.id} className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${checked ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setPaymentModes([...new Set([...paymentModes, mode.id])]);
                                } else if (paymentModes.length > 1) {
                                  setPaymentModes(paymentModes.filter((m) => m !== mode.id));
                                } else {
                                  showToast("Keep at least one payment mode enabled.", "error");
                                }
                              }}
                              className="accent-emerald-500 rounded"
                            />
                            {mode.label}
                          </label>
                        );
                      })}
                    </div>
                    {paymentModes.includes("advance_cod") && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-emerald-500/20">
                        <div>
                          <label className="block text-[11px] text-slate-300 mb-1">Advance Type</label>
                          <select
                            value={advanceType}
                            onChange={(e) => setAdvanceType(e.target.value === "percent" ? "percent" : "fixed")}
                            className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs"
                          >
                            <option value="fixed">Fixed Amount</option>
                            <option value="percent">Percentage (%)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-300 mb-1">
                            {advanceType === "percent" ? "Advance % (1–99)" : "Advance Amount (> 0 and < total)"}
                          </label>
                          <input
                            type="number"
                            min="1"
                            max={advanceType === "percent" ? "99" : undefined}
                            step="any"
                            value={advanceValue}
                            onChange={(e) => setAdvanceValue(e.target.value)}
                            placeholder={advanceType === "percent" ? "e.g. 20" : "e.g. 200"}
                            className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Digital and course products are locked to <strong className="text-slate-200">Full Payment</strong> only (COD and Advance COD are disabled).
                  </p>
                )}
                {productCategory === "edtech" && <div>
                    <label className="block text-sm text-slate-300 mb-1">Course ID (optional)</label>
                    <input
    type="text"
    value={courseId}
    onChange={(e) => setCourseId(e.target.value)}
    placeholder="e.g. course_101"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none placeholder-slate-600"
  />
                  </div>}
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5">
                  <label className="flex items-start gap-2.5 text-sm text-slate-100 cursor-pointer">
                    <input
    type="checkbox"
    checked={syncToSocialAgent}
    onChange={(e) => setSyncToSocialAgent(e.target.checked)}
    className="mt-0.5 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
  />
                    <span>
                      <span className="font-semibold text-indigo-200 block">Sync to Social Agent</span>
                      <span className="text-xs text-slate-300 block mt-0.5">
                        Keep enabled so Social Agent / Web Agent uses this automatically as your catalog item — no duplicate catalog needed.
                      </span>
                    </span>
                  </label>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2 pt-1">
                  <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                    <input
    type="checkbox"
    checked={requireLogin}
    onChange={(e) => setRequireLogin(e.target.checked)}
    className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500"
  />
                    Require customer login
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                    <input
    type="checkbox"
    checked={verifyPhone}
    onChange={(e) => setVerifyPhone(e.target.checked)}
    className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500"
  />
                    Verify phone (10 min)
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                    <input
    type="checkbox"
    checked={verifyTrxId}
    onChange={(e) => setVerifyTrxId(e.target.checked)}
    className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500"
  />
                    Verify TrxID (24 hr)
                  </label>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h4 className="text-[#0ea5e9] font-bold">Customer Input Fields</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { name: "Name", type: "text", required: true },
                      { name: "Phone", type: "tel", required: true },
                      { name: "Address", type: "textarea", required: true },
                      { name: "Email", type: "email", required: false }
                    ].map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() => addPresetField(preset)}
                        className="text-[11px] px-2.5 py-1 rounded-md border border-slate-700 bg-slate-900 hover:border-cyan-500/50 text-slate-300 transition-colors"
                      >
                        + {preset.name}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  {customFields.map((field, idx) => <div key={idx} className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
                      <input
    type="text"
    value={field.name}
    onChange={(e) => updateCustomField(idx, "name", e.target.value)}
    placeholder="Field Name (e.g. Name)"
    className="flex-1 min-w-[140px] bg-slate-900 border border-slate-700 text-white rounded-lg px-3.5 py-2.5 focus:border-blue-500 focus:outline-none text-sm"
  />
                      <select
    value={field.type}
    onChange={(e) => updateCustomField(idx, "type", e.target.value)}
    className="w-28 bg-slate-900 border border-slate-700 text-slate-300 rounded-lg px-3 py-2.5 focus:border-blue-500 focus:outline-none text-sm"
  >
                        <option value="text">text</option>
                        <option value="tel">tel</option>
                        <option value="textarea">textarea</option>
                        <option value="email">email</option>
                        <option value="number">number</option>
                      </select>
                      <label className="flex items-center gap-1.5 text-xs text-slate-300 whitespace-nowrap cursor-pointer">
                        <input
    type="checkbox"
    checked={field.required !== false}
    onChange={(e) => updateCustomField(idx, "required", e.target.checked)}
    className="rounded border-slate-600 bg-slate-900 text-blue-500"
  />
                        Req
                      </label>
                      <button
    type="button"
    onClick={() => removeCustomField(idx)}
    className="p-2 text-red-500 hover:bg-red-500/10 rounded-lg transition-colors"
  >
                        <X className="w-5 h-5" />
                      </button>
                    </div>)}

                  <button
    type="button"
    onClick={addCustomField}
    className="text-[#0ea5e9] hover:text-blue-400 font-medium text-sm flex items-center gap-1 mt-2 transition-colors"
  >
                    <Plus className="w-4 h-4" /> Add New Field
                  </button>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="block text-sm text-slate-300">Redirect Link (after payment)</label>
                </div>

                {brands.find((b) => b.id === selectedBrandId) && <div className="flex flex-wrap gap-2 mb-3">
                    {(() => {
    const b = brands.find((br) => br.id === selectedBrandId);
    if (!b) return null;
    const links2 = [];
    if (b.website_url) {
      links2.push(<button key="web" onClick={() => setRedirectLink(b.website_url)} className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-full transition-colors border border-slate-700">Primary Website</button>);
    }
    if (b?.redirect_links?.allow_telegram) {
      links2.push(<button key="tg" onClick={() => setRedirectLink("https://t.me/")} className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-[#0088cc] rounded-full transition-colors border border-slate-700">Telegram</button>);
    }
    if (b?.redirect_links?.allow_facebook) {
      links2.push(<button key="fb" onClick={() => setRedirectLink("https://facebook.com/")} className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-[#1877F2] rounded-full transition-colors border border-slate-700">Facebook</button>);
    }
    if (b?.redirect_links?.allow_tally) {
      links2.push(<button key="tally" onClick={() => setRedirectLink("https://tally.so/r/")} className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-full transition-colors border border-slate-700">Tally Form</button>);
    }
    if (b?.redirect_links?.allow_drive) {
      links2.push(<button key="drive" onClick={() => setRedirectLink("https://drive.google.com/")} className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-400 rounded-full transition-colors border border-slate-700">Google Drive/PDF</button>);
    }
    return links2.length > 0 ? <div className="flex flex-wrap gap-2 items-center">
                          <span className="text-xs text-slate-500">Quick fill:</span>
                          {links2}
                        </div> : <span className="text-xs text-slate-500">No platforms configured in Brand settings.</span>;
  })()}
                  </div>}

                <input
    type="text"
    placeholder="Paste any URL here (e.g. Website, Telegram Group, PDF link)"
    value={redirectLink}
    onChange={(e) => setRedirectLink(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:border-blue-500 focus:outline-none placeholder-slate-600"
  />
              </div>

              <div className="pt-4 border-t border-slate-800 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-[#0ea5e9] font-bold">Success Page Designer (Optional)</h4>
                    <p className="text-xs text-slate-400">Customize the paid confirmation screen, invoice download, and issue report link.</p>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showSuccessDesigner}
                      onChange={(e) => setShowSuccessDesigner(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                    />
                    Customize
                  </label>
                </div>

                {showSuccessDesigner && <div className="rounded-xl border border-slate-700/80 bg-slate-900/60 p-4 space-y-4">
                  <div className="flex flex-wrap gap-x-6 gap-y-2">
                    <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={successPage.show_brand_info !== false}
                        onChange={(e) => setSuccessPage((prev) => ({ ...prev, show_brand_info: e.target.checked }))}
                        className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                      />
                      Show brand logo &amp; name
                    </label>
                    <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(successPage.bold)}
                        onChange={(e) => setSuccessPage((prev) => ({ ...prev, bold: e.target.checked }))}
                        className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                      />
                      Bold message text
                    </label>
                  </div>

                  <div>
                    <label className="block text-sm text-slate-300 mb-1">Heading (max 120 chars)</label>
                    <input
                      type="text"
                      maxLength={120}
                      value={successPage.heading}
                      onChange={(e) => setSuccessPage((prev) => ({ ...prev, heading: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-3.5 py-2 focus:border-emerald-500 focus:outline-none text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-sm text-slate-300 mb-1">Message (max 500 chars)</label>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={successPage.message}
                      onChange={(e) => setSuccessPage((prev) => ({ ...prev, message: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-3.5 py-2 focus:border-emerald-500 focus:outline-none text-sm resize-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">Accent Color</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(successPage.accent_color || "") ? successPage.accent_color : "#10b981"}
                          onChange={(e) => setSuccessPage((prev) => ({ ...prev, accent_color: e.target.value }))}
                          className="h-9 w-10 rounded border border-slate-700 bg-slate-950 p-0.5 cursor-pointer"
                        />
                        <input
                          type="text"
                          value={successPage.accent_color}
                          onChange={(e) => setSuccessPage((prev) => ({ ...prev, accent_color: e.target.value }))}
                          className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">Text Color</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(successPage.text_color || "") ? successPage.text_color : "#e2e8f0"}
                          onChange={(e) => setSuccessPage((prev) => ({ ...prev, text_color: e.target.value }))}
                          className="h-9 w-10 rounded border border-slate-700 bg-slate-950 p-0.5 cursor-pointer"
                        />
                        <input
                          type="text"
                          value={successPage.text_color}
                          onChange={(e) => setSuccessPage((prev) => ({ ...prev, text_color: e.target.value }))}
                          className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">Entrance Animation</label>
                      <select
                        value={successPage.animation}
                        onChange={(e) => setSuccessPage((prev) => ({ ...prev, animation: e.target.value }))}
                        className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm"
                      >
                        {SUCCESS_ANIMATION_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#0b1120] p-4 space-y-2">
                    <div className="text-[11px] uppercase tracking-wider text-slate-500">Live Preview</div>
                    {successPage.show_brand_info !== false && (
                      <div className="text-xs font-semibold text-slate-300">
                        {brands.find((b) => b.id === selectedBrandId)?.name || "Your Brand"}
                      </div>
                    )}
                    <div
                      className="text-base font-bold"
                      style={{ color: /^#[0-9a-fA-F]{6}$/.test(successPage.accent_color || "") ? successPage.accent_color : "#10b981" }}
                    >
                      {successPage.heading || DEFAULT_SUCCESS_PAGE.heading}
                    </div>
                    <p
                      className={`text-sm ${successPage.bold ? "font-bold" : "font-normal"}`}
                      style={{ color: /^#[0-9a-fA-F]{6}$/.test(successPage.text_color || "") ? successPage.text_color : "#e2e8f0" }}
                    >
                      {successPage.message || DEFAULT_SUCCESS_PAGE.message}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <span
                        className="px-3 py-1.5 rounded-md text-xs font-bold text-slate-950"
                        style={{ backgroundColor: /^#[0-9a-fA-F]{6}$/.test(successPage.accent_color || "") ? successPage.accent_color : "#10b981" }}
                      >
                        Download Invoice (PDF)
                      </span>
                      <span className="px-3 py-1.5 rounded-md text-xs font-semibold border border-slate-700 text-slate-200">
                        Report an Issue
                      </span>
                    </div>
                  </div>
                </div>}
              </div>

              <div className="flex justify-end gap-3 pt-6 border-t border-slate-800">
                <button onClick={() => {
    setIsCreating(false);
    showToast("Cancelled", "error");
  }} className="px-4 py-2 text-slate-400 hover:text-white transition-colors">Cancel</button>
                <button onClick={handleCreateOrUpdate} className="bg-[#0ea5e9] hover:bg-blue-500 text-white px-6 py-2 rounded-lg font-bold transition-colors">
                  {editId ? "Update Link" : "Save Link"}
                </button>
              </div>
            </div>
          </div>
        </div>}
    </div>;
}
