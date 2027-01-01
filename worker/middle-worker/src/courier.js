// Auto courier (Steadfast / Pathao / RedX) for the No-Code Middle Worker.
//
// Completely separate from Inventory: stock never books a parcel and a courier failure
// never touches stock.
//
// Config lives in BRAND_KV under `courier:{brand_unique_code}` (written by the merchant in
// the dashboard, never returned to the browser):
//   { provider: 'steadfast' | 'pathao' | 'redx', api_key, secret_key, store_id,
//     access_token, delivery_area_id, updated_at }
//
// Only the real provider endpoints are called. When credentials are missing the call
// returns `{ ok: false, error: 'courier_credentials_missing' }` and the order stays
// `pending_courier` for the 1-click "Send to Courier" button — there is NO fake
// SF-/PTH-/RED- fallback id anywhere in this module.

import { currentTimestamp } from '../../shared/checkoutSignature.js';

export const COURIER_PROVIDERS = Object.freeze(['steadfast', 'pathao', 'redx', 'paperfly', 'ecourier']);
export const INTERNATIONAL_COURIER_PROVIDERS = Object.freeze(['dhl', 'fedex', 'ups', 'aramex']);
export const ALL_COURIER_PROVIDERS = Object.freeze([...COURIER_PROVIDERS, ...INTERNATIONAL_COURIER_PROVIDERS, 'custom']);

export const CUSTOM_COURIER_SOURCE_FIELDS = Object.freeze([
  'invoice_id',
  'customer_name',
  'customer_phone',
  'customer_email',
  'delivery_address',
  'city',
  'postal_code',
  'country',
  'item_summary',
  'order_items',
  'total_amount',
  'cod_due',
  'currency',
  'weight_grams',
  'note',
]);

export const CUSTOM_COURIER_AUTH_TYPES = Object.freeze([
  'bearer',
  'api_key_header',
  'basic',
  'custom_header',
]);

export const CUSTOM_COURIER_HTTP_METHODS = Object.freeze(['POST', 'PUT']);

export const COURIER_ENDPOINTS = Object.freeze({
  steadfast: 'https://portal.packzy.com/api/v1/create_order',
  pathao: 'https://api-hermes.pathao.com/aladdin/api/v1/orders',
  redx: 'https://openapi.redx.com.bd/v1.0.0-beta/parcel',
  paperfly: 'https://api.paperfly.com.bd/restapi/OrderInsertion',
  paperfly_status: 'https://api.paperfly.com.bd/restapi/OrderStatus',
  paperfly_cancel: 'https://api.paperfly.com.bd/restapi/CancelOrder',
  ecourier: 'https://api.ecourier.com.bd/api/order/add-order',
  ecourier_tracking: 'https://api.ecourier.com.bd/api/order/tracking',
  dhl: 'https://express.api.dhl.com/mydhlapi/shipments',
  dhl_sandbox: 'https://express.api.dhl.com/mydhlapi/test/shipments',
  fedex: 'https://apis.fedex.com/ship/v1/shipments',
  fedex_sandbox: 'https://apis-sandbox.fedex.com/ship/v1/shipments',
  ups: 'https://onlinetools.ups.com/api/shipments/v2403/ship',
  ups_sandbox: 'https://wwwcie.ups.com/api/shipments/v2403/ship',
  aramex: 'https://ws.aramex.net/ShippingAPI.V2/Shipping/Service_1_0.svc/json/CreateShipments',
  aramex_sandbox: 'https://ws.dev.aramex.net/ShippingAPI.V2/Shipping/Service_1_0.svc/json/CreateShipments',
});

// Plain-Bangla setup notes shown in the dashboard for every provider. Which portal to open
// and which exact key/credential to paste — no secret value is ever stored here.
export const COURIER_SETUP_GUIDES = Object.freeze({
  steadfast: {
    label: 'Steadfast',
    portal: 'https://portal.packzy.com',
    bn: 'Steadfast পোর্টালে ঢুকে API Settings থেকে API Key ও Secret Key কপি করে বসান। পেমেন্ট নম্বর আলাদা, শুধু courier credential লাগবে।',
    fields: ['api_key', 'secret_key'],
  },
  pathao: {
    label: 'Pathao',
    portal: 'https://merchant.pathao.com',
    bn: 'Pathao Merchant প্যানেলে ঢুকে Developer/API থেকে Access Token নিন এবং Store ID কপি করে বসান।',
    fields: ['access_token', 'store_id'],
  },
  redx: {
    label: 'RedX',
    portal: 'https://redx.com.bd',
    bn: 'RedX পোর্টালের API Access থেকে Access Token নিন এবং Delivery Area ID বসান।',
    fields: ['access_token', 'delivery_area_id'],
  },
  paperfly: {
    label: 'Paperfly',
    portal: 'https://merchant.paperfly.com.bd',
    bn: 'Paperfly Merchant পোর্টাল থেকে Paperfly API Key (paperflykey) নিন, এবং আপনার merchant username/password বসান। OrderInsertion / OrderStatus / CancelOrder এই তিনটিই এই credential দিয়ে কল হবে।',
    fields: ['paperfly_key', 'merchant_username', 'merchant_password'],
  },
  ecourier: {
    label: 'eCourier',
    portal: 'https://merchant.ecourier.com.bd',
    bn: 'eCourier Merchant পোর্টাল থেকে API USER, API KEY ও API SECRET কপি করে বসান। অর্ডার ও ট্র্যাকিং দুটোই এই তিনটি credential দিয়ে কল হবে।',
    fields: ['store_id', 'api_key', 'secret_key'],
  },
  dhl: {
    label: 'DHL Express',
    portal: 'https://developer.dhl.com',
    bn: 'MyDHL Express API Key, API Secret ও Account Number বসান এবং shipper address পূরণ করুন।',
    fields: ['api_key', 'secret_key', 'account_number'],
  },
  fedex: {
    label: 'FedEx',
    portal: 'https://developer.fedex.com',
    bn: 'FedEx Ship API OAuth Access Token ও Account Number বসান এবং shipper address পূরণ করুন।',
    fields: ['access_token', 'account_number'],
  },
  ups: {
    label: 'UPS',
    portal: 'https://developer.ups.com',
    bn: 'UPS Ship API OAuth Access Token ও Shipper Account Number বসান এবং shipper address পূরণ করুন।',
    fields: ['access_token', 'account_number'],
  },
  aramex: {
    label: 'Aramex',
    portal: 'https://www.aramex.com/developers',
    bn: 'Aramex Username, Password, Account Number, Account PIN, Entity ও Country Code বসান।',
    fields: ['merchant_username', 'merchant_password', 'account_number', 'account_pin', 'account_entity', 'account_country_code'],
  },
  custom: {
    label: 'Custom Courier',
    portal: '',
    bn: 'যেকোনো HTTPS courier API endpoint দিন, authentication সেট করুন এবং invoice field গুলো target JSON key-তে map করুন।',
    fields: ['api_endpoint', 'http_method', 'auth_type', 'auth_token', 'field_mapping'],
  },
});

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_KEY_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_DOT_PATH_RE = /^[A-Za-z0-9_-]{1,64}(?:\.[A-Za-z0-9_-]{1,64}){0,5}$/;

function isPrivateOrReservedIpv4(host) {
  // Block decimal, hex, or octal IPv4 obfuscation (e.g., 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    if (parts.some((p) => p.length > 1 && p.startsWith('0'))) return true;
    const nums = parts.map(Number);
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = nums;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
  }
  return false;
}

function isPrivateOrReservedIpv6(rawHost) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.includes('::ffff:')) {
    const tail = host.slice(host.lastIndexOf(':') + 1);
    if (!tail.includes('.') || isPrivateOrReservedIpv4(tail)) return true;
  }
  // fc00::/7 (unique local fc/fd), fe80::/10 (link-local), ff00::/8 (multicast)
  const firstHextet = host.split(':')[0];
  if (firstHextet && /^(fc|fd|fe[89ab]|ff)/i.test(firstHextet)) return true;
  return false;
}

export function validateSafeHttpsEndpoint(endpoint) {
  const raw = String(endpoint === null || endpoint === undefined ? '' : endpoint).trim();
  if (!raw) return { ok: false, error: 'missing_endpoint', message: 'API endpoint URL is required.' };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'invalid_endpoint_url', message: 'API endpoint must be a valid HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'https_required', message: 'Custom Courier API endpoint must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'embedded_credentials_forbidden', message: 'API endpoint must not embed credentials in the URL.' };
  }
  const host = String(parsed.hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { ok: false, error: 'invalid_endpoint_host', message: 'API endpoint hostname is missing.' };
  }
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return { ok: false, error: 'blocked_endpoint_host', message: 'Local or internal hostnames are not allowed.' };
  }
  if (isPrivateOrReservedIpv6(host) || isPrivateOrReservedIpv4(host)) {
    return { ok: false, error: 'blocked_endpoint_ip', message: 'Private, loopback, link-local, or metadata IP addresses are not allowed.' };
  }
  return { ok: true, url: parsed.toString(), hostname: host };
}

export function sanitizeFieldMapping(rawMapping) {
  if (!rawMapping || typeof rawMapping !== 'object' || Array.isArray(rawMapping)) return {};
  const out = {};
  for (const field of CUSTOM_COURIER_SOURCE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(rawMapping, field)) continue;
    const target = String(rawMapping[field] === null || rawMapping[field] === undefined ? '' : rawMapping[field]).trim().slice(0, 80);
    if (!target) continue;
    if (!SAFE_DOT_PATH_RE.test(target)) continue;
    const segments = target.split('.');
    if (segments.some((seg) => !seg || UNSAFE_KEYS.has(seg))) continue;
    out[field] = target;
  }
  return out;
}

export function extractByDotPath(data, dotPath) {
  const path = String(dotPath || '').trim();
  if (!path || !SAFE_DOT_PATH_RE.test(path)) return '';
  const segments = path.split('.');
  let current = data;
  for (const seg of segments) {
    if (UNSAFE_KEYS.has(seg)) return '';
    if (current === null || current === undefined || typeof current !== 'object') return '';
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg)) return '';
      const idx = Number(seg);
      if (idx < 0 || idx >= current.length) return '';
      current = current[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, seg)) return '';
      current = current[seg];
    }
  }
  if (typeof current === 'string' || typeof current === 'number') {
    return String(current).trim().slice(0, 160);
  }
  return '';
}

function setSafeDotPath(target, dotPath, value) {
  const segments = String(dotPath || '').split('.');
  if (!segments.length || segments.some((seg) => !SAFE_KEY_SEGMENT_RE.test(seg) || UNSAFE_KEYS.has(seg))) return;
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!Object.prototype.hasOwnProperty.call(cursor, seg) || typeof cursor[seg] !== 'object' || cursor[seg] === null) {
      cursor[seg] = {};
    }
    cursor = cursor[seg];
  }
  cursor[segments[segments.length - 1]] = value;
}

export function buildCustomCourierPayload(parcel, fieldMapping = {}) {
  const mapping = sanitizeFieldMapping(fieldMapping);
  const weightKg = Number(parcel?.weight) > 0 ? Number(parcel.weight) : 0.5;
  const orderItems = Array.isArray(parcel?.order_items) ? parcel.order_items : [];
  const itemSummary = String(
    parcel?.item_summary
    || (orderItems.length
      ? orderItems.map((it) => `${it?.name || it?.title || 'Item'} x${it?.quantity || 1}`).join(', ')
      : '')
    || parcel?.note
    || 'Merchandise',
  ).trim().slice(0, 240);

  const sourceValues = {
    invoice_id: String(parcel?.order_id || parcel?.invoice_no || '').trim(),
    customer_name: String(parcel?.recipient_name || parcel?.customer_name || '').trim(),
    customer_phone: String(parcel?.recipient_phone || parcel?.customer_phone || '').trim(),
    customer_email: String(parcel?.customer_email || '').trim(),
    delivery_address: String(parcel?.recipient_address || parcel?.delivery_address || '').trim(),
    city: String(parcel?.recipient_city || parcel?.city || '').trim(),
    postal_code: String(parcel?.recipient_postal_code || parcel?.postal_code || '').trim(),
    country: String(parcel?.recipient_country || parcel?.country || '').trim().toUpperCase(),
    item_summary: itemSummary,
    order_items: orderItems,
    total_amount: Number(parcel?.total_amount ?? parcel?.declared_value ?? 0) || 0,
    cod_due: Number(parcel?.cod_amount ?? parcel?.cod_due ?? 0) || 0,
    currency: String(parcel?.currency || 'BDT').trim().toUpperCase(),
    weight_grams: Math.max(1, Math.round(weightKg * 1000)),
    note: String(parcel?.note || '').trim(),
  };

  const payload = {};
  for (const field of CUSTOM_COURIER_SOURCE_FIELDS) {
    const targetKey = mapping[field];
    if (!targetKey) continue;
    setSafeDotPath(payload, targetKey, sourceValues[field]);
  }
  return payload;
}

// Product type -> the per-type ON/OFF switch that decides auto-booking.
// (Single source of truth: shared/courierAuto.js, re-exported here.)
export {
  COURIER_SWITCH_BY_TYPE,
  courierAutoSignatureText,
  courierSwitchOn,
  shouldAutoBook,
  signCourierAuto,
  verifyCourierAuto,
} from '../../shared/courierAuto.js';

export function courierKey(brand) {
  return `courier:${String(brand || '').trim()}`;
}

export function normalizeCourierProvider(value) {
  const text = String(value || '').trim().toLowerCase();
  return ALL_COURIER_PROVIDERS.includes(text) ? text : '';
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 'true' || value === 1 || value === '1';
}

// Keeps only the fields the selected provider needs, trimmed and length-capped.
export function normalizeCourierConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = (value, max = 200) => String(value === null || value === undefined ? '' : value).trim().slice(0, max);
  const authType = text(input.auth_type, 32).toLowerCase();
  const httpMethod = text(input.http_method, 10).toUpperCase();
  const rawTrackingPath = text(input.tracking_id_path, 120);
  return {
    provider: normalizeCourierProvider(input.provider),
    sandbox: toBool(input.sandbox, false),
    api_key: text(input.api_key, 200),
    secret_key: text(input.secret_key, 200),
    store_id: text(input.store_id, 80),
    access_token: text(input.access_token, 2000),
    delivery_area_id: text(input.delivery_area_id, 80),
    pickup_store_id: text(input.pickup_store_id, 80),
    recipient_city: text(input.recipient_city, 80),
    recipient_zone: text(input.recipient_zone, 80),
    recipient_area: text(input.recipient_area, 80),
    // Paperfly: paperflykey + merchant username/password.
    paperfly_key: text(input.paperfly_key, 200),
    merchant_username: text(input.merchant_username, 120),
    merchant_password: text(input.merchant_password, 200),
    // International courier account & shipper details (DHL / FedEx / UPS / Aramex)
    account_number: text(input.account_number, 80),
    account_pin: text(input.account_pin, 80),
    account_entity: text(input.account_entity, 16),
    account_country_code: text(input.account_country_code, 4).toUpperCase(),
    shipper_name: text(input.shipper_name, 120),
    shipper_phone: text(input.shipper_phone, 32),
    shipper_email: text(input.shipper_email, 160),
    shipper_street: text(input.shipper_street, 200),
    shipper_city: text(input.shipper_city, 80),
    shipper_postal_code: text(input.shipper_postal_code, 32),
    shipper_country_code: text(input.shipper_country_code, 4).toUpperCase(),
    // Universal Custom Courier
    api_endpoint: text(input.api_endpoint, 500),
    http_method: CUSTOM_COURIER_HTTP_METHODS.includes(httpMethod) ? httpMethod : 'POST',
    auth_type: CUSTOM_COURIER_AUTH_TYPES.includes(authType) ? authType : 'bearer',
    auth_header_name: text(input.auth_header_name, 64),
    auth_token: text(input.auth_token, 1000),
    tracking_id_path: SAFE_DOT_PATH_RE.test(rawTrackingPath) ? rawTrackingPath : '',
    field_mapping: sanitizeFieldMapping(input.field_mapping),
    updated_at: text(input.updated_at, 40),
  };
}

// Which credential names are still missing for the chosen provider.
export function missingCourierCredentials(config) {
  const value = normalizeCourierConfig(config);
  if (!value.provider) return ['provider'];
  const missing = [];
  if (value.provider === 'steadfast') {
    if (!value.api_key) missing.push('api_key');
    if (!value.secret_key) missing.push('secret_key');
  } else if (value.provider === 'pathao') {
    if (!value.access_token) missing.push('access_token');
    if (!value.store_id) missing.push('store_id');
  } else if (value.provider === 'redx') {
    if (!value.access_token) missing.push('access_token');
    if (!value.delivery_area_id) missing.push('delivery_area_id');
  } else if (value.provider === 'paperfly') {
    if (!value.paperfly_key) missing.push('paperfly_key');
    if (!value.merchant_username) missing.push('merchant_username');
    if (!value.merchant_password) missing.push('merchant_password');
  } else if (value.provider === 'ecourier') {
    // eCourier: API-USER (store_id), API-KEY (api_key), API-SECRET (secret_key).
    if (!value.store_id) missing.push('store_id');
    if (!value.api_key) missing.push('api_key');
    if (!value.secret_key) missing.push('secret_key');
  } else if (value.provider === 'dhl') {
    if (!value.api_key) missing.push('api_key');
    if (!value.secret_key) missing.push('secret_key');
    if (!value.account_number) missing.push('account_number');
  } else if (value.provider === 'fedex' || value.provider === 'ups') {
    if (!value.access_token) missing.push('access_token');
    if (!value.account_number) missing.push('account_number');
  } else if (value.provider === 'aramex') {
    if (!value.merchant_username) missing.push('merchant_username');
    if (!value.merchant_password) missing.push('merchant_password');
    if (!value.account_number) missing.push('account_number');
    if (!value.account_pin) missing.push('account_pin');
    if (!value.account_entity) missing.push('account_entity');
    if (!value.account_country_code) missing.push('account_country_code');
  } else if (value.provider === 'custom') {
    if (!value.api_endpoint) missing.push('api_endpoint');
    if (!value.auth_token) missing.push('auth_token');
    if ((value.auth_type === 'api_key_header' || value.auth_type === 'custom_header') && !value.auth_header_name) {
      missing.push('auth_header_name');
    }
    if (!Object.keys(value.field_mapping || {}).length) missing.push('field_mapping');
  }
  return missing;
}

export function courierReady(config) {
  return missingCourierCredentials(config).length === 0;
}

function formatBearerToken(token) {
  const trimmed = String(token || '').trim();
  if (!trimmed) return '';
  return /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function toGrams(weightKg) {
  const num = Number(weightKg);
  if (!Number.isFinite(num) || num <= 0) return 500;
  return Math.max(1, Math.round(num * 1000));
}

export function normalizeBdPhone(raw) {
  const cleaned = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!cleaned) return '';
  let digits = cleaned.replace(/\D/g, '');
  if (digits.startsWith('8801') && digits.length === 13) {
    digits = digits.slice(2);
  } else if (digits.startsWith('008801') && digits.length === 15) {
    digits = digits.slice(4);
  } else if (digits.startsWith('1') && digits.length === 10) {
    digits = `0${digits}`;
  }
  return digits || cleaned.replace(/[\s-]+/g, '').slice(0, 32);
}

const REDX_AREA_LABELS = Object.freeze({
  inside_dhaka: 'Dhaka',
  sub_dhaka: 'Sub Dhaka',
  outside_dhaka: 'Outside Dhaka',
});

export function mapRedxDeliveryArea(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return 'Dhaka';
  const mapped = REDX_AREA_LABELS[text.toLowerCase()];
  return mapped || text;
}

function encodeBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
]);

function normalizeInternationalPhone(raw) {
  const cleaned = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!cleaned) return '';
  return cleaned.replace(/[^\d+()\-\s]/g, '').replace(/\s+/g, ' ').slice(0, 32);
}

export function normalizeParcel(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = (value, max = 200) => String(value === null || value === undefined ? '' : value).trim().slice(0, max);
  const money = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  };
  const country = text(input.recipient_country || input.country, 4).toUpperCase();
  const rawPhone = text(input.recipient_phone || input.phone, 40);
  const isIntlPhone = Boolean(
    (country && country !== 'BD')
    || (rawPhone.startsWith('+') && !rawPhone.startsWith('+880')),
  );
  const orderItems = Array.isArray(input.order_items) ? input.order_items : [];
  const rawWeightGrams = Number(input.weight_grams);
  const rawWeight = Number(input.weight);
  const explicitWeight = Number.isFinite(rawWeightGrams) && rawWeightGrams > 0
    ? Math.round((rawWeightGrams / 1000) * 1000) / 1000
    : (Number.isFinite(rawWeight) && rawWeight > 0 ? Math.round(rawWeight * 1000) / 1000 : 0);
  const hasExplicitWeight = typeof input.has_explicit_weight === 'boolean'
    ? input.has_explicit_weight
    : explicitWeight > 0;
  const currency = text(input.currency, 8).toUpperCase();
  return {
    order_id: text(input.order_id || input.invoice_no, 120),
    recipient_name: text(input.recipient_name || input.name, 120),
    recipient_phone: (isIntlPhone ? normalizeInternationalPhone(rawPhone) : normalizeBdPhone(rawPhone)).slice(0, 32),
    customer_email: text(input.customer_email || input.recipient_email, 160),
    recipient_address: text(input.recipient_address || input.address, 300),
    recipient_postal_code: text(input.recipient_postal_code || input.postal_code, 32),
    recipient_country: country,
    delivery_area: text(input.delivery_area || input.area, 120),
    delivery_area_id: text(input.delivery_area_id, 80),
    pickup_store_id: text(input.pickup_store_id, 80),
    recipient_city: text(input.recipient_city || input.city, 80),
    recipient_zone: text(input.recipient_zone, 80),
    recipient_area: text(input.recipient_area, 80),
    cod_amount: money(input.cod_amount),
    total_amount: money(input.total_amount),
    declared_value: money(input.declared_value),
    currency: currency || '',
    weight: explicitWeight || 0.5,
    weight_grams: explicitWeight ? Math.max(1, Math.round(explicitWeight * 1000)) : 500,
    length: Number(input.length_cm || input.length || input.dimensions?.length) > 0 ? Math.round(Number(input.length_cm || input.length || input.dimensions?.length)) : 10,
    width: Number(input.width_cm || input.width || input.dimensions?.width) > 0 ? Math.round(Number(input.width_cm || input.width || input.dimensions?.width)) : 10,
    height: Number(input.height_cm || input.height || input.dimensions?.height) > 0 ? Math.round(Number(input.height_cm || input.height || input.dimensions?.height)) : 10,
    has_explicit_weight: hasExplicitWeight,
    item_summary: text(input.item_summary, 240),
    order_items: orderItems,
    note: text(input.note, 200),
    // Optional per-parcel shipper overrides for international couriers
    shipper_name: text(input.shipper_name, 120),
    shipper_phone: normalizeInternationalPhone(input.shipper_phone),
    shipper_email: text(input.shipper_email, 160),
    shipper_street: text(input.shipper_street, 200),
    shipper_city: text(input.shipper_city, 80),
    shipper_postal_code: text(input.shipper_postal_code, 32),
    shipper_country_code: text(input.shipper_country_code, 4).toUpperCase(),
  };
}

export function missingParcelFields(parcel) {
  const value = normalizeParcel(parcel);
  const missing = [];
  if (!value.recipient_name) missing.push('recipient_name');
  if (!value.recipient_phone) missing.push('recipient_phone');
  if (!value.recipient_address) missing.push('recipient_address');
  return missing;
}

export function missingInternationalParcelFields(config, parcel) {
  const cfg = normalizeCourierConfig(config);
  const item = normalizeParcel(parcel);
  const missing = [];
  const shipperName = item.shipper_name || cfg.shipper_name;
  const shipperPhone = item.shipper_phone || cfg.shipper_phone;
  const shipperStreet = item.shipper_street || cfg.shipper_street;
  const shipperCity = item.shipper_city || cfg.shipper_city;
  const shipperPostal = item.shipper_postal_code || cfg.shipper_postal_code;
  const shipperCountry = item.shipper_country_code || cfg.shipper_country_code;
  if (!shipperName) missing.push('shipper_name');
  if (!shipperPhone) missing.push('shipper_phone');
  if (!shipperStreet) missing.push('shipper_street');
  if (!shipperCity) missing.push('shipper_city');
  if (!shipperPostal) missing.push('shipper_postal_code');
  if (!/^[A-Z]{2}$/.test(shipperCountry)) missing.push('shipper_country_code');
  if (!item.recipient_name) missing.push('recipient_name');
  if (!item.recipient_phone) missing.push('recipient_phone');
  if (!item.recipient_address) missing.push('recipient_address');
  if (!item.recipient_city) missing.push('recipient_city');
  if (!item.recipient_postal_code) missing.push('recipient_postal_code');
  if (!/^[A-Z]{2}$/.test(item.recipient_country)) missing.push('recipient_country');
  if (!(item.has_explicit_weight && item.weight > 0)) missing.push('weight');
  const declared = item.declared_value || item.total_amount || item.cod_amount;
  if (!(declared > 0)) missing.push('declared_value');
  return missing;
}

// Builds the exact HTTP request for a provider. Exported so the payload can be unit
// tested without any network call.
export function buildCourierRequest(config, parcel) {
  const value = normalizeCourierConfig(config);
  const item = normalizeParcel(parcel);
  const missing = missingCourierCredentials(value);
  if (missing.length) {
    return { ok: false, error: 'courier_credentials_missing', provider: value.provider, missing };
  }

  if (INTERNATIONAL_COURIER_PROVIDERS.includes(value.provider)) {
    const missingIntl = missingInternationalParcelFields(value, item);
    if (missingIntl.length) {
      return { ok: false, error: 'courier_parcel_incomplete', provider: value.provider, missing: missingIntl };
    }
    const shipper = {
      name: item.shipper_name || value.shipper_name,
      phone: item.shipper_phone || value.shipper_phone,
      email: item.shipper_email || value.shipper_email,
      street: item.shipper_street || value.shipper_street,
      city: item.shipper_city || value.shipper_city,
      postal_code: item.shipper_postal_code || value.shipper_postal_code,
      country_code: item.shipper_country_code || value.shipper_country_code,
    };
    const currency = item.currency || 'USD';
    const declaredValue = Math.max(0.01, Number(item.declared_value || item.total_amount || item.cod_amount || 0));
    const description = (item.item_summary || item.note || 'Merchandise').slice(0, 120);
    const refId = item.order_id || `order-${currentTimestamp()}`;
    const isDomestic = shipper.country_code === item.recipient_country;

    if (value.provider === 'dhl') {
      const endpoint = value.sandbox ? COURIER_ENDPOINTS.dhl_sandbox : COURIER_ENDPOINTS.dhl;
      const plannedDate = new Date(Date.now() + 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'GMT+00:00');
      return {
        ok: true,
        provider: 'dhl',
        url: endpoint,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Basic ${encodeBase64(`${value.api_key}:${value.secret_key}`)}`,
        },
        body: {
          plannedShippingDateAndTime: plannedDate,
          pickup: { isRequested: false },
          productCode: isDomestic ? 'N' : 'P',
          accounts: [{ typeCode: 'shipper', number: value.account_number }],
          customerReferences: [{ value: refId, typeCode: 'CU' }],
          customerDetails: {
            shipperDetails: {
              postalAddress: {
                postalCode: shipper.postal_code,
                cityName: shipper.city,
                countryCode: shipper.country_code,
                addressLine1: shipper.street,
              },
              contactInformation: {
                phone: shipper.phone,
                companyName: shipper.name,
                fullName: shipper.name,
                ...(shipper.email ? { email: shipper.email } : {}),
              },
            },
            receiverDetails: {
              postalAddress: {
                postalCode: item.recipient_postal_code,
                cityName: item.recipient_city,
                countryCode: item.recipient_country,
                addressLine1: item.recipient_address,
              },
              contactInformation: {
                phone: item.recipient_phone,
                companyName: item.recipient_name,
                fullName: item.recipient_name,
                ...(item.customer_email ? { email: item.customer_email } : {}),
              },
            },
          },
          content: {
            packages: [{
              weight: item.weight,
              dimensions: { length: item.length, width: item.width, height: item.height },
            }],
            isCustomsDeclarable: !isDomestic,
            declaredValue,
            declaredValueCurrency: currency,
            description,
            incoterm: 'DAP',
            unitOfMeasurement: 'metric',
          },
        },
      };
    }

    if (value.provider === 'fedex') {
      const endpoint = value.sandbox ? COURIER_ENDPOINTS.fedex_sandbox : COURIER_ENDPOINTS.fedex;
      return {
        ok: true,
        provider: 'fedex',
        url: endpoint,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: formatBearerToken(value.access_token),
        },
        body: {
          labelResponseOptions: 'URL_ONLY',
          accountNumber: { value: value.account_number },
          requestedShipment: {
            shipper: {
              contact: {
                personName: shipper.name,
                phoneNumber: shipper.phone,
                ...(shipper.email ? { emailAddress: shipper.email } : {}),
              },
              address: {
                streetLines: [shipper.street],
                city: shipper.city,
                postalCode: shipper.postal_code,
                countryCode: shipper.country_code,
              },
            },
            recipients: [{
              contact: {
                personName: item.recipient_name,
                phoneNumber: item.recipient_phone,
                ...(item.customer_email ? { emailAddress: item.customer_email } : {}),
              },
              address: {
                streetLines: [item.recipient_address],
                city: item.recipient_city,
                postalCode: item.recipient_postal_code,
                countryCode: item.recipient_country,
              },
            }],
            pickupType: 'DROPOFF_AT_FEDEX_LOCATION',
            serviceType: isDomestic ? 'STANDARD_OVERNIGHT' : 'INTERNATIONAL_PRIORITY',
            packagingType: 'YOUR_PACKAGING',
            shippingChargesPayment: { paymentType: 'SENDER' },
            labelSpecification: { imageType: 'PDF', labelStockType: 'PAPER_4X6' },
            requestedPackageLineItems: [{
              weight: { units: 'KG', value: item.weight },
              dimensions: { length: item.length, width: item.width, height: item.height, units: 'CM' },
              declaredValue: { currency, amount: declaredValue },
              itemDescription: description,
              customerReferences: [{ customerReferenceType: 'INVOICE_NUMBER', value: refId }],
            }],
          },
        },
      };
    }

    if (value.provider === 'ups') {
      const endpoint = value.sandbox ? COURIER_ENDPOINTS.ups_sandbox : COURIER_ENDPOINTS.ups;
      return {
        ok: true,
        provider: 'ups',
        url: endpoint,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: formatBearerToken(value.access_token),
        },
        body: {
          ShipmentRequest: {
            Shipment: {
              Description: description,
              Shipper: {
                Name: shipper.name,
                ShipperNumber: value.account_number,
                Phone: { Number: shipper.phone },
                ...(shipper.email ? { EMailAddress: shipper.email } : {}),
                Address: {
                  AddressLine: [shipper.street],
                  City: shipper.city,
                  PostalCode: shipper.postal_code,
                  CountryCode: shipper.country_code,
                },
              },
              ShipTo: {
                Name: item.recipient_name,
                Phone: { Number: item.recipient_phone },
                ...(item.customer_email ? { EMailAddress: item.customer_email } : {}),
                Address: {
                  AddressLine: [item.recipient_address],
                  City: item.recipient_city,
                  PostalCode: item.recipient_postal_code,
                  CountryCode: item.recipient_country,
                },
              },
              PaymentInformation: {
                ShipmentCharge: {
                  Type: '01',
                  BillShipper: { AccountNumber: value.account_number },
                },
              },
              Service: { Code: isDomestic ? '03' : '11', Description: isDomestic ? 'UPS Ground' : 'UPS Standard' },
              Package: [{
                Packaging: { Code: '02' },
                Dimensions: {
                  UnitOfMeasurement: { Code: 'CM' },
                  Length: String(item.length),
                  Width: String(item.width),
                  Height: String(item.height),
                },
                PackageWeight: {
                  UnitOfMeasurement: { Code: 'KGS' },
                  Weight: String(item.weight),
                },
                PackageServiceOptions: {
                  DeclaredValue: {
                    CurrencyCode: currency,
                    MonetaryValue: declaredValue.toFixed(2),
                  },
                },
              }],
              ReferenceNumber: [{ Code: 'IK', Value: refId }],
            },
          },
        },
      };
    }

    // Aramex ShippingAPI V2 CreateShipments
    const endpoint = value.sandbox ? COURIER_ENDPOINTS.aramex_sandbox : COURIER_ENDPOINTS.aramex;
    return {
      ok: true,
      provider: 'aramex',
      url: endpoint,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        ClientInfo: {
          UserName: value.merchant_username,
          Password: value.merchant_password,
          Version: 'v1.0',
          AccountNumber: value.account_number,
          AccountPin: value.account_pin,
          AccountEntity: value.account_entity,
          AccountCountryCode: value.account_country_code,
        },
        Shipments: [{
          Reference1: refId,
          Shipper: {
            Reference1: refId,
            AccountNumber: value.account_number,
            PartyAddress: {
              Line1: shipper.street,
              City: shipper.city,
              PostCode: shipper.postal_code,
              CountryCode: shipper.country_code,
            },
            Contact: {
              PersonName: shipper.name,
              CompanyName: shipper.name,
              PhoneNumber1: shipper.phone,
              ...(shipper.email ? { EmailAddress: shipper.email } : {}),
            },
          },
          Consignee: {
            Reference1: refId,
            PartyAddress: {
              Line1: item.recipient_address,
              City: item.recipient_city,
              PostCode: item.recipient_postal_code,
              CountryCode: item.recipient_country,
            },
            Contact: {
              PersonName: item.recipient_name,
              CompanyName: item.recipient_name,
              PhoneNumber1: item.recipient_phone,
              ...(item.customer_email ? { EmailAddress: item.customer_email } : {}),
            },
          },
          ShippingDateTime: `/Date(${Date.now()})/`,
          Details: {
            NumberOfPieces: 1,
            ActualWeight: { Unit: 'KG', Value: item.weight },
            Dimensions: { Length: item.length, Width: item.width, Height: item.height, Unit: 'CM' },
            ProductGroup: isDomestic ? 'DOM' : 'EXP',
            ProductType: isDomestic ? 'ONP' : 'PPX',
            PaymentType: 'P',
            DescriptionOfGoods: description,
            GoodsOriginCountry: shipper.country_code,
            CustomsValueAmount: { CurrencyCode: currency, Value: declaredValue },
            ...(item.cod_amount > 0
              ? { CashOnDeliveryAmount: { CurrencyCode: currency, Value: item.cod_amount } }
              : {}),
          },
        }],
      },
    };
  }

  const missingParcel = missingParcelFields(item);
  if (missingParcel.length) {
    return { ok: false, error: 'courier_parcel_incomplete', provider: value.provider, missing: missingParcel };
  }

  if (value.provider === 'custom') {
    const endpointCheck = validateSafeHttpsEndpoint(value.api_endpoint);
    if (!endpointCheck.ok) {
      return { ok: false, error: endpointCheck.error, provider: 'custom', message: endpointCheck.message };
    }
    const headers = { 'content-type': 'application/json' };
    if (value.auth_type === 'bearer') {
      headers.authorization = formatBearerToken(value.auth_token);
    } else if (value.auth_type === 'basic') {
      headers.authorization = /^basic\s+/i.test(value.auth_token)
        ? value.auth_token
        : `Basic ${encodeBase64(value.auth_token)}`;
    } else {
      const headerName = String(value.auth_header_name || '').trim();
      if (!SAFE_HEADER_NAME_RE.test(headerName) || FORBIDDEN_CUSTOM_HEADERS.has(headerName.toLowerCase())) {
        return {
          ok: false,
          error: 'invalid_auth_header_name',
          provider: 'custom',
          message: 'Auth header name must be a valid HTTP header name.',
        };
      }
      headers[headerName] = value.auth_token;
    }
    const payload = buildCustomCourierPayload(item, value.field_mapping);
    return {
      ok: true,
      provider: 'custom',
      url: endpointCheck.url,
      method: value.http_method || 'POST',
      headers,
      body: payload,
    };
  }

  if (value.provider === 'steadfast') {
    return {
      ok: true,
      provider: 'steadfast',
      url: COURIER_ENDPOINTS.steadfast,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'api-key': value.api_key, 'secret-key': value.secret_key },
      body: {
        invoice: item.order_id || `order-${currentTimestamp()}`,
        recipient_name: item.recipient_name,
        recipient_phone: item.recipient_phone,
        recipient_address: item.recipient_address,
        cod_amount: item.cod_amount,
        note: item.note,
      },
    };
  }

  if (value.provider === 'pathao') {
    const computedQty = Array.isArray(item.order_items) && item.order_items.length > 0
      ? item.order_items.reduce((sum, entry) => sum + Math.max(1, Math.floor(Number(entry?.quantity || entry?.qty) || 1)), 0)
      : 1;
    const pathaoBody = {
      store_id: Number(value.store_id) || value.store_id,
      merchant_order_id: item.order_id || `order-${currentTimestamp()}`,
      recipient_name: item.recipient_name,
      recipient_phone: item.recipient_phone,
      recipient_address: item.recipient_address,
      delivery_type: 48,
      item_type: 2,
      item_quantity: Math.max(1, computedQty),
      item_weight: item.weight,
      amount_to_collect: item.cod_amount,
      special_instruction: item.note,
    };
    const city = item.recipient_city || value.recipient_city;
    const zone = item.recipient_zone || value.recipient_zone;
    const area = item.recipient_area || value.recipient_area;
    if (city) pathaoBody.recipient_city = Number(city) || city;
    if (zone) pathaoBody.recipient_zone = Number(zone) || zone;
    if (area) pathaoBody.recipient_area = Number(area) || area;
    return {
      ok: true,
      provider: 'pathao',
      url: COURIER_ENDPOINTS.pathao,
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: formatBearerToken(value.access_token) },
      body: pathaoBody,
    };
  }

  if (value.provider === 'paperfly') {
    // Paperfly OrderInsertion: `paperflykey` header + merchant username/password.
    return {
      ok: true,
      provider: 'paperfly',
      url: COURIER_ENDPOINTS.paperfly,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        paperflykey: value.paperfly_key,
        username: value.merchant_username,
        password: value.merchant_password,
      },
      body: {
        storeName: value.store_id || '',
        orderRef: item.order_id || `order-${currentTimestamp()}`,
        recipientName: item.recipient_name,
        recipientPhone: item.recipient_phone,
        recipientAddress: item.recipient_address,
        productBrief: item.note || 'Product',
        packagePrice: item.cod_amount,
        max_weight: item.weight,
        deliveryType: 'Regular',
        merchantName: value.merchant_username,
        merchantContact: value.store_id || '',
      },
    };
  }

  if (value.provider === 'ecourier') {
    // eCourier add-order: API-USER / API-KEY / API-SECRET headers.
    return {
      ok: true,
      provider: 'ecourier',
      url: COURIER_ENDPOINTS.ecourier,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'API-USER': value.store_id,
        'API-KEY': value.api_key,
        'API-SECRET': value.secret_key,
      },
      body: {
        recipient_name: item.recipient_name,
        recipient_mobile: item.recipient_phone,
        recipient_address: item.recipient_address,
        product_price: item.cod_amount,
        weight: item.weight,
        package_id: item.order_id || `order-${currentTimestamp()}`,
        processing_fee: 0,
        city: item.delivery_area || 'Dhaka',
        thana: item.delivery_area || '',
        note: item.note,
      },
    };
  }

  const pickupStoreId = item.pickup_store_id || value.pickup_store_id;
  const redxBody = {
    customer_name: item.recipient_name,
    customer_phone: item.recipient_phone,
    delivery_area: mapRedxDeliveryArea(item.delivery_area),
    delivery_area_id: Number(value.delivery_area_id) || value.delivery_area_id,
    customer_address: item.recipient_address,
    merchant_invoice_id: item.order_id || `order-${currentTimestamp()}`,
    cash_collection_amount: item.cod_amount,
    parcel_weight: toGrams(item.weight),
    value: Math.max(0, Number(item.declared_value || item.total_amount || item.cod_amount || 0)),
    ...(pickupStoreId ? { pickup_store_id: Number(pickupStoreId) || pickupStoreId } : {}),
    ...(item.note ? { instruction: item.note } : {}),
  };
  return {
    ok: true,
    provider: 'redx',
    url: COURIER_ENDPOINTS.redx,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'API-ACCESS-TOKEN': formatBearerToken(value.access_token) },
    body: redxBody,
  };
}

// Reads the provider's tracking id from its own response shape.
export function readTracking(result, provider, config = null) {
  const data = result && typeof result === 'object' ? result : {};
  if (provider === 'steadfast') {
    const consignment = data.consignment || {};
    return {
      tracking_code: String(consignment.tracking_code || consignment.consignment_id || '').trim(),
      tracking_url: consignment.tracking_code
        ? `https://steadfast.com.bd/t/${encodeURIComponent(consignment.tracking_code)}`
        : '',
      consignment_id: String(consignment.consignment_id || '').trim(),
    };
  }
  if (provider === 'pathao') {
    const inner = data.data || {};
    const consignmentId = String(inner.consignment_id || '').trim();
    return {
      tracking_code: consignmentId,
      tracking_url: consignmentId
        ? `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(consignmentId)}`
        : '',
      consignment_id: consignmentId,
    };
  }
  if (provider === 'paperfly') {
    const inner = data.data && typeof data.data === 'object' ? data.data : {};
    const row = Array.isArray(data.response) ? data.response[0] || {} : {};
    const tracking = String(
      data.tracking_number || data.trackingNumber || data.tracking_no || data.orderRef
      || inner.tracking_number || inner.trackingNumber || inner.orderRef
      || row.tracking_number || row.trackingNumber || '',
    ).trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking ? `https://paperfly.com.bd/tracking?tracking_id=${encodeURIComponent(tracking)}` : '',
      consignment_id: String(inner.orderRef || data.orderRef || row.orderRef || '').trim(),
    };
  }

  if (provider === 'ecourier') {
    const inner = data.data && typeof data.data === 'object' ? data.data : {};
    const row = Array.isArray(data.data) ? data.data[0] || {} : {};
    const tracking = String(
      data.tracking_id || data.tracking_code || data.parcel_id
      || inner.tracking_id || inner.tracking_code || inner.id
      || row.tracking_id || row.tracking_code || row.id || '',
    ).trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking ? `https://ecourier.com.bd/track/?tracking_id=${encodeURIComponent(tracking)}` : '',
      consignment_id: String(row.id || inner.id || data.id || '').trim(),
    };
  }

  if (provider === 'dhl') {
    const tracking = String(data.shipmentTrackingNumber || data.trackingNumber || '').trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking ? `https://www.dhl.com/en/express/tracking.html?AWB=${encodeURIComponent(tracking)}` : '',
      consignment_id: tracking,
    };
  }

  if (provider === 'fedex') {
    const shipments = Array.isArray(data?.output?.transactionShipments) ? data.output.transactionShipments : [];
    const first = shipments[0] || {};
    const tracking = String(first.masterTrackingNumber || first?.pieceResponses?.[0]?.trackingNumber || '').trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking ? `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(tracking)}` : '',
      consignment_id: tracking,
    };
  }

  if (provider === 'ups') {
    const results = data?.ShipmentResponse?.ShipmentResults || {};
    const pkg = Array.isArray(results.PackageResults) ? results.PackageResults[0] : results.PackageResults;
    const tracking = String(results.ShipmentIdentificationNumber || pkg?.TrackingNumber || '').trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking ? `https://www.ups.com/track?tracknum=${encodeURIComponent(tracking)}` : '',
      consignment_id: tracking,
    };
  }

  if (provider === 'aramex') {
    const shipment = Array.isArray(data.Shipments) ? data.Shipments[0] || {} : {};
    const tracking = String(shipment.ID || shipment.ForeignHAWB || '').trim();
    return {
      tracking_code: tracking,
      tracking_url: tracking
        ? `https://www.aramex.com/track/results?ShipmentNumber=${encodeURIComponent(tracking)}`
        : '',
      consignment_id: tracking,
    };
  }

  if (provider === 'custom') {
    const configuredPath = String(config?.tracking_id_path || '').trim();
    let tracking = configuredPath ? extractByDotPath(data, configuredPath) : '';
    if (!tracking && !configuredPath) {
      tracking = String(
        data.tracking_number || data.tracking_id || data.tracking_code || data.consignment_id
        || data?.data?.tracking_number || data?.data?.tracking_id || data?.data?.tracking_code || data?.data?.consignment_id
        || '',
      ).trim();
    }
    const rawTrackingUrl = String(data.tracking_url || data?.data?.tracking_url || '').trim();
    const safeTrackingUrl = /^https:\/\//i.test(rawTrackingUrl) ? rawTrackingUrl : '';
    return {
      tracking_code: tracking,
      tracking_url: safeTrackingUrl,
      consignment_id: tracking,
    };
  }

  const tracking = String(data.tracking_id || '').trim();
  return {
    tracking_code: tracking,
    tracking_url: tracking ? `https://redx.com.bd/track-parcel/?trackingId=${encodeURIComponent(tracking)}` : '',
    consignment_id: String(data.id || '').trim(),
  };
}

// Calls the real provider API. A missing credential or a provider rejection is returned
// as a clear error — never as a made-up tracking code.
export async function bookCourier(config, parcel, { fetchImpl = fetch } = {}) {
  const value = normalizeCourierConfig(config);
  const request = buildCourierRequest(value, parcel);
  if (!request.ok) return request;
  try {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        error: 'courier_api_error',
        provider: request.provider,
        status: response.status,
        message: String(data?.message || data?.error || data?.detail || data?.errors || '').slice(0, 300),
      };
    }
    const tracking = readTracking(data, request.provider, value);
    if (!tracking.tracking_code) {
      return { ok: false, error: 'courier_tracking_missing', provider: request.provider, status: response.status };
    }
    return { ok: true, provider: request.provider, status: response.status, ...tracking };
  } catch (error) {
    return { ok: false, error: 'courier_api_unreachable', provider: request.provider, message: String(error?.message || error) };
  }
}

// Public view: never leaks any secret keys, passwords, PINs, or auth tokens.
export function courierStatusView(config) {
  const value = normalizeCourierConfig(config);
  const missing = missingCourierCredentials(value);
  return {
    configured: Boolean(value.provider),
    provider: value.provider,
    sandbox: value.sandbox,
    ready: missing.length === 0,
    missing,
    has_api_key: Boolean(value.api_key),
    has_secret_key: Boolean(value.secret_key),
    has_access_token: Boolean(value.access_token),
    has_paperfly_key: Boolean(value.paperfly_key),
    has_merchant_username: Boolean(value.merchant_username),
    has_merchant_password: Boolean(value.merchant_password),
    has_account_pin: Boolean(value.account_pin),
    has_auth_token: Boolean(value.auth_token),
    store_id: value.store_id,
    delivery_area_id: value.delivery_area_id,
    account_number: value.account_number,
    account_entity: value.account_entity,
    account_country_code: value.account_country_code,
    shipper_name: value.shipper_name,
    shipper_phone: value.shipper_phone,
    shipper_email: value.shipper_email,
    shipper_street: value.shipper_street,
    shipper_city: value.shipper_city,
    shipper_postal_code: value.shipper_postal_code,
    shipper_country_code: value.shipper_country_code,
    api_endpoint: value.api_endpoint,
    http_method: value.http_method,
    auth_type: value.auth_type,
    auth_header_name: value.auth_header_name,
    tracking_id_path: value.tracking_id_path,
    field_mapping: value.field_mapping,
    setup_guide: COURIER_SETUP_GUIDES[value.provider] || null,
    updated_at: value.updated_at,
  };
}
