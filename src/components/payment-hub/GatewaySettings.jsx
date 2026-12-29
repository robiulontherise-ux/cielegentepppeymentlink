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
} from "../../lib/brandSelection";
import { payApi } from "../../lib/sectionApi";
import { ArrowUp, ArrowDown, Edit, Trash2 } from "lucide-react";

// Payment numbers / merchant gateways live in KV (`section:pay:{client}:payment_numbers`)
// and are served by `/api/pay/read|write/*`. Brand-level flags go through
// `/api/pay/write/brand-settings` (BRAND_KV). No Supabase table, no Neon.

// Personal MFS limits enforced by ClientMfsObject (checkoutworker):
// max 2 Android devices per brand, max 2 MFS numbers per device.
const MAX_DEVICES_PER_BRAND = 2;
const MAX_NUMBERS_PER_DEVICE = 2;

const toLimit = (value) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
};

export default function GatewaySettings({ brands, isAdmin }) {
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
  const [merchantAppKey, setMerchantAppKey] = useState("");
  const [merchantAppSecret, setMerchantAppSecret] = useState("");
  const [merchantUsername, setMerchantUsername] = useState("");
  const [merchantPassword, setMerchantPassword] = useState("");
  const [nagadMerchantId, setNagadMerchantId] = useState("");
  const [nagadPublicKey, setNagadPublicKey] = useState("");
  const [nagadPrivateKey, setNagadPrivateKey] = useState("");
  const [merchantActive, setMerchantActive] = useState(true);
  const [selectedBrandId, setSelectedBrandId] = useState("");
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
  const [banglaQrDraft, setBanglaQrDraft] = useState({});
  // Per-brand KV + DO state: `yearly_personal_mfs_total / 400000` + permanent lock.
  const [brandServices, setBrandServices] = useState([]);
  const [additionalNumbers, setAdditionalNumbers] = useState([]);
  const [dailyLimit, setDailyLimit] = useState("50000");
  const [monthlyLimit, setMonthlyLimit] = useState("300000");
  const [secondaryDailyLimit, setSecondaryDailyLimit] = useState("");
  const [secondaryMonthlyLimit, setSecondaryMonthlyLimit] = useState("");
  const [minAmount, setMinAmount] = useState("1");
  const [maxAmount, setMaxAmount] = useState("100000");
  const [currency, setCurrency] = useState("BDT");
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => {
    if (brands.length > 0) {
      if (!selectedBrandId || !brands.find((b) => b.id === selectedBrandId)) {
        setSelectedBrandId(brands[0].id);
      }
    } else {
      if (selectedBrandId) setSelectedBrandId("");
    }
    fetchGateways();
  }, [brands]);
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
            live[`${device.brand_id}|${number.number}`] = { ...number, brand_id: device.brand_id };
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

  useEffect(() => {
    void loadBanglaQr(selectedBrandId);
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
    const limits = entry.limits || {};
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
              বাধ্যতামূলক ডিসক্লেইমার: লিমিট অতিক্রম, কর বা MFS অ্যাকাউন্ট ব্লক হলে সম্পূর্ণ দায়
              মার্চেন্টের — Social Agent কোনো দায় নেবে না। (কোনো Trade License আপলোড লাগবে না)
            </span>
          </label>
        )}

        {isPersonal ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-[11px] text-slate-400">Limit Source
              <select
                value={entry.limit_source || "nagad"}
                onChange={(event) => void saveBanglaQr(qrType, { limit_source: event.target.value })}
                className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                <option value="nagad">Nagad (৳50,000 / 50 daily · ৳300,000 / 250 monthly)</option>
                <option value="cellfin">CellFin (৳30,000 / 20 daily · ৳100,000 / 50 monthly)</option>
                <option value="custom">Custom Limit</option>
              </select>
            </label>
            <div className="text-[11px] text-slate-400">
              Active limits
              <p className="mt-1 text-slate-200">
                {limits.daily_amount_limit || 0} ৳ / {limits.daily_count_limit || 0} daily ·{" "}
                {limits.monthly_amount_limit || 0} ৳ / {limits.monthly_count_limit || 0} monthly
              </p>
            </div>
            {entry.limit_source === "custom" && (
              <div className="sm:col-span-2 grid gap-2 sm:grid-cols-4">
                {[
                  ["daily_amount_limit", "Daily Amount"],
                  ["daily_count_limit", "Daily Count"],
                  ["monthly_amount_limit", "Monthly Amount"],
                  ["monthly_count_limit", "Monthly Count"],
                ].map(([field, label]) => (
                  <label key={field} className="text-[11px] text-slate-400">
                    {label}
                    <input
                      type="number"
                      min="0"
                      value={banglaQrDraft[field] ?? limits[field] ?? 0}
                      onChange={(event) => setBanglaQrDraft((current) => ({ ...current, [field]: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </label>
                ))}
                <button
                  type="button"
                  onClick={() => void saveBanglaQr(qrType, { limit_source: "custom", custom_limits: banglaQrDraft })}
                  disabled={busyKey}
                  className="sm:col-span-4 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  Save custom limits
                </button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs font-bold text-emerald-300">Unlimited — no personal daily/monthly limit</p>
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
  const loadMerchantConfigForBrand = (brandId, provider) => {
    const brand = brands.find((b) => b.id === brandId);
    const mConf = brand?.merchant_config?.[provider] || {};
    if (provider === "bkash") {
      setMerchantAppKey(mConf.app_key || brand?.merchant_config?.app_key || "");
      setMerchantAppSecret(mConf.app_secret || brand?.merchant_config?.app_secret || "");
      setMerchantUsername(mConf.username || brand?.merchant_config?.username || "");
      setMerchantPassword(mConf.password || brand?.merchant_config?.password || "");
      setMerchantActive(mConf.active !== false);
    } else {
      setNagadMerchantId(mConf.merchant_id || "");
      setNagadPublicKey(mConf.public_key || "");
      setNagadPrivateKey(mConf.private_key || "");
      setMerchantActive(mConf.active !== false);
    }
  };
  const handleSaveMerchant = async () => {
    if (!selectedBrandId || !selectedMerchantProvider) {
      showToast("Please select a brand and merchant provider", "error");
      return;
    }
    if (selectedMerchantProvider === "bkash") {
      if (!merchantAppKey.trim() || !merchantAppSecret.trim() || !merchantUsername.trim() || !merchantPassword.trim()) {
        showToast("Please fill all bKash merchant credential fields", "error");
        return;
      }
    } else if (selectedMerchantProvider === "nagad") {
      if (!nagadMerchantId.trim() || !nagadPublicKey.trim() || !nagadPrivateKey.trim()) {
        showToast("Please fill all Nagad merchant credential fields", "error");
        return;
      }
    }
    setIsSaving(true);
    try {
      const brand = brands.find((b) => b.id === selectedBrandId);
      const existingConfig = brand?.merchant_config || {};
      const updatedMerchantConfig = {
        ...existingConfig,
        [selectedMerchantProvider]: selectedMerchantProvider === "bkash" ? {
          app_key: merchantAppKey.trim(),
          app_secret: merchantAppSecret.trim(),
          username: merchantUsername.trim(),
          password: merchantPassword.trim(),
          active: merchantActive
        } : {
          merchant_id: nagadMerchantId.trim(),
          public_key: nagadPublicKey.trim(),
          private_key: nagadPrivateKey.trim(),
          active: merchantActive
        }
      };
      await payApi.saveBrandSettings(selectedBrandId, {
        merchant_api: merchantActive,
        merchant_provider: selectedMerchantProvider,
        merchant_config: updatedMerchantConfig
      });
      if (brand) {
        brand.merchant_api = merchantActive;
        brand.merchant_provider = selectedMerchantProvider;
        brand.merchant_config = updatedMerchantConfig;
      }
      const displayIdentifier = selectedMerchantProvider === "bkash" ? `AppKey: ${merchantAppKey.trim().slice(0, 8)}...` : `MerchantID: ${nagadMerchantId.trim()}`;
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
        monthly_volume: 0
      });
      showToast(`${selectedMerchantProvider === "bkash" ? "bKash" : "Nagad"} Merchant credentials saved for ${brand?.name || "Brand"}!`, "success");
      setIsCreating(false);
      setSelectedMerchantProvider(null);
      setSelectedProvider(null);
      fetchGateways();
      notifyMerchantWebhook(selectedBrandId, "brand.settings_updated", {
        brand_id: selectedBrandId,
        personal_api_active: brand?.personal_api ?? true,
        merchant_api_active: true,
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
    const res = await showConfirm({
      msg: `Are you sure you want to remove ${provider === "bkash" ? "bKash" : "Nagad"} Merchant credentials for this brand?`,
      requireType: "delete"
    });
    if (!res || !res.confirmed) return;
    try {
      const brand = brands.find((b) => b.id === brandId);
      const existingConfig = brand?.merchant_config || {};
      const updatedConfig = { ...existingConfig };
      delete updatedConfig[provider];
      await payApi.saveBrandSettings(brandId, {
        merchant_config: updatedConfig,
        merchant_api: Object.keys(updatedConfig).length > 0
      });
      const merchantRows = gateways.filter(
        (g) => String(g.brand_id) === String(brandId) && g.provider === provider && g.type === "merchant"
      );
      for (const row of merchantRows) {
        await payApi.deletePaymentNumber(brandId, row.id);
      }
      showToast("Merchant Gateway deleted successfully", "success");
      setIsCreating(false);
      setSelectedMerchantProvider(null);
      fetchGateways();
      notifyMerchantWebhook(brandId, "brand.settings_updated", {
        brand_id: brandId,
        personal_api_active: brand?.personal_api ?? true,
        merchant_api_active: Object.keys(updatedConfig).length > 0,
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
            device_name: item.device_name || null,
            daily_limit: toLimit(item.daily_limit),
            monthly_limit: toLimit(item.monthly_limit)
          }));
        const enrichedAdditionalNumbers = [
          ...sanitizedAdditionalNumbers,
          ...deviceName ? [{
            _meta_type: "primary",
            device_name: deviceName,
            daily_limit: toLimit(dailyLimit),
            monthly_limit: toLimit(monthlyLimit)
          }] : [],
          ...deviceName2 ? [{
            _meta_type: "secondary",
            device_name: deviceName2,
            daily_limit: toLimit(secondaryDailyLimit),
            monthly_limit: toLimit(secondaryMonthlyLimit)
          }] : []
        ];
        const payloadWithColumns = {
          number: accountNumber,
          brand_id: selectedBrandId,
          number_2: secondaryAccountNumber || null,
          additional_numbers: enrichedAdditionalNumbers,
          min_amount: parseFloat(minAmount) || 1,
          max_amount: parseFloat(maxAmount) || 1e5,
          daily_limit: toLimit(dailyLimit),
          monthly_limit: toLimit(monthlyLimit),
          number_2_daily_limit: secondaryAccountNumber ? toLimit(secondaryDailyLimit) : 0,
          number_2_monthly_limit: secondaryAccountNumber ? toLimit(secondaryMonthlyLimit) : 0,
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
  const liveFor = (gw) => liveNumbers[`${gw.brand_id}|${gw.number}`] || null;
  const merchantProviders = [
    {
      id: "bkash",
      name: "bKash Merchant",
      badge: "Tokenized API Gateway",
      logoUrl: "/assets/mfs/bkash.png"
    },
    {
      id: "nagad",
      name: "Nagad Merchant",
      badge: "Direct Official PGW",
      logoUrl: "/assets/mfs/nagad.png"
    }
  ];
  const internationalProviders = [
    { id: "stripe", name: "Stripe", logoUrl: "/assets/international/stripe.png", badge: "Cards & Wallets", capability: "Hosted card checkout", gateway: true, note: "\u09B8\u09BE\u09A7\u09BE\u09B0\u09A3 international card/Wallet checkout-\u098F\u09B0 \u099C\u09A8\u09CD\u09AF \u0989\u09AA\u09AF\u09C1\u0995\u09CD\u09A4\u0964" },
    { id: "paypal", name: "PayPal", logoUrl: "/assets/international/paypal.png", badge: "Online Payments", capability: "Orders + capture checkout", gateway: true, note: "Single-merchant PayPal checkout-\u098F\u09B0 \u099C\u09A8\u09CD\u09AF \u0989\u09AA\u09AF\u09C1\u0995\u09CD\u09A4\u0964" },
    { id: "payoneer", name: "Payoneer", logoUrl: "/assets/international/payoneer.png", badge: "Approved Checkout", capability: "Payoneer Checkout", gateway: true, note: "\u09B6\u09C1\u09A7\u09C1\u09AE\u09BE\u09A4\u09CD\u09B0 Payoneer Checkout approval \u09A5\u09BE\u0995\u09BE merchant-\u098F\u09B0 \u099C\u09A8\u09CD\u09AF\u0964" },
    { id: "cryptomus", name: "Cryptomus", logoUrl: "/assets/international/cryptomus.png", badge: "Crypto Gateway", capability: "Crypto invoice checkout", gateway: true, note: "Official Merchant UUID \u0993 Payment API Key \u09A6\u09BF\u09DF\u09C7 crypto invoice \u09A4\u09C8\u09B0\u09BF \u0995\u09B0\u09C7; \u0986\u09B2\u09BE\u09A6\u09BE webhook secret \u09A8\u09C7\u0987\u0964" }
  ];
  const internationalFieldConfig = {
    stripe: [
      { label: "Environment", key: "environment", options: ["Sandbox / Test", "Live"], required: true },
      { label: "Server API Key (Restricted key recommended)", key: "serverApiKey", type: "password", placeholder: "rk_live_... or sk_live_...", required: true },
      { label: "Publishable Key (optional for hosted Checkout)", key: "publishableKey", placeholder: "pk_live_...", required: false },
      { label: "Webhook Signing Secret", key: "webhookSecret", type: "password", placeholder: "whsec_...", required: true }
    ],
    paypal: [
      { label: "Environment", key: "environment", options: ["Sandbox", "Live"], required: true },
      { label: "Client ID", key: "clientId", placeholder: "PayPal client ID", required: true },
      { label: "Client Secret", key: "clientSecret", type: "password", placeholder: "PayPal client secret", required: true },
      { label: "Webhook ID", key: "webhookId", placeholder: "PayPal webhook ID", required: true }
    ],
    payoneer: [
      { label: "Environment", key: "environment", options: ["Sandbox", "Live"], required: true },
      { label: "Checkout API Username", key: "checkoutUsername", placeholder: "Payoneer Checkout API username", required: true },
      { label: "Payment API Token", key: "paymentApiToken", type: "password", placeholder: "Payoneer Checkout payment token", required: true },
      { label: "Store Code / Division", key: "division", placeholder: "Payoneer store division code", required: true },
      { label: "Notification URL", key: "notificationUrl", type: "url", placeholder: "https://api.socialagent.site/api/webhooks/payoneer", required: false }
    ],
    cryptomus: [
      { label: "Merchant UUID", key: "merchantId", placeholder: "Cryptomus merchant UUID", required: true },
      { label: "Payment API Key (not Payout API Key)", key: "apiKey", type: "password", placeholder: "Cryptomus payment API key", required: true },
      { label: "Return URL", key: "returnUrl", type: "url", placeholder: "https://your-domain.com/payment/success", required: false }
    ]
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
      setDailyLimit("50000");
      setMonthlyLimit("300000");
      setSecondaryDailyLimit("");
      setSecondaryMonthlyLimit("");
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
            <p className="mt-1 text-xs text-cyan-300">Reminder: add Payment Amount Type, Amount Format, Fee Amount, Charge Type, Show Fee Separately, and Currency to each gateway. Reference image: Telegram Saved Messages.</p>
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
                              {isMerchant ? "Direct OTP / PIN" : (() => {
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
                              const dailyAmt = live ? Number(live.daily_amount_used) || 0 : 0;
                              const dailyAmtLimit = live ? Number(live.daily_amount_limit) || 0 : (Number(gw.daily_limit) || 0);
                              const dailyCount = live ? Number(live.daily_count_used) || 0 : 0;
                              const dailyCountLimit = live ? Number(live.daily_count_limit) || 0 : (Number(gw.daily_limit) || 0);
                              const monthlyAmt = live ? Number(live.monthly_amount_used) || 0 : 0;
                              const monthlyAmtLimit = live ? Number(live.monthly_amount_limit) || 0 : (Number(gw.monthly_limit) || 0);
                              const monthlyCount = live ? Number(live.monthly_count_used) || 0 : 0;
                              const monthlyCountLimit = live ? Number(live.monthly_count_limit) || 0 : (Number(gw.monthly_limit) || 0);
                              return (
                                <div className="space-y-0.5">
                                  <div>Daily: ৳{dailyAmt.toLocaleString()} / {dailyAmtLimit.toLocaleString()}</div>
                                  <div>Daily Count: {dailyCount} / {dailyCountLimit || "∞"}</div>
                                  <div>Monthly: ৳{monthlyAmt.toLocaleString()} / {monthlyAmtLimit.toLocaleString()}</div>
                                  <div>Monthly Count: {monthlyCount} / {monthlyCountLimit || "∞"}</div>
                                  {live ? (
                                    <div className={live.limit_reached ? "text-red-400" : "text-emerald-400"}>
                                      {live.limit_reached
                                        ? `LIMIT REACHED (${live.limit_reason || "limit"})`
                                        : `${live.active ? "ACTIVE" : "STANDBY"}: ${live.slot === 2 ? "2nd" : "1st"} number`}
                                    </div>
                                  ) : (
                                    <div className="text-slate-500">Not reported yet</div>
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
            device_name: item.device_name || "",
            daily_limit: item.daily_limit ? String(item.daily_limit) : "",
            monthly_limit: item.monthly_limit ? String(item.monthly_limit) : ""
          }
          : { number: String(item || ""), device_name: "", daily_limit: "", monthly_limit: "" }
      );
      setAdditionalNumbers(parsedAdd);
      setDailyLimit(gw.daily_limit ? String(gw.daily_limit) : "50000");
      setMonthlyLimit(gw.monthly_limit ? String(gw.monthly_limit) : "300000");
      setSecondaryDailyLimit(gw.number_2_daily_limit ? String(gw.number_2_daily_limit) : "");
      setSecondaryMonthlyLimit(gw.number_2_monthly_limit ? String(gw.number_2_monthly_limit) : "");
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
      setDailyLimit("50000");
      setMonthlyLimit("300000");
      setSecondaryDailyLimit("");
      setSecondaryMonthlyLimit("");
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
                          <div className={`h-full ${disabled || warning ? 'bg-rose-500' : 'bg-emerald-500'}`} style={{ width: `${percent}%` }} />
                        </div>
                        {disabled ? (
                          <p className="mt-2 text-[11px] text-rose-300">
                            Personal MFS স্থায়ীভাবে বন্ধ ({p.disabled_at ? String(p.disabled_at).slice(0, 10) : 'cap reached'})। Business Bangla QR ও লোকাল গেটওয়ে চালু আছে।
                          </p>
                        ) : (warning ? (
                          <p className="mt-2 text-[11px] text-amber-300">
                            ৳{warningLimit.toLocaleString('en-US')} ছাড়িয়েছে — আগেই লোকাল মার্চেন্ট গেটওয়ে কানেক্ট করুন।
                          </p>
                        ) : null)}
                      </div>
                    );
                  })()}

                  <div className="grid gap-3 lg:grid-cols-2">
                    {renderBanglaQrCard("personal_bangla_qr", "Personal Bangla QR", "Nagad / CellFin / Custom limit · 10-min number lock")}
                    {renderBanglaQrCard("business_bangla_qr", "Business Bangla QR", "Unlimited · 10-min number lock · yearly total-এ গুনবে না")}
                  </div>
                </div> : activeCategory === "Merchant" ? <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-purple-500" />
                    <h3 className="text-lg font-bold text-white">Local Gateways</h3>
                  </div>
                  
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {merchantProviders.map((provider) => <button
    key={provider.id}
    onClick={() => {
      setSelectedMerchantProvider(provider.id);
      if (selectedBrandId) {
        loadMerchantConfigForBrand(selectedBrandId, provider.id);
      }
    }}
    className={`flex flex-col items-center justify-center p-6 bg-[#0f1523] border border-slate-800/80 rounded-xl hover:border-purple-500/50 hover:bg-slate-900/60 transition-all gap-4 h-36 relative group`}
  >
                        <div className="h-10 flex items-center justify-center w-full">
                          <img src={provider.logoUrl} alt={provider.name} className="h-full max-w-[100px] object-contain" />
                        </div>
                        <div className="text-center">
                          <span className="font-bold text-slate-100 text-[15px] block">{provider.name}</span>
                          <span className="text-[11px] text-slate-400 block mt-0.5">{provider.badge}</span>
                        </div>
                      </button>)}
                  </div>
                </div> : <div className="border-t-2 border-red-600 pt-2.5 space-y-4">
                  <div className="flex items-center gap-2 px-0.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#7fd6c3]" />
                    <h3 className="text-[15px] leading-none font-bold text-slate-100">International</h3>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
                    {internationalProviders.filter((provider) => provider.id !== "cryptomus" || isAdmin).map((provider) => <button
    key={provider.id}
    onClick={() => {
      setSelectedMerchantProvider(null);
      setSelectedInternationalProvider(provider.id);
      setInternationalForm({});
    }}
    className="flex flex-col items-center justify-center px-4 py-4 bg-[#111a2e] border border-[#263653] rounded-[14px] hover:border-cyan-400/70 hover:bg-[#15213a] transition-all gap-3.5 h-[134px] relative group shadow-[0_8px_22px_rgba(2,8,23,0.16)]"
  >
                        <div className="h-11 w-full flex items-center justify-center">
                          <img
    src={provider.logoUrl}
    alt={provider.name}
    className={`max-h-10 max-w-[124px] object-contain ${""}`}
    onError={(e) => {
      e.target.src = `https://ui-avatars.com/api/?name=${provider.name}&background=1a2234&color=7fd6c3&bold=true`;
    }}
  />
                        </div>
                        <span className="font-bold text-slate-200 text-[15px] leading-none block">{provider.name}</span>
                      </button>)}
                  </div>
                </div>}
            </div> : selectedInternationalProvider ? (
    /* International Gateway UI Form - persistence will be connected separately */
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
      const webhookEndpoint = `https://api.socialagent.site/api/webhooks/${selectedInternationalProvider}`;
      return <>
                    <div className="flex items-center gap-3 mb-6">
                      <img src={provider?.logoUrl} alt={provider?.name} className="h-9 max-w-[120px] object-contain" />
                      <div>
                        <h3 className="text-xl font-bold text-white">{provider?.name} International Gateway</h3>
                        <p className="text-xs text-cyan-300 font-semibold">{provider?.capability}</p>
                      </div>
                    </div>

                    <div className={`rounded-xl border p-4 text-sm ${provider?.gateway ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-amber-500/30 bg-amber-500/10 text-amber-100"}`}>
                      <div className="font-bold mb-1">{provider?.gateway ? "Payment gateway capability" : "Not a generic payment gateway"}</div>
                      <div className="text-xs leading-5 opacity-90">{provider?.note}</div>
                    </div>

                    <div className="space-y-6">
                      <div>
                        <label className="block text-sm text-blue-400 font-medium mb-1.5">🏢 Select Brand</label>
                        <select
        value={selectedBrandId}
        onChange={(e) => setSelectedBrandId(e.target.value)}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-4 py-2.5 focus:outline-none focus:border-cyan-500 font-semibold"
      >
                          {Array.isArray(brands) && brands.map((b, idx) => <option key={brandOptionKey(b, idx)} value={brandOptionValue(b)} disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}>{brandOptionLabel(b)}</option>)}
                        </select>
                      </div>

                      <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-4">
                        <div className="text-sm font-bold text-cyan-200 mb-1">Social Agent Webhook URL — provider dashboard-এ বসাবেন</div>
                        <div className="text-xs text-cyan-100/80 mb-3">Client এই URL নিজের provider account-এর Webhooks / Callback / Notification settings-এ যোগ করবে। Client-এর নিজের webhook URL এখানে দেওয়ার দরকার নেই; provider event আগে Social Agent-তে আসবে, তারপর Social Agent client website-এ configured merchant webhook পাঠাবে।</div>
                        <code className="block rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-emerald-300 break-all">{webhookEndpoint}</code>
                        <div className="text-[11px] text-slate-400 mt-2">Provider dashboard-এ payment completed/succeeded এবং refund/failed events enable করুন। Secret/signature verification Social Agent backend-এ হবে।</div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {fields.length > 0 ? fields.map((field) => <div key={field.key} className={field.key === "callbackUrl" ? "md:col-span-2" : ""}>
                            <label className="block text-xs font-semibold text-slate-300 mb-1">{field.label} {field.required !== false ? "*" : "(optional)"}</label>
                            {field.options ? <select
        value={internationalForm[field.key] || field.options[0]}
        onChange={(e) => setInternationalForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-cyan-500"
      >
                                {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
                              </select> : <input
        type={field.type || "text"}
        value={internationalForm[field.key] || ""}
        onChange={(e) => setInternationalForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
        placeholder={field.placeholder}
        required={field.required !== false}
        className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-cyan-500 font-mono"
      />}
                          </div>) : null}
                      </div>

                      <div className="flex items-center justify-between p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl">
                        <div>
                          <div className="text-sm font-semibold text-white">Enable Gateway Status</div>
                          <div className="text-xs text-slate-400">Allow customers to use this gateway after API connection is completed</div>
                        </div>
                        <button
        type="button"
        onClick={() => setInternationalForm((prev) => ({ ...prev, active: prev.active === "false" ? "true" : "false" }))}
        className={`px-3 py-1.5 rounded-lg text-xs font-bold ${internationalForm.active !== "false" ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-slate-800 text-slate-400"}`}
      >
                          {internationalForm.active !== "false" ? "ACTIVE (ON)" : "INACTIVE (OFF)"}
                        </button>
                      </div>

                      <div className="pt-4 border-t border-slate-800 flex gap-4">
                        <button type="button" onClick={() => setSelectedInternationalProvider(null)} className="px-5 py-3 rounded-xl border border-slate-700 text-slate-300 hover:text-white hover:border-slate-500 font-bold">
                          Cancel
                        </button>
                        <button type="button" disabled={!provider?.gateway} onClick={() => showToast(provider?.gateway ? "Gateway configuration saved for preview. Backend API connection is not enabled yet." : "This provider cannot be enabled as an automated payment gateway.", provider?.gateway ? "success" : "error")} className="flex-1 bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 font-bold py-3 px-4 rounded-xl transition-colors">
                          {provider?.gateway ? "Save Gateway Configuration" : "Gateway Unavailable"}
                        </button>
                      </div>
                    </div>
                  </>;
    })()}
            </div>
  ) : selectedMerchantProvider ? (
    /* Merchant Setup Form */
    <div className="bg-[#1a2234] border border-slate-800 rounded-xl p-6 relative max-w-3xl">
              <button
      onClick={() => setSelectedMerchantProvider(null)}
      className="absolute top-4 right-4 text-slate-400 hover:text-white"
    >
                ✕
              </button>
              
              <div className="flex items-center gap-3 mb-6">
                <img
      src={selectedMerchantProvider === "bkash" ? "/assets/mfs/bkash.png" : "/assets/mfs/nagad.png"}
      alt={selectedMerchantProvider}
      className="h-8 object-contain"
    />
                <div>
                  <h3 className="text-xl font-bold text-white capitalize">
                    {selectedMerchantProvider === "bkash" ? "bKash Merchant" : "Nagad Merchant"} Gateway Setup
                  </h3>
                  <p className="text-xs text-slate-400">
                    Direct automated OTP/PIN payment processing credentials.
                  </p>
                </div>
              </div>

              <div className="space-y-6">
                {
      /* Brand Selection Dropdown (Queried from brands table for client) */
    }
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
                  <p className="text-[11px] text-slate-500 mt-1">
                    Queried from your registered brands. Credentials will be securely tied to this brand.
                  </p>
                </div>

                {
      /* Status Toggle */
    }
                <div className="flex items-center justify-between p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl">
                  <div>
                    <div className="text-sm font-semibold text-white">Enable Gateway Status</div>
                    <div className="text-xs text-slate-400">Allow customers to use this merchant gateway during checkout</div>
                  </div>
                  <button
      type="button"
      onClick={() => setMerchantActive(!merchantActive)}
      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${merchantActive ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-slate-800 text-slate-400"}`}
    >
                    {merchantActive ? "ACTIVE (ON)" : "INACTIVE (OFF)"}
                  </button>
                </div>

                {
      /* Provider-specific Credentials */
    }
                {selectedMerchantProvider === "bkash" ? <div className="pt-4 border-t border-slate-800 space-y-4">
                    <h4 className="text-blue-400 font-medium flex items-center gap-1.5">
                      <span>🔑</span> bKash Tokenized API Credentials
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">bKash App Key *</label>
                        <input
      type="text"
      value={merchantAppKey}
      onChange={(e) => setMerchantAppKey(e.target.value)}
      placeholder="e.g. 4f1a238b9c..."
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">bKash App Secret *</label>
                        <input
      type="password"
      value={merchantAppSecret}
      onChange={(e) => setMerchantAppSecret(e.target.value)}
      placeholder="••••••••••••••••"
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Username *</label>
                        <input
      type="text"
      value={merchantUsername}
      onChange={(e) => setMerchantUsername(e.target.value)}
      placeholder="sandboxTestUser / merchantUser"
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Password *</label>
                        <input
      type="password"
      value={merchantPassword}
      onChange={(e) => setMerchantPassword(e.target.value)}
      placeholder="••••••••••••"
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
    />
                      </div>
                    </div>
                  </div> : <div className="pt-4 border-t border-slate-800 space-y-4">
                    <h4 className="text-orange-400 font-medium flex items-center gap-1.5">
                      <span>🔑</span> Nagad Official PGW Credentials
                    </h4>
                    <div className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Nagad Merchant ID *</label>
                        <input
      type="text"
      value={nagadMerchantId}
      onChange={(e) => setNagadMerchantId(e.target.value)}
      placeholder="e.g. 680123456789"
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 font-mono"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Nagad PGW Public Key *</label>
                        <textarea
      rows={3}
      value={nagadPublicKey}
      onChange={(e) => setNagadPublicKey(e.target.value)}
      placeholder="MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA..."
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-blue-500 font-mono resize-none"
    />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Merchant Private Key *</label>
                        <textarea
      rows={3}
      value={nagadPrivateKey}
      onChange={(e) => setNagadPrivateKey(e.target.value)}
      placeholder="MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC..."
      className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-blue-500 font-mono resize-none"
    />
                      </div>
                    </div>
                  </div>}

                {
      /* Limits */
    }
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

                {
      /* Actions */
    }
                <div className="pt-6 border-t border-slate-800 flex gap-4">
                  {gateways.find((g) => g.provider === selectedMerchantProvider && g.brand_id === selectedBrandId && g.type === "merchant")?.id && <button
      type="button"
      onClick={() => handleDeleteMerchantGateway(selectedBrandId, selectedMerchantProvider)}
      className="bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/50 font-bold py-3 px-4 rounded-xl transition-colors flex items-center justify-center gap-2"
    >
                      <Trash2 className="w-4 h-4" /> Delete Gateway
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
            </div>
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
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Daily Limit (BDT)</label>
                          <input
    type="number"
    min="0"
    value={dailyLimit}
    onChange={(e) => setDailyLimit(e.target.value)}
    placeholder="e.g. 50000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Monthly Limit (BDT)</label>
                          <input
    type="number"
    min="0"
    value={monthlyLimit}
    onChange={(e) => setMonthlyLimit(e.target.value)}
    placeholder="e.g. 300000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                        </div>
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
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Daily Limit (BDT)</label>
                          <input
    type="number"
    min="0"
    value={secondaryDailyLimit}
    onChange={(e) => setSecondaryDailyLimit(e.target.value)}
    placeholder="e.g. 50000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Monthly Limit (BDT)</label>
                          <input
    type="number"
    min="0"
    value={secondaryMonthlyLimit}
    onChange={(e) => setSecondaryMonthlyLimit(e.target.value)}
    placeholder="e.g. 300000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                        </div>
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
      setAdditionalNumbers([...additionalNumbers, { number: "", device_name: "", daily_limit: "", monthly_limit: "" }]);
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
                          <div>
                            <label className="block text-xs text-slate-400 mb-1">Daily Limit (BDT)</label>
                            <input
    type="number"
    min="0"
    value={item.daily_limit || ""}
    onChange={(e) => {
      const newArr = [...additionalNumbers];
      newArr[idx] = { ...newArr[idx], daily_limit: e.target.value };
      setAdditionalNumbers(newArr);
    }}
    placeholder="e.g. 50000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-400 mb-1">Monthly Limit (BDT)</label>
                            <input
    type="number"
    min="0"
    value={item.monthly_limit || ""}
    onChange={(e) => {
      const newArr = [...additionalNumbers];
      newArr[idx] = { ...newArr[idx], monthly_limit: e.target.value };
      setAdditionalNumbers(newArr);
    }}
    placeholder="e.g. 300000"
    className="w-full bg-slate-900 border border-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
  />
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
