import { useState, useEffect } from "react";
import { showToast } from "./uiBridge";
import { showConfirm } from "./uiBridge";
import { notifyMerchantWebhook } from "./uiBridge";
import { brandCodeOf, invokeCustomHostname } from "../../lib/customHostname";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import { payApi } from "../../lib/sectionApi";
import { ArrowUp, ArrowDown, Edit, Trash2 } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext.jsx";

// Payment numbers / merchant gateways live in KV (`section:pay:{client}:payment_numbers`)
// and are served by `/api/pay/read|write/*`. Brand-level flags go through
// `/api/pay/write/brand-settings` (BRAND_KV). No Supabase table, no Neon.

// Personal MFS limits enforced by ClientMfsObject (checkoutworker):
// max 2 Android devices per brand, max 2 MFS numbers per device.
const MAX_DEVICES_PER_BRAND = 2;
const MAX_NUMBERS_PER_DEVICE = 2;

const SUPER_ADMIN_LIMIT_FALLBACKS = {
  bkash: { daily_amount_limit: 50000, daily_count_limit: 100, monthly_amount_limit: 300000, monthly_count_limit: 250 },
  nagad: { daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 250 },
  upay: { daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 1000 },
  rocket: { daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 100 },
  cellfin: { daily_amount_limit: 30000, daily_count_limit: 20, monthly_amount_limit: 100000, monthly_count_limit: 50 },
  tap: { daily_amount_limit: 50000, daily_count_limit: 1000, monthly_amount_limit: 300000, monthly_count_limit: 6000 },
  mcash: { daily_amount_limit: 50000, daily_count_limit: 25, monthly_amount_limit: 200000, monthly_count_limit: 50 },
  pathao_pay: { daily_amount_limit: 25000, daily_count_limit: 50, monthly_amount_limit: 200000, monthly_count_limit: 300 },
  ok_wallet: { daily_amount_limit: 30000, daily_count_limit: 50, monthly_amount_limit: 200000, monthly_count_limit: 300 },
  islamic_wallet: { daily_amount_limit: 25000, daily_count_limit: 20, monthly_amount_limit: 100000, monthly_count_limit: 100 },
};

const pctOf = (used, limit) => {
  const max = Number(limit) || 0;
  if (max <= 0) return 0;
  return Math.min((Number(used) || 0) / max * 100, 100);
};

export default function GatewaySettings({
  brands = [],
  isAdmin,
  selectedBrandId: sharedBrandId = "",
  setSelectedBrandId: setSharedBrandId,
}) {
  const { tGuide } = useLanguage();
  const [gateways, setGateways] = useState([]);
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeCategory, setActiveCategory] = useState("Personal MFS");
  const [selectedProvider, setSelectedProvider] = useState(null);
  const [selectedProviders, setSelectedProviders] = useState([]);
  const [selectedMerchantProvider, setSelectedMerchantProvider] = useState(null);
  const [selectedInternationalProvider, setSelectedInternationalProvider] = useState(null);
  const [internationalForm, setInternationalForm] = useState({});
  const [internationalActive, setInternationalActive] = useState(true);
  const [merchantAppKey, setMerchantAppKey] = useState("");
  const [merchantAppSecret, setMerchantAppSecret] = useState("");
  const [merchantUsername, setMerchantUsername] = useState("");
  const [merchantPassword, setMerchantPassword] = useState("");
  const [nagadMerchantId, setNagadMerchantId] = useState("");
  const [nagadPublicKey, setNagadPublicKey] = useState("");
  const [nagadPrivateKey, setNagadPrivateKey] = useState("");
  const [sslStoreId, setSslStoreId] = useState("");
  const [sslStorePasswd, setSslStorePasswd] = useState("");
  const [spUsername, setSpUsername] = useState("");
  const [spPassword, setSpPassword] = useState("");
  const [spPrefix, setSpPrefix] = useState("");
  const [apStoreId, setApStoreId] = useState("");
  const [apSignatureKey, setApSignatureKey] = useState("");
  const [merchantSandbox, setMerchantSandbox] = useState(false);
  const [merchantActive, setMerchantActive] = useState(true);
  const [merchantSummary, setMerchantSummary] = useState({});
  const [localBrandId, setLocalBrandId] = useState("");
  const hasSharedBrandSetter = typeof setSharedBrandId === "function";
  const selectedBrandId = hasSharedBrandSetter ? String(sharedBrandId || "") : localBrandId;
  const setSelectedBrandId = (next) => {
    const resolved = typeof next === "function" ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : "";
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId(value);
  };
  const [accountNumber, setAccountNumber] = useState("");
  const [secondaryAccountNumber, setSecondaryAccountNumber] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [deviceName2, setDeviceName2] = useState("");
  const [availableDevices, setAvailableDevices] = useState([]);
  // `platform:mfs-providers` (only enabled wallets are offered) + the live Durable Object state.
  const [mfsConfig, setMfsConfig] = useState(null);
  const [liveNumbers, setLiveNumbers] = useState({});
  const [banglaQr, setBanglaQr] = useState(null);
  const [banglaQrBusy, setBanglaQrBusy] = useState("");
  // Per-brand KV + DO state: `yearly_personal_mfs_total / 400000` + permanent lock.
  const [brandServices, setBrandServices] = useState([]);
  const [additionalNumbers, setAdditionalNumbers] = useState([]);
  const [minAmount, setMinAmount] = useState("1");
  const [maxAmount, setMaxAmount] = useState("100000");
  const [currency, setCurrency] = useState("BDT");
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => {
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) {
      setSelectedBrandId(nextBrandId);
    }
    fetchGateways();
  }, [brands, selectedBrandId]);
  const fetchGateways = async () => {
    // Devices come from authworker `/api/app/bootstrap` (Neon sms_forwarder_settings +
    // ClientMfsObject heartbeat) — the Supabase `sms_forwarder_settings` call is retired.
    try {
      const res = await fetch('/api/app/bootstrap', {
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'x-requested-with': 'sa-app' },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const devSet = /* @__PURE__ */ new Set();
        (Array.isArray(data.devices) ? data.devices : []).forEach((d) => {
          if (d?.device_id && d.device_id !== "android-app-1" && d.device_id !== "default-device") {
            devSet.add(d.device_id);
          }
        });
        setAvailableDevices(Array.from(devSet));
        setMfsConfig(data.mfs_providers || null);
        setBrandServices(Array.isArray(data.brand_services) ? data.brand_services : []);
        const live = {};
        for (const device of Array.isArray(data.devices) ? data.devices : []) {
          for (const number of Array.isArray(device?.numbers) ? device.numbers : []) {
            if (!number?.number) continue;
            const prov = String(number.provider || "").trim().toLowerCase();
            live[`${device.brand_id}|${prov}|${number.number}`] = { ...number, brand_id: device.brand_id };
          }
        }
        setLiveNumbers(live);
      }
    } catch (e) {
      console.error("Error fetching devices:", e);
    }
    try {
      const rows = await payApi.listPaymentNumbers();
      setGateways(rows);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const loadBanglaQr = async (brandId) => {
    if (!brandId) {
      setBanglaQr(null);
      return;
    }
    try {
      const data = await payApi.getBanglaQr(brandId);
      setBanglaQr(data?.config || null);
    } catch (e) {
      console.error(e);
      setBanglaQr(null);
    }
  };

  const loadMerchantSummary = async (brandId) => {
    if (!brandId) {
      setMerchantSummary({});
      return;
    }
    try {
      const data = await payApi.getGateways(brandId);
      setMerchantSummary(data?.merchant_summary && typeof data.merchant_summary === "object" ? data.merchant_summary : {});
    } catch {
      setMerchantSummary({});
    }
  };

  useEffect(() => {
    void loadBanglaQr(selectedBrandId);
    void loadMerchantSummary(selectedBrandId);
  }, [selectedBrandId]);

  const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const saveBanglaQr = async (qrType, patch = {}) => {
    if (!selectedBrandId) {
      showToast("Select a brand first.", "error");
      return;
    }
    setBanglaQrBusy(`${qrType}-save`);
    try {
      const data = await payApi.saveBanglaQr({ brand_id: selectedBrandId, qr_type: qrType, ...patch });
      setBanglaQr(data?.config || null);
      showToast("Bangla QR saved.", "success");
    } catch (e) {
      showToast(e?.message || "Could not save the Bangla QR.", "error");
    } finally {
      setBanglaQrBusy("");
    }
  };

  const uploadBanglaQr = async (qrType, file) => {
    if (!file) return;
    if (file.size > 300 * 1024) {
      showToast("Upload a QR image under 300 KB.", "error");
      return;
    }
    setBanglaQrBusy(`${qrType}-upload`);
    try {
      const image = await readFileAsDataUrl(file);
      const data = await payApi.saveBanglaQr({ brand_id: selectedBrandId, qr_type: qrType, image_base64: image });
      setBanglaQr(data?.config || null);
      showToast("QR uploaded successfully.", "success");
    } catch (e) {
      showToast(e?.message || "Could not upload the QR image.", "error");
    } finally {
      setBanglaQrBusy("");
    }
  };

  const renderBanglaQrCard = (qrType, title, subtitle) => {
    const entry = banglaQr?.[qrType] || { enabled: false, qr_image_url: "", limit_source: "nagad", limits: {} };
    const isPersonal = qrType === "personal_bangla_qr";
    const isBusiness = qrType === "business_bangla_qr";
    const disclaimerAccepted = entry.disclaimer_accepted === true;
    const busyKey = banglaQrBusy.startsWith(qrType);
    return (
      <div key={qrType} className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-bold text-white text-sm">{title}</p>
            <p className="text-[11px] text-slate-400">{subtitle}</p>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-200">
            <input
              type="checkbox"
              checked={entry.enabled === true}
              disabled={isBusiness && !disclaimerAccepted && entry.enabled !== true}
              onChange={(event) => void saveBanglaQr(qrType, isBusiness
                ? { enabled: event.target.checked, disclaimer_accepted: disclaimerAccepted }
                : { enabled: event.target.checked })}
              className="accent-emerald-500"
            />
            {entry.enabled ? "ON" : "OFF"}
          </label>
        </div>

        {isBusiness && (
          <label className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px] leading-relaxed text-amber-200/90">
            <input
              type="checkbox"
              checked={disclaimerAccepted}
              onChange={(event) => void saveBanglaQr(qrType, { disclaimer_accepted: event.target.checked })}
              className="mt-0.5 accent-amber-500"
            />
            <span>
              {tGuide(
                'বাধ্যতামূলক সতর্কবার্তা: এখানে কোনো Personal Bangla QR আপলোড করবেন না। এই সেকশনটি শুধুমাত্র Trade License-এর মাধ্যমে ব্যাংক বা MFS প্ল্যাটফর্ম থেকে ভেরিফায়েড Business Bangla QR-এর জন্য (আমাদের এখানে Trade License আপলোড করার প্রয়োজন নেই)। আমাদের প্ল্যাটফর্ম থেকে এখানে কোনো লিমিট রাখা হয়নি। তবুও যদি আপনি এখানে Personal Bangla QR ব্যবহার করে আনলিমিটেড ট্রানজেকশন নেন এবং এর ফলে MFS লিমিট অতিক্রম, আপনার নাম্বার ব্লক বা টাকা আটকে যাওয়ার মতো কোনো সমস্যা হয় — তার জন্য Social Agent কোনোভাবেই দায়ী থাকবে না।',
                'Mandatory warning: Do not upload any Personal Bangla QR here. This section is strictly for Trade License verified Business Bangla QR issued by a bank or MFS platform (you do not need to upload the Trade License here). Our platform enforces no limit here; if you use a Personal Bangla QR and hit MFS limits, number blocks, or held funds, Social Agent is not liable.',
              )}
            </span>
          </label>
        )}

        {!isPersonal && (
          <p className="text-xs font-bold text-emerald-300">
            {tGuide(
              'Unlimited — আমাদের প্ল্যাটফর্ম বা MFS থেকে কোনো লিমিট নেই (শুধুমাত্র Business QR আপলোড করুন)',
              'Unlimited — no platform or MFS limit (upload Business QR only)',
            )}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {entry.qr_image_url ? (
            <img src={entry.qr_image_url} alt={`${title} QR`} className="h-28 w-28 rounded-lg bg-white p-1 object-contain" />
          ) : (
            <span className="text-xs text-slate-500">No QR uploaded yet.</span>
          )}
          <div className="flex flex-wrap gap-2">
            <label className="cursor-pointer rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200">
              {busyKey ? "Working…" : "Upload QR"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => void uploadBanglaQr(qrType, event.target.files?.[0])}
              />
            </label>
            {entry.qr_image_url && (
              <a
                href={entry.qr_image_url}
                download={`${qrType}.png`}
                className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950"
              >
                Download QR
              </a>
            )}
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          Before scanning, the customer enters their sender number → locked for 10 minutes. No Copy Address.
        </p>
      </div>
    );
  };
  const handleDeleteGatewayRow = async (gwId, provider, brandId) => {
    const res = await showConfirm({
      msg: "Are you sure you want to delete this Gateway? Payment links associated with it might fail to process.",
      requireType: "delete"
    });
    if (!res || !res.confirmed) return;
    try {
      await payApi.deletePaymentNumber(brandId, gwId);
      showToast("Gateway deleted successfully!", "success");
      fetchGateways();
    } catch (e) {
      showToast("Failed to delete gateway: " + e.message, "error");
    }
  };
  const getGwDevice = (gw, type) => {
    if (type === "primary" && gw.device_name) return gw.device_name;
    if (type === "secondary" && gw.device_name_2) return gw.device_name_2;
    if (Array.isArray(gw.additional_numbers)) {
      const meta = gw.additional_numbers.find((x) => x && x._meta_type === type);
      if (meta && meta.device_name) return meta.device_name;
    }
    return "";
  };
  const getRealBackupNumbers = (gw) => {
    if (!Array.isArray(gw.additional_numbers)) return [];
    return gw.additional_numbers.filter((x) => x && !x._meta_type && (typeof x === "string" || x.number));
  };
  const MERCHANT_LABELS = {
    bkash: "bKash Merchant",
    nagad: "Nagad Merchant",
    sslcommerz: "SSLCommerz",
    shurjopay: "ShurjoPay",
    aamarpay: "AamarPay",
    stripe: "Stripe",
    paypal: "PayPal",
  };
  const loadInternationalConfigForBrand = (brandId, provider) => {
    const summary = merchantSummary?.[provider];
    const isTest = summary?.configured ? (summary.sandbox === true || summary.mode === "test") : false;
    setInternationalActive(summary?.configured ? summary.active !== false : true);
    if (provider === "stripe") {
      setInternationalForm({
        mode: isTest ? "test" : "live",
        secret_key: "",
        webhook_secret: "",
      });
    } else if (provider === "paypal") {
      setInternationalForm({
        environment: isTest ? "Sandbox" : "Live",
        client_id: "",
        client_secret: "",
        webhook_id: "",
      });
    } else {
      setInternationalForm({});
    }
    void brandId;
  };
  const handleSaveInternational = async () => {
    if (!selectedBrandId || !selectedInternationalProvider) {
      showToast("Please select a brand and gateway provider", "error");
      return;
    }
    const existingSummary = merchantSummary?.[selectedInternationalProvider];
    const alreadyConfigured = Boolean(existingSummary?.configured);
    let providerPayload = null;
    if (selectedInternationalProvider === "stripe") {
      const secretKey = String(internationalForm.secret_key || "").trim();
      const webhookSecret = String(internationalForm.webhook_secret || "").trim();
      const mode = String(internationalForm.mode || "live").toLowerCase() === "test" ? "test" : "live";
      if (!alreadyConfigured && (!secretKey || !webhookSecret)) {
        showToast("Stripe Secret Key and Webhook Signing Secret are required", "error");
        return;
      }
      providerPayload = {
        secret_key: secretKey,
        webhook_secret: webhookSecret,
        mode,
        sandbox: mode === "test",
        active: internationalActive,
      };
    } else if (selectedInternationalProvider === "paypal") {
      const clientId = String(internationalForm.client_id || "").trim();
      const clientSecret = String(internationalForm.client_secret || "").trim();
      const webhookId = String(internationalForm.webhook_id || "").trim();
      const sandbox = String(internationalForm.environment || "Live").toLowerCase() === "sandbox";
      if (!alreadyConfigured && (!clientId || !clientSecret)) {
        showToast("PayPal Client ID and Client Secret are required", "error");
        return;
      }
      providerPayload = {
        client_id: clientId,
        client_secret: clientSecret,
        webhook_id: webhookId,
        sandbox,
        active: internationalActive,
      };
    } else {
      showToast("This provider is coming soon", "error");
      return;
    }
    setIsSaving(true);
    try {
      const brand = brands.find((b) => b.id === selectedBrandId);
      const saved = await payApi.saveBrandSettings(selectedBrandId, {
        merchant_provider: selectedInternationalProvider,
        merchant_config: {
          [selectedInternationalProvider]: providerPayload,
        },
        international_api: true,
      });
      const nextSummary = saved?.merchant_summary && typeof saved.merchant_summary === "object"
        ? saved.merchant_summary
        : {};
      setMerchantSummary(nextSummary);
      const displayIdentifier = nextSummary?.[selectedInternationalProvider]?.identifier
        || existingSummary?.identifier
        || `${MERCHANT_LABELS[selectedInternationalProvider]} (Configured)`;
      const existingGw = gateways.find(
        (g) => g.brand_id === selectedBrandId && g.provider === selectedInternationalProvider && g.type === "merchant"
      );
      await payApi.savePaymentNumber({
        id: existingGw?.id,
        brand_id: selectedBrandId,
        provider: selectedInternationalProvider,
        type: "merchant",
        number: displayIdentifier,
        min_amount: parseFloat(minAmount) || 1,
        max_amount: parseFloat(maxAmount) || 1e5,
        monthly_volume: 0,
        status: internationalActive ? "on" : "off",
      });
      setInternationalForm({});
      showToast(`${MERCHANT_LABELS[selectedInternationalProvider]} credentials saved securely!`, "success");
      setIsCreating(false);
      setSelectedInternationalProvider(null);
      setSelectedMerchantProvider(null);
      setSelectedProvider(null);
      fetchGateways();
      invokeCustomHostname({
        action: "sync_brand",
        brand_unique_code: brandCodeOf(brand, selectedBrandId)
      }).catch((err) => console.warn("Worker KV sync error:", err));
    } catch (err) {
      showToast("Failed to save international gateway: " + (err?.message || ""), "error");
    } finally {
      setIsSaving(false);
    }
  };
  const resetMerchantInputs = () => {
    setMerchantAppKey("");
    setMerchantAppSecret("");
    setMerchantUsername("");
    setMerchantPassword("");
    setNagadMerchantId("");
    setNagadPublicKey("");
    setNagadPrivateKey("");
    setSslStoreId("");
    setSslStorePasswd("");
    setSpUsername("");
    setSpPassword("");
    setSpPrefix("");
    setApStoreId("");
    setApSignatureKey("");
  };
  const loadMerchantConfigForBrand = (brandId, provider) => {
    // Secrets are write-only and NEVER populated back into browser inputs after save.
    resetMerchantInputs();
    const summary = merchantSummary?.[provider];
    if (summary && summary.configured) {
      setMerchantActive(summary.active !== false);
      setMerchantSandbox(summary.sandbox === true);
    } else {
      const brand = brands.find((b) => b.id === brandId);
      const mConf = brand?.merchant_config?.[provider] || {};
      setMerchantActive(mConf.active !== false);
      setMerchantSandbox(mConf.sandbox === true);
    }
  };
  const handleSaveMerchant = async () => {
    if (!selectedBrandId || !selectedMerchantProvider) {
      showToast("Please select a brand and merchant provider", "error");
      return;
    }
    const existingSummary = merchantSummary?.[selectedMerchantProvider];
    const alreadyConfigured = Boolean(existingSummary?.configured);
    let providerPayload = null;
    if (selectedMerchantProvider === "bkash") {
      if (!alreadyConfigured && (!merchantAppKey.trim() || !merchantAppSecret.trim() || !merchantUsername.trim() || !merchantPassword.trim())) {
        showToast("Please fill all bKash merchant credential fields", "error");
        return;
      }
      providerPayload = {
        app_key: merchantAppKey.trim(),
        app_secret: merchantAppSecret.trim(),
        username: merchantUsername.trim(),
        password: merchantPassword.trim(),
        sandbox: merchantSandbox,
        active: merchantActive,
      };
    } else if (selectedMerchantProvider === "nagad") {
      if (!alreadyConfigured && (!nagadMerchantId.trim() || !nagadPublicKey.trim() || !nagadPrivateKey.trim())) {
        showToast("Please fill all Nagad merchant credential fields", "error");
        return;
      }
      providerPayload = {
        merchant_id: nagadMerchantId.trim(),
        public_key: nagadPublicKey.trim(),
        private_key: nagadPrivateKey.trim(),
        sandbox: merchantSandbox,
        active: merchantActive,
      };
    } else if (selectedMerchantProvider === "sslcommerz") {
      if (!alreadyConfigured && (!sslStoreId.trim() || !sslStorePasswd.trim())) {
        showToast("Please enter SSLCommerz Store ID and Store Password", "error");
        return;
      }
      providerPayload = {
        store_id: sslStoreId.trim(),
        store_passwd: sslStorePasswd.trim(),
        sandbox: merchantSandbox,
        active: merchantActive,
      };
    } else if (selectedMerchantProvider === "shurjopay") {
      if (!alreadyConfigured && (!spUsername.trim() || !spPassword.trim() || !spPrefix.trim())) {
        showToast("Please enter ShurjoPay Username, Password, and Prefix", "error");
        return;
      }
      providerPayload = {
        username: spUsername.trim(),
        password: spPassword.trim(),
        prefix: spPrefix.trim(),
        sandbox: merchantSandbox,
        active: merchantActive,
      };
    } else if (selectedMerchantProvider === "aamarpay") {
      if (!alreadyConfigured && (!apStoreId.trim() || !apSignatureKey.trim())) {
        showToast("Please enter AamarPay Store ID and Signature Key", "error");
        return;
      }
      providerPayload = {
        store_id: apStoreId.trim(),
        signature_key: apSignatureKey.trim(),
        sandbox: merchantSandbox,
        active: merchantActive,
      };
    } else {
      showToast("Unsupported gateway provider", "error");
      return;
    }

    setIsSaving(true);
    try {
      const brand = brands.find((b) => b.id === selectedBrandId);
      const saved = await payApi.saveBrandSettings(selectedBrandId, {
        merchant_provider: selectedMerchantProvider,
        merchant_config: {
          [selectedMerchantProvider]: providerPayload,
        },
      });
      const nextSummary = saved?.merchant_summary && typeof saved.merchant_summary === "object"
        ? saved.merchant_summary
        : {};
      setMerchantSummary(nextSummary);
      const displayIdentifier = nextSummary?.[selectedMerchantProvider]?.identifier
        || existingSummary?.identifier
        || `${MERCHANT_LABELS[selectedMerchantProvider]} (Configured)`;
      const existingGw = gateways.find(
        (g) => g.brand_id === selectedBrandId && g.provider === selectedMerchantProvider && g.type === "merchant"
      );
      await payApi.savePaymentNumber({
        id: existingGw?.id,
        brand_id: selectedBrandId,
        provider: selectedMerchantProvider,
        type: "merchant",
        number: displayIdentifier,
        min_amount: parseFloat(minAmount) || 1,
        max_amount: parseFloat(maxAmount) || 1e5,
        monthly_volume: 0,
        status: merchantActive ? "on" : "off",
      });
      resetMerchantInputs();
      showToast(`${MERCHANT_LABELS[selectedMerchantProvider] || selectedMerchantProvider} credentials saved securely for ${brand?.name || "Brand"}!`, "success");
      setIsCreating(false);
      setSelectedMerchantProvider(null);
      setSelectedProvider(null);
      fetchGateways();
      notifyMerchantWebhook(selectedBrandId, "brand.settings_updated", {
        brand_id: selectedBrandId,
        personal_api_active: brand?.personal_api ?? true,
        merchant_api_active: Object.values(nextSummary).some((entry) => entry?.active === true),
        auto_courier_on_full_cod: brand?.auto_courier_on_full_cod ?? false
      });
      invokeCustomHostname({
        action: "sync_brand",
        brand_unique_code: brandCodeOf(brand, selectedBrandId)
      }).catch((err) => console.warn("Worker KV sync error:", err));
    } catch (err) {
      showToast("Failed to save merchant credentials: " + err.message, "error");
    } finally {
      setIsSaving(false);
    }
  };
  const handleDeleteMerchantGateway = async (brandId, provider) => {
    const label = MERCHANT_LABELS[provider] || provider;
    const res = await showConfirm({
      msg: `Are you sure you want to remove ${label} credentials for this brand?`,
      requireType: "delete"
    });
    if (!res || !res.confirmed) return;
    try {
      const brand = brands.find((b) => b.id === brandId);
      const saved = await payApi.saveBrandSettings(brandId, {
        remove_merchant_provider: provider,
      });
      const nextSummary = saved?.merchant_summary && typeof saved.merchant_summary === "object"
        ? saved.merchant_summary
        : {};
      if (String(brandId) === String(selectedBrandId)) {
        setMerchantSummary(nextSummary);
      }
      const merchantRows = gateways.filter(
        (g) => String(g.brand_id) === String(brandId) && g.provider === provider && g.type === "merchant"
      );
      for (const row of merchantRows) {
        await payApi.deletePaymentNumber(brandId, row.id);
      }
      resetMerchantInputs();
      showToast(`${label} removed successfully`, "success");
      setIsCreating(false);
      setSelectedMerchantProvider(null);
      fetchGateways();
      notifyMerchantWebhook(brandId, "brand.settings_updated", {
        brand_id: brandId,
        personal_api_active: brand?.personal_api ?? true,
        merchant_api_active: Object.values(nextSummary).some((entry) => entry?.active === true),
        auto_courier_on_full_cod: brand?.auto_courier_on_full_cod ?? false
      });
      invokeCustomHostname({
        action: "sync_brand",
        brand_unique_code: brandCodeOf(brand, brandId)
      }).catch((err) => console.warn("Worker KV sync error:", err));
    } catch (e) {
      showToast("Error deleting merchant gateway: " + e.message, "error");
    }
  };
  const handleSave = async () => {
    if (!selectedBrandId || selectedProviders.length === 0 || !accountNumber) {
      showToast("Please fill required fields!", "error");
      return;
    }
    // ClientMfsObject enforces these limits; validate here so nothing is silently dropped.
    const deviceUsage = new Map();
    const registerDeviceUse = (value) => {
      const key = value && String(value).trim() ? String(value).trim() : "__any__";
      deviceUsage.set(key, (deviceUsage.get(key) || 0) + 1);
    };
    registerDeviceUse(deviceName);
    if (secondaryAccountNumber) registerDeviceUse(deviceName2);
    additionalNumbers
      .filter((item) => item && item.number && item.number.trim() !== "")
      .forEach((item) => registerDeviceUse(item.device_name));
    const overloaded = [...deviceUsage.entries()].find(([, count]) => count > MAX_NUMBERS_PER_DEVICE);
    if (overloaded) {
      showToast(`Each device can hold at most ${MAX_NUMBERS_PER_DEVICE} MFS numbers.`, "error");
      return;
    }
    const distinctDevices = [...deviceUsage.keys()].filter((key) => key !== "__any__").length;
    if (distinctDevices > MAX_DEVICES_PER_BRAND) {
      showToast(`Maximum ${MAX_DEVICES_PER_BRAND} devices per brand.`, "error");
      return;
    }
    setIsSaving(true);
    try {
      for (const provider of selectedProviders) {
        const sanitizedAdditionalNumbers = additionalNumbers
          .filter((item) => item && item.number && item.number.trim() !== "")
          .slice(0, MAX_NUMBERS_PER_DEVICE)
          .map((item) => ({
            number: item.number.trim(),
            device_name: item.device_name || null
          }));
        const enrichedAdditionalNumbers = [
          ...sanitizedAdditionalNumbers,
          ...deviceName ? [{
            _meta_type: "primary",
            device_name: deviceName
          }] : [],
          ...deviceName2 ? [{
            _meta_type: "secondary",
            device_name: deviceName2
          }] : []
        ];
        const payloadWithColumns = {
          number: accountNumber,
          brand_id: selectedBrandId,
          number_2: secondaryAccountNumber || null,
          additional_numbers: enrichedAdditionalNumbers,
          min_amount: parseFloat(minAmount) || 1,
          max_amount: parseFloat(maxAmount) || 1e5,
          provider,
          device_name: deviceName || null,
          device_name_2: deviceName2 || null
        };
        const payloadFallback = {
          number: accountNumber,
          brand_id: selectedBrandId,
          number_2: secondaryAccountNumber || null,
          additional_numbers: enrichedAdditionalNumbers,
          min_amount: parseFloat(minAmount) || 1,
          max_amount: parseFloat(maxAmount) || 1e5,
          provider
        };
        // KV stores every column, so the old "unknown column" fallback is unnecessary.
        await payApi.savePaymentNumber({
          ...payloadWithColumns,
          ...(editingId ? { id: editingId } : {}),
          type: "personal",
          monthly_volume: 0
        });
        void payloadFallback;
      }
      showToast("Saved successfully!", "success");
      setSelectedProvider(null);
      setSelectedProviders([]);
      setIsCreating(false);
      setEditingId(null);
      fetchGateways();
      if (selectedBrandId) {
        const brand = brands.find((b) => b.id === selectedBrandId);
        notifyMerchantWebhook(selectedBrandId, "brand.settings_updated", {
          brand_id: selectedBrandId,
          personal_api_active: true,
          merchant_api_active: brand?.merchant_api ?? false,
          auto_courier_on_full_cod: brand?.auto_courier_on_full_cod ?? false
        });
        invokeCustomHostname({
          action: "sync_brand",
          brand_unique_code: brandCodeOf(brand, selectedBrandId)
        }).catch((err) => console.warn("Worker KV sync error:", err));
      }
    } catch (err) {
      console.error("Save gateway error:", err);
      showToast(err.message || "Failed to save!", "error");
    } finally {
      setIsSaving(false);
    }
  };
  const allMfsProviders = [
    {
      id: "bkash",
      name: "Bkash",
      logoUrl: "/assets/mfs/bkash.png"
    },
    {
      id: "nagad",
      name: "Nagad",
      logoUrl: "/assets/mfs/nagad.png"
    },
    {
      id: "upay",
      name: "Upay",
      logoUrl: "/assets/mfs/upay.png"
    },
    {
      id: "rocket",
      name: "Rocket",
      logoUrl: "/assets/mfs/rocket.png"
    },
    {
      id: "tap",
      name: "TAP",
      logoUrl: "/assets/mfs/tap.png"
    },
    {
      id: "mcash",
      name: "mCash",
      logoUrl: "/assets/mfs/mcash.png"
    },
    {
      id: "cellfin",
      name: "CellFin",
      logoUrl: "/assets/mfs/cellfin.png"
    },
    {
      id: "pathao_pay",
      name: "Pathao Pay",
      logoUrl: "/assets/mfs/pathao-pay.png"
    },
    {
      id: "ok_wallet",
      name: "OK Wallet",
      logoUrl: "/assets/mfs/ok-wallet.png"
    },
    {
      id: "islamic_wallet",
      name: "Islamic Wallet",
      logoUrl: "/assets/mfs/islamic-wallet.webp"
    }
  ];
  // Only the wallets switched ON in Super Admin → MFS Providers are offered here.
  // The four Big 4 are the first-phase default when KV has not been written yet.
  const enabledMfsIds = Array.isArray(mfsConfig?.providers)
    ? mfsConfig.providers.filter((row) => row?.enabled === true).map((row) => String(row.provider || "").toLowerCase())
    : ["bkash", "nagad", "upay", "rocket"];
  const mfsProviders = allMfsProviders.filter((provider) => enabledMfsIds.includes(provider.id));
  const superAdminLimitsFor = (providerId) => {
    const id = String(providerId || "").trim().toLowerCase();
    const list = Array.isArray(mfsConfig?.providers) ? mfsConfig.providers : [];
    const entry = list.find((row) => String(row?.provider || "").trim().toLowerCase() === id);
    if (entry) {
      return {
        daily_amount_limit: Number(entry.daily_amount_limit) || 0,
        daily_count_limit: Number(entry.daily_count_limit) || 0,
        monthly_amount_limit: Number(entry.monthly_amount_limit) || 0,
        monthly_count_limit: Number(entry.monthly_count_limit) || 0,
      };
    }
    return SUPER_ADMIN_LIMIT_FALLBACKS[id] || {
      daily_amount_limit: 50000,
      daily_count_limit: 100,
      monthly_amount_limit: 300000,
      monthly_count_limit: 250,
    };
  };
  const liveFor = (gw) => {
    const prov = String(gw.provider || "").trim().toLowerCase();
    return liveNumbers[`${gw.brand_id}|${prov}|${gw.number}`] || null;
  };
  const liveForNumber = (brandId, providerId, phone) => {
    const prov = String(providerId || "").trim().toLowerCase();
    const num = String(phone || "").trim();
    if (!brandId || !prov || !num) return null;
    return liveNumbers[`${brandId}|${prov}|${num}`] || null;
  };
  const renderLocalPgwLogo = (providerId, compact = false) => {
    const id = String(providerId || "").toLowerCase();
    const boxCls = compact
      ? "inline-flex h-10 items-center justify-center rounded-xl bg-white px-3 shadow-sm ring-1 ring-slate-200/80 shrink-0"
      : "inline-flex h-11 min-w-[126px] max-w-full items-center justify-center rounded-xl bg-white px-3.5 shadow-sm ring-1 ring-slate-200/80";
    if (id === "sslcommerz") {
      return (
        <span className={boxCls} aria-label="SSLCommerz">
          <svg viewBox="0 0 156 32" className={compact ? "h-5 w-auto" : "h-6 w-auto"} role="img" aria-hidden="true">
            <rect x="2" y="4" width="24" height="24" rx="6" fill="#0B4F9C" />
            <path d="M14 9.2l6.2 2.4v4.6c0 4.2-2.7 7.1-6.2 8.4-3.5-1.3-6.2-4.2-6.2-8.4v-4.6L14 9.2z" fill="#38BDF8" fillOpacity="0.28" stroke="#FFFFFF" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M11.3 16.2l1.8 1.8 3.7-3.8" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <text x="33" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="900" letterSpacing="-0.4" fill="#0B4F9C">SSL</text>
            <text x="64" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="700" letterSpacing="-0.3" fill="#0284C7">Commerz</text>
          </svg>
        </span>
      );
    }
    if (id === "shurjopay") {
      return (
        <span className={boxCls} aria-label="ShurjoPay">
          <svg viewBox="0 0 148 32" className={compact ? "h-5 w-auto" : "h-6 w-auto"} role="img" aria-hidden="true">
            <rect x="2" y="4" width="24" height="24" rx="6" fill="#065F46" />
            <circle cx="14" cy="17.5" r="5" fill="#F59E0B" />
            <path d="M14 8.8v2.1M7.8 11.4l1.5 1.5M20.2 11.4l-1.5 1.5M6.8 17.5h2M19.2 17.5h2" stroke="#FCD34D" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M6.5 21.6c2.2-1.4 4.7-2 7.5-2s5.3.6 7.5 2v2.4H6.5z" fill="#10B981" />
            <text x="33" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="700" letterSpacing="-0.4" fill="#064E3B">shurjo</text>
            <text x="82" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="900" letterSpacing="-0.3" fill="#059669">Pay</text>
          </svg>
        </span>
      );
    }
    if (id === "aamarpay") {
      return (
        <span className={boxCls} aria-label="AamarPay">
          <svg viewBox="0 0 144 32" className={compact ? "h-5 w-auto" : "h-6 w-auto"} role="img" aria-hidden="true">
            <rect x="2" y="4" width="24" height="24" rx="6" fill="#0284C7" />
            <path d="M8.5 19.5c2.2-5.6 5.2-8.2 7.6-8.2 1.8 0 2.5 1.2 2.5 2.7 0 2.2-1.4 4.4-3.7 4.4h-2" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="19.2" cy="19.5" r="2.1" fill="#F97316" />
            <text x="33" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="800" letterSpacing="-0.4" fill="#0369A1">aamar</text>
            <text x="83" y="21.5" fontFamily="system-ui, -apple-system, sans-serif" fontSize="15.5" fontWeight="900" letterSpacing="-0.3" fill="#EA580C">Pay</text>
          </svg>
        </span>
      );
    }
    return null;
  };
  const localPgwGuides = {
    sslcommerz: {
      whereToFind: "Log in to your SSLCommerz Merchant Panel → My Stores → API Credentials (Sandbox creds come from developer.sslcommerz.com registration email).",
      fields: [
        { key: "store_id", hint: "Issued per store by SSLCommerz (ends with 'live' in production or 'test' in sandbox)." },
        { key: "store_passwd", hint: "Generated API password from My Stores — never share publicly." },
      ],
      portalLabel: "SSLCommerz Merchant Panel",
      portalUrl: "https://merchant.sslcommerz.com",
      borderAccent: "border-blue-500/35",
      badgeAccent: "bg-blue-500/15 text-blue-300 border-blue-500/30",
      focusAccent: "focus:border-blue-400",
    },
    shurjopay: {
      whereToFind: "Check your ShurjoPay onboarding email or Merchant Portal → Settings → API Credentials for Username, Password & Order Prefix.",
      fields: [
        { key: "username", hint: "Merchant API username (use 'sp_sandbox' for test mode)." },
        { key: "password", hint: "API password provided alongside your merchant account." },
        { key: "prefix", hint: "Short 3–6 letter order prefix assigned to your merchant (e.g. NOK)." },
      ],
      portalLabel: "ShurjoPay Merchant Portal",
      portalUrl: "https://shurjopay.com.bd",
      borderAccent: "border-emerald-500/35",
      badgeAccent: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      focusAccent: "focus:border-emerald-400",
    },
    aamarpay: {
      whereToFind: "Open your AamarPay Merchant Panel → Store Integration / API Settings to copy your Store ID and Signature Key.",
      fields: [
        { key: "store_id", hint: "Assigned Store ID (use 'aamarpaytest' when testing in Sandbox)." },
        { key: "signature_key", hint: "Secret HMAC signature key from your AamarPay onboarding email or panel." },
      ],
      portalLabel: "AamarPay Merchant Panel",
      portalUrl: "https://aamarpay.com",
      borderAccent: "border-sky-500/35",
      badgeAccent: "bg-sky-500/15 text-sky-300 border-sky-500/30",
      focusAccent: "focus:border-sky-400",
    },
  };
  const merchantProviders = [
    {
      id: "bkash",
      name: "bKash Merchant",
      badge: "Tokenized API Gateway",
      logoUrl: "/assets/mfs/bkash.png",
      short: "bK",
      accent: "bg-pink-500/15 text-pink-300 border-pink-500/30",
      hoverBorder: "hover:border-pink-500/50"
    },
    {
      id: "nagad",
      name: "Nagad Merchant",
      badge: "Direct Official PGW",
      logoUrl: "/assets/mfs/nagad.png",
      short: "NG",
      accent: "bg-orange-500/15 text-orange-300 border-orange-500/30",
      hoverBorder: "hover:border-orange-500/50"
    },
    {
      id: "sslcommerz",
      name: "SSLCommerz",
      badge: "Cards · MFS · NetBanking",
      logoUrl: "",
      short: "SSL",
      accent: "bg-blue-500/15 text-blue-300 border-blue-500/30",
      hoverBorder: "hover:border-blue-400/60"
    },
    {
      id: "shurjopay",
      name: "ShurjoPay",
      badge: "BD Cards & MFS PGW",
      logoUrl: "",
      short: "SP",
      accent: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      hoverBorder: "hover:border-emerald-400/60"
    },
    {
      id: "aamarpay",
      name: "AamarPay",
      badge: "BD Cards & MFS PGW",
      logoUrl: "",
      short: "AP",
      accent: "bg-sky-500/15 text-sky-300 border-sky-500/30",
      hoverBorder: "hover:border-sky-400/60"
    }
  ];
  const internationalProviders = [
    { id: "stripe", name: "Stripe", logoUrl: "/assets/international/stripe.png", badge: "Cards & Wallets", capability: "Official Checkout Sessions API + HMAC-SHA256 webhook", gateway: true, comingSoon: false, disabled: false, note: "Accept global card and wallet payments via official Stripe Checkout Sessions. Webhooks are verified server-side before marking any order paid." },
    { id: "paypal", name: "PayPal", logoUrl: "/assets/international/paypal.png", badge: "Online Payments", capability: "Official Orders v2 API (OAuth2 + Capture)", gateway: true, comingSoon: false, disabled: false, note: "Accept PayPal payments via official Orders v2 API. Payments are captured and verified server-side before fulfillment." }
  ];
  const internationalFieldConfig = {
    stripe: [
      { label: "Mode", key: "mode", options: [{ value: "live", label: "Live" }, { value: "test", label: "Test" }], required: true },
      { label: "Secret Key", key: "secret_key", type: "password", placeholder: "sk_live_... or sk_test_...", required: true },
      { label: "Webhook Signing Secret", key: "webhook_secret", type: "password", placeholder: "whsec_...", required: true }
    ],
    paypal: [
      { label: "Environment", key: "environment", options: [{ value: "Live", label: "Live" }, { value: "Sandbox", label: "Sandbox" }], required: true },
      { label: "Client ID", key: "client_id", placeholder: "PayPal REST Client ID", required: true },
      { label: "Client Secret", key: "client_secret", type: "password", placeholder: "PayPal REST Client Secret", required: true },
      { label: "Webhook ID", key: "webhook_id", placeholder: "PayPal Webhook ID (optional)", required: false }
    ],
  };
  return <div className="max-w-6xl space-y-6">
      <div className="flex justify-between items-center mb-8">
        <div className="flex items-center gap-4">
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <span className="text-blue-500">💳</span> View Gateways
          </h2>
        </div>
        {!isCreating && <button
    onClick={() => {
      setIsCreating(true);
      setEditingId(null);
      setAccountNumber("");
      setSecondaryAccountNumber("");
      setDeviceName("");
      setDeviceName2("");
      setAdditionalNumbers([]);
      setSelectedProvider(null);
      setSelectedMerchantProvider(null);
      setSelectedInternationalProvider(null);
    }}
    className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg font-bold flex items-center gap-2"
  >
            + Add Gateways
          </button>}
      </div>

      {!isCreating ? <div className="space-y-4">
          <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-4 text-sm text-blue-400">
            Showing wallets and merchant gateways for all brands.
          </div>
          
          <div className="bg-slate-900/40 border border-slate-800 rounded-xl flex flex-col h-[calc(100vh-250px)] min-h-[400px] w-full">
<div className="overflow-auto flex-1 relative">
              <table className="w-full text-left text-sm text-slate-300">
                <thead className="bg-[#0f1523] text-xs font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="px-6 py-4">GATEWAY</th>
                    <th className="px-6 py-4">TYPE</th>
                    <th className="px-6 py-4">ACCOUNT TYPE</th>
                    <th className="px-6 py-4">METHOD</th>
                    <th className="px-6 py-4">BRAND</th>
                    <th className="px-6 py-4">CREDENTIALS</th>
                    <th className="px-6 py-4">LIMITS</th>
                    <th className="px-6 py-4">STATUS</th>
                    <th className="px-6 py-4">ORDER</th>
                    <th className="px-6 py-4 text-right">ACTIONS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {loading ? <tr><td colSpan={10} className="px-6 py-8 text-center text-slate-500">Loading...</td></tr> : gateways.length === 0 ? <tr><td colSpan={10} className="px-6 py-8 text-center text-slate-500">No gateways configured yet. Click "Add Gateways" to setup.</td></tr> : gateways.map((gw, idx) => {
    const providerObj = mfsProviders.find((p) => p.id === gw.provider) || merchantProviders.find((p) => p.id === gw.provider);
    const brandObj = brands.find((b) => b.id === gw.brand_id);
    const isMerchant = gw.type === "merchant";
    return <tr key={gw.id} className="hover:bg-slate-800/30 transition-colors">
                          <td className="px-6 py-4 font-bold text-white capitalize flex items-center gap-3">
                            {providerObj?.name || gw.provider}
                          </td>
                          <td className="px-6 py-4 text-slate-400">
                            {isMerchant ? "merchant_pgw" : "mobile_banking"}
                          </td>
                          <td className="px-6 py-4">
                            <span className={`${isMerchant ? "bg-purple-500/20 text-purple-400 border border-purple-500/30" : "bg-blue-500/20 text-blue-400"} px-2.5 py-1 rounded-full text-xs font-semibold uppercase`}>
                              {gw.type || "personal"}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-slate-400">
                              {isMerchant ? (["stripe", "paypal"].includes(gw.provider) ? "International API (Verified)" : (["sslcommerz", "shurjopay", "aamarpay"].includes(gw.provider) ? "Hosted PGW (Verified)" : "Direct OTP / PIN")) : (() => {
      if (gw.type !== "personal" && gw.type) {
        return (gw.provider || "API").toUpperCase();
      }
      const vTrx = brandObj?.redirect_links?.verify_trx_id ?? true;
      const vPhone = brandObj?.redirect_links?.verify_phone ?? false;
      if (vTrx && vPhone) return "10 Min Live + Manual";
      if (vPhone) return "10 Min Live";
      if (vTrx) return "Manual";
      return "None";
    })()}
                          </td>
                          <td className="px-6 py-4 text-slate-300">{brandObj?.name || "Unknown"}</td>
                          <td className="px-6 py-4 text-xs">
                            {isMerchant ? <div>
                                <div className="text-slate-400">Identifier:</div>
                                <div className="text-emerald-400 font-mono font-medium">{gw.number}</div>
                                <div className="text-slate-500 text-[10px]">Official API Active</div>
                              </div> : <>
                                <div className="text-slate-400">Account 1:</div>
                                <div className="text-slate-300">
                                  {gw.number}
                                  {getGwDevice(gw, "primary") && <span className="ml-1 px-1.5 py-0.5 bg-blue-500/10 text-blue-400 border border-blue-500/20 rounded text-[10px]">
                                      {getGwDevice(gw, "primary")}
                                    </span>}
                                </div>
                                {gw.number_2 && <>
                                    <div className="text-slate-400 mt-1">Account 2:</div>
                                    <div className="text-slate-300">
                                      {gw.number_2}
                                      {getGwDevice(gw, "secondary") && <span className="ml-1 px-1.5 py-0.5 bg-blue-500/10 text-blue-400 border border-blue-500/20 rounded text-[10px]">
                                          {getGwDevice(gw, "secondary")}
                                        </span>}
                                    </div>
                                  </>}
                                {getRealBackupNumbers(gw).length > 0 && <div className="text-slate-400 mt-1 text-[11px]">
                                    +{getRealBackupNumbers(gw).length} Backup Number(s)
                                  </div>}
                              </>}
                          </td>
                          <td className="px-6 py-4 text-xs text-slate-400">
                            {(() => {
                              const live = liveFor(gw);
                              const adminLimits = superAdminLimitsFor(gw.provider);
                              const dailyAmt = live ? Number(live.daily_amount_used) || 0 : 0;
                              const dailyAmtLimit = live ? (Number(live.daily_amount_limit) || adminLimits.daily_amount_limit) : adminLimits.daily_amount_limit;
                              const dailyCount = live ? Number(live.daily_count_used) || 0 : 0;
                              const dailyCountLimit = live ? (Number(live.daily_count_limit) || adminLimits.daily_count_limit) : adminLimits.daily_count_limit;
                              const monthlyAmt = live ? Number(live.monthly_amount_used) || 0 : 0;
                              const monthlyAmtLimit = live ? (Number(live.monthly_amount_limit) || adminLimits.monthly_amount_limit) : adminLimits.monthly_amount_limit;
                              const monthlyCount = live ? Number(live.monthly_count_used) || 0 : 0;
                              const monthlyCountLimit = live ? (Number(live.monthly_count_limit) || adminLimits.monthly_count_limit) : adminLimits.monthly_count_limit;
                              const maxPerc = Math.max(
                                pctOf(dailyAmt, dailyAmtLimit),
                                pctOf(dailyCount, dailyCountLimit),
                                pctOf(monthlyAmt, monthlyAmtLimit),
                                pctOf(monthlyCount, monthlyCountLimit),
                              );
                              const isFull = live?.limit_reached === true || maxPerc >= 100;
                              const isWarn = !isFull && maxPerc >= 80;
                              const barClass = isFull ? "bg-rose-500" : (isWarn ? "bg-amber-400" : "bg-emerald-500");
                              const statusClass = isFull ? "text-rose-400 font-semibold" : (isWarn ? "text-amber-400 font-semibold" : "text-emerald-400");
                              return (
                                <div className="space-y-1 min-w-[170px]">
                                  <div>Daily: ৳{dailyAmt.toLocaleString()} / {dailyAmtLimit ? `৳${dailyAmtLimit.toLocaleString()}` : "∞"}</div>
                                  <div>Daily Count: {dailyCount} / {dailyCountLimit || "∞"}</div>
                                  <div>Monthly: ৳{monthlyAmt.toLocaleString()} / {monthlyAmtLimit ? `৳${monthlyAmtLimit.toLocaleString()}` : "∞"}</div>
                                  <div>Monthly Count: {monthlyCount} / {monthlyCountLimit || "∞"}</div>
                                  {live ? (
                                    <>
                                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                        <div className={`h-full ${barClass}`} style={{ width: `${maxPerc}%` }} />
                                      </div>
                                      <div className={statusClass}>
                                        {isFull
                                          ? `LIMIT REACHED (${live.limit_reason || "100%"})`
                                          : isWarn
                                            ? `WARNING ${maxPerc.toFixed(0)}% · ${live.active ? "ACTIVE" : "STANDBY"}`
                                            : `${live.active ? "ACTIVE" : "STANDBY"}: ${live.slot === 2 ? "2nd" : "1st"} number`}
                                      </div>
                                    </>
                                  ) : (
                                    <div className="text-slate-500">Not reported yet (Admin policy)</div>
                                  )}
                                  <div>Min: {gw.min_amount || "1.00"} · Max: {gw.max_amount || "100000.00"}</div>
                                </div>
                              );
                            })()}
                          </td>
                          <td className="px-6 py-4">
                            <span className="bg-emerald-500 text-white px-3 py-1 rounded-full text-xs font-bold">
                              ON
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-1">
                              <button className="text-slate-500 hover:text-blue-400"><ArrowUp className="w-4 h-4" /></button>
                              <button className="text-slate-500 hover:text-blue-400"><ArrowDown className="w-4 h-4" /></button>
                            </div>
                          </td>
                          <td className="px-6 py-4 text-right">
                            <button className="text-blue-400 hover:text-blue-300 p-2" onClick={() => {
      if (isMerchant) {
        if (["stripe", "paypal"].includes(gw.provider)) {
          setActiveCategory("International");
          setSelectedInternationalProvider(gw.provider);
          setSelectedMerchantProvider(null);
          setSelectedProvider(null);
          setSelectedBrandId(gw.brand_id);
          loadInternationalConfigForBrand(gw.brand_id, gw.provider);
          setMinAmount(gw.min_amount ? String(gw.min_amount) : "1");
          setMaxAmount(gw.max_amount ? String(gw.max_amount) : "100000");
          setIsCreating(true);
          setEditingId(gw.id);
          return;
        }
        setActiveCategory("Merchant");
        setSelectedMerchantProvider(gw.provider);
        setSelectedProvider(null);
        setSelectedBrandId(gw.brand_id);
        loadMerchantConfigForBrand(gw.brand_id, gw.provider);
        setMinAmount(gw.min_amount ? String(gw.min_amount) : "1");
        setMaxAmount(gw.max_amount ? String(gw.max_amount) : "100000");
        setIsCreating(true);
        setEditingId(gw.id);
        return;
      }
      setSelectedProvider(gw.provider);
      setSelectedProviders([gw.provider]);
      setSelectedMerchantProvider(null);
      setSelectedBrandId(gw.brand_id);
      setAccountNumber(gw.number);
      setSecondaryAccountNumber(gw.number_2 || "");
      const d1 = getGwDevice(gw, "primary");
      const d2 = getGwDevice(gw, "secondary");
      setDeviceName(d1);
      setDeviceName2(d2);
      const parsedAdd = getRealBackupNumbers(gw).map(
        (item) => typeof item === "object" && item !== null
          ? {
            number: item.number || "",
            device_name: item.device_name || ""
          }
          : { number: String(item || ""), device_name: "" }
      );
      setAdditionalNumbers(parsedAdd);
      if (d1) setAvailableDevices((prev) => Array.from(/* @__PURE__ */ new Set([...prev, d1])));
      if (d2) setAvailableDevices((prev) => Array.from(/* @__PURE__ */ new Set([...prev, d2])));
      parsedAdd.forEach((pa) => {
        if (pa.device_name) setAvailableDevices((prev) => Array.from(/* @__PURE__ */ new Set([...prev, pa.device_name])));
      });
      setMinAmount(gw.min_amount ? String(gw.min_amount) : "1");
      setMaxAmount(gw.max_amount ? String(gw.max_amount) : "100000");
      setIsCreating(true);
      setEditingId(gw.id);
    }}>
                              <Edit className="w-4 h-4" />
                            </button>
                            <button className="text-red-400 hover:text-red-300 p-2 ml-1" onClick={() => {
      if (isMerchant) {
        handleDeleteMerchantGateway(gw.brand_id, gw.provider);
      } else {
        handleDeleteGatewayRow(gw.id, gw.provider, gw.brand_id);
      }
    }}>
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>;
  })}
                </tbody>
              </table>
</div>
</div>
</div> : <div>
          <button
    onClick={() => {
      setIsCreating(false);
      setSelectedProvider(null);
      setSelectedProviders([]);
      setSelectedMerchantProvider(null);
      showToast("Cancelled", "error");
    }}
    className="text-slate-400 hover:text-white mb-6 text-sm flex items-center gap-2"
  >
            ← Back to Gateways
          </button>

          {!selectedProvider && !selectedMerchantProvider && !selectedInternationalProvider ? <div className="space-y-6">
              {
    /* Category Switcher Tabs */
  }
              <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 pb-4">
                <button
    type="button"
    onClick={() => setActiveCategory("Personal MFS")}
    className={`px-4 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 transition-all ${activeCategory === "Personal MFS" ? "bg-blue-600 text-white shadow-lg shadow-blue-500/20" : "bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800"}`}
  >
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  Personal MFS
                </button>

                <button
    type="button"
    onClick={() => setActiveCategory("Merchant")}
    className={`px-4 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 transition-all ${activeCategory === "Merchant" ? "bg-blue-600 text-white shadow-lg shadow-blue-500/20" : "bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800"}`}
  >
                  <span className="w-2 h-2 rounded-full bg-purple-400" />
                  Local Gateway
                </button>

                <button
    type="button"
    onClick={() => setActiveCategory("International")}
    className={`px-4 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 transition-all ${activeCategory === "International" ? "bg-blue-600 text-white shadow-lg shadow-blue-500/20" : "bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800"}`}
  >
                  <span className="w-2 h-2 rounded-full bg-cyan-400" />
                  International
                </button>
              </div>

              {activeCategory === "Personal MFS" ? <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <h3 className="text-lg font-bold text-white">Personal MFS Gateways</h3>
                  </div>
                  
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {mfsProviders.map((provider) => <button
    key={provider.id}
    onClick={() => {
      setSelectedProvider(provider.id);
      setSelectedProviders([provider.id]);
      setAccountNumber("");
      setSecondaryAccountNumber("");
      setDeviceName("");
      setDeviceName2("");
      setAdditionalNumbers([]);
    }}
    className={`flex flex-col items-center justify-center p-6 bg-[#0f1523] border border-slate-800/80 rounded-xl hover:border-slate-600 transition-colors gap-5 h-36`}
  >
                        <div className="h-10 flex items-center justify-center w-full">
                          <img src={provider.logoUrl} alt={provider.name} className={`h-full max-w-[100px] object-contain ${provider.id === "mcash" || provider.id === "cellfin" || provider.id === "islamic_wallet" ? "rounded-lg" : ""}`} />
                        </div>
                        <span className="font-bold text-slate-100 text-[15px]">{provider.name}</span>
                      </button>)}
                  </div>

                  {(() => {
                    const service = brandServices.find((entry) => String(entry.brand_id) === String(selectedBrandId)) || null;
                    const p = service?.personal_mfs || null;
                    if (!p) return null;
                    const total = Number(p.yearly_personal_mfs_total) || 0;
                    const limit = Number(p.yearly_limit) || 400000;
                    const warningLimit = Number(p.warning_limit) || 300000;
                    const percent = limit > 0 ? Math.min(total / limit * 100, 100) : 0;
                    const disabled = p.permanently_disabled === true;
                    const warning = !disabled && total >= warningLimit;
                    return (
                      <div className={`rounded-xl border p-4 ${disabled ? 'border-rose-500/40 bg-rose-500/5' : (warning ? 'border-amber-500/40 bg-amber-500/5' : 'border-slate-800 bg-[#0f1523]')}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-bold text-white">Yearly Personal MFS (৳{limit.toLocaleString('en-US')})</p>
                          <span className={`rounded-full px-3 py-1 text-xs font-bold ${disabled ? 'bg-rose-500 text-white' : (warning ? 'bg-amber-400 text-slate-950' : 'bg-slate-700 text-slate-200')}`}>
                            {disabled ? 'PERMANENTLY DISABLED' : (warning ? 'WARNING' : 'ACTIVE')}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-300">
                          ৳{total.toLocaleString('en-US')} / ৳{limit.toLocaleString('en-US')} · Business Bangla QR ও লোকাল গেটওয়ে এতে গুনবে না
                        </p>
                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                          <div className={`h-full ${disabled ? 'bg-rose-500' : (warning ? 'bg-amber-400' : 'bg-emerald-500')}`} style={{ width: `${percent}%` }} />
                        </div>
                        {disabled ? (
                          <p className="mt-2 text-[11px] text-rose-300">
                            {tGuide(
                              `Personal MFS স্থায়ীভাবে বন্ধ (${p.disabled_at ? String(p.disabled_at).slice(0, 10) : 'cap reached'})। Business Bangla QR ও লোকাল গেটওয়ে চালু আছে।`,
                              `Personal MFS permanently disabled (${p.disabled_at ? String(p.disabled_at).slice(0, 10) : 'cap reached'}). Business Bangla QR and local gateways remain active.`,
                            )}
                          </p>
                        ) : (warning ? (
                          <p className="mt-2 text-[11px] text-amber-300">
                            {tGuide(
                              `৳${warningLimit.toLocaleString('en-US')} ছাড়িয়েছে — আগেই লোকাল মার্চেন্ট গেটওয়ে কানেক্ট করুন।`,
                              `Crossed ৳${warningLimit.toLocaleString('en-US')} — connect a local merchant gateway ahead of time.`,
                            )}
                          </p>
                        ) : null)}
                      </div>
                    );
                  })()}

                  <div className="grid gap-3 lg:grid-cols-2">
                    {renderBanglaQrCard("personal_bangla_qr", "Personal Bangla QR", tGuide("Nagad / CellFin / Custom limit · ১০ মিনিট number lock", "Nagad / CellFin / Custom limit · 10-min number lock"))}
                    {renderBanglaQrCard("business_bangla_qr", "Business Bangla QR", tGuide("Unlimited · ১০ মিনিট number lock · yearly total-এ গুনবে না", "Unlimited · 10-min number lock · excluded from yearly total"))}
                  </div>
                </div> : activeCategory === "Merchant" ? <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-purple-500" />
                      <h3 className="text-lg font-bold text-white">Local Gateways</h3>
                    </div>
                    <p className="text-xs text-slate-400">
                      Enable either Local Gateway or Personal MFS (not both). Business Bangla QR can stay enabled alongside Personal MFS.
                    </p>
                  </div>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
                    {merchantProviders.map((provider) => {
                      const summary = merchantSummary?.[provider.id];
                      const isConfigured = Boolean(summary?.configured);
                      const statusPill = isConfigured
                        ? (summary.sandbox
                          ? { label: "Sandbox", cls: "bg-amber-500/15 border-amber-500/35 text-amber-300" }
                          : { label: "Configured · Live", cls: "bg-emerald-500/15 border-emerald-500/35 text-emerald-300" })
                        : { label: "Not Configured", cls: "bg-slate-800/90 border-slate-700/80 text-slate-400" };
                      return <button
    key={provider.id}
    type="button"
    onClick={() => {
      setSelectedMerchantProvider(provider.id);
      if (selectedBrandId) {
        loadMerchantConfigForBrand(selectedBrandId, provider.id);
      }
    }}
    className={`flex flex-col items-center justify-between p-4 sm:p-5 bg-[#0f1523] border ${isConfigured ? "border-emerald-500/45" : "border-slate-800/90"} rounded-xl ${provider.hoverBorder || "hover:border-purple-500/50"} hover:bg-slate-900/70 transition-all gap-3 min-h-[168px] relative group text-center`}
  >
                        <div className="w-full flex items-center justify-between gap-2">
                          <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${provider.accent}`}>
                            PGW
                          </span>
                          <span className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${statusPill.cls}`}>
                            {statusPill.label}
                          </span>
                        </div>
                        <div className="h-11 flex items-center justify-center w-full my-0.5">
                          {provider.logoUrl ? (
                            <img src={provider.logoUrl} alt={provider.name} className="h-10 max-w-[104px] object-contain" />
                          ) : (
                            renderLocalPgwLogo(provider.id)
                          )}
                        </div>
                        <div className="text-center w-full">
                          <span className="font-bold text-slate-100 text-[15px] block leading-tight">{provider.name}</span>
                          <span className="text-[11px] text-slate-400 block mt-1">{provider.badge}</span>
                          {isConfigured && summary?.identifier && (
                            <span className="text-[10px] font-mono text-emerald-300 block mt-1 truncate" title={summary.identifier}>
                              {summary.identifier}
                            </span>
                          )}
                        </div>
                      </button>;
                    })}
                  </div>
                </div> : <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2 px-0.5 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-cyan-400" />
                      <h3 className="text-lg font-bold text-slate-100">International Payment Gateways</h3>
                    </div>
                    <span className="text-[11px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-md px-2 py-0.5">
                      {tGuide('Stripe ও PayPal এখন লাইভ', 'Stripe & PayPal are now live')}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-w-2xl">
                    {internationalProviders.map((provider) => {
                      const summary = merchantSummary?.[provider.id];
                      const isConfigured = Boolean(summary?.configured);
                      const isUnlocked = !provider.disabled && provider.gateway;
                      const modeBadge = summary?.mode === "test" ? "Test" : (summary?.sandbox ? "Sandbox" : "Live");
                      return <button
    key={provider.id}
    type="button"
    disabled={!isUnlocked}
    aria-disabled={!isUnlocked}
    title={isUnlocked ? `Configure ${provider.name}` : `${provider.name} — Coming Soon`}
    onClick={() => {
      if (!isUnlocked) return;
      setSelectedInternationalProvider(provider.id);
      setSelectedMerchantProvider(null);
      setSelectedProvider(null);
      if (selectedBrandId) loadInternationalConfigForBrand(selectedBrandId, provider.id);
    }}
    className={`flex flex-col items-center justify-center px-4 py-4 bg-[#0d1424] border rounded-[14px] transition-all gap-2 min-h-[146px] relative ${isUnlocked ? (isConfigured ? "border-emerald-500/40 hover:border-cyan-400/60 cursor-pointer" : "border-slate-800 hover:border-cyan-400/50 cursor-pointer") : "border-slate-800/80 opacity-60 cursor-not-allowed select-none"}`}
  >
                        {!isUnlocked ? (
                          <span className="absolute top-2.5 right-2.5 text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                            Coming Soon
                          </span>
                        ) : isConfigured ? (
                          <span className={`absolute top-2.5 right-2.5 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${summary?.sandbox || summary?.mode === "test" ? "bg-amber-500/15 border-amber-500/30 text-amber-300" : "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"}`}>
                            {modeBadge}
                          </span>
                        ) : (
                          <span className="absolute top-2.5 right-2.5 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border bg-cyan-500/15 border-cyan-500/30 text-cyan-300">
                            Live API
                          </span>
                        )}
                        <div className="h-11 w-full flex items-center justify-center mt-2">
                          <img
    src={provider.logoUrl}
    alt={provider.name}
    className={`max-h-10 max-w-[124px] object-contain ${isUnlocked ? "" : "grayscale"}`}
    onError={(e) => {
      e.target.src = `https://ui-avatars.com/api/?name=${provider.name}&background=1a2234&color=7fd6c3&bold=true`;
    }}
  />
                        </div>
                        <span className={`font-bold text-[15px] leading-none block ${isUnlocked ? "text-slate-100" : "text-slate-400"}`}>{provider.name}</span>
                        <span className="text-[11px] text-slate-400 block">{provider.badge}</span>
                        {isUnlocked && isConfigured && summary?.identifier && (
                          <span className="text-[10px] font-mono text-emerald-300 block">{summary.identifier}</span>
                        )}
                      </button>;
                    })}
                  </div>
                </div>}
            </div> : selectedInternationalProvider && ["stripe", "paypal"].includes(selectedInternationalProvider) ? (
    /* International Gateway Setup (Stripe / PayPal — write-only per brand) */
    <div className="bg-[#1a2234] border border-slate-800 rounded-xl p-6 relative max-w-3xl">
              <button
      onClick={() => setSelectedInternationalProvider(null)}
      className="absolute top-4 right-4 text-slate-400 hover:text-white"
    >
                ✕
              </button>

              {(() => {
      const provider = internationalProviders.find((item) => item.id === selectedInternationalProvider);
      const fields = internationalFieldConfig[selectedInternationalProvider] || [];
      const currentBrand = brands.find((b) => String(b.id) === String(selectedBrandId));
      const bCode = brandCodeOf(currentBrand, selectedBrandId);
      const currentSummary = merchantSummary?.[selectedInternationalProvider];
      const alreadySaved = Boolean(currentSummary?.configured);
      const modeBadge = currentSummary?.mode === "test" ? "Test" : (currentSummary?.sandbox ? "Sandbox" : "Live");
      const webhookEndpoint = `https://checkout.socialagent.site/api/gateway/${selectedInternationalProvider}/webhook?brand=${encodeURIComponent(bCode || "YOUR_BRAND_CODE")}`;
      return <>
                    <div className="flex items-center gap-3 mb-5">
                      <img src={provider?.logoUrl} alt={provider?.name} className="h-9 max-w-[120px] object-contain" />
                      <div>
                        <h3 className="text-xl font-bold text-white">{provider?.name} International Gateway</h3>
                        <p className="text-xs text-cyan-300 font-semibold">{provider?.capability}</p>
                      </div>
                    </div>

                    {alreadySaved && (
                      <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs">
                        <div className="text-emerald-200">
                          <span className="font-bold">Configured:</span>{" "}
                          <span className="font-mono">{currentSummary.identifier}</span>{" "}
                          <span className="ml-2 rounded border border-emerald-400/30 px-1.5 py-0.5 text-[10px] font-bold uppercase">
                            {modeBadge}
                          </span>
                        </div>
                        <span className="text-emerald-300/80">
                          {tGuide('সেভ করা secret রাখতে ফাঁকা রাখুন।', 'Leave secret fields blank to keep saved credentials.')}
                        </span>
                      </div>
                    )}

                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200 mb-5">
                      <div className="font-bold mb-1">Write-only Server-Side Verification</div>
                      <div className="text-xs leading-5 opacity-90">{provider?.note}</div>
                    </div>

                    <div className="space-y-6">
                      <div>
                        <label className="block text-sm text-blue-400 font-medium mb-1.5">Select Brand</label>
                        <select
        value={selectedBrandId}
        onChange={(e) => {
          setSelectedBrandId(e.target.value);
          loadInternationalConfigForBrand(e.target.value, selectedInternationalProvider);
        }}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-cyan-500 font-semibold"
      >
                          {Array.isArray(brands) && brands.map((b, idx) => <option key={brandOptionKey(b, idx)} value={brandOptionValue(b)} disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}>{brandOptionLabel(b)}</option>)}
                        </select>
                      </div>

                      <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-4">
                        <div className="text-sm font-bold text-cyan-200 mb-1">
                          {tGuide('Webhook URL — আপনার provider dashboard-এ বসান', 'Webhook URL — paste in your provider dashboard')}
                        </div>
                        <div className="text-xs text-cyan-100/80 mb-3">
                          {tGuide(
                            selectedInternationalProvider === 'stripe'
                              ? 'Stripe Dashboard → Developers → Webhooks-এ এই URL যোগ করুন এবং checkout.session.completed event চালু করুন।'
                              : 'PayPal Developer → Webhooks-এ এই URL যোগ করুন এবং PAYMENT.CAPTURE.COMPLETED event চালু করুন।',
                            selectedInternationalProvider === 'stripe'
                              ? 'Add this URL under Stripe Dashboard → Developers → Webhooks and enable checkout.session.completed.'
                              : 'Add this URL under PayPal Developer → Webhooks and enable PAYMENT.CAPTURE.COMPLETED.',
                          )}
                        </div>
                        <code className="block rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-emerald-300 break-all">{webhookEndpoint}</code>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {fields.map((field) => <div key={field.key}>
                            <label className="block text-xs font-semibold text-slate-300 mb-1">
                              {field.label} {field.required !== false && !alreadySaved ? "*" : "(optional)"}
                            </label>
                            {field.options ? <select
        value={internationalForm[field.key] || field.options[0].value}
        onChange={(e) => setInternationalForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-cyan-500"
      >
                                {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                              </select> : <input
        type={field.type || "text"}
        autoComplete={field.type === "password" ? "new-password" : "off"}
        value={internationalForm[field.key] || ""}
        onChange={(e) => setInternationalForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
        placeholder={alreadySaved && field.type === "password" ? "Saved (leave blank to keep)" : field.placeholder}
        required={field.required !== false && !alreadySaved}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-cyan-500 font-mono"
      />}
                          </div>)}
                      </div>

                      <div className="flex items-center justify-between p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl">
                        <div>
                          <div className="text-sm font-semibold text-white">Enable Gateway Status</div>
                          <div className="text-xs text-slate-400">Show on checkout for eligible orders</div>
                        </div>
                        <button
        type="button"
        onClick={() => setInternationalActive((prev) => !prev)}
        className={`px-3 py-1.5 rounded-lg text-xs font-bold ${internationalActive ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-slate-800 text-slate-400"}`}
      >
                          {internationalActive ? "ACTIVE (ON)" : "INACTIVE (OFF)"}
                        </button>
                      </div>

                      <div className="pt-4 border-t border-slate-800 flex gap-4">
                        {alreadySaved && (
                          <button
                            type="button"
                            onClick={() => handleDeleteMerchantGateway(selectedBrandId, selectedInternationalProvider)}
                            className="bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/50 font-bold py-3 px-4 rounded-xl transition-colors flex items-center justify-center gap-2"
                          >
                            <Trash2 className="w-4 h-4" /> Remove
                          </button>
                        )}
                        <button type="button" onClick={() => setSelectedInternationalProvider(null)} className="px-5 py-3 rounded-xl border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500 font-bold">
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={handleSaveInternational}
                          className="flex-1 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold py-3 px-4 rounded-xl transition-colors"
                        >
                          {isSaving ? "Saving..." : `Save ${provider?.name} Credentials`}
                        </button>
                      </div>
                    </div>
                  </>;
    })()}
            </div>
  ) : selectedMerchantProvider ? (
    /* Merchant Setup Form */
    (() => {
      const currentProviderMeta = merchantProviders.find((p) => p.id === selectedMerchantProvider);
      const currentSummary = merchantSummary?.[selectedMerchantProvider];
      const alreadySaved = Boolean(currentSummary?.configured);
      const isNewLocalPgw = ["sslcommerz", "shurjopay", "aamarpay"].includes(selectedMerchantProvider);
      return <div className="bg-[#1a2234] border border-slate-800 rounded-xl p-6 relative max-w-3xl">
              <button
      onClick={() => setSelectedMerchantProvider(null)}
      className="absolute top-4 right-4 text-slate-400 hover:text-white"
    >
                ✕
              </button>
              
              <div className="flex flex-wrap items-center justify-between gap-3 mb-6 pr-8">
                <div className="flex items-center gap-3">
                  {currentProviderMeta?.logoUrl ? (
                    <img
                      src={currentProviderMeta.logoUrl}
                      alt={currentProviderMeta.name}
                      className="h-9 object-contain"
                    />
                  ) : (
                    renderLocalPgwLogo(selectedMerchantProvider, true) || (
                      <span className={`inline-flex h-10 min-w-[52px] items-center justify-center rounded-lg border px-2.5 text-sm font-black ${currentProviderMeta?.accent || "bg-slate-800 text-slate-200 border-slate-700"}`}>
                        {currentProviderMeta?.short || "PGW"}
                      </span>
                    )
                  )}
                  <div>
                    <h3 className="text-lg sm:text-xl font-bold text-white">
                      {MERCHANT_LABELS[selectedMerchantProvider] || selectedMerchantProvider} Gateway Setup
                    </h3>
                    <p className="text-xs text-slate-400">
                      Write-only encrypted credentials stored per brand. Secrets are never sent back to the browser.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-md border ${alreadySaved ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300" : "bg-slate-800 border-slate-700 text-slate-400"}`}>
                    {alreadySaved ? "Configured" : "Not Configured"}
                  </span>
                  {isNewLocalPgw && (
                    <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-md border ${merchantSandbox ? "bg-amber-500/15 border-amber-500/35 text-amber-300" : "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"}`}>
                      {merchantSandbox ? "Sandbox" : "Live"}
                    </span>
                  )}
                </div>
              </div>

              {alreadySaved && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs">
                  <div className="text-emerald-200">
                    <span className="font-bold">Configured:</span>{" "}
                    <span className="font-mono">{currentSummary.identifier}</span>{" "}
                    <span className="ml-2 rounded border border-emerald-400/30 px-1.5 py-0.5 text-[10px] font-bold uppercase">
                      {currentSummary.sandbox ? "Sandbox" : "Live"}
                    </span>
                  </div>
                  <span className="text-emerald-300/80">Leave secret fields blank to keep saved credentials.</span>
                </div>
              )}

              <div className="space-y-6">
                <div>
                  <label className="block text-sm text-blue-400 font-medium mb-1.5 flex items-center gap-1.5">
                    <span className="text-lg">🏢</span> Select Brand for this Merchant Gateway *
                  </label>
                  <select
      value={selectedBrandId}
      onChange={(e) => {
        setSelectedBrandId(e.target.value);
        loadMerchantConfigForBrand(e.target.value, selectedMerchantProvider);
      }}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-500 font-semibold"
    >
                    {Array.isArray(brands) && brands.map((b, idx) => <option key={brandOptionKey(b, idx)} value={brandOptionValue(b)} disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}>{brandOptionLabel(b)}</option>)}
                  </select>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="flex items-center justify-between p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl">
                    <div>
                      <div className="text-sm font-semibold text-white">Enable Gateway</div>
                      <div className="text-xs text-slate-400">Show on checkout page</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMerchantActive(!merchantActive)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${merchantActive ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-slate-800 text-slate-400 border border-slate-700"}`}
                    >
                      {merchantActive ? "ACTIVE (ON)" : "INACTIVE (OFF)"}
                    </button>
                  </div>

                  {isNewLocalPgw && (
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl">
                      <div>
                        <div className="text-sm font-semibold text-white">Environment Mode</div>
                        <div className="text-xs text-slate-400">{merchantSandbox ? "Sandbox / Test API" : "Live Production API"}</div>
                      </div>
                      <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5" role="group" aria-label="Environment mode">
                        <button
                          type="button"
                          onClick={() => setMerchantSandbox(false)}
                          className={`px-3 py-1 rounded-md text-xs font-bold transition-all ${!merchantSandbox ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm" : "text-slate-400 hover:text-slate-200 border border-transparent"}`}
                        >
                          Live
                        </button>
                        <button
                          type="button"
                          onClick={() => setMerchantSandbox(true)}
                          className={`px-3 py-1 rounded-md text-xs font-bold transition-all ${merchantSandbox ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm" : "text-slate-400 hover:text-slate-200 border border-transparent"}`}
                        >
                          Sandbox
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {selectedMerchantProvider === "bkash" ? <div className="pt-4 border-t border-slate-800 space-y-4">
                    <h4 className="text-blue-400 font-medium flex items-center gap-1.5">
                      <span>🔑</span> bKash Tokenized API Credentials
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">bKash App Key {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      value={merchantAppKey}
      onChange={(e) => setMerchantAppKey(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "e.g. 4f1a238b9c..."}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">bKash App Secret {alreadySaved ? "" : "*"}</label>
                        <input
      type="password"
      autoComplete="new-password"
      value={merchantAppSecret}
      onChange={(e) => setMerchantAppSecret(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "••••••••••••••••"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Username {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      value={merchantUsername}
      onChange={(e) => setMerchantUsername(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "sandboxTestUser / merchantUser"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Password {alreadySaved ? "" : "*"}</label>
                        <input
      type="password"
      autoComplete="new-password"
      value={merchantPassword}
      onChange={(e) => setMerchantPassword(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "••••••••••••"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
    />
                      </div>
                    </div>
                  </div> : selectedMerchantProvider === "nagad" ? <div className="pt-4 border-t border-slate-800 space-y-4">
                    <h4 className="text-orange-400 font-medium flex items-center gap-1.5">
                      <span>🔑</span> Nagad Official PGW Credentials
                    </h4>
                    <div className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Nagad Merchant ID {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      value={nagadMerchantId}
      onChange={(e) => setNagadMerchantId(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "e.g. 680123456789"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Nagad PGW Public Key {alreadySaved ? "" : "*"}</label>
                        <textarea
      rows={3}
      value={nagadPublicKey}
      onChange={(e) => setNagadPublicKey(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA..."}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-blue-500 font-mono resize-none"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Private Key {alreadySaved ? "" : "*"}</label>
                        <textarea
      rows={3}
      value={nagadPrivateKey}
      onChange={(e) => setNagadPrivateKey(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC..."}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-blue-500 font-mono resize-none"
    />
                      </div>
                    </div>
                  </div> : selectedMerchantProvider === "sslcommerz" ? <div className="pt-4 border-t border-slate-800 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-blue-300 font-semibold flex items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-blue-500/15 border border-blue-500/30 text-xs">🔑</span>
                        SSLCommerz Merchant Credentials
                      </h4>
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${localPgwGuides.sslcommerz.badgeAccent}`}>Write-only · Encrypted</span>
                    </div>
                    <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 px-3.5 py-2.5 text-[11px] text-blue-100/90 leading-relaxed">
                      <span className="font-bold text-blue-300">Where to find these:</span> {localPgwGuides.sslcommerz.whereToFind}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Store ID {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      autoComplete="off"
      value={sslStoreId}
      onChange={(e) => setSslStoreId(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "e.g. yourstorelive"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-blue-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.sslcommerz.fields[0].hint}</p>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Store Password {alreadySaved ? "" : "*"}</label>
                        <input
      type="password"
      autoComplete="new-password"
      value={sslStorePasswd}
      onChange={(e) => setSslStorePasswd(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "••••••••••••"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-blue-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.sslcommerz.fields[1].hint}</p>
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono break-all">
                        Endpoint: {merchantSandbox ? "https://sandbox.sslcommerz.com/gwprocess/v4/api.php" : "https://securepay.sslcommerz.com/gwprocess/v4/api.php"}
                      </span>
                      <span className="text-emerald-300/90 font-medium">Server-side validation enabled</span>
                    </div>
                  </div> : selectedMerchantProvider === "shurjopay" ? <div className="pt-4 border-t border-slate-800 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-emerald-300 font-semibold flex items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/15 border border-emerald-500/30 text-xs">🔑</span>
                        ShurjoPay Merchant Credentials
                      </h4>
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${localPgwGuides.shurjopay.badgeAccent}`}>Write-only · Encrypted</span>
                    </div>
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3.5 py-2.5 text-[11px] text-emerald-100/90 leading-relaxed">
                      <span className="font-bold text-emerald-300">Where to find these:</span> {localPgwGuides.shurjopay.whereToFind}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Username {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      autoComplete="off"
      value={spUsername}
      onChange={(e) => setSpUsername(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "sp_sandbox"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-emerald-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.shurjopay.fields[0].hint}</p>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Password {alreadySaved ? "" : "*"}</label>
                        <input
      type="password"
      autoComplete="new-password"
      value={spPassword}
      onChange={(e) => setSpPassword(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "••••••••••••"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-emerald-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.shurjopay.fields[1].hint}</p>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Order Prefix {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      autoComplete="off"
      value={spPrefix}
      onChange={(e) => setSpPrefix(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "e.g. NOK"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-emerald-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.shurjopay.fields[2].hint}</p>
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono break-all">
                        Endpoint: {merchantSandbox ? "https://sandbox.shurjopayment.com" : "https://engine.shurjopayment.com"}
                      </span>
                      <span className="text-emerald-300/90 font-medium">Token + /api/verification run server-side</span>
                    </div>
                  </div> : <div className="pt-4 border-t border-slate-800 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sky-300 font-semibold flex items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-sky-500/15 border border-sky-500/30 text-xs">🔑</span>
                        AamarPay Merchant Credentials
                      </h4>
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${localPgwGuides.aamarpay.badgeAccent}`}>Write-only · Encrypted</span>
                    </div>
                    <div className="rounded-xl border border-sky-500/25 bg-sky-500/5 px-3.5 py-2.5 text-[11px] text-sky-100/90 leading-relaxed">
                      <span className="font-bold text-sky-300">Where to find these:</span> {localPgwGuides.aamarpay.whereToFind}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Store ID {alreadySaved ? "" : "*"}</label>
                        <input
      type="text"
      autoComplete="off"
      value={apStoreId}
      onChange={(e) => setApStoreId(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "e.g. aamarpaytest"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-sky-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.aamarpay.fields[0].hint}</p>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-200 mb-1">Signature Key {alreadySaved ? "" : "*"}</label>
                        <input
      type="password"
      autoComplete="new-password"
      value={apSignatureKey}
      onChange={(e) => setApSignatureKey(e.target.value)}
      placeholder={alreadySaved ? "Saved (leave blank to keep)" : "••••••••••••••••"}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-sky-400 font-mono"
    />
                        <p className="mt-1 text-[10px] text-slate-400">{localPgwGuides.aamarpay.fields[1].hint}</p>
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono break-all">
                        Endpoint: {merchantSandbox ? "https://sandbox.aamarpay.com/jsonpost.php" : "https://secure.aamarpay.com/jsonpost.php"}
                      </span>
                      <span className="text-emerald-300/90 font-medium">Server-side transaction check enabled</span>
                    </div>
                  </div>}

                <div className="pt-4 border-t border-slate-800">
                  <h4 className="text-blue-400 font-medium mb-4">Limits & Currency</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1">
                        <span className="text-blue-400">💲</span> Minimum Amount (BDT)
                      </label>
                      <input
      type="number"
      value={minAmount}
      onChange={(e) => setMinAmount(e.target.value)}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-500"
    />
                    </div>
                    <div>
                      <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1">
                        <span className="text-blue-400">💲</span> Maximum Amount (BDT)
                      </label>
                      <input
      type="number"
      value={maxAmount}
      onChange={(e) => setMaxAmount(e.target.value)}
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-500"
    />
                    </div>
                  </div>
                </div>

                <div className="pt-6 border-t border-slate-800 flex gap-4">
                  {(alreadySaved || gateways.find((g) => g.provider === selectedMerchantProvider && g.brand_id === selectedBrandId && g.type === "merchant")?.id) && <button
      type="button"
      onClick={() => handleDeleteMerchantGateway(selectedBrandId, selectedMerchantProvider)}
      className="bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/50 font-bold py-3 px-4 rounded-xl transition-colors flex items-center justify-center gap-2"
    >
                      <Trash2 className="w-4 h-4" /> Remove Gateway
                    </button>}
                  <button
      type="button"
      onClick={handleSaveMerchant}
      disabled={isSaving}
      className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-white font-bold py-3 px-4 rounded-xl transition-colors shadow-[0_0_15px_rgba(16,185,129,0.3)] flex items-center justify-center gap-2"
    >
                    💾 {isSaving ? "Saving..." : "Save Merchant Gateway Credentials"}
                  </button>
                </div>
              </div>
            </div>;
    })()
  ) : <div className="bg-[#1a2234] border border-slate-800 rounded-xl p-6 relative max-w-3xl">
              <button
    onClick={() => {
      setSelectedProvider(null);
      setSelectedProviders([]);
    }}
    className="absolute top-4 right-4 text-slate-400 hover:text-white"
  >
                ✕
              </button>
              
              <h3 className="text-xl font-bold text-white mb-6 capitalize">
                Setup for <span className="text-blue-400">{brands.find((b) => b.id === selectedBrandId)?.name || "Brand"}</span>
              </h3>
              
              <div className="space-y-6">
                <div>
                  <label className="block text-sm text-blue-400 font-medium mb-3 flex items-center gap-1">
                    <span className="text-lg">📱</span> Apply these numbers to:
                  </label>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {mfsProviders.map((provider) => {
    const isChecked = selectedProviders.includes(provider.id);
    return <label
      key={provider.id}
      className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all ${isChecked ? "bg-blue-500/10 border-blue-500 text-white" : "bg-slate-900 border-slate-700 text-slate-400 hover:border-slate-500"}`}
    >
                          <input
      type="checkbox"
      className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-blue-500 focus:ring-offset-slate-900"
      checked={isChecked}
      onChange={(e) => {
        if (e.target.checked) {
          setSelectedProviders((prev) => [...prev, provider.id]);
        } else {
          setSelectedProviders((prev) => prev.filter((p) => p !== provider.id));
        }
      }}
    />
                          <div className="flex items-center gap-2">
                            <img src={provider.logoUrl} alt={provider.name} className={`h-5 w-5 object-contain ${provider.id === "mcash" || provider.id === "cellfin" || provider.id === "islamic_wallet" ? "rounded-md" : ""}`} />
                            <span className="font-medium text-sm">{provider.name}</span>
                          </div>
                        </label>;
  })}
                  </div>
                </div>

                <div>
                  <label className="block text-sm text-blue-400 font-medium mb-1 flex items-center gap-1">
                    <span className="text-lg">🔗</span> Select Brand
                  </label>
                  <select
    value={selectedBrandId}
    onChange={(e) => setSelectedBrandId(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-500"
  >
                    {Array.isArray(brands) && brands.map((b, idx) => <option key={brandOptionKey(b, idx)} value={brandOptionValue(b)} disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}>{brandOptionLabel(b)}</option>)}
                  </select>
                </div>

                <div className="pt-4 border-t border-slate-800">
                  <h4 className="text-blue-400 font-medium mb-4">Credentials (Personal MFS)</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
                      <div>
                        <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1 font-medium">
                          <span className="text-blue-400">💰</span> Primary Account Number
                        </label>
                        <input
    type="text"
    value={accountNumber}
    onChange={(e) => setAccountNumber(e.target.value)}
    placeholder="e.g. 01712345678"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1 flex items-center gap-1">
                          <span className="text-blue-400">📱</span> Select App Device (Primary)
                        </label>
                        <select
    value={deviceName}
    onChange={(e) => setDeviceName(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  >
                          <option value="">Any Device / None</option>
                          {availableDevices.map((dev) => <option key={dev} value={dev}>{dev}</option>)}
                        </select>
                      </div>
                    </div>

                    <div className="p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
                      <div>
                        <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1 font-medium">
                          <span className="text-blue-400">📱</span> Secondary Account Number <span className="text-xs text-slate-500 ml-1">(Optional)</span>
                        </label>
                        <input
    type="text"
    value={secondaryAccountNumber}
    onChange={(e) => setSecondaryAccountNumber(e.target.value)}
    placeholder="e.g. 01812345678"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1 flex items-center gap-1">
                          <span className="text-blue-400">📱</span> Select App Device (Secondary)
                        </label>
                        <select
    value={deviceName2}
    onChange={(e) => setDeviceName2(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  >
                          <option value="">Any Device / None</option>
                          {availableDevices.map((dev) => <option key={dev} value={dev}>{dev}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>
                  
                  {
    /* Additional Numbers */
  }
                  <div className="mt-6 space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-semibold text-slate-200 flex items-center gap-1.5">
                        <span className="text-blue-400">📱</span> Additional Backup Numbers (Auto-Fallback)
                      </label>
                      <button
    type="button"
    onClick={() => {
      if (additionalNumbers.length >= MAX_NUMBERS_PER_DEVICE) {
        showToast(`Maximum ${MAX_NUMBERS_PER_DEVICE} numbers per device.`, "error");
        return;
      }
      setAdditionalNumbers([...additionalNumbers, { number: "", device_name: "" }]);
    }}
    disabled={additionalNumbers.length >= MAX_NUMBERS_PER_DEVICE}
    className="text-xs font-semibold px-3 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/30 rounded-lg transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
  >
                        + Add Backup Number ({additionalNumbers.length}/{MAX_NUMBERS_PER_DEVICE})
                      </button>
                    </div>

                    {additionalNumbers.length === 0 && <div className="text-xs text-slate-500 italic p-3 border border-dashed border-slate-800 rounded-lg">
                        No additional backup numbers added yet. Click &quot;+ Add Backup Number&quot; to add more numbers with dedicated device assignment.
                      </div>}

                    {additionalNumbers.map((item, idx) => <div key={idx} className="p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-blue-400 flex items-center gap-1">
                            <span>📱</span> Backup Account #{idx + 3}
                          </span>
                          <button
    type="button"
    onClick={() => setAdditionalNumbers(additionalNumbers.filter((_, i) => i !== idx))}
    className="text-xs px-2.5 py-1 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-md transition-colors border border-red-500/20"
  >
                            Remove
                          </button>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-slate-400 mb-1">Account Number</label>
                            <input
    type="text"
    value={item.number}
    onChange={(e) => {
      const newArr = [...additionalNumbers];
      newArr[idx] = { ...newArr[idx], number: e.target.value };
      setAdditionalNumbers(newArr);
    }}
    placeholder="e.g. 01812345678"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-400 mb-1">Select App Device</label>
                            <select
    value={item.device_name}
    onChange={(e) => {
      const newArr = [...additionalNumbers];
      newArr[idx] = { ...newArr[idx], device_name: e.target.value };
      setAdditionalNumbers(newArr);
    }}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  >
                              <option value="">Any Device / None</option>
                              {availableDevices.map((dev) => <option key={dev} value={dev}>{dev}</option>)}
                            </select>
                          </div>
                        </div>
                      </div>)}
                  </div>
                  
                  <p className="text-xs text-slate-500 mt-3">
                    * Personal MFS limits: <strong className="text-slate-300">max {MAX_DEVICES_PER_BRAND} devices per brand</strong> and{" "}
                    <strong className="text-slate-300">max {MAX_NUMBERS_PER_DEVICE} MFS numbers per device</strong>. Each number has a
                    daily and monthly limit that resets automatically when the date / month changes. If a number reaches its limit,
                    the system routes to the next available number; when the limit resets, it starts from the primary number again.
                  </p>
                </div>

                <div className="pt-4 border-t border-slate-800">
                  <h4 className="text-blue-400 font-medium mb-4">Limits & Fees</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1">
                        <span className="text-blue-400">💲</span> Minimum Amount (BDT)
                      </label>
                      <div className="relative">
                        <input
    type="number"
    value={minAmount}
    onChange={(e) => setMinAmount(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 pr-12 focus:outline-none focus:border-blue-500"
  />
                        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 text-sm">BDT</span>
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1">
                        <span className="text-blue-400">💲</span> Maximum Amount (BDT)
                      </label>
                      <div className="relative">
                        <input
    type="number"
    value={maxAmount}
    onChange={(e) => setMaxAmount(e.target.value)}
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 pr-12 focus:outline-none focus:border-blue-500"
  />
                        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 text-sm">BDT</span>
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm text-slate-300 mb-1 flex items-center gap-1">
                        <span className="text-blue-400">🔄</span> Payment Currency
                      </label>
                      <input
    type="text"
    value={currency}
    readOnly
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-500 opacity-80"
  />
                    </div>
                  </div>
                </div>

                <div className="pt-6">
                  <div className="flex gap-4">
                    {gateways.find((g) => g.provider === selectedProvider && g.brand_id === selectedBrandId)?.id && <button
    onClick={() => handleDeleteGatewayRow(gateways.find((g) => g.provider === selectedProvider && g.brand_id === selectedBrandId).id, selectedProvider, selectedBrandId)}
    className="bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/50 font-bold py-3 px-4 rounded-xl transition-colors flex items-center justify-center gap-2"
  >
                        <Trash2 className="w-4 h-4" /> Delete
                      </button>}
                    <button
    onClick={handleSave}
    disabled={isSaving}
    className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-white font-bold py-3 px-4 rounded-xl transition-colors shadow-[0_0_15px_rgba(16,185,129,0.3)] flex items-center justify-center gap-2"
  >
                      💾 {isSaving ? "Saving..." : "Save Gateway Credentials"}
                    </button>
                    
                  </div>
                </div>
              </div>
            </div>}
        </div>}
    </div>;
}
