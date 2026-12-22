import { useState, useEffect, useMemo } from "react";
import {
  Send,
  HardDrive,
  ShieldCheck,
  AlertCircle,
  Calendar,
  Sparkles,
  Globe,
  Search,
  Check,
  ChevronDown,
  Lock,
  Bot
} from "lucide-react";
import { localDataClient as supabase } from "./uiBridge";
import { showToast } from "./uiBridge";
import { WORLD_COUNTRIES } from "../../lib/worldCountries";
const FacebookIcon = ({ className = "w-6 h-6" }) => <svg className={className} fill="currentColor" viewBox="0 0 24 24">
    <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
  </svg>;
const COUNTRIES = WORLD_COUNTRIES;
export default function DigitalService({ brands = [], user, sharedContext }) {
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const isSharedReadOnly = Boolean(sharedContext && !sharedContext.actions.includes("edit"));
  const [telegramActive, setTelegramActive] = useState(false);
  const [telegramExpiresAt, setTelegramExpiresAt] = useState(null);
  const [facebookActive, setFacebookActive] = useState(false);
  const [facebookExpiresAt, setFacebookExpiresAt] = useState(null);
  const [fbBotCountry, setFbBotCountry] = useState("");
  const [driveActive, setDriveActive] = useState(false);
  const [driveExpiresAt, setDriveExpiresAt] = useState(null);
  const [countryDropdownOpen, setCountryDropdownOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState("");
  useEffect(() => {
    if (sharedContext) {
      setSelectedBrandId(sharedContext.brandId);
      return;
    }
    if (brands && brands.length > 0 && !selectedBrandId) {
      setSelectedBrandId(brands[0].id);
    }
  }, [brands, selectedBrandId, sharedContext?.brandId]);
  useEffect(() => {
    if (!selectedBrandId) return;
    void loadDigitalServiceSettings();
  }, [selectedBrandId, sharedContext?.clientId, sharedContext?.brandId, sharedContext?.pageKey]);
  const currentBrand = useMemo(() => {
    return brands.find((b) => b.id === selectedBrandId) || brands[0] || null;
  }, [brands, selectedBrandId]);
  const verifySharedAccess = async (action) => {
    if (!sharedContext) return;
    if (!["digital_service", "*"].includes(sharedContext.pageKey)) {
      throw new Error("This shared access grant is not valid for Digital Service.");
    }
    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (!authUser) throw new Error("Authentication required.");
    const { data: allowed, error } = await supabase.rpc("has_dashboard_page_access", {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: "digital_service",
      p_action: action
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Digital Service was not verified.`);
  };
  const formatCleanDate = (dateStr) => {
    if (!dateStr) return null;
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return null;
      return d.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric"
      });
    } catch {
      return null;
    }
  };
  const loadDigitalServiceSettings = async () => {
    if (!selectedBrandId) return;
    setLoading(true);
    try {
      await verifySharedAccess("view");
      const brandId = sharedContext?.brandId || selectedBrandId;
      let settingsQuery = supabase.from("digital_services").select("*").eq("brand_id", brandId);
      if (sharedContext) settingsQuery = settingsQuery.eq("client_id", sharedContext.clientId);
      const { data, error } = await settingsQuery.maybeSingle();
      if (error) throw error;
      if (data) {
        setTelegramActive(Boolean(data.telegram_active));
        setTelegramExpiresAt(data.telegram_expires_at || null);
        setFacebookActive(Boolean(data.facebook_active));
        setFacebookExpiresAt(data.facebook_expires_at || null);
        setFbBotCountry(data.fb_bot_country || "");
        setDriveActive(Boolean(data.drive_active));
        setDriveExpiresAt(data.drive_expires_at || null);
      } else {
        setTelegramActive(false);
        setTelegramExpiresAt(null);
        setFacebookActive(false);
        setFacebookExpiresAt(null);
        setFbBotCountry("");
        setDriveActive(false);
        setDriveExpiresAt(null);
      }
    } catch (err) {
      console.warn("Digital services load error:", err);
      showToast(err?.message || "\u09A1\u09BF\u099C\u09BF\u099F\u09BE\u09B2 \u09B8\u09BE\u09B0\u09CD\u09AD\u09BF\u09B8 \u09B8\u09C7\u099F\u09BF\u0982\u09B8 \u09B2\u09CB\u09A1 \u09AC\u09CD\u09AF\u09B0\u09CD\u09A5 \u09B9\u09DF\u09C7\u099B\u09C7!", "error");
    } finally {
      setLoading(false);
    }
  };
  const handleToggle = async (service, currentVal) => {
    if (isSharedReadOnly) {
      showToast("This shared Digital Service page is view-only.", "error");
      return;
    }
    if (!selectedBrandId) return;
    const newVal = !currentVal;
    let serviceLabel = "";
    if (service === "telegram") {
      serviceLabel = "Telegram Service";
    } else if (service === "facebook") {
      serviceLabel = "Facebook Service";
      if (newVal && (!fbBotCountry || fbBotCountry.trim() === "")) {
        showToast("\u09AB\u09C7\u09B8\u09AC\u09C1\u0995 \u0985\u099F\u09CB\u09AE\u09C7\u09B6\u09A8 \u099A\u09BE\u09B2\u09C1 \u0995\u09B0\u09A4\u09C7 \u09AA\u09CD\u09B0\u09A5\u09AE\u09C7 \u09A8\u09BF\u099A\u09C7 \u09A5\u09C7\u0995\u09C7 Bot Target Country \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C1\u09A8!", "error");
        setCountryDropdownOpen(true);
        return;
      }
    } else if (service === "drive") {
      serviceLabel = "Google Drive Service";
    }
    if (service === "telegram") setTelegramActive(newVal);
    if (service === "facebook") setFacebookActive(newVal);
    if (service === "drive") setDriveActive(newVal);
    setSaving(true);
    try {
      await verifySharedAccess("edit");
      const targetUserId = sharedContext?.clientId || currentBrand?.user_id || user?.id || null;
      const brandId = sharedContext?.brandId || selectedBrandId;
      const colName = `${service}_active`;
      const updatePayload = {
        brand_id: brandId,
        [colName]: newVal,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (targetUserId) updatePayload.client_id = targetUserId;
      if (service === "facebook" && fbBotCountry) updatePayload.fb_bot_country = fbBotCountry;
      if (sharedContext) {
        const { data: updatedRows, error: updateError } = await supabase.from("digital_services").update(updatePayload).eq("brand_id", sharedContext.brandId).eq("client_id", sharedContext.clientId).select("brand_id");
        if (updateError) throw updateError;
        if (!updatedRows || updatedRows.length === 0) {
          const { error: insertError } = await supabase.from("digital_services").insert(updatePayload);
          if (insertError) throw insertError;
        }
      } else {
        const { error } = await supabase.from("digital_services").upsert(updatePayload, { onConflict: "brand_id" });
        if (error) throw error;
      }
      showToast(`${serviceLabel} \u09B8\u09AB\u09B2\u09AD\u09BE\u09AC\u09C7 ${newVal ? "\u099A\u09BE\u09B2\u09C1 (ON)" : "\u09AC\u09A8\u09CD\u09A7 (OFF)"} \u0995\u09B0\u09BE \u09B9\u09DF\u09C7\u099B\u09C7!`, "success");
    } catch (err) {
      if (service === "telegram") setTelegramActive(currentVal);
      if (service === "facebook") setFacebookActive(currentVal);
      if (service === "drive") setDriveActive(currentVal);
      console.error("Error updating digital service:", err);
      showToast(err?.message || "\u09B8\u09C7\u099F\u09BF\u0982\u09B8 \u0986\u09AA\u09A1\u09C7\u099F \u09AC\u09CD\u09AF\u09B0\u09CD\u09A5 \u09B9\u09DF\u09C7\u099B\u09C7!", "error");
    } finally {
      setSaving(false);
    }
  };
  const handleSelectCountry = async (countryCode) => {
    if (isSharedReadOnly) {
      showToast("This shared Digital Service page is view-only.", "error");
      return;
    }
    const previousCountry = fbBotCountry;
    setFbBotCountry(countryCode);
    setCountryDropdownOpen(false);
    setCountrySearch("");
    if (!selectedBrandId) return;
    try {
      await verifySharedAccess("edit");
      const targetUserId = sharedContext?.clientId || currentBrand?.user_id || user?.id || null;
      const brandId = sharedContext?.brandId || selectedBrandId;
      const updatePayload = {
        brand_id: brandId,
        fb_bot_country: countryCode,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (targetUserId) updatePayload.client_id = targetUserId;
      if (sharedContext) {
        const { data: updatedRows, error: updateError } = await supabase.from("digital_services").update(updatePayload).eq("brand_id", sharedContext.brandId).eq("client_id", sharedContext.clientId).select("brand_id");
        if (updateError) throw updateError;
        if (!updatedRows || updatedRows.length === 0) {
          const { error: insertError } = await supabase.from("digital_services").insert(updatePayload);
          if (insertError) throw insertError;
        }
      } else {
        const { error } = await supabase.from("digital_services").upsert(updatePayload, { onConflict: "brand_id" });
        if (error) throw error;
      }
      const countryObj = COUNTRIES.find((c) => c.code === countryCode);
      showToast(`Facebook Bot Location: ${countryObj ? `${countryObj.flag} ${countryObj.name} (${countryObj.dial_code})` : countryCode} \u09B8\u09C7\u099F \u09B9\u09DF\u09C7\u099B\u09C7! \u098F\u0996\u09A8 Active \u0985\u09A8 \u0995\u09B0\u09A4\u09C7 \u09AA\u09BE\u09B0\u09AC\u09C7\u09A8\u0964`, "success");
    } catch (err) {
      setFbBotCountry(previousCountry);
      console.error("Error saving country:", err);
      showToast(err?.message || "\u0995\u09BE\u09A8\u09CD\u099F\u09CD\u09B0\u09BF \u0986\u09AA\u09A1\u09C7\u099F \u09AC\u09CD\u09AF\u09B0\u09CD\u09A5 \u09B9\u09DF\u09C7\u099B\u09C7", "error");
    }
  };
  const filteredCountries = useMemo(() => {
    if (!countrySearch.trim()) return COUNTRIES;
    const q = countrySearch.toLowerCase().trim();
    return COUNTRIES.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q) || c.dial_code.toLowerCase().includes(q) || c.region.toLowerCase().includes(q)
    );
  }, [countrySearch]);
  const selectedCountryObj = useMemo(() => {
    if (!fbBotCountry) return null;
    return COUNTRIES.find((c) => c.code === fbBotCountry) || null;
  }, [fbBotCountry]);
  return <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-300">
      {
    /* Top Header */
  }
      <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 backdrop-blur-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-br from-indigo-500/10 via-purple-500/5 to-transparent rounded-full blur-3xl pointer-events-none" />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative z-10">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Digital Product Delivery Automation</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Digital Service & Member Automation
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 max-w-2xl leading-relaxed">
              অনলাইন কোর্স ও ডিজিটাল পণ্যের পেমেন্ট সফল হওয়ার পর স্বয়ংক্রিয় Telegram ওয়ান-টাইম ইনভাইট লিংক, 
              Facebook গ্রুপ মেম্বার অটো-অ্যাপ্রুভাল ও Google Drive কনটেন্ট সিকিউরিটি এক জায়গা থেকে পরিচালনা করুন।
            </p>
          </div>

          {
    /* Brand Switcher */
  }
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 sm:p-4 min-w-[260px] space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
              নির্বাচিত ব্র্যান্ড
            </label>
            <div className="relative">
              <select
    value={selectedBrandId}
    onChange={(e) => setSelectedBrandId(e.target.value)}
    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 cursor-pointer appearance-none pr-8"
  >
                {brands.map((b) => <option key={b.id} value={b.id}>
                    {b.name || "Unnamed Brand"}
                  </option>)}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
            {currentBrand && <div className="text-[10px] text-slate-500 truncate">
                Brand ID: <span className="font-mono text-slate-400">{currentBrand.id}</span>
              </div>}
          </div>
        </div>
      </div>

      {
    /* Main 3 Service Cards */
  }
      <div className="grid grid-cols-1 gap-6">
        {
    /* =================================================================== */
  }
        {
    /* CARD 1: TELEGRAM ONE-TIME LINK AUTOMATION */
  }
        {
    /* =================================================================== */
  }
        <div className="bg-slate-900/60 border border-slate-800 hover:border-slate-700/80 rounded-3xl p-6 sm:p-8 space-y-6 transition-all relative overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0 shadow-lg shadow-blue-500/5">
                <Send className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-white">Telegram One-Time Link Automation</h3>
                  {
    /* Clean Expiry Date Badge (No Timestamps) */
  }
                  {formatCleanDate(telegramExpiresAt) ? <span className="text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      Expire Date: {formatCleanDate(telegramExpiresAt)}
                    </span> : <span className="text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Subscription Inactive (Service & Billing)
                    </span>}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  পেমেন্ট সফল হওয়ামাত্র বট স্বয়ংক্রিয়ভাবে ১ জন ব্যবহারযোগ্য (Member Limit = 1) ইনভাইট লিংক তৈরি করবে।
                </p>
              </div>
            </div>

            {
    /* Toggle Button */
  }
            <div className="flex items-center gap-3 self-end sm:self-auto">
              <span className={`text-xs font-bold ${telegramActive ? "text-emerald-400" : "text-slate-500"}`}>
                {telegramActive ? "ACTIVE (ON)" : "DISABLED (OFF)"}
              </span>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
    type="checkbox"
    checked={telegramActive}
    onChange={() => handleToggle("telegram", telegramActive)}
    disabled={loading || saving || isSharedReadOnly}
    className="sr-only peer"
  />
                <div className="w-12 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500" />
              </label>
            </div>
          </div>

          {
    /* Guide Section for Telegram */
  }
          <div className="bg-slate-950/70 border border-slate-800/80 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-blue-300">
              <Bot className="w-4 h-4 text-blue-400" />
              <span>টেলিগ্রাম সার্ভিস যেভাবে কাজ করবে (Setup Guide):</span>
            </div>
            <ol className="list-decimal pl-5 space-y-2 text-xs text-slate-300 leading-relaxed">
              <li>
                আপনার প্রিমিয়াম বা ভিআইপি টেলিগ্রাম গ্রুপের <strong className="text-white">Settings ➔ Administrators ➔ Add Administrator</strong>-এ যান।
              </li>
              <li>
                সার্চ করুন <code className="bg-slate-900 px-2 py-0.5 rounded text-blue-300 border border-slate-800 font-mono">@Mecopay_bot</code> এবং তাকে গ্রুপে অ্যাডমিন হিসেবে যোগ করুন।
              </li>
              <li>
                বটের পারমিশন তালিকায় <strong className="text-emerald-400">"Invite Users via Link"</strong> অপশনটি টিক দিয়ে সেভ করুন।
              </li>
              <li>
                <span className="text-amber-300 font-semibold">কোনো গ্রুপ লিংক এখানে সেট করার দরকার নেই:</span> ক্লায়েন্টের ওয়েবসাইট থেকে যখন Checkout API রিকোয়েস্ট পাঠানো হবে, পে-লোডে থাকা নির্দিষ্ট প্রোডাক্টের <code className="bg-slate-900 px-1.5 py-0.5 rounded text-blue-300 font-mono">telegram_link</code> থেকে বট স্বয়ংক্রিয়ভাবে ওয়ান-টাইম ইনভাইট লিংক তৈরি করে কাস্টমারকে সরবরাহ করবে।
              </li>
            </ol>
          </div>
        </div>

        {
    /* =================================================================== */
  }
        {
    /* CARD 2: FACEBOOK VIP GROUP AUTO-APPROVAL */
  }
        {
    /* =================================================================== */
  }
        <div className="bg-slate-900/60 border border-slate-800 hover:border-slate-700/80 rounded-3xl p-6 sm:p-8 space-y-6 transition-all relative overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0 shadow-lg shadow-indigo-500/5">
                <FacebookIcon className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-white">Facebook Group Auto-Approval (Bot + IP Proxy)</h3>
                  {
    /* Clean Expiry Date Badge (No Timestamps) */
  }
                  {formatCleanDate(facebookExpiresAt) ? <span className="text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      Expire Date: {formatCleanDate(facebookExpiresAt)}
                    </span> : <span className="text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Subscription Inactive (Service & Billing)
                    </span>}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  পেমেন্ট সাকসেস কোড (<code className="text-indigo-300 font-mono">fb_code</code>) মিলিয়ে ফেসবুক বট নির্দিষ্ট দেশের রেসিডেন্সিয়াল আইপি দিয়ে মেম্বার অটো-অ্যাপ্রুভ করবে।
                </p>
              </div>
            </div>

            {
    /* Toggle Button */
  }
            <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2.5 self-end sm:self-auto">
              {!fbBotCountry && !facebookActive ? <button
    type="button"
    onClick={() => {
      showToast("\u09AB\u09C7\u09B8\u09AC\u09C1\u0995 \u0985\u099F\u09CB\u09AE\u09C7\u09B6\u09A8 \u099A\u09BE\u09B2\u09C1 \u0995\u09B0\u09A4\u09C7 \u09AA\u09CD\u09B0\u09A5\u09AE\u09C7 \u09A8\u09BF\u099A\u09C7 \u09A5\u09C7\u0995\u09C7 Bot Target Country \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C1\u09A8!", "error");
      setCountryDropdownOpen(true);
    }}
    className="text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 hover:bg-amber-500/25 transition-colors cursor-pointer"
  >
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                  <span>আগে Country সিলেক্ট করুন</span>
                </button> : <button
    type="button"
    onClick={() => handleToggle("facebook", facebookActive)}
    className={`text-xs font-bold transition-colors cursor-pointer ${facebookActive ? "text-emerald-400 hover:text-emerald-300" : "text-slate-500 hover:text-slate-400"}`}
  >
                  {facebookActive ? "ACTIVE (ON)" : "DISABLED (OFF)"}
                </button>}

              <button
    type="button"
    role="switch"
    aria-checked={facebookActive}
    disabled={loading || saving || isSharedReadOnly}
    onClick={() => {
      if (!fbBotCountry && !facebookActive) {
        showToast("\u09AB\u09C7\u09B8\u09AC\u09C1\u0995 \u0985\u099F\u09CB\u09AE\u09C7\u09B6\u09A8 \u099A\u09BE\u09B2\u09C1 \u0995\u09B0\u09A4\u09C7 \u09AA\u09CD\u09B0\u09A5\u09AE\u09C7 \u09A8\u09BF\u099A\u09C7 \u09A5\u09C7\u0995\u09C7 Bot Target Country \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C1\u09A8!", "error");
        setCountryDropdownOpen(true);
        return;
      }
      handleToggle("facebook", facebookActive);
    }}
    className={`relative inline-flex h-6 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${facebookActive ? "bg-indigo-600" : "bg-slate-800"} ${!fbBotCountry && !facebookActive ? "opacity-60 cursor-not-allowed" : ""}`}
    title={!fbBotCountry && !facebookActive ? "\u0986\u0997\u09C7 Bot Target Country \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C1\u09A8" : facebookActive ? "Disable Facebook Automation" : "Enable Facebook Automation"}
  >
                <span
    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${facebookActive ? "translate-x-6" : "translate-x-0"}`}
  />
              </button>
            </div>
          </div>

          {
    /* Country Selection for Facebook Bot (Proxy Anti-Block Shield) */
  }
          <div className={`p-4 bg-indigo-950/20 border rounded-2xl space-y-3 transition-all ${!fbBotCountry ? "border-amber-500/50 bg-amber-950/10" : "border-indigo-500/20"}`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-white flex items-center gap-2">
                  <Globe className="w-4 h-4 text-indigo-400" />
                  Bot Target Location (VPN / Residential IP Selection)
                  {!fbBotCountry && <span className="text-[10px] bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full border border-amber-500/30">
                      Required for Activation
                    </span>}
                </label>
                <p className="text-[11px] text-slate-400">
                  ফেসবুক যাতে ঘন ঘন লোকেশন পরিবর্তনের কারণে বট অ্যাকাউন্ট চেকপয়েন্ট বা ব্লকে না ফেলে, সেজন্য আপনার গ্রুপের ট্রাফিকের দেশ নির্বাচন করুন।
                </p>
              </div>

              {
    /* Searchable Dropdown Button with 199+ World Countries */
  }
              <div className="relative min-w-[260px]">
                <button
    type="button"
    onClick={() => setCountryDropdownOpen(!countryDropdownOpen)}
    disabled={loading || saving || isSharedReadOnly}
    className={`w-full flex items-center justify-between gap-2 bg-slate-900 border rounded-xl px-3.5 py-2.5 text-xs font-semibold text-white transition-all shadow-sm ${!fbBotCountry ? "border-amber-500/80 ring-2 ring-amber-500/20" : "border-slate-700 hover:border-indigo-500"}`}
  >
                  <span className="flex items-center gap-2 truncate">
                    {selectedCountryObj ? <>
                        <span className="text-base">{selectedCountryObj.flag}</span>
                        <span className="truncate">{selectedCountryObj.name}</span>
                        <span className="text-[10px] text-indigo-400 font-mono font-normal">({selectedCountryObj.dial_code})</span>
                      </> : <span className="text-amber-400 font-medium">⚠️ Select Target Country</span>}
                  </span>
                  <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${countryDropdownOpen ? "rotate-180" : ""}`} />
                </button>

                {
    /* Dropdown Menu with Search */
  }
                {countryDropdownOpen && <div className="absolute top-full left-0 right-0 mt-2 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl z-50 p-2.5 space-y-2 max-h-72 overflow-hidden flex flex-col">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
    type="text"
    placeholder={`Search ${COUNTRIES.length} countries (e.g. Bangladesh, US, +880)...`}
    value={countrySearch}
    onChange={(e) => setCountrySearch(e.target.value)}
    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
    autoFocus
  />
                    </div>
                    <div className="overflow-y-auto space-y-1 max-h-52 pr-1 divide-y divide-slate-800/40">
                      {filteredCountries.map((c) => <button
    key={c.code}
    type="button"
    onClick={() => handleSelectCountry(c.code)}
    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs text-left transition-colors ${fbBotCountry === c.code ? "bg-indigo-600 text-white font-bold" : "text-slate-300 hover:bg-slate-800"}`}
  >
                          <div className="flex items-center gap-2.5 truncate">
                            <span className="text-base shrink-0">{c.flag}</span>
                            <div className="truncate">
                              <span className="truncate block font-medium">{c.name}</span>
                              <span className="text-[10px] text-slate-400 block">{c.region} • {c.code}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] font-mono text-indigo-400 bg-slate-950/60 px-1.5 py-0.5 rounded border border-slate-800">
                              {c.dial_code}
                            </span>
                            {fbBotCountry === c.code && <Check className="w-3.5 h-3.5 shrink-0 text-white" />}
                          </div>
                        </button>)}
                      {filteredCountries.length === 0 && <div className="text-center py-4 text-xs text-slate-500">
                          কোনো দেশ পাওয়া যায়নি
                        </div>}
                    </div>
                  </div>}
              </div>
            </div>
            <div className="text-[10px] text-indigo-300/80 bg-indigo-950/40 p-2.5 rounded-xl border border-indigo-500/10 flex items-center gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>
                ডাটাবেজ কলাম <code className="font-mono text-white">fb_bot_country = "{fbBotCountry}"</code> হিসেবে সেভ থাকবে। আমাদের বট এই দেশের নোড ব্যবহার করে নিরাপদ লগইন করবে।
              </span>
            </div>
          </div>

          {
    /* Guide Section for Facebook */
  }
          <div className="bg-slate-950/70 border border-slate-800/80 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-indigo-300">
              <Bot className="w-4 h-4 text-indigo-400" />
              <span>ফেসবুক অটো-অ্যাপ্রুভাল যেভাবে কাজ করবে (Setup Guide):</span>
            </div>
            <ol className="list-decimal pl-5 space-y-2 text-xs text-slate-300 leading-relaxed">
              <li>
                আপনার প্রাইভেট ফেসবুক গ্রুপের মেম্বার সেটিংসে গিয়ে আমাদের নির্দিষ্ট MecoPay Bot অ্যাকাউন্টকে গ্রুপ <strong className="text-white">Admin</strong> বানান।
              </li>
              <li>
                গ্রুপের <strong className="text-white">"Membership Questions"</strong>-এ একটি প্রশ্ন রাখুন: <em className="text-slate-200">"Enter your MecoPay Payment Passcode"</em>।
              </li>
              <li>
                কাস্টমার পেমেন্ট করলেই ব্যাকএন্ড একটি ইউনিক <code className="bg-slate-900 px-1.5 py-0.5 rounded text-indigo-300 font-mono">fb_code</code> তৈরি করে কাস্টমারকে দেবে এবং ডাটাবেজে <code className="bg-slate-900 px-1.5 py-0.5 rounded text-indigo-300 font-mono">facebook_group_link</code> সহ সেভ রাখবে।
              </li>
              <li>
                কাস্টমার গ্রুপে জয়েন রিকোয়েস্টে ওই কোড লিখলে, বট নির্বাচিত দেশের আইপি দিয়ে লগইন করে প্রশ্নের উত্তর মিলিয়ে <strong className="text-emerald-400">"Approve"</strong> বাটনে ক্লিক করবে এবং ডাটাবেজে <code className="font-mono text-emerald-300">fb_approved = true</code> করে দেবে।
              </li>
            </ol>
          </div>
        </div>

        {
    /* =================================================================== */
  }
        {
    /* CARD 3: GOOGLE DRIVE SECURE VAULT */
  }
        {
    /* =================================================================== */
  }
        <div className="bg-slate-900/60 border border-slate-800 hover:border-slate-700/80 rounded-3xl p-6 sm:p-8 space-y-6 transition-all relative overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0 shadow-lg shadow-emerald-500/5">
                <HardDrive className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-white">Google Drive Secure Vault (1-Device & Anti-Download)</h3>
                  {
    /* Clean Expiry Date Badge (No Timestamps) */
  }
                  {formatCleanDate(driveExpiresAt) ? <span className="text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      Expire Date: {formatCleanDate(driveExpiresAt)}
                    </span> : <span className="text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Subscription Inactive (Service & Billing)
                    </span>}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  আসল ড্রাইভ লিংক গোপন রেখে ডাউনলোড বন্ধ এবং একসঙ্গে মাত্র ১টি ডিভাইসে স্ট্রিমিং নিশ্চিত করবে।
                </p>
              </div>
            </div>

            {
    /* Toggle Button */
  }
            <div className="flex items-center gap-3 self-end sm:self-auto">
              <span className={`text-xs font-bold ${driveActive ? "text-emerald-400" : "text-slate-500"}`}>
                {driveActive ? "ACTIVE (ON)" : "DISABLED (OFF)"}
              </span>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
    type="checkbox"
    checked={driveActive}
    onChange={() => handleToggle("drive", driveActive)}
    disabled={loading || saving || isSharedReadOnly}
    className="sr-only peer"
  />
                <div className="w-12 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500" />
              </label>
            </div>
          </div>

          {
    /* Guide Section for Google Drive */
  }
          <div className="bg-slate-950/70 border border-slate-800/80 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
              <Lock className="w-4 h-4 text-emerald-400" />
              <span>গুগল ড্রাইভ ভল্ট যেভাবে কাজ করবে (Setup Guide):</span>
            </div>
            <ol className="list-decimal pl-5 space-y-2 text-xs text-slate-300 leading-relaxed">
              <li>
                মার্চেন্টের সাইট থেকে Checkout API পে-লোডে থাকা <code className="bg-slate-900 px-1.5 py-0.5 rounded text-emerald-300 font-mono">google_drive_link</code> সরাসরি গ্রহণ করা হবে।
              </li>
              <li>
                ক্রেতাকে কখনোই আসল Google Drive লিংক দেওয়া হবে না। ক্রেতা পাবে MecoPay-এর সিকিউর টোকেন লিংক: <code className="bg-slate-900 px-1.5 py-0.5 rounded text-slate-300 font-mono">https://www.mecopay.space/vault/:token</code>।
              </li>
              <li>
                <strong className="text-white">ডাউনলোড ও রাইট-ক্লিক ব্লক:</strong> কাস্টম ভিউয়ার প্লেয়ারে কনটেন্ট চলবে কিন্তু কেউ ভিডিও/ফাইল ডাউনলোড বা চুরি করতে পারবে না।
              </li>
              <li>
                <strong className="text-white">এক ডিভাইসে এককালীন সুরক্ষা (1-Device Limit):</strong> ক্রেতা যে ডিভাইসে লিংকটি প্রথমে খুলবে, সেশনটি সেই ডিভাইসের সাথে লক থাকবে। অন্য কোনো ফোন বা ল্যাপটপে লিংকটি ওপেন করলে আগের সেশনটি সাথে সাথে লগআউট হয়ে যাবে।
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>;
}
