import { useState, useEffect } from "react";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import {
  Truck,
  Key,
  PackageCheck,
  Save,
  CheckCircle2,
  RefreshCw,
  ExternalLink,
  Plus,
  ShieldCheck,
  Clock,
  Zap
} from "lucide-react";
import { showToast } from "./uiBridge";
import { localDataClient as supabase } from "./uiBridge";
import { notifyMerchantWebhook } from "./uiBridge";
import { brandCodeOf, invokeCustomHostname } from "../../lib/customHostname";
import { payApi } from "../../lib/sectionApi";
import { ncSendToCourier } from "../../mysite/lib/nocodeAdmin";
import { useLanguage } from "../../context/LanguageContext.jsx";
// Courier settings/bookings + auto-courier flags: `/api/pay/*` (KV) only — no Supabase,
// no Neon. Provider credentials never come back to the browser (has_api_key only).
export default function CourierService({
  brands = [],
  user,
  sharedContext,
  selectedBrandId: sharedBrandId = "",
  setSelectedBrandId: setSharedBrandId,
}) {
  const { tGuide } = useLanguage();
  const [localBrandId, setLocalBrandId] = useState("");
  const isSharedLocked = Boolean(sharedContext?.brandId);
  const hasSharedBrandSetter = typeof setSharedBrandId === "function";
  const selectedBrandId = isSharedLocked
    ? String(sharedContext.brandId)
    : (hasSharedBrandSetter ? String(sharedBrandId || "") : localBrandId);
  const setSelectedBrandId = (next) => {
    if (isSharedLocked) return;
    const resolved = typeof next === "function" ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : "";
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId(value);
  };
  const [activeTab, setActiveTab] = useState("parcels");
  const isSharedReadOnly = Boolean(sharedContext && !sharedContext.actions.includes("edit"));
  const LIVE_PROVIDERS = ["steadfast", "pathao", "redx", "dhl", "fedex", "ups", "aramex", "custom"];
  const INTL_PROVIDERS = ["dhl", "fedex", "ups", "aramex"];
  const CUSTOM_FIELD_OPTIONS = [
    { key: "invoice_id", label: "Invoice ID", placeholder: "e.g. order.invoice_id" },
    { key: "customer_name", label: "Customer Name", placeholder: "e.g. recipient.name" },
    { key: "customer_phone", label: "Customer Phone", placeholder: "e.g. recipient.phone" },
    { key: "customer_email", label: "Customer Email", placeholder: "e.g. recipient.email" },
    { key: "delivery_address", label: "Delivery Address", placeholder: "e.g. recipient.street" },
    { key: "city", label: "City", placeholder: "e.g. recipient.city" },
    { key: "postal_code", label: "Postal Code", placeholder: "e.g. recipient.postal_code" },
    { key: "country", label: "Country (ISO-2)", placeholder: "e.g. recipient.country" },
    { key: "item_summary", label: "Item Summary", placeholder: "e.g. parcel.description" },
    { key: "order_items", label: "Order Items (Array)", placeholder: "e.g. parcel.items" },
    { key: "total_amount", label: "Total Amount", placeholder: "e.g. parcel.total_amount" },
    { key: "cod_due", label: "COD Due Amount", placeholder: "e.g. parcel.cod_amount" },
    { key: "currency", label: "Currency", placeholder: "e.g. parcel.currency" },
    { key: "weight_grams", label: "Weight (grams)", placeholder: "e.g. parcel.weight_g" },
    { key: "note", label: "Delivery Note", placeholder: "e.g. parcel.note" },
  ];
  const DEFAULT_CUSTOM_MAPPING = {
    invoice_id: "invoice_id",
    customer_name: "recipient.name",
    customer_phone: "recipient.phone",
    delivery_address: "recipient.address",
    cod_due: "cod_amount",
    weight_grams: "weight_grams",
  };
  const [courierProvider, setCourierProvider] = useState("steadfast");
  const [legacySavedProvider, setLegacySavedProvider] = useState("");
  const [sandboxMode, setSandboxMode] = useState(false);
  const [steadfastApiKey, setSteadfastApiKey] = useState("");
  const [steadfastSecretKey, setSteadfastSecretKey] = useState("");
  const [pathaoAccessToken, setPathaoAccessToken] = useState("");
  const [pathaoStoreId, setPathaoStoreId] = useState("");
  const [pathaoRecipientCity, setPathaoRecipientCity] = useState("");
  const [pathaoRecipientZone, setPathaoRecipientZone] = useState("");
  const [pathaoRecipientArea, setPathaoRecipientArea] = useState("");
  const [redxAccessToken, setRedxAccessToken] = useState("");
  const [redxDeliveryAreaId, setRedxDeliveryAreaId] = useState("");
  const [redxPickupInfo, setRedxPickupInfo] = useState("");
  // International courier credentials (write-only secrets never returned from API)
  const [dhlApiKey, setDhlApiKey] = useState("");
  const [dhlSecretKey, setDhlSecretKey] = useState("");
  const [intlAccessToken, setIntlAccessToken] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountPin, setAccountPin] = useState("");
  const [accountEntity, setAccountEntity] = useState("");
  const [accountCountryCode, setAccountCountryCode] = useState("");
  const [merchantUsername, setMerchantUsername] = useState("");
  const [merchantPassword, setMerchantPassword] = useState("");
  // Shipper address required by DHL / FedEx / UPS / Aramex
  const [shipperName, setShipperName] = useState("");
  const [shipperPhone, setShipperPhone] = useState("");
  const [shipperEmail, setShipperEmail] = useState("");
  const [shipperStreet, setShipperStreet] = useState("");
  const [shipperCity, setShipperCity] = useState("");
  const [shipperPostalCode, setShipperPostalCode] = useState("");
  const [shipperCountryCode, setShipperCountryCode] = useState("BD");
  // Universal Custom Courier state
  const [customApiEndpoint, setCustomApiEndpoint] = useState("");
  const [customHttpMethod, setCustomHttpMethod] = useState("POST");
  const [customAuthType, setCustomAuthType] = useState("bearer");
  const [customAuthHeaderName, setCustomAuthHeaderName] = useState("X-API-Key");
  const [customAuthToken, setCustomAuthToken] = useState("");
  const [customTrackingIdPath, setCustomTrackingIdPath] = useState("data.tracking_number");
  const [customFieldMapping, setCustomFieldMapping] = useState(DEFAULT_CUSTOM_MAPPING);
  const [hasStoredAccessToken, setHasStoredAccessToken] = useState(false);
  const [hasStoredApiKey, setHasStoredApiKey] = useState(false);
  const [hasStoredSecretKey, setHasStoredSecretKey] = useState(false);
  const [hasStoredAuthToken, setHasStoredAuthToken] = useState(false);
  const [hasStoredAccountPin, setHasStoredAccountPin] = useState(false);
  const [hasStoredMerchantPassword, setHasStoredMerchantPassword] = useState(false);
  const [customCourierEndpoint, setCustomCourierEndpoint] = useState("");
  const [autoCourierOnAdvance, setAutoCourierOnAdvance] = useState(true);
  const [autoCourierOnFullCod, setAutoCourierOnFullCod] = useState(false);
  const [savingKeys, setSavingKeys] = useState(false);
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [recipientCity, setRecipientCity] = useState("");
  const [recipientPostalCode, setRecipientPostalCode] = useState("");
  const [recipientCountry, setRecipientCountry] = useState("");
  const [codAmount, setCodAmount] = useState("");
  const [parcelWeight, setParcelWeight] = useState("1");
  const [bookingLoading, setBookingLoading] = useState(false);
  const [parcels, setParcels] = useState([]);
  const [loadingParcels, setLoadingParcels] = useState(false);
  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) {
      setSelectedBrandId(nextBrandId);
    }
  }, [brands, selectedBrandId, isSharedLocked, sharedContext?.brandId]);
  useEffect(() => {
    if (!selectedBrandId) return;
    const currentBrand = brands.find((b) => b.id === selectedBrandId);
    if (currentBrand) {
      if (typeof currentBrand.auto_courier_on_full_cod === "boolean") {
        setAutoCourierOnFullCod(currentBrand.auto_courier_on_full_cod);
      }
      if (typeof currentBrand.auto_courier_on_advance === "boolean") {
        setAutoCourierOnAdvance(currentBrand.auto_courier_on_advance);
      }
    }
    fetchParcels();
    loadCourierSettings();
  }, [selectedBrandId, brands, sharedContext?.clientId, sharedContext?.brandId]);
  const verifySharedAccess = async (action) => {
    if (!sharedContext) return;
    if (!["courier_service", "*"].includes(sharedContext.pageKey)) {
      throw new Error("This shared access grant is not valid for Courier Service.");
    }
    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (!authUser) throw new Error("Authentication required.");
    const { data: allowed, error } = await supabase.rpc("has_dashboard_page_access", {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: "courier_service",
      p_action: action
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Courier Service was not verified.`);
  };
  const loadCourierSettings = async () => {
    if (!selectedBrandId) return;
    try {
      await verifySharedAccess("view");
      const brandId = sharedContext?.brandId || selectedBrandId;
      const localBrand = brands.find((b) => b.id === brandId);
      if (localBrand) {
        if (typeof localBrand.auto_courier_on_full_cod === "boolean") setAutoCourierOnFullCod(localBrand.auto_courier_on_full_cod);
        if (typeof localBrand.auto_courier_on_advance === "boolean") setAutoCourierOnAdvance(localBrand.auto_courier_on_advance);
      }
      const settings = await payApi.getCourierSettings(brandId);
      if (settings) {
        const provider = String(settings.provider || "steadfast").toLowerCase();
        const config = settings.config || {};
        if (LIVE_PROVIDERS.includes(provider)) {
          setCourierProvider(provider);
          setLegacySavedProvider("");
        } else {
          setLegacySavedProvider(provider);
          setCourierProvider("steadfast");
        }
        setCustomCourierEndpoint(settings.api_endpoint || "");
        setSandboxMode(Boolean(settings.sandbox ?? config.sandbox));
        // Stored secrets are never returned; leaving a field blank keeps the saved value.
        setSteadfastApiKey("");
        setSteadfastSecretKey("");
        setPathaoAccessToken("");
        setRedxAccessToken("");
        setDhlApiKey("");
        setDhlSecretKey("");
        setIntlAccessToken("");
        setAccountPin("");
        setMerchantPassword("");
        setCustomAuthToken("");
        setHasStoredApiKey(Boolean(settings.has_api_key));
        setHasStoredSecretKey(Boolean(settings.has_secret_key));
        setHasStoredAccessToken(Boolean(settings.has_access_token));
        setHasStoredAuthToken(Boolean(settings.has_auth_token));
        setHasStoredAccountPin(Boolean(settings.has_account_pin));
        setHasStoredMerchantPassword(Boolean(settings.has_merchant_password));
        setPathaoStoreId(config.pathao_store_id || config.store_id || "");
        setPathaoRecipientCity(config.pathao_recipient_city || "");
        setPathaoRecipientZone(config.pathao_recipient_zone || "");
        setPathaoRecipientArea(config.pathao_recipient_area || "");
        setRedxDeliveryAreaId(config.delivery_area_id || config.redx_delivery_area_id || "");
        setRedxPickupInfo(config.redx_pickup_info || "");
        // International non-secret config
        setAccountNumber(config.account_number || "");
        setAccountEntity(config.account_entity || "");
        setAccountCountryCode(config.account_country_code || "");
        setMerchantUsername(config.merchant_username || "");
        setShipperName(config.shipper_name || "");
        setShipperPhone(config.shipper_phone || "");
        setShipperEmail(config.shipper_email || "");
        setShipperStreet(config.shipper_street || "");
        setShipperCity(config.shipper_city || "");
        setShipperPostalCode(config.shipper_postal_code || "");
        setShipperCountryCode(config.shipper_country_code || "BD");
        // Custom Courier non-secret config
        setCustomApiEndpoint(settings.api_endpoint || config.api_endpoint || "");
        setCustomHttpMethod(config.http_method || "POST");
        setCustomAuthType(config.auth_type || "bearer");
        setCustomAuthHeaderName(config.auth_header_name || "X-API-Key");
        setCustomTrackingIdPath(config.tracking_id_path ?? "data.tracking_number");
        if (config.field_mapping && typeof config.field_mapping === "object" && Object.keys(config.field_mapping).length > 0) {
          setCustomFieldMapping(config.field_mapping);
        }
        if (typeof settings.auto_courier_on_full_cod === "boolean") setAutoCourierOnFullCod(settings.auto_courier_on_full_cod);
        if (typeof settings.auto_courier_on_advance === "boolean") setAutoCourierOnAdvance(settings.auto_courier_on_advance);
      }
    } catch (err) {
      console.error("Courier settings load error:", err);
      showToast(err?.message || "Failed to load courier settings.", "error");
    }
  };
  const fetchParcels = async () => {
    if (!selectedBrandId) return;
    setLoadingParcels(true);
    try {
      await verifySharedAccess("view");
      const brandId = sharedContext?.brandId || selectedBrandId;
      const data = await payApi.listCourierBookings(brandId);
      const combinedMap = /* @__PURE__ */ new Map();
      (data.rows || []).forEach((b) => {
        combinedMap.set(b.consignment_id || b.id, b);
      });
      (data.invoices || []).forEach((inv) => {
        const key = inv.consignment_id || inv.id;
        if (!combinedMap.has(key)) {
          combinedMap.set(key, {
            id: inv.id,
            consignment_id: inv.consignment_id || `COD-${inv.id.slice(0, 8)}`,
            courier: inv.courier_name || "Pending Booking",
            recipient_name: inv.customer_name || "Customer",
            recipient_phone: inv.customer_phone || inv.sender_number || "",
            recipient_address: inv.customer_address || "Address in Invoice",
            cod_amount: inv.amount || 0,
            advance_paid: inv.advance_amount || 0,
            status: inv.consignment_id ? inv.courier_status || "in_transit" : "pending_call",
            tracking_url: inv.tracking_url || "#",
            is_invoice_order: true
          });
        }
      });
      setParcels(Array.from(combinedMap.values()));
    } catch (e) {
      console.warn("Error fetching parcels:", e);
      showToast(e?.message || "Failed to load courier parcels.", "error");
    } finally {
      setLoadingParcels(false);
    }
  };
  const handleSaveKeys = async (e) => {
    e.preventDefault();
    if (!selectedBrandId) return;
    if (isSharedReadOnly) {
      showToast("This shared Courier Service page is view-only.", "error");
      return;
    }
    setSavingKeys(true);
    try {
      await verifySharedAccess("edit");
      const currentBrand = brands.find((b) => b.id === selectedBrandId);
      const brandId = sharedContext?.brandId || selectedBrandId;
      // Brand-level auto-courier flags live in BRAND_KV (via `/api/pay/write/brand-settings`).
      await payApi.saveBrandSettings(brandId, {
        auto_courier_on_full_cod: autoCourierOnFullCod,
        auto_courier_on_advance: autoCourierOnAdvance,
      });
      if (!sharedContext) {
        await payApi.saveNotifications(brandId, {
          auto_courier_advance: autoCourierOnAdvance,
          auto_courier_cod: autoCourierOnFullCod,
        });
      }
      if (!LIVE_PROVIDERS.includes(courierProvider)) {
        throw new Error("Please select an active courier provider.");
      }
      if (courierProvider === "custom") {
        const trimmedUrl = customApiEndpoint.trim();
        if (!/^https:\/\//i.test(trimmedUrl)) {
          throw new Error("Custom Courier API endpoint must be a valid HTTPS URL.");
        }
        const activeMappings = Object.values(customFieldMapping || {}).filter((v) => String(v || "").trim());
        if (!activeMappings.length) {
          throw new Error("Please map at least one invoice field to a target JSON key.");
        }
        if ((customAuthType === "api_key_header" || customAuthType === "custom_header") && !customAuthHeaderName.trim()) {
          throw new Error("Please enter an authentication header name.");
        }
      }

      const resolvedAccessToken = courierProvider === "pathao"
        ? pathaoAccessToken.trim()
        : courierProvider === "redx"
          ? redxAccessToken.trim()
          : (courierProvider === "fedex" || courierProvider === "ups" ? intlAccessToken.trim() : "");

      const resolvedApiKey = courierProvider === "steadfast"
        ? steadfastApiKey.trim()
        : (courierProvider === "dhl" ? dhlApiKey.trim() : "");
      const resolvedSecretKey = courierProvider === "steadfast"
        ? steadfastSecretKey.trim()
        : (courierProvider === "dhl" ? dhlSecretKey.trim() : "");

      const resolvedEndpoint = courierProvider === "steadfast"
        ? (customCourierEndpoint.trim() || "https://portal.packzy.com/api/v1/create_order")
        : courierProvider === "pathao"
          ? "https://api-hermes.pathao.com/aladdin/api/v1/orders"
          : courierProvider === "redx"
            ? "https://openapi.redx.com.bd/v1.0.0-beta/parcel"
            : courierProvider === "dhl"
              ? (sandboxMode ? "https://express.api.dhl.com/mydhlapi/test/shipments" : "https://express.api.dhl.com/mydhlapi/shipments")
              : courierProvider === "fedex"
                ? (sandboxMode ? "https://apis-sandbox.fedex.com/ship/v1/shipments" : "https://apis.fedex.com/ship/v1/shipments")
                : courierProvider === "ups"
                  ? (sandboxMode ? "https://wwwcie.ups.com/api/shipments/v2403/ship" : "https://onlinetools.ups.com/api/shipments/v2403/ship")
                  : courierProvider === "aramex"
                    ? (sandboxMode ? "https://ws.dev.aramex.net/ShippingAPI.V2/Shipping/Service_1_0.svc/json/CreateShipments" : "https://ws.aramex.net/ShippingAPI.V2/Shipping/Service_1_0.svc/json/CreateShipments")
                    : customApiEndpoint.trim();

      const cleanedMapping = {};
      for (const opt of CUSTOM_FIELD_OPTIONS) {
        const val = String(customFieldMapping[opt.key] || "").trim();
        if (val) cleanedMapping[opt.key] = val;
      }

      await payApi.saveCourierSettings({
        brand_id: brandId,
        provider: courierProvider,
        sandbox: sandboxMode,
        api_endpoint: resolvedEndpoint,
        api_key: resolvedApiKey,
        secret_key: resolvedSecretKey,
        access_token: resolvedAccessToken,
        store_id: courierProvider === "pathao" ? pathaoStoreId.trim() : "",
        delivery_area_id: courierProvider === "redx" ? redxDeliveryAreaId.trim() : "",
        account_number: accountNumber.trim(),
        account_pin: courierProvider === "aramex" ? accountPin.trim() : "",
        account_entity: accountEntity.trim(),
        account_country_code: accountCountryCode.trim().toUpperCase(),
        merchant_username: merchantUsername.trim(),
        merchant_password: courierProvider === "aramex" ? merchantPassword.trim() : "",
        shipper_name: shipperName.trim(),
        shipper_phone: shipperPhone.trim(),
        shipper_email: shipperEmail.trim(),
        shipper_street: shipperStreet.trim(),
        shipper_city: shipperCity.trim(),
        shipper_postal_code: shipperPostalCode.trim(),
        shipper_country_code: shipperCountryCode.trim().toUpperCase(),
        http_method: customHttpMethod,
        auth_type: customAuthType,
        auth_header_name: customAuthHeaderName.trim(),
        auth_token: courierProvider === "custom" ? customAuthToken.trim() : "",
        tracking_id_path: customTrackingIdPath.trim(),
        field_mapping: cleanedMapping,
        auto_courier_on_full_cod: autoCourierOnFullCod,
        auto_courier_on_advance: autoCourierOnAdvance,
        config: {
          provider: courierProvider,
          sandbox: sandboxMode,
          pathao_store_id: pathaoStoreId.trim(),
          pathao_recipient_city: pathaoRecipientCity.trim(),
          pathao_recipient_zone: pathaoRecipientZone.trim(),
          pathao_recipient_area: pathaoRecipientArea.trim(),
          delivery_area_id: redxDeliveryAreaId.trim(),
          redx_pickup_info: redxPickupInfo.trim(),
          account_number: accountNumber.trim(),
          account_entity: accountEntity.trim(),
          account_country_code: accountCountryCode.trim().toUpperCase(),
          merchant_username: merchantUsername.trim(),
          shipper_name: shipperName.trim(),
          shipper_phone: shipperPhone.trim(),
          shipper_email: shipperEmail.trim(),
          shipper_street: shipperStreet.trim(),
          shipper_city: shipperCity.trim(),
          shipper_postal_code: shipperPostalCode.trim(),
          shipper_country_code: shipperCountryCode.trim().toUpperCase(),
          api_endpoint: courierProvider === "custom" ? customApiEndpoint.trim() : resolvedEndpoint,
          http_method: customHttpMethod,
          auth_type: customAuthType,
          auth_header_name: customAuthHeaderName.trim(),
          tracking_id_path: customTrackingIdPath.trim(),
          field_mapping: cleanedMapping,
        }
      });
      setLegacySavedProvider("");
      if (resolvedApiKey) setHasStoredApiKey(true);
      if (resolvedSecretKey) setHasStoredSecretKey(true);
      if (resolvedAccessToken) setHasStoredAccessToken(true);
      if (courierProvider === "aramex" && accountPin.trim()) setHasStoredAccountPin(true);
      if (courierProvider === "aramex" && merchantPassword.trim()) setHasStoredMerchantPassword(true);
      if (courierProvider === "custom" && customAuthToken.trim()) setHasStoredAuthToken(true);
      setSteadfastApiKey("");
      setSteadfastSecretKey("");
      setPathaoAccessToken("");
      setRedxAccessToken("");
      setDhlApiKey("");
      setDhlSecretKey("");
      setIntlAccessToken("");
      setAccountPin("");
      setMerchantPassword("");
      setCustomAuthToken("");
      if (currentBrand) {
        currentBrand.auto_courier_on_full_cod = autoCourierOnFullCod;
      }
      if (!sharedContext) {
        notifyMerchantWebhook(selectedBrandId, "brand.settings_updated", {
          brand_id: selectedBrandId,
          auto_courier_on_full_cod: autoCourierOnFullCod,
          personal_api_active: currentBrand?.personal_api ?? true,
          merchant_api_active: currentBrand?.merchant_api ?? false
        });
        invokeCustomHostname({
          action: "sync_brand",
          brand_unique_code: brandCodeOf(currentBrand, selectedBrandId)
        }).catch((err) => console.warn("Worker KV sync error:", err));
        showToast("Courier automation settings saved & real-time webhook dispatched!", "success");
      } else {
        showToast("Courier automation settings saved. External webhook sync is disabled in shared mode.", "success");
      }
    } catch (err) {
      console.error(err);
      showToast("Failed to save settings: " + (err.message || ""), "error");
    } finally {
      setSavingKeys(false);
    }
  };
  const handleBookParcel = async (e) => {
    e.preventDefault();
    if (!recipientName || !recipientPhone || !recipientAddress) {
      showToast("Please fill in recipient details", "error");
      return;
    }
    if (isSharedReadOnly) {
      showToast("This shared Courier Service page is view-only.", "error");
      return;
    }
    setBookingLoading(true);
    try {
      await verifySharedAccess("edit");
      const ownerId = sharedContext?.clientId || user?.id;
      const brandId = sharedContext?.brandId || selectedBrandId;
      const currentBrand = brands.find((b) => b.id === brandId);

      // Real courier API only: the No-Code Middle Worker holds the provider credentials and
      // returns the provider's own tracking code. No fake SF-/PTH-/RED- ids are generated.
      const booking = await ncSendToCourier(
        {
          brand_unique_code: brandCodeOf(currentBrand, brandId),
          subdomain: currentBrand?.subdomain || null,
          domain: currentBrand?.domain || null,
          site_type: currentBrand?.site_type || null,
        },
        {
          order_id: `manual-${Date.now()}`,
          recipient_name: recipientName,
          recipient_phone: recipientPhone,
          ...(recipientEmail.trim() ? { customer_email: recipientEmail.trim() } : {}),
          recipient_address: recipientAddress,
          ...(recipientCity.trim() ? { recipient_city: recipientCity.trim() } : {}),
          ...(recipientPostalCode.trim() ? { recipient_postal_code: recipientPostalCode.trim() } : {}),
          ...(recipientCountry.trim() ? { recipient_country: recipientCountry.trim().toUpperCase() } : {}),
          cod_amount: parseFloat(codAmount) || 0,
          declared_value: parseFloat(codAmount) || 0,
          weight: parseFloat(parcelWeight) || 0.5,
        },
      );
      if (!booking.ok) {
        const missing = Array.isArray(booking.data?.missing) && booking.data.missing.length
          ? ` Missing: ${booking.data.missing.join(", ")}.`
          : "";
        throw new Error(
          (booking.data?.message || booking.data?.error || "The courier API rejected this parcel.") + missing,
        );
      }
      const COURIER_LABELS = {
        steadfast: "Steadfast",
        pathao: "Pathao",
        redx: "RedX",
        dhl: "DHL Express",
        fedex: "FedEx",
        ups: "UPS",
        aramex: "Aramex",
        custom: "Custom Courier",
      };
      const courierName = COURIER_LABELS[booking.data.provider] || "Steadfast";
      const newBookingRecord = {
        brand_id: brandId,
        provider: courierName,
        consignment_id: booking.data.tracking_code || "",
        recipient_name: recipientName,
        recipient_phone: recipientPhone,
        recipient_address: recipientAddress,
        cod_amount: parseFloat(codAmount) || 0,
        advance_paid: 0,
        status: "in_transit",
        tracking_url: booking.data.tracking_url || ""
      };
      const data = await payApi.saveCourierBooking(newBookingRecord);
      if (!data) throw new Error("The courier booking was not returned by the Worker.");
      setParcels((prev) => [data, ...prev]);
      setShowBookingModal(false);
      setRecipientName("");
      setRecipientPhone("");
      setRecipientEmail("");
      setRecipientAddress("");
      setRecipientCity("");
      setRecipientPostalCode("");
      setRecipientCountry("");
      setCodAmount("");
      showToast(`Parcel booked successfully! Consignment: ${booking.data.tracking_code}`, "success");
    } catch (err) {
      console.error(err);
      showToast("Error booking parcel: " + err.message, "error");
    } finally {
      setBookingLoading(false);
    }
  };
  return <div className="max-w-6xl space-y-6">
      {
    /* Header */
  }
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Truck className="w-6 h-6 text-emerald-400" />
            Courier Service & Fulfillment
          </h2>
          <p className="text-slate-400 text-sm mt-1">
            {tGuide(
              'Steadfast, Pathao, RedX, আন্তর্জাতিক কুরিয়ার (DHL/FedEx/UPS/Aramex) অথবা আপনার নিজস্ব Custom Courier API-এর মাধ্যমে পার্সেল বুক করুন।',
              'Book delivery parcels via Steadfast, Pathao, RedX, global couriers (DHL, FedEx, UPS, Aramex), or your own Custom Courier API.',
            )}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {brands && brands.length > 1 && <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl">
              <span className="text-xs text-slate-400">Brand:</span>
              <select
    value={selectedBrandId}
    onChange={(e) => setSelectedBrandId(e.target.value)}
    className="bg-transparent text-sm text-white font-medium focus:outline-none cursor-pointer"
  >
                {brands.map((b, idx) => <option
                    key={brandOptionKey(b, idx)}
                    value={brandOptionValue(b)}
                    disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                    className="bg-slate-900 text-white"
                  >
                    {brandOptionLabel(b)}
                  </option>)}
              </select>
            </div>}

          <button
    disabled={isSharedReadOnly}
    onClick={() => setShowBookingModal(true)}
    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all flex items-center gap-1.5 shadow-lg shadow-emerald-500/10 shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
  >
            <Plus className="w-4 h-4" />
            Book New Parcel
          </button>
        </div>
      </div>

      {
    /* Tabs */
  }
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
        <button
    onClick={() => setActiveTab("parcels")}
    className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors flex items-center gap-2 ${activeTab === "parcels" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30" : "text-slate-400 hover:text-white hover:bg-slate-900"}`}
  >
          <PackageCheck className="w-4 h-4" />
          Parcels & Tracking ({parcels.length})
        </button>
        <button
    onClick={() => setActiveTab("settings")}
    className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors flex items-center gap-2 ${activeTab === "settings" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30" : "text-slate-400 hover:text-white hover:bg-slate-900"}`}
  >
          <Key className="w-4 h-4" />
          Courier API Settings
        </button>
      </div>

      {
    /* Tab Content: Parcels */
  }
      {activeTab === "parcels" && <div className="space-y-4">
          {
    /* Volume settlement info banner */
  }
          <div className="p-4 bg-slate-900/40 border border-slate-800 rounded-2xl flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-bold text-white block mb-0.5">Parcel Tracking &amp; Status:</span>
              Track booked parcels directly using the courier tracking link below. Automated courier delivery webhook sync is coming soon — confirm final delivery status inside your courier portal before manual settlement.
            </div>
          </div>

          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
            {loadingParcels ? <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center gap-2">
                <RefreshCw className="w-6 h-6 animate-spin text-emerald-400" />
                <span className="text-xs">Loading parcels from database...</span>
              </div> : parcels.length === 0 ? <div className="p-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto text-emerald-400">
                  <Truck className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-semibold text-white">No Courier Bookings Found</h4>
                <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                  You haven't booked any parcels yet for this brand. Click <strong>"Book New Parcel"</strong> above to dispatch orders manually, or enable automatic courier booking in Settings.
                </p>
                <button
    type="button"
    disabled={isSharedReadOnly}
    onClick={() => setShowBookingModal(true)}
    className="px-4 py-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
  >
                  <Plus className="w-3.5 h-3.5" /> Book First Parcel
                </button>
              </div> : <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 bg-slate-950/50">
                      <th className="p-4 font-semibold">Consignment ID</th>
                      <th className="p-4 font-semibold">Courier</th>
                      <th className="p-4 font-semibold">Recipient</th>
                      <th className="p-4 font-semibold">COD Amount</th>
                      <th className="p-4 font-semibold">Advance Status</th>
                      <th className="p-4 font-semibold">Delivery Status</th>
                      <th className="p-4 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-300">
                    {parcels.map((parcel) => {
    const consId = parcel.consignment_id || parcel.consignmentId || "N/A";
    const courierName = parcel.courier || "Steadfast";
    const recName = parcel.recipient_name || parcel.recipient || "Customer";
    const recPhone = parcel.recipient_phone || parcel.phone || "";
    const cod = parcel.cod_amount ?? parcel.codAmount ?? 0;
    const adv = parcel.advance_paid ?? parcel.advancePaid ?? 0;
    const isDelivered = (parcel.status || "").toLowerCase() === "delivered";
    const track = parcel.tracking_url || parcel.trackingUrl || "#";
    return <tr key={parcel.id || consId} className="hover:bg-slate-800/30 transition-colors">
                          <td className="p-4">
                            <span className="font-mono text-white font-bold block">{consId}</span>
                            <span className="text-[11px] text-slate-500">{parcel.id || ""}</span>
                          </td>
                          <td className="p-4">
                            <span className="inline-flex items-center gap-1 font-medium text-slate-200">
                              {courierName}
                            </span>
                          </td>
                          <td className="p-4">
                            <span className="text-white font-medium block">{recName}</span>
                            <span className="text-[11px] text-slate-500 font-mono">{recPhone}</span>
                          </td>
                          <td className="p-4">
                            <span className="font-bold text-white font-mono">৳{cod}</span>
                          </td>
                          <td className="p-4">
                            <span className="text-emerald-400 font-semibold font-mono text-[11px]">
                              ৳{adv} Settled
                            </span>
                          </td>
                          <td className="p-4">
                            {isDelivered ? <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                                <CheckCircle2 className="w-3 h-3" /> Delivered
                              </span> : parcel.status === "pending_call" ? <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                                📞 Call & Confirm COD
                              </span> : <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20">
                                <Clock className="w-3 h-3" /> In Transit
                              </span>}
                          </td>
                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {recPhone && <a
      href={`tel:${recPhone}`}
      className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300 font-semibold px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/20 transition-colors"
      title="Call Customer"
    >
                                  📞 Call
                                </a>}
                              {parcel.status === "pending_call" ? <button
      type="button"
      disabled={isSharedReadOnly}
      onClick={() => {
        setRecipientName(recName);
        setRecipientPhone(recPhone);
        setRecipientAddress(parcel.recipient_address || "");
        setCodAmount(String(cod));
        setShowBookingModal(true);
      }}
      className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    >
                                  🚚 Book Courier
                                </button> : track !== "#" && <a
      href={track}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 font-semibold px-3 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 transition-colors"
    >
                                  Track <ExternalLink className="w-3 h-3" />
                                </a>}
                            </div>
                          </td>
                        </tr>;
  })}
                  </tbody>
                </table>
              </div>}
          </div>
        </div>}

      {
    /* Tab Content: Settings */
  }
      {activeTab === "settings" && <form onSubmit={handleSaveKeys} className="space-y-6">
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-5">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Key className="w-4 h-4 text-emerald-400" />
              Courier API Credentials
            </h3>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Default Courier Provider</label>
              <select
    value={courierProvider}
    onChange={(e) => setCourierProvider(e.target.value)}
    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none cursor-pointer"
  >
                <optgroup label="🇧🇩 Live Couriers (Bangladesh)">
                  <option value="steadfast">Steadfast Courier (Recommended)</option>
                  <option value="pathao">Pathao Courier</option>
                  <option value="redx">RedX Courier</option>
                </optgroup>
                <optgroup label="🌍 Global / International Couriers">
                  <option value="dhl">DHL Express Worldwide</option>
                  <option value="fedex">FedEx International</option>
                  <option value="ups">UPS Worldwide</option>
                  <option value="aramex">Aramex Global Delivery</option>
                </optgroup>
                <optgroup label="🔌 Universal Custom API">
                  <option value="custom">Custom Courier (HTTPS JSON + Field Mapping)</option>
                </optgroup>
                <optgroup label="⏳ Coming Soon (Not Yet Active)">
                  <option value="paperfly" disabled>Paperfly Courier — Coming Soon</option>
                  <option value="ecourier" disabled>eCourier — Coming Soon</option>
                </optgroup>
              </select>
              {legacySavedProvider && (
                <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  Previously saved provider <strong className="uppercase">{legacySavedProvider}</strong> is not yet active for live auto-booking (your existing saved record is untouched). Select a live courier above to enable booking.
                </p>
              )}
            </div>

            {courierProvider === "steadfast" && <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">1. Steadfast API Endpoint</label>
                  <input
    type="text"
    value={customCourierEndpoint || "https://portal.packzy.com/api/v1/create_order"}
    onChange={(e) => setCustomCourierEndpoint(e.target.value)}
    placeholder="https://portal.packzy.com/api/v1/create_order"
    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    2. Steadfast API Key {hasStoredApiKey && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                  </label>
                  <input
    type="password"
    value={steadfastApiKey}
    onChange={(e) => setSteadfastApiKey(e.target.value)}
    placeholder={hasStoredApiKey ? "Leave blank to keep saved key" : "Enter Steadfast API Key"}
    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    3. Steadfast Secret Key {hasStoredSecretKey && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                  </label>
                  <input
    type="password"
    value={steadfastSecretKey}
    onChange={(e) => setSteadfastSecretKey(e.target.value)}
    placeholder={hasStoredSecretKey ? "Leave blank to keep saved secret" : "Enter Steadfast Secret Key"}
    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
  />
                </div>
              </div>}

            {courierProvider === "pathao" && <div className="space-y-4 pt-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Pathao Access Token {hasStoredAccessToken && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                    </label>
                    <input
      type="password"
      value={pathaoAccessToken}
      onChange={(e) => setPathaoAccessToken(e.target.value)}
      placeholder={hasStoredAccessToken ? "Leave blank to keep saved token" : "Bearer access token from Pathao Merchant"}
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">Pathao Store ID</label>
                    <input
      type="text"
      value={pathaoStoreId}
      onChange={(e) => setPathaoStoreId(e.target.value)}
      placeholder="e.g. 12345"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Recipient City ID <span className="font-normal text-slate-500">(Optional)</span></label>
                    <input
      type="text"
      value={pathaoRecipientCity}
      onChange={(e) => setPathaoRecipientCity(e.target.value)}
      placeholder="e.g. 1 (Dhaka)"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Recipient Zone ID <span className="font-normal text-slate-500">(Optional)</span></label>
                    <input
      type="text"
      value={pathaoRecipientZone}
      onChange={(e) => setPathaoRecipientZone(e.target.value)}
      placeholder="Optional zone ID"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Recipient Area ID <span className="font-normal text-slate-500">(Optional)</span></label>
                    <input
      type="text"
      value={pathaoRecipientArea}
      onChange={(e) => setPathaoRecipientArea(e.target.value)}
      placeholder="Optional area ID"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Uses Pathao Aladdin API (<span className="font-mono">https://api-hermes.pathao.com/aladdin/api/v1/orders</span>). Copy a valid Access Token and Store ID from your Pathao Merchant Developer panel.
                </p>
              </div>}

            {courierProvider === "redx" && <div className="space-y-4 pt-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      RedX Access Token {hasStoredAccessToken && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                    </label>
                    <input
      type="password"
      value={redxAccessToken}
      onChange={(e) => setRedxAccessToken(e.target.value)}
      placeholder={hasStoredAccessToken ? "Leave blank to keep saved token" : "RedX API access token"}
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">Delivery Area ID</label>
                    <input
      type="text"
      value={redxDeliveryAreaId}
      onChange={(e) => setRedxDeliveryAreaId(e.target.value)}
      placeholder="e.g. 1"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Pickup / Store Note <span className="font-normal text-slate-500">(Optional)</span></label>
                    <input
      type="text"
      value={redxPickupInfo}
      onChange={(e) => setRedxPickupInfo(e.target.value)}
      placeholder="Optional pickup store label"
      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Uses RedX OpenAPI (<span className="font-mono">https://openapi.redx.com.bd/v1.0.0-beta/parcel</span>). Sends <span className="font-mono">API-ACCESS-TOKEN: Bearer ...</span> automatically and converts parcel weight to grams (default 500 g).
                </p>
              </div>}

            {INTL_PROVIDERS.includes(courierProvider) && <div className="space-y-5 pt-2">
                <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                  <div>
                    <span className="text-xs font-bold text-white block">Environment Mode</span>
                    <span className="text-[11px] text-slate-400">
                      {tGuide(
                        'টেস্ট করার জন্য Sandbox এবং রিয়েল শিপমেন্টের জন্য Live সিলেক্ট করুন।',
                        'Use Sandbox for test shipments and Live for real international pickups.',
                      )}
                    </span>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setSandboxMode(false)}
                      className={`px-3 py-1 rounded-md font-semibold transition-colors ${!sandboxMode ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-white"}`}
                    >
                      Live
                    </button>
                    <button
                      type="button"
                      onClick={() => setSandboxMode(true)}
                      className={`px-3 py-1 rounded-md font-semibold transition-colors ${sandboxMode ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"}`}
                    >
                      Sandbox
                    </button>
                  </div>
                </div>

                {courierProvider === "dhl" && <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        DHL API Key {hasStoredApiKey && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                      </label>
                      <input
                        type="password"
                        value={dhlApiKey}
                        onChange={(e) => setDhlApiKey(e.target.value)}
                        placeholder={hasStoredApiKey ? "Leave blank to keep saved" : "MyDHL API Key"}
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        DHL API Secret {hasStoredSecretKey && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                      </label>
                      <input
                        type="password"
                        value={dhlSecretKey}
                        onChange={(e) => setDhlSecretKey(e.target.value)}
                        placeholder={hasStoredSecretKey ? "Leave blank to keep saved" : "MyDHL API Secret"}
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">DHL Account Number</label>
                      <input
                        type="text"
                        value={accountNumber}
                        onChange={(e) => setAccountNumber(e.target.value)}
                        placeholder="e.g. 123456789"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                  </div>}

                {(courierProvider === "fedex" || courierProvider === "ups") && <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        {courierProvider.toUpperCase()} OAuth Access Token {hasStoredAccessToken && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                      </label>
                      <input
                        type="password"
                        value={intlAccessToken}
                        onChange={(e) => setIntlAccessToken(e.target.value)}
                        placeholder={hasStoredAccessToken ? "Leave blank to keep saved token" : `${courierProvider.toUpperCase()} Bearer token`}
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        {courierProvider === "ups" ? "UPS Shipper Account Number" : "FedEx Account Number"}
                      </label>
                      <input
                        type="text"
                        value={accountNumber}
                        onChange={(e) => setAccountNumber(e.target.value)}
                        placeholder="Account number"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                  </div>}

                {courierProvider === "aramex" && <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Aramex Username</label>
                      <input
                        type="text"
                        value={merchantUsername}
                        onChange={(e) => setMerchantUsername(e.target.value)}
                        placeholder="user@domain.com"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Aramex Password {hasStoredMerchantPassword && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                      </label>
                      <input
                        type="password"
                        value={merchantPassword}
                        onChange={(e) => setMerchantPassword(e.target.value)}
                        placeholder={hasStoredMerchantPassword ? "Leave blank to keep saved" : "Aramex password"}
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Account Number</label>
                      <input
                        type="text"
                        value={accountNumber}
                        onChange={(e) => setAccountNumber(e.target.value)}
                        placeholder="e.g. 20016"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Account PIN {hasStoredAccountPin && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                      </label>
                      <input
                        type="password"
                        value={accountPin}
                        onChange={(e) => setAccountPin(e.target.value)}
                        placeholder={hasStoredAccountPin ? "Leave blank to keep saved" : "Account PIN"}
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Account Entity</label>
                      <input
                        type="text"
                        value={accountEntity}
                        onChange={(e) => setAccountEntity(e.target.value)}
                        placeholder="e.g. DAC or DXB"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono uppercase focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Account Country (ISO-2)</label>
                      <input
                        type="text"
                        maxLength={2}
                        value={accountCountryCode}
                        onChange={(e) => setAccountCountryCode(e.target.value.toUpperCase())}
                        placeholder="e.g. BD or AE"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono uppercase focus:outline-none"
                      />
                    </div>
                  </div>}

                <div className="p-4 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-3">
                  <div>
                    <h4 className="text-xs font-bold text-white">Shipper / Origin Address (Required for International Booking)</h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {tGuide(
                        'DHL, FedEx, UPS এবং Aramex প্রতিটি শিপমেন্টে প্রেরকের নাম, ফোন, রাস্তার ঠিকানা, শহর, পোস্টাল কোড ও ২-অক্ষরের দেশ কোড (যেমন BD) বাধ্যতামূলকভাবে চায়।',
                        'DHL, FedEx, UPS, and Aramex require shipper name, phone, street, city, postal code, and 2-letter country code (e.g. BD) on every shipment.',
                      )}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      value={shipperName}
                      onChange={(e) => setShipperName(e.target.value)}
                      placeholder="Shipper / Company Name"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={shipperPhone}
                      onChange={(e) => setShipperPhone(e.target.value)}
                      placeholder="Shipper Phone (+880...)"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="email"
                      value={shipperEmail}
                      onChange={(e) => setShipperEmail(e.target.value)}
                      placeholder="Shipper Email (optional)"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={shipperStreet}
                      onChange={(e) => setShipperStreet(e.target.value)}
                      placeholder="Street Address"
                      className="sm:col-span-2 bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={shipperCity}
                      onChange={(e) => setShipperCity(e.target.value)}
                      placeholder="City (e.g. Dhaka)"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={shipperPostalCode}
                      onChange={(e) => setShipperPostalCode(e.target.value)}
                      placeholder="Postal Code (e.g. 1212)"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      maxLength={2}
                      value={shipperCountryCode}
                      onChange={(e) => setShipperCountryCode(e.target.value.toUpperCase())}
                      placeholder="Country ISO-2 (e.g. BD)"
                      className="bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white font-mono uppercase placeholder:text-slate-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>}

            {courierProvider === "custom" && <div className="space-y-5 pt-2">
                <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-300 leading-relaxed">
                  {tGuide(
                    'যেকোনো কুরিয়ারের HTTPS JSON API সংযুক্ত করুন। সার্ভার থেকে প্রতি বুকিংয়ে নিচের Field Mapping অনুযায়ী ইনভয়েসের তথ্য পাঠানো হবে এবং Response থেকে আসল Tracking ID সংগ্রহ করা হবে।',
                    'Connect any HTTPS JSON courier API. On each booking, the server builds your exact mapped JSON payload from the invoice and reads the real tracking ID from the courier response.',
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">HTTPS API Endpoint</label>
                    <input
                      type="url"
                      value={customApiEndpoint}
                      onChange={(e) => setCustomApiEndpoint(e.target.value)}
                      placeholder="https://api.yourcourier.com/v1/shipments"
                      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">HTTP Method</label>
                    <select
                      value={customHttpMethod}
                      onChange={(e) => setCustomHttpMethod(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2.5 text-white text-sm font-mono focus:outline-none"
                    >
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">Auth Type</label>
                    <select
                      value={customAuthType}
                      onChange={(e) => setCustomAuthType(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2.5 text-white text-sm focus:outline-none"
                    >
                      <option value="bearer">Bearer Token</option>
                      <option value="api_key_header">API Key Header</option>
                      <option value="basic">Basic Auth</option>
                      <option value="custom_header">Custom Header</option>
                    </select>
                  </div>
                  {(customAuthType === "api_key_header" || customAuthType === "custom_header") && <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Auth Header Name</label>
                      <input
                        type="text"
                        value={customAuthHeaderName}
                        onChange={(e) => setCustomAuthHeaderName(e.target.value)}
                        placeholder="e.g. X-API-Key"
                        className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                      />
                    </div>}
                  <div className={(customAuthType === "api_key_header" || customAuthType === "custom_header") ? "" : "sm:col-span-2"}>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Auth Token / Key {hasStoredAuthToken && <span className="text-[10px] text-emerald-400 font-normal">(Saved)</span>}
                    </label>
                    <input
                      type="password"
                      value={customAuthToken}
                      onChange={(e) => setCustomAuthToken(e.target.value)}
                      placeholder={hasStoredAuthToken ? "Leave blank to keep saved token" : (customAuthType === "basic" ? "username:password" : "Enter token or API key")}
                      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Response Tracking ID Path <span className="font-normal text-slate-500">(Optional dot-path)</span>
                  </label>
                  <input
                    type="text"
                    value={customTrackingIdPath}
                    onChange={(e) => setCustomTrackingIdPath(e.target.value)}
                    placeholder="e.g. data.tracking_number"
                    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                  />
                </div>

                <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-bold text-white">Invoice Field Mapping (Source → Target JSON Key)</h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {tGuide(
                          'যে ফিল্ডগুলো পাঠাতে চান সেগুলোর পাশে কুরিয়ার API-এর JSON key লিখুন (ডট দিয়ে nested key যেমন recipient.phone লেখা যাবে)। ফাঁকা রাখলে সেটি পাঠানো হবে না।',
                          'Enter the target JSON key for each invoice field you want to send (supports dot nesting like recipient.phone). Leave blank to omit a field.',
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-800/70 border border-slate-800 rounded-xl overflow-hidden">
                    {CUSTOM_FIELD_OPTIONS.map((field) => (
                      <div key={field.key} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center px-3 py-2 bg-slate-950/60">
                        <div className="flex items-center justify-between sm:justify-start gap-2">
                          <span className="text-xs font-medium text-slate-200">{field.label}</span>
                          <code className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">{field.key}</code>
                        </div>
                        <input
                          type="text"
                          value={customFieldMapping[field.key] || ""}
                          onChange={(e) => setCustomFieldMapping((prev) => ({ ...prev, [field.key]: e.target.value }))}
                          placeholder={field.placeholder}
                          className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-lg px-3 py-1.5 text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>}

            {
    /* Courier Automation Toggles: Advance Pay & Full COD */
  }
            <div className="pt-4 border-t border-slate-800 space-y-3">
              {
    /* Toggle 1: Auto Courier on Advance Pay */
  }
              <div className="p-4 bg-slate-950/80 border border-slate-800 rounded-2xl flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Truck className="w-4 h-4 text-emerald-400" />
                    <span className="text-sm font-bold text-white">Auto Courier Booking on "Advance Pay" Orders</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed max-w-xl">
                    {tGuide(
                      'অন থাকলে: কাস্টমার অগ্রিম টাকা পরিশোধ করলেই Social Agent ব্যাকগ্রাউন্ডে স্বয়ংক্রিয়ভাবে কুরিয়ার পার্সেল বুকিং করে ফেলবে।',
                      'When enabled: as soon as a customer completes advance payment, Social Agent automatically books the courier parcel in the background.',
                    )}
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                  <input
    type="checkbox"
    checked={autoCourierOnAdvance}
    onChange={(e) => setAutoCourierOnAdvance(e.target.checked)}
    className="sr-only peer"
  />
                  <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500" />
                </label>
              </div>

              {
    /* Toggle 2: Auto Courier on 100% Full COD */
  }
              <div className="p-4 bg-slate-950/80 border border-slate-800 rounded-2xl flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-indigo-400" />
                    <span className="text-sm font-bold text-white">Auto Courier Booking on 100% Full COD</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed max-w-xl">
                    {tGuide(
                      'অন থাকলে: WordPress বা কাস্টম সাইট থেকে ১০০% COD ফর্ম সাবমিট হওয়ামাত্রই Social Agent স্বয়ংক্রিয়ভাবে কুরিয়ার বুকিং সম্পন্ন করবে। (অফ থাকলে আপনি ম্যানুয়ালি বুক করবেন)।',
                      'When enabled: as soon as a 100% COD form is submitted from WordPress or a custom site, Social Agent automatically books the courier. When off, book manually.',
                    )}
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                  <input
    type="checkbox"
    checked={autoCourierOnFullCod}
    onChange={(e) => setAutoCourierOnFullCod(e.target.checked)}
    className="sr-only peer"
  />
                  <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500" />
                </label>
              </div>
            </div>
          </div>

          <button
    type="submit"
    disabled={savingKeys || isSharedReadOnly}
    className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all shadow-lg shadow-emerald-500/10 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
  >
            {savingKeys ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Courier Settings
          </button>
        </form>}

      {
    /* Modal for Booking New Parcel */
  }
      {showBookingModal && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-slate-950 border border-slate-800 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Truck className="w-4 h-4 text-emerald-400" />
                Book Delivery Parcel
              </h3>
              <button
    onClick={() => setShowBookingModal(false)}
    className="text-slate-400 hover:text-white text-sm"
  >
                ✕
              </button>
            </div>

            <form onSubmit={handleBookParcel} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Customer Name</label>
                  <input
    type="text"
    required
    value={recipientName}
    onChange={(e) => setRecipientName(e.target.value)}
    placeholder="Full name"
    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Customer Mobile</label>
                  <input
    type="text"
    required
    value={recipientPhone}
    onChange={(e) => setRecipientPhone(e.target.value)}
    placeholder="017XXXXXXXX"
    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Full Delivery Address</label>
                <textarea
    rows={2}
    required
    value={recipientAddress}
    onChange={(e) => setRecipientAddress(e.target.value)}
    placeholder="House, Road, Area, Street"
    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-emerald-500 resize-none"
  />
              </div>

              {(INTL_PROVIDERS.includes(courierProvider) || courierProvider === "custom") && <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">City</label>
                    <input
                      type="text"
                      value={recipientCity}
                      onChange={(e) => setRecipientCity(e.target.value)}
                      placeholder="e.g. London"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Postal Code</label>
                    <input
                      type="text"
                      value={recipientPostalCode}
                      onChange={(e) => setRecipientPostalCode(e.target.value)}
                      placeholder="e.g. SW1A 1AA"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Country (ISO-2)</label>
                    <input
                      type="text"
                      maxLength={2}
                      value={recipientCountry}
                      onChange={(e) => setRecipientCountry(e.target.value.toUpperCase())}
                      placeholder="e.g. GB, US, CA"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono uppercase focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Customer Email</label>
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="Optional"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Cash on Delivery (COD) Amount</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-bold">৳</span>
                    <input
    type="number"
    required
    value={codAmount}
    onChange={(e) => setCodAmount(e.target.value)}
    placeholder="Amount to collect"
    className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-7 pr-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
  />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Parcel Weight (KG)</label>
                  <input
    type="text"
    value={parcelWeight}
    onChange={(e) => setParcelWeight(e.target.value)}
    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
    type="button"
    onClick={() => setShowBookingModal(false)}
    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold"
  >
                  Cancel
                </button>
                <button
    type="submit"
    disabled={bookingLoading}
    className="px-5 py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-xl text-xs font-bold transition-all shadow-lg shadow-emerald-500/10 flex items-center gap-1.5"
  >
                  {bookingLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Truck className="w-3.5 h-3.5" />}
                  Confirm Booking
                </button>
              </div>
            </form>
          </div>
        </div>}
    </div>;
}
