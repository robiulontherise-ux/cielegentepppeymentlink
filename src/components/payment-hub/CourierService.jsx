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
  Zap,
  Printer,
  Edit3,
  Send,
  AlertCircle,
  Code2,
} from "lucide-react";
import { showToast } from "./uiBridge";
import { localDataClient as supabase } from "./uiBridge";
import { notifyMerchantWebhook } from "./uiBridge";
import { brandCodeOf, invokeCustomHostname } from "../../lib/customHostname";
import { payApi } from "../../lib/sectionApi";
import { ncSendToCourier } from "../../mysite/lib/nocodeAdmin";
import { useLanguage } from "../../context/LanguageContext.jsx";
import ServiceSubscriptionStrip from "./ServiceSubscriptionStrip";
import { LOCK_GUIDANCE_TEXT, useAutomationEligibility } from "../my-section/NotificationsCourierControls.jsx";
// Courier settings/bookings + auto-courier flags: `/api/pay/*` (KV) only — no Supabase,
// no Neon. Provider credentials never come back to the browser (has_api_key only).
const BULK_PRINT_MAX_ORDERS = 100;

const PHYSICAL_FULFILLMENT_TYPES = new Set([
  "physical",
  "physical_cod",
  "physical_advance",
  "physical_full_payment",
  "full_cod",
  "partial_cod",
  "just_form",
  "advance",
  "cod",
]);

const NON_SHIPPABLE_TYPES = new Set([
  "digital",
  "course",
  "edtech",
  "subscription",
  "service",
  "saas",
  "ebook",
  "pdf",
]);

function isPhysicalOrder(order) {
  if (!order || typeof order !== "object") return false;
  const type = String(order.product_type || order.order_type || "").trim().toLowerCase();
  const category = String(order.product_category || "").trim().toLowerCase();
  if (NON_SHIPPABLE_TYPES.has(type) || type.startsWith("digital_") || type.startsWith("course_") || type.startsWith("edtech_")) {
    return false;
  }
  if (category === "digital" || category === "edtech" || category === "course") return false;
  if (String(order.course_id || "").trim()) return false;
  if (String(order.drive_url || order?.links?.google_drive_link || order?.delivery?.drive_url || "").trim()) return false;
  if (String(order.telegram_invite_link || order?.delivery?.telegram_invite_link || "").trim()) return false;
  if (String(order.digital_access_url || "").trim()) return false;
  if (PHYSICAL_FULFILLMENT_TYPES.has(type) || type.startsWith("physical_")) return true;
  if (category === "physical" || category === "ecommerce" || category === "e-commerce") return true;
  if (order.manual_booking === true || order.is_manual_booking === true) return true;
  if (!type && !category && String(order.consignment_id || "").trim()) return true;
  return false;
}

function normalizeQueueStatus(rawStatus, rawCourierStatus) {
  const val = String(rawCourierStatus || rawStatus || "").trim().toLowerCase();
  if (val === "delivered" || val === "completed") return "delivered";
  if (val === "in_transit" || val === "shipped" || val === "picked_up" || val === "transit") return "in_transit";
  if (val === "booked" || val === "sent" || val === "dispatched" || val === "created") return "booked";
  return "pending";
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatShortTimestamp(value) {
  if (!value) return "";
  try {
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return String(value).slice(0, 16);
    return dt.toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(value).slice(0, 16);
  }
}

const SAMPLE_MAPPING_VALUES = {
  invoice_id: "INV-2026-1001",
  customer_name: "Rahim Ahmed",
  customer_phone: "01711223344",
  customer_email: "customer@example.com",
  delivery_address: "House 12, Road 4, Dhanmondi, Dhaka",
  city: "Dhaka",
  postal_code: "1209",
  country: "BD",
  item_summary: "Cotton Panjabi (L) x1",
  order_items: [{ name: "Cotton Panjabi", qty: 1, price: 1250 }],
  total_amount: 1250,
  cod_due: 1250,
  currency: "BDT",
  weight_grams: 500,
  note: "Call before delivery",
};

const COURIER_FIELD_MAPPING_PREVIEWS = {
  steadfast: [
    { api_key: "invoice", source: "order_id / invoice_no", sample: "INV-2026-1001" },
    { api_key: "recipient_name", source: "customer_name", sample: "Rahim Ahmed" },
    { api_key: "recipient_phone", source: "customer_phone (normalized BD)", sample: "01711223344" },
    { api_key: "recipient_address", source: "delivery_address", sample: "House 12, Road 4, Dhanmondi, Dhaka" },
    { api_key: "cod_amount", source: "cod_due (0 for prepaid)", sample: "1250" },
    { api_key: "note", source: "product_name + order_items", sample: "Cotton Panjabi (L) x1" },
  ],
  pathao: [
    { api_key: "store_id", source: "merchant pathao_store_id", sample: "12345" },
    { api_key: "merchant_order_id", source: "order_id / invoice_no", sample: "INV-2026-1001" },
    { api_key: "recipient_name", source: "customer_name", sample: "Rahim Ahmed" },
    { api_key: "recipient_phone", source: "customer_phone", sample: "01711223344" },
    { api_key: "recipient_address", source: "delivery_address", sample: "House 12, Road 4, Dhanmondi, Dhaka" },
    { api_key: "delivery_type", source: "fixed normal delivery", sample: "48" },
    { api_key: "item_type", source: "fixed parcel type", sample: "2" },
    { api_key: "item_quantity", source: "sum(order_items.quantity) or 1", sample: "2" },
    { api_key: "item_weight", source: "weight (KG)", sample: "0.5" },
    { api_key: "amount_to_collect", source: "cod_due (0 for prepaid)", sample: "1250" },
    { api_key: "special_instruction", source: "note", sample: "Call before delivery" },
  ],
  redx: [
    { api_key: "customer_name", source: "customer_name", sample: "Rahim Ahmed" },
    { api_key: "customer_phone", source: "customer_phone", sample: "01711223344" },
    { api_key: "customer_address", source: "delivery_address", sample: "House 12, Road 4, Dhanmondi, Dhaka" },
    { api_key: "delivery_area", source: "delivery_zone label", sample: "Dhaka" },
    { api_key: "delivery_area_id", source: "merchant delivery_area_id", sample: "1" },
    { api_key: "cash_collection_amount", source: "cod_due (0 for prepaid)", sample: "1250" },
    { api_key: "parcel_weight", source: "weight × 1000 (GRAMS)", sample: "500" },
    { api_key: "merchant_invoice_id", source: "order_id / invoice_no", sample: "INV-2026-1001" },
    { api_key: "value", source: "declared_value / total_amount", sample: "1250" },
    { api_key: "pickup_store_id", source: "merchant pickup_store_id (optional)", sample: "8821" },
    { api_key: "instruction", source: "note (optional)", sample: "Handle with care" },
  ],
  dhl: [
    { api_key: "productCode", source: "N (domestic) / P (international)", sample: "P" },
    { api_key: "customerDetails.shipperDetails", source: "merchant shipper name/phone/address", sample: "Dhaka, BD 1212" },
    { api_key: "customerDetails.receiverDetails", source: "customer name/phone/address/postal/country", sample: "London, GB SW1A 1AA" },
    { api_key: "content.packages[0].weight", source: "weight (KG)", sample: "1.2" },
    { api_key: "content.packages[0].dimensions", source: "length × width × height (CM, default 10×10×10)", sample: "10 × 10 × 10" },
    { api_key: "content.declaredValue", source: "declared_value + currency", sample: "45.00 USD" },
  ],
  fedex: [
    { api_key: "requestedShipment.serviceType", source: "STANDARD_OVERNIGHT / INTERNATIONAL_PRIORITY", sample: "INTERNATIONAL_PRIORITY" },
    { api_key: "requestedShipment.shipper", source: "merchant shipper contact + address", sample: "Dhaka, BD 1212" },
    { api_key: "requestedShipment.recipients[0]", source: "customer contact + address", sample: "New York, US 10001" },
    { api_key: "requestedPackageLineItems[0].weight", source: "weight (KG)", sample: "1.2" },
    { api_key: "requestedPackageLineItems[0].dimensions", source: "length × width × height (CM, default 10×10×10)", sample: "10 × 10 × 10" },
    { api_key: "requestedPackageLineItems[0].declaredValue", source: "declared_value + currency", sample: "45.00 USD" },
  ],
  ups: [
    { api_key: "Shipment.Service.Code", source: "03 (Ground) / 11 (Standard Intl)", sample: "11" },
    { api_key: "Shipment.Shipper", source: "merchant shipper + account_number", sample: "Dhaka, BD 1212" },
    { api_key: "Shipment.ShipTo", source: "customer name/phone/address", sample: "Toronto, CA M5V 2T6" },
    { api_key: "Shipment.Package[0].PackageWeight", source: "weight (KGS)", sample: "1.2" },
    { api_key: "Shipment.Package[0].Dimensions", source: "length × width × height (CM, default 10×10×10)", sample: "10 × 10 × 10" },
    { api_key: "PackageServiceOptions.DeclaredValue", source: "declared_value + currency", sample: "45.00 USD" },
  ],
  aramex: [
    { api_key: "Details.ProductGroup / ProductType", source: "DOM/ONP or EXP/PPX", sample: "EXP / PPX" },
    { api_key: "Shipments[0].Shipper", source: "merchant shipper address + contact", sample: "Dhaka, BD 1212" },
    { api_key: "Shipments[0].Consignee", source: "customer address + contact", sample: "Dubai, AE 00000" },
    { api_key: "Details.ActualWeight", source: "weight (KG)", sample: "1.2" },
    { api_key: "Details.Dimensions", source: "length × width × height (CM, default 10×10×10)", sample: "10 × 10 × 10" },
    { api_key: "Details.CustomsValueAmount", source: "declared_value + currency", sample: "45.00 USD" },
  ],
};

function buildCustomPreviewPayload(mapping = {}) {
  const out = {};
  for (const [sourceKey, targetPathRaw] of Object.entries(mapping || {})) {
    const targetPath = String(targetPathRaw || "").trim();
    if (!targetPath || !(sourceKey in SAMPLE_MAPPING_VALUES)) continue;
    const parts = targetPath.split(".").map((p) => p.trim()).filter(Boolean);
    if (!parts.length || parts.some((p) => p === "__proto__" || p === "constructor" || p === "prototype")) continue;
    let cursor = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!cursor[part] || typeof cursor[part] !== "object") cursor[part] = {};
      cursor = cursor[part];
    }
    cursor[parts[parts.length - 1]] = SAMPLE_MAPPING_VALUES[sourceKey];
  }
  return out;
}

function openBatchPrintSheet(orders = [], brandName = "Social Agent") {
  const cardsHtml = orders.map((order, idx) => {
    const invoiceId = escapeHtml(order.invoice_id || order.id || "");
    const consId = escapeHtml(order.consignment_id || "Pending");
    const courier = escapeHtml((order.courier || "Pending").toUpperCase());
    const name = escapeHtml(order.recipient_name || "Customer");
    const phone = escapeHtml(order.recipient_phone || "");
    const address = escapeHtml(order.recipient_address || "");
    const cod = Number(order.cod_amount || 0).toFixed(2);
    const adv = Number(order.advance_paid || 0).toFixed(2);
    const weight = Number(order.weight || 0) > 0 ? `${escapeHtml(order.weight)} KG` : "—";
    const note = escapeHtml(order.note || order.order_items_summary || "");
    return `
      <div class="label-card">
        <div class="card-head">
          <div>
            <div class="brand">${escapeHtml(brandName || "Merchant")}</div>
            <div class="meta">Parcel #${idx + 1} · INV: ${invoiceId}</div>
          </div>
          <div class="courier-tag">${courier}</div>
        </div>
        <div class="tracking">Consignment / Tracking: <strong>${consId}</strong></div>
        <div class="recipient">
          <div><strong>To:</strong> ${name}</div>
          <div><strong>Phone:</strong> ${phone}</div>
          <div><strong>Address:</strong> ${address}</div>
        </div>
        <div class="amounts">
          <div><span>COD Due</span><strong>৳${cod}</strong></div>
          <div><span>Advance Paid</span><strong>৳${adv}</strong></div>
          <div><span>Weight</span><strong>${weight}</strong></div>
        </div>
        ${note ? `<div class="note"><strong>Note:</strong> ${note}</div>` : ""}
      </div>
    `;
  }).join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Batch Shipping Labels (${orders.length})</title>
  <style>
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    body { margin: 0; padding: 14px; background: #fff; color: #0f172a; }
    .sheet-title { font-size: 13px; color: #475569; margin-bottom: 10px; display: flex; justify-content: space-between; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .label-card { border: 1.5px solid #0f172a; border-radius: 8px; padding: 10px 12px; page-break-inside: avoid; break-inside: avoid; }
    .card-head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 6px; }
    .brand { font-weight: 700; font-size: 14px; }
    .meta { font-size: 10px; color: #475569; font-family: monospace; margin-top: 2px; }
    .courier-tag { font-size: 10px; font-weight: 700; border: 1px solid #0f172a; padding: 2px 6px; border-radius: 4px; }
    .tracking { font-size: 11px; font-family: monospace; background: #f1f5f9; padding: 4px 6px; border-radius: 4px; margin-bottom: 6px; }
    .recipient { font-size: 11px; line-height: 1.45; margin-bottom: 8px; }
    .amounts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; border-top: 1px dashed #cbd5e1; padding-top: 6px; font-size: 11px; }
    .amounts span { display: block; font-size: 9px; color: #64748b; text-transform: uppercase; }
    .note { margin-top: 6px; font-size: 10px; color: #334155; border-top: 1px dashed #cbd5e1; padding-top: 4px; }
    @media print {
      body { padding: 4px; }
      .sheet-title { display: none; }
    }
  </style>
</head>
<body>
  <div class="sheet-title">
    <strong>${escapeHtml(brandName || "Merchant")} — Bulk Shipping Labels</strong>
    <span>${orders.length} parcel(s) · Printed ${escapeHtml(new Date().toLocaleString())}</span>
  </div>
  <div class="grid">${cardsHtml}</div>
</body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    throw new Error("Print sheet frame could not be opened.");
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1500);
    }
  }, 150);
}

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
  const selectedBrand = brands.find((b) => String(b.id) === String(selectedBrandId)) || null;
  const selectedBrandCode = brandCodeOf(selectedBrand, selectedBrandId);
  const eligibility = useAutomationEligibility({ brandCode: selectedBrandCode });
  const courierLocked = !eligibility.courier.canEnable;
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
  const [redxPickupStoreId, setRedxPickupStoreId] = useState("");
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
  const [queueFilter, setQueueFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkPrinting, setBulkPrinting] = useState(false);
  const [manualBookingTarget, setManualBookingTarget] = useState(null);
  const [manualCourierName, setManualCourierName] = useState("steadfast");
  const [manualTrackingId, setManualTrackingId] = useState("");
  const [manualWeight, setManualWeight] = useState("0.5");
  const [manualNote, setManualNote] = useState("");
  const [manualTrackingUrl, setManualTrackingUrl] = useState("");
  const [manualSendNotify, setManualSendNotify] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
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
        setRedxPickupStoreId(config.pickup_store_id || config.redx_pickup_store_id || "");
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
        if (!isPhysicalOrder(b)) return;
        const normalized = {
          ...b,
          id: b.id,
          invoice_id: b.invoice_id || "",
          courier_status: normalizeQueueStatus(b.status, b.courier_status),
          tracking_sent: Boolean(b.tracking_sent),
          tracking_sent_at: b.tracking_sent_at || "",
          printed: Boolean(b.printed),
          printed_at: b.printed_at || "",
          weight: Number(b.weight || 0),
          note: b.note || "",
          product_type: b.product_type || "physical",
        };
        combinedMap.set(normalized.invoice_id || normalized.consignment_id || normalized.id, normalized);
      });
      (data.invoices || []).forEach((inv) => {
        if (!isPhysicalOrder(inv)) return;
        const key = inv.invoice_no || inv.order_id || inv.consignment_id || inv.id;
        if (!combinedMap.has(key) && !combinedMap.has(inv.consignment_id)) {
          const hasConsignment = Boolean(String(inv.consignment_id || "").trim());
          combinedMap.set(key, {
            id: inv.id,
            invoice_id: inv.invoice_no || inv.order_id || inv.id,
            consignment_id: hasConsignment ? inv.consignment_id : "",
            courier: inv.courier_name || (hasConsignment ? "Booked" : ""),
            recipient_name: inv.customer_name || "Customer",
            recipient_phone: inv.customer_phone || inv.sender_number || "",
            recipient_email: inv.customer_email || "",
            recipient_address: inv.customer_address || "Address in Invoice",
            cod_amount: inv.payable_amount ?? inv.amount ?? 0,
            advance_paid: inv.advance_amount || inv.paid_amount || 0,
            product_type: inv.product_type || "physical",
            order_items_summary: inv.product_name || "",
            weight: 0,
            note: "",
            status: hasConsignment ? (inv.courier_status || "booked") : "pending",
            courier_status: normalizeQueueStatus(hasConsignment ? inv.courier_status || "booked" : "pending", inv.courier_status),
            tracking_url: inv.tracking_url || "",
            tracking_sent: false,
            tracking_sent_at: "",
            printed: false,
            printed_at: "",
            is_invoice_order: true,
          });
        }
      });
      const nextList = Array.from(combinedMap.values());
      setParcels(nextList);
      setSelectedIds((prev) => prev.filter((id) => nextList.some((row) => String(row.id) === String(id))));
    } catch (e) {
      console.warn("Error fetching parcels:", e);
      showToast(e?.message || "Failed to load courier parcels.", "error");
    } finally {
      setLoadingParcels(false);
    }
  };

  const openManualBooking = (parcel) => {
    setManualBookingTarget(parcel);
    setManualCourierName(
      LIVE_PROVIDERS.includes(String(parcel.courier || "").toLowerCase())
        ? String(parcel.courier).toLowerCase()
        : (LIVE_PROVIDERS.includes(courierProvider) ? courierProvider : "steadfast"),
    );
    setManualTrackingId(parcel.consignment_id && !String(parcel.consignment_id).startsWith("COD-") ? parcel.consignment_id : "");
    setManualWeight(Number(parcel.weight || 0) > 0 ? String(parcel.weight) : "0.5");
    setManualNote(parcel.note || parcel.order_items_summary || "");
    setManualTrackingUrl(parcel.tracking_url && parcel.tracking_url !== "#" ? parcel.tracking_url : "");
    setManualSendNotify(false);
  };

  const handleSaveManualBooking = async (e) => {
    e.preventDefault();
    if (!manualBookingTarget || !selectedBrandId) return;
    if (isSharedReadOnly) {
      showToast("This shared Courier Service page is view-only.", "error");
      return;
    }
    if (!manualCourierName.trim() || !manualTrackingId.trim()) {
      showToast("Courier name and tracking/consignment ID are required.", "error");
      return;
    }
    setManualSaving(true);
    try {
      await verifySharedAccess("edit");
      const brandId = sharedContext?.brandId || selectedBrandId;
      const result = await payApi.manualBookCourier({
        brand_id: brandId,
        id: manualBookingTarget.id,
        invoice_id: manualBookingTarget.invoice_id || manualBookingTarget.id,
        product_type: manualBookingTarget.product_type || "physical",
        courier: manualCourierName.trim().toLowerCase(),
        consignment_id: manualTrackingId.trim(),
        weight: parseFloat(manualWeight) || 0,
        note: manualNote.trim(),
        tracking_url: manualTrackingUrl.trim(),
        recipient_name: manualBookingTarget.recipient_name || "Customer",
        recipient_phone: manualBookingTarget.recipient_phone || "",
        recipient_address: manualBookingTarget.recipient_address || "",
        customer_email: manualBookingTarget.recipient_email || "",
        cod_amount: Number(manualBookingTarget.cod_amount || 0),
        advance_paid: Number(manualBookingTarget.advance_paid || 0),
        order_items_summary: manualBookingTarget.order_items_summary || "",
        send_tracking_notification: manualSendNotify,
      });
      if (!result?.ok || !result?.row) {
        throw new Error(result?.message || result?.error || "Could not save manual booking.");
      }
      const saved = {
        ...result.row,
        courier_status: normalizeQueueStatus(result.row.status, result.row.courier_status),
      };
      setParcels((prev) => prev.map((row) => (
        String(row.id) === String(manualBookingTarget.id) || (row.invoice_id && row.invoice_id === saved.invoice_id)
          ? { ...row, ...saved, is_invoice_order: false }
          : row
      )));
      setManualBookingTarget(null);
      if (manualSendNotify) {
        const notif = result.notification;
        const creditBlocked =
          notif?.whatsapp?.error === "insufficient_credits"
          || notif?.telegram?.error === "insufficient_credits";
        if (saved.tracking_sent) {
          showToast("Manual booking saved & tracking notification sent!", "success");
        } else if (creditBlocked) {
          showToast("Manual booking saved, but tracking notification was blocked (0 credits remaining).", "error");
        } else {
          showToast("Manual booking saved. Tracking notification could not be delivered — check notification settings.", "error");
        }
      } else {
        showToast("Manual booking saved and marked Booked.", "success");
      }
    } catch (err) {
      showToast(err?.message || "Failed to save manual booking.", "error");
    } finally {
      setManualSaving(false);
    }
  };

  const filteredParcels = parcels.filter((parcel) => {
    const status = normalizeQueueStatus(parcel.status, parcel.courier_status);
    if (queueFilter === "not_booked") return status === "pending";
    if (queueFilter === "not_printed") return !parcel.printed;
    if (queueFilter === "printed") return Boolean(parcel.printed);
    return true;
  });

  const filterCounts = {
    all: parcels.length,
    not_booked: parcels.filter((p) => normalizeQueueStatus(p.status, p.courier_status) === "pending").length,
    not_printed: parcels.filter((p) => !p.printed).length,
    printed: parcels.filter((p) => Boolean(p.printed)).length,
  };

  const toggleRowSelection = (id) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= BULK_PRINT_MAX_ORDERS) {
        showToast(`Maximum ${BULK_PRINT_MAX_ORDERS} orders can be selected for bulk print.`, "error");
        return prev;
      }
      return [...prev, id];
    });
  };

  const handleToggleSelectAll = () => {
    const visibleIds = filteredParcels.map((p) => p.id);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.slice(0, BULK_PRINT_MAX_ORDERS).every((id) => selectedIds.includes(id));
    if (allVisibleSelected) {
      setSelectedIds([]);
      return;
    }
    if (visibleIds.length > BULK_PRINT_MAX_ORDERS) {
      showToast(`Only the first ${BULK_PRINT_MAX_ORDERS} orders were selected (hard limit per print batch).`, "error");
    }
    setSelectedIds(visibleIds.slice(0, BULK_PRINT_MAX_ORDERS));
  };

  const handleBulkPrint = async () => {
    if (selectedIds.length === 0) {
      showToast("Select at least one physical order to print.", "error");
      return;
    }
    if (selectedIds.length > BULK_PRINT_MAX_ORDERS) {
      showToast(`Maximum ${BULK_PRINT_MAX_ORDERS} orders can be printed per batch.`, "error");
      return;
    }
    if (isSharedReadOnly) {
      showToast("This shared Courier Service page is view-only.", "error");
      return;
    }
    setBulkPrinting(true);
    try {
      await verifySharedAccess("edit");
      const brandId = sharedContext?.brandId || selectedBrandId;
      const currentBrand = brands.find((b) => b.id === brandId);
      const selectedOrders = parcels.filter((p) => selectedIds.includes(p.id));
      const res = await payApi.bulkPrintCourierBookings({
        brandId,
        ids: selectedIds,
        rows: selectedOrders,
      });
      if (!res?.ok) {
        throw new Error(res?.message || res?.error || "Bulk print failed.");
      }
      const printedAt = res.printed_at || new Date().toISOString();
      const printedSet = new Set(res.ids || selectedIds);
      setParcels((prev) => prev.map((row) => (
        printedSet.has(row.id)
          ? { ...row, printed: true, printed_at: printedAt }
          : row
      )));
      openBatchPrintSheet(selectedOrders, currentBrand?.name || "Merchant");
      showToast(`Prepared ${res.printed_count || selectedOrders.length} label(s) & marked Printed ✓`, "success");
      setSelectedIds([]);
    } catch (err) {
      showToast(err?.message || "Bulk print failed.", "error");
    } finally {
      setBulkPrinting(false);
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
        pickup_store_id: courierProvider === "redx" ? redxPickupStoreId.trim() : "",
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
          pickup_store_id: redxPickupStoreId.trim(),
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
        status: "booked",
        courier_status: "booked",
        weight: parseFloat(parcelWeight) || 0.5,
        tracking_url: booking.data.tracking_url || ""
      };
      const data = await payApi.saveCourierBooking(newBookingRecord);
      if (!data) throw new Error("The courier booking was not returned by the Worker.");
      setParcels((prev) => [{ ...data, courier_status: normalizeQueueStatus(data.status, data.courier_status) }, ...prev]);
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

      <ServiceSubscriptionStrip
        serviceId="courier"
        title="Courier Automation Subscription"
        brandCode={selectedBrandCode}
        inactiveNote={LOCK_GUIDANCE_TEXT}
      />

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
          <div className="p-4 bg-slate-900/50 border border-emerald-500/20 rounded-2xl flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-300 leading-relaxed space-y-1">
              <span className="font-bold text-white block">How It Works (Identical Rules for E-commerce &amp; EdTech):</span>
              <p>
                Courier rules follow <strong className="text-white">product_type</strong> identically on both E-commerce and EdTech sites:
                only <strong className="text-emerald-300">physical</strong> orders (including physical books or kits sold on an EdTech site) enter Courier.
                <strong className="text-white"> digital</strong> and <strong className="text-white">course</strong> items never enter Courier.
              </p>
              <p>
                When Automation is <strong className="text-emerald-300">ON (Active)</strong>, confirmed physical orders auto-book to your courier.
                When <strong className="text-amber-300">OFF / Expired</strong>, auto-booking pauses while confirmed physical orders still appear in the <strong className="text-white">Manual Booking Queue</strong>.
                Free digital/course one-time Telegram group invite links and PDFs stay completely unaffected.
              </p>
            </div>
          </div>

          {/* Filters + Bulk Print Bar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/40 border border-slate-800 rounded-2xl p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "all", label: `All (${filterCounts.all})` },
                { id: "not_booked", label: `Not Booked (${filterCounts.not_booked})` },
                { id: "not_printed", label: `Not Printed (${filterCounts.not_printed})` },
                { id: "printed", label: `Printed (${filterCounts.printed})` },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setQueueFilter(item.id);
                    setSelectedIds([]);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${queueFilter === item.id ? "bg-emerald-500 text-slate-950" : "bg-slate-950 text-slate-400 hover:text-white border border-slate-800"}`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedIds.length > 0 && (
                <span className="text-xs text-emerald-300 font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                  {selectedIds.length} / {BULK_PRINT_MAX_ORDERS} selected
                </span>
              )}
              <button
                type="button"
                disabled={bulkPrinting || isSharedReadOnly || selectedIds.length === 0}
                onClick={handleBulkPrint}
                className="px-4 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white font-bold rounded-xl text-xs transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {bulkPrinting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                Bulk Print (Max {BULK_PRINT_MAX_ORDERS})
              </button>
            </div>
          </div>

          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
            {loadingParcels ? <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center gap-2">
                <RefreshCw className="w-6 h-6 animate-spin text-emerald-400" />
                <span className="text-xs">Loading physical orders...</span>
              </div> : filteredParcels.length === 0 ? <div className="p-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto text-emerald-400">
                  <Truck className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-semibold text-white">
                  {parcels.length === 0 ? "No Physical Orders in Queue" : "No Orders Match This Filter"}
                </h4>
                <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                  {parcels.length === 0
                    ? "Book a physical parcel manually or enable automatic courier booking in Courier API Settings."
                    : "Switch filter tabs above to view other physical orders."}
                </p>
                {parcels.length === 0 && <button
                  type="button"
                  disabled={isSharedReadOnly}
                  onClick={() => setShowBookingModal(true)}
                  className="px-4 py-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" /> Book First Parcel
                </button>}
              </div> : <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 bg-slate-950/50">
                      <th className="p-3 w-10">
                        <label className="inline-flex items-center gap-1 cursor-pointer" title={`Select All — max ${BULK_PRINT_MAX_ORDERS}`}>
                          <input
                            type="checkbox"
                            checked={
                              filteredParcels.length > 0
                              && filteredParcels.slice(0, BULK_PRINT_MAX_ORDERS).every((p) => selectedIds.includes(p.id))
                            }
                            onChange={handleToggleSelectAll}
                            className="rounded border-slate-700 bg-slate-900 accent-emerald-500"
                          />
                        </label>
                      </th>
                      <th className="p-3 font-semibold">Order / Tracking</th>
                      <th className="p-3 font-semibold">Courier</th>
                      <th className="p-3 font-semibold">Recipient</th>
                      <th className="p-3 font-semibold">COD / Adv</th>
                      <th className="p-3 font-semibold">Courier Status</th>
                      <th className="p-3 font-semibold">Tracking Sent</th>
                      <th className="p-3 font-semibold">Print Status</th>
                      <th className="p-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-300">
                    {filteredParcels.map((parcel) => {
                      const consId = parcel.consignment_id || "";
                      const courierName = parcel.courier || "—";
                      const recName = parcel.recipient_name || "Customer";
                      const recPhone = parcel.recipient_phone || "";
                      const cod = Number(parcel.cod_amount || 0);
                      const adv = Number(parcel.advance_paid || 0);
                      const courierStatus = normalizeQueueStatus(parcel.status, parcel.courier_status);
                      const track = parcel.tracking_url && parcel.tracking_url !== "#" ? parcel.tracking_url : "";
                      const isSelected = selectedIds.includes(parcel.id);
                      const statusMeta = {
                        pending: { label: "Pending", cls: "bg-slate-800 text-slate-300 border-slate-700" },
                        booked: { label: "Booked", cls: "bg-cyan-500/10 text-cyan-300 border-cyan-500/20" },
                        in_transit: { label: "In Transit", cls: "bg-amber-500/10 text-amber-300 border-amber-500/20" },
                        delivered: { label: "Delivered", cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20" },
                      }[courierStatus];
                      return <tr key={parcel.id || parcel.invoice_id} className={`hover:bg-slate-800/30 transition-colors ${isSelected ? "bg-emerald-500/5" : ""}`}>
                        <td className="p-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleRowSelection(parcel.id)}
                            className="rounded border-slate-700 bg-slate-900 accent-emerald-500 cursor-pointer"
                            aria-label={`Select order ${parcel.invoice_id || parcel.id}`}
                          />
                        </td>
                        <td className="p-3">
                          <span className="font-mono text-white font-bold block">{consId || "Not Booked"}</span>
                          <span className="text-[11px] text-slate-500 font-mono">{parcel.invoice_id || parcel.id}</span>
                        </td>
                        <td className="p-3">
                          <span className="font-medium text-slate-200 uppercase text-[11px]">{courierName}</span>
                          {Number(parcel.weight || 0) > 0 && (
                            <span className="block text-[10px] text-slate-500 font-mono">{parcel.weight} KG</span>
                          )}
                        </td>
                        <td className="p-3">
                          <span className="text-white font-medium block">{recName}</span>
                          <span className="text-[11px] text-slate-500 font-mono">{recPhone}</span>
                        </td>
                        <td className="p-3">
                          <span className="font-bold text-white font-mono block">৳{cod}</span>
                          <span className="text-emerald-400 font-mono text-[10px]">Adv: ৳{adv}</span>
                        </td>
                        <td className="p-3">
                          <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border ${statusMeta.cls}`}>
                            {courierStatus === "delivered" ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                            {statusMeta.label}
                          </span>
                        </td>
                        <td className="p-3">
                          {parcel.tracking_sent ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                              <CheckCircle2 className="w-3 h-3" /> Done
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                              Pending
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          {parcel.printed ? (
                            <div>
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                                Printed ✓
                              </span>
                              {parcel.printed_at && (
                                <span className="block text-[10px] text-slate-500 mt-0.5 font-mono">
                                  {formatShortTimestamp(parcel.printed_at)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20">
                              Not Printed
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {recPhone && <a
                              href={`tel:${recPhone}`}
                              className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 font-semibold px-2 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/20 transition-colors"
                              title="Call Customer"
                            >
                              Call
                            </a>}
                            {courierStatus === "pending" ? (
                              <button
                                type="button"
                                disabled={isSharedReadOnly}
                                onClick={() => openManualBooking(parcel)}
                                className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Edit3 className="w-3 h-3" /> Manual Book
                              </button>
                            ) : track ? (
                              <a
                                href={track}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 transition-colors"
                              >
                                Track <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                disabled={isSharedReadOnly}
                                onClick={() => openManualBooking(parcel)}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-300 hover:text-white font-semibold px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Edit3 className="w-3 h-3" /> Edit
                              </button>
                            )}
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
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Pickup Store ID <span className="font-normal text-slate-500">(Optional)</span></label>
                    <input
                      type="text"
                      value={redxPickupStoreId}
                      onChange={(e) => setRedxPickupStoreId(e.target.value)}
                      placeholder="e.g. 8821"
                      className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm font-mono focus:outline-none"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Uses RedX OpenAPI (<span className="font-mono">https://openapi.redx.com.bd/v1.0.0-beta/parcel</span>). Converts parcel weight to grams automatically (default 500 g) and attaches <span className="font-mono">pickup_store_id</span> when provided.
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

            {/* Live Field Mapping Preview for all 8 couriers */}
            <div className="pt-4 border-t border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Code2 className="w-4 h-4 text-emerald-400" />
                    Auto-Fill Field Mapping Preview ({courierProvider.toUpperCase()})
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Exact payload keys sent automatically when Auto-Book or 1-click booking runs for <strong className="text-slate-200 uppercase">{courierProvider}</strong>.
                  </p>
                </div>
              </div>
              {courierProvider === "custom" ? (
                <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-emerald-300 overflow-x-auto leading-relaxed">
                  {JSON.stringify(buildCustomPreviewPayload(customFieldMapping), null, 2)}
                </pre>
              ) : (
                <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950/60">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 bg-slate-950">
                        <th className="px-3 py-2 font-semibold">API Payload Key</th>
                        <th className="px-3 py-2 font-semibold">Auto-Filled Source</th>
                        <th className="px-3 py-2 font-semibold">Sample Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {(COURIER_FIELD_MAPPING_PREVIEWS[courierProvider] || []).map((row) => (
                        <tr key={row.api_key}>
                          <td className="px-3 py-2 font-mono text-emerald-400">{row.api_key}</td>
                          <td className="px-3 py-2 text-slate-300">{row.source}</td>
                          <td className="px-3 py-2 font-mono text-slate-400">{row.sample}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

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
                <label className={`relative inline-flex items-center shrink-0 mt-1 ${!autoCourierOnAdvance && courierLocked ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
                  <input
    type="checkbox"
    checked={autoCourierOnAdvance}
    disabled={!autoCourierOnAdvance && courierLocked}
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
                <label className={`relative inline-flex items-center shrink-0 mt-1 ${!autoCourierOnFullCod && courierLocked ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
                  <input
    type="checkbox"
    checked={autoCourierOnFullCod}
    disabled={!autoCourierOnFullCod && courierLocked}
    onChange={(e) => setAutoCourierOnFullCod(e.target.checked)}
    className="sr-only peer"
  />
                  <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500" />
                </label>
              </div>
              {courierLocked && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  {LOCK_GUIDANCE_TEXT}
                </p>
              )}
              <p className="text-xs text-slate-400 leading-relaxed px-1">
                Courses and digital items are excluded — Courier automation only runs for physical e-commerce products based on <code className="rounded bg-slate-900 px-1 py-0.5 text-slate-200">product_type</code>.
              </p>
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

      {/* Manual Courier Booking Modal */}
      {manualBookingTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-slate-950 border border-slate-800 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-emerald-400" />
                Manual Courier Booking
              </h3>
              <button
                type="button"
                onClick={() => setManualBookingTarget(null)}
                className="text-slate-400 hover:text-white text-sm"
              >
                ✕
              </button>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white">{manualBookingTarget.recipient_name}</span>
                <span className="font-mono text-emerald-400">COD: ৳{Number(manualBookingTarget.cod_amount || 0)}</span>
              </div>
              <div className="text-slate-400 font-mono text-[11px]">
                {manualBookingTarget.recipient_phone} · INV: {manualBookingTarget.invoice_id || manualBookingTarget.id}
              </div>
            </div>

            <form onSubmit={handleSaveManualBooking} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Courier Name</label>
                  <select
                    value={manualCourierName}
                    onChange={(e) => setManualCourierName(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                  >
                    <option value="steadfast">Steadfast</option>
                    <option value="pathao">Pathao</option>
                    <option value="redx">RedX</option>
                    <option value="dhl">DHL Express</option>
                    <option value="fedex">FedEx</option>
                    <option value="ups">UPS</option>
                    <option value="aramex">Aramex</option>
                    <option value="custom">Custom Courier</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Weight (KG)</label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    value={manualWeight}
                    onChange={(e) => setManualWeight(e.target.value)}
                    placeholder="e.g. 0.5"
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Tracking / Consignment ID *</label>
                <input
                  type="text"
                  required
                  value={manualTrackingId}
                  onChange={(e) => setManualTrackingId(e.target.value)}
                  placeholder="Enter courier tracking or consignment ID"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Tracking Link <span className="font-normal text-slate-500">(Optional)</span></label>
                <input
                  type="url"
                  value={manualTrackingUrl}
                  onChange={(e) => setManualTrackingUrl(e.target.value)}
                  placeholder="https://tracking.example.com/..."
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Delivery Note</label>
                <textarea
                  rows={2}
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="Optional parcel handling or delivery instruction"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-900/70 border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualSendNotify}
                  onChange={(e) => setManualSendNotify(e.target.checked)}
                  className="mt-0.5 rounded border-slate-700 bg-slate-950 accent-emerald-500"
                />
                <div className="text-[11px] leading-relaxed">
                  <span className="font-bold text-white flex items-center gap-1">
                    <Send className="w-3 h-3 text-emerald-400" />
                    Send Tracking Notification
                  </span>
                  <span className="text-slate-400 flex items-center gap-1 mt-0.5">
                    <AlertCircle className="w-3 h-3 text-amber-400 shrink-0" />
                    WhatsApp / Telegram notifications deduct 1 credit per send and are blocked automatically when credit balance is 0. Email receipts remain free.
                  </span>
                </div>
              </label>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setManualBookingTarget(null)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={manualSaving}
                  className="px-5 py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50"
                >
                  {manualSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Save Booking
                </button>
              </div>
            </form>
          </div>
        </div>}
    </div>;
}
