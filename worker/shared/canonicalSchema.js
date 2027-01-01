// One canonical field schema shared across No-Code checkout, Payment Links,
// Invoices, Developer Docs, WooCommerce plugin, Custom Website sync, and all 8 couriers.
//
// Display labels (Bengali / English / Banglish) are strictly separated from fixed
// internal field keys so changing a UI label NEVER breaks invoice storage or couriers.
// Unknown merchant-created custom fields live under `extra_fields` and can never
// overwrite core courier keys.

export const CANONICAL_FIELD_KEYS = Object.freeze([
  'recipient_name',
  'recipient_phone',
  'recipient_address',
  'city',
  'postal_code',
  'country',
  'currency',
  'weight_grams',
  'length_cm',
  'width_cm',
  'height_cm',
  'declared_value',
  'note',
  'pickup_store_id',
  'delivery_area',
  'delivery_area_id',
]);

export const REQUIRED_PHYSICAL_CORE_KEYS = Object.freeze([
  'recipient_name',
  'recipient_phone',
  'recipient_address',
]);

export const REQUIRED_INTL_EXTRA_KEYS = Object.freeze([
  'city',
  'postal_code',
  'country',
]);

export const CANONICAL_FIELD_LABELS = Object.freeze({
  recipient_name: { en: 'Full Name', bn: 'পূর্ণ নাম' },
  recipient_phone: { en: 'Mobile Number', bn: 'মোবাইল নম্বর' },
  recipient_address: { en: 'Full Delivery Address', bn: 'পূর্ণ ঠিকানা' },
  city: { en: 'City', bn: 'শহর' },
  postal_code: { en: 'Postal / ZIP Code', bn: 'পোস্টাল কোড' },
  country: { en: 'Country (ISO-2)', bn: 'দেশ (ISO-2)' },
  currency: { en: 'Currency', bn: 'মুদ্রা' },
  weight_grams: { en: 'Parcel Weight (grams)', bn: 'ওজন (গ্রাম)' },
  length_cm: { en: 'Length (cm)', bn: 'দৈর্ঘ্য (সেমি)' },
  width_cm: { en: 'Width (cm)', bn: 'প্রস্থ (সেমি)' },
  height_cm: { en: 'Height (cm)', bn: 'উচ্চতা (সেমি)' },
  declared_value: { en: 'Declared / Customs Value', bn: 'ঘোষিত মূল্য' },
  note: { en: 'Delivery Note', bn: 'ডেলিভারি নোট' },
  pickup_store_id: { en: 'Pickup Store ID', bn: 'পিকআপ স্টোর আইডি' },
  delivery_area: { en: 'Delivery Area', bn: 'ডেলিভারি এলাকা' },
  delivery_area_id: { en: 'Delivery Area ID', bn: 'ডেলিভারি এলাকা আইডি' },
});

const CANONICAL_SET = new Set(CANONICAL_FIELD_KEYS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Fixed internal alias table -> canonical key. Display labels are NEVER parsed here.
export const CANONICAL_FIELD_ALIASES = Object.freeze({
  recipient_name: 'recipient_name',
  customer_name: 'recipient_name',
  customerName: 'recipient_name',
  full_name: 'recipient_name',
  name: 'recipient_name',

  recipient_phone: 'recipient_phone',
  customer_phone: 'recipient_phone',
  customerPhone: 'recipient_phone',
  phone: 'recipient_phone',
  mobile: 'recipient_phone',

  recipient_address: 'recipient_address',
  customer_address: 'recipient_address',
  customerAddress: 'recipient_address',
  delivery_address: 'recipient_address',
  shipping_address: 'recipient_address',
  customer_address_line: 'recipient_address',
  address: 'recipient_address',

  city: 'city',
  recipient_city: 'city',
  customer_city: 'city',

  postal_code: 'postal_code',
  recipient_postal_code: 'postal_code',
  customer_postal_code: 'postal_code',
  zip: 'postal_code',
  zip_code: 'postal_code',

  country: 'country',
  recipient_country: 'country',
  customer_country: 'country',
  country_code: 'country',

  currency: 'currency',

  weight_grams: 'weight_grams',
  parcel_weight_grams: 'weight_grams',

  length_cm: 'length_cm',
  length: 'length_cm',
  width_cm: 'width_cm',
  width: 'width_cm',
  height_cm: 'height_cm',
  height: 'height_cm',

  declared_value: 'declared_value',
  customs_value: 'declared_value',

  note: 'note',
  delivery_note: 'note',
  instruction: 'note',
  special_instruction: 'note',

  pickup_store_id: 'pickup_store_id',
  redx_pickup_store_id: 'pickup_store_id',

  delivery_area: 'delivery_area',
  delivery_zone: 'delivery_area',
  area: 'delivery_area',

  delivery_area_id: 'delivery_area_id',
  redx_delivery_area_id: 'delivery_area_id',
});

function cleanText(value, max = 300) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function positiveNum(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

export function resolveCanonicalFieldKey(rawKey) {
  const raw = String(rawKey || '').trim();
  if (!raw || FORBIDDEN_KEYS.has(raw)) return '';
  if (CANONICAL_SET.has(raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(CANONICAL_FIELD_ALIASES, raw)) {
    return CANONICAL_FIELD_ALIASES[raw];
  }
  const snake = raw.toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '').replace(/^_+|_+$/g, '');
  if (CANONICAL_SET.has(snake)) return snake;
  if (Object.prototype.hasOwnProperty.call(CANONICAL_FIELD_ALIASES, snake)) {
    return CANONICAL_FIELD_ALIASES[snake];
  }
  const lower = raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (CANONICAL_SET.has(lower)) return lower;
  if (Object.prototype.hasOwnProperty.call(CANONICAL_FIELD_ALIASES, lower)) {
    return CANONICAL_FIELD_ALIASES[lower];
  }
  return '';
}

export function isNonShippableOrder(record = {}) {
  if (!record || typeof record !== 'object') return false;
  const type = String(record.product_type || record.order_type || '').trim().toLowerCase();
  const category = String(record.product_category || '').trim().toLowerCase();
  if (type.startsWith('physical_')) return false;
  if (['digital', 'course', 'edtech', 'subscription', 'service', 'saas', 'ebook', 'pdf'].includes(type)) return true;
  if (type.startsWith('digital_') || type.startsWith('course_') || type.startsWith('edtech_')) return true;
  if (category === 'digital' || category === 'edtech' || category === 'course') return true;
  if (String(record.course_id || '').trim()) return true;
  return false;
}

/**
 * Separates Display Label (Bengali / English / Banglish) from fixed internal key.
 * `key` is the canonical key for core courier fields, or a safe slug for extra custom fields.
 */
export function normalizeFieldDefinition(entry = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const rawInternal = cleanText(entry.key || entry.field_key || entry.name, 60);
  const canonical = resolveCanonicalFieldKey(rawInternal);
  const safeExtraKey = rawInternal.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
  const key = canonical || safeExtraKey;
  if (!key || FORBIDDEN_KEYS.has(key) || !/^[a-z0-9_]{1,40}$/.test(key)) return null;
  const defaultLabel = canonical ? CANONICAL_FIELD_LABELS[canonical].en : key;
  const typeRaw = cleanText(entry.type, 16).toLowerCase();
  const allowedTypes = ['text', 'email', 'tel', 'number', 'textarea', 'select'];
  return {
    key,
    name: key, // backwards-compatible alias used by legacy checkout forms
    label: cleanText(entry.label || entry.display_label || defaultLabel, 80) || defaultLabel,
    type: allowedTypes.includes(typeRaw) ? typeRaw : 'text',
    required: entry.required === true || entry.required === 'true',
    placeholder: cleanText(entry.placeholder, 100),
    is_core: Boolean(canonical),
    options: typeRaw === 'select' && Array.isArray(entry.options)
      ? entry.options.map((opt) => cleanText(opt, 60)).filter(Boolean).slice(0, 20)
      : [],
  };
}

export function normalizeFieldDefinitions(rawFields = [], { max = 20 } = {}) {
  if (!Array.isArray(rawFields)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of rawFields.slice(0, max)) {
    const def = normalizeFieldDefinition(entry);
    if (!def || seen.has(def.key)) continue;
    seen.add(def.key);
    out.push(def);
  }
  return out;
}

/**
 * Extracts canonical courier fields and strictly isolates unknown merchant custom fields
 * under `extra_fields`. Digital / Course orders NEVER store or require courier fields.
 */
export function extractCanonicalOrderFields(input = {}, { isDigital = null } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const digital = isDigital === null ? isNonShippableOrder(src) : Boolean(isDigital);

  const canonical = {};
  const extra_fields = {};

  const assignExtra = (rawKey, rawValue) => {
    const safeKey = String(rawKey || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
    if (!safeKey || FORBIDDEN_KEYS.has(safeKey) || CANONICAL_SET.has(safeKey)) return;
    if (rawValue === null || rawValue === undefined || typeof rawValue === 'object') return;
    const val = cleanText(rawValue, 300);
    if (val) extra_fields[safeKey] = val;
  };

  const assignCanonical = (key, rawValue) => {
    if (!CANONICAL_SET.has(key)) return;
    if (rawValue === null || rawValue === undefined || rawValue === '') return;
    if (['weight_grams', 'length_cm', 'width_cm', 'height_cm', 'declared_value'].includes(key)) {
      const n = positiveNum(rawValue);
      if (n > 0) canonical[key] = Math.round(n * 100) / 100;
      return;
    }
    if (key === 'country') {
      const iso = cleanText(rawValue, 4).toUpperCase();
      if (/^[A-Z]{2}$/.test(iso)) canonical.country = iso;
      return;
    }
    if (key === 'currency') {
      const cur = cleanText(rawValue, 8).toUpperCase();
      if (/^[A-Z]{3,5}$/.test(cur)) canonical.currency = cur;
      return;
    }
    const maxLen = key === 'recipient_address' || key === 'note' ? 400 : 120;
    const val = cleanText(rawValue, maxLen);
    if (val) canonical[key] = val;
  };

  // 1. Direct canonical / alias properties on input.
  for (const [k, v] of Object.entries(src)) {
    const resolved = resolveCanonicalFieldKey(k);
    if (resolved) {
      if (canonical[resolved] === undefined) assignCanonical(resolved, v);
    }
  }

  // Convert legacy KG weights (`weight`, `parcel_weight`) into canonical `weight_grams` when unset.
  if (canonical.weight_grams === undefined) {
    const kg = positiveNum(src.weight ?? src.parcel_weight ?? src.item_weight);
    if (kg > 0) canonical.weight_grams = Math.max(1, Math.round(kg * 1000));
  }

  // 2. Structured field entries (e.g. `custom_fields` or `fields` submitted as array of
  // `{ key/name, label, value }` where `label` may be Bengali like "পূর্ণ ঠিকানা").
  const absorbFieldMap = (bag) => {
    if (!bag) return;
    if (Array.isArray(bag)) {
      for (const entry of bag.slice(0, 30)) {
        if (!entry || typeof entry !== 'object') continue;
        const rawKey = entry.key || entry.field_key || entry.name || '';
        const value = entry.value;
        const resolved = resolveCanonicalFieldKey(rawKey);
        if (resolved) {
          if (canonical[resolved] === undefined) assignCanonical(resolved, value);
        } else {
          assignExtra(rawKey, value);
        }
      }
      return;
    }
    if (typeof bag === 'object') {
      for (const [rawKey, value] of Object.entries(bag)) {
        if (FORBIDDEN_KEYS.has(rawKey)) continue;
        const resolved = resolveCanonicalFieldKey(rawKey);
        if (resolved) {
          if (canonical[resolved] === undefined) assignCanonical(resolved, value);
        } else {
          assignExtra(rawKey, value);
        }
      }
    }
  };

  absorbFieldMap(src.fields);
  absorbFieldMap(src.extra_fields);
  absorbFieldMap(src.custom_fields);

  // Digital / Course orders: never require or attach courier shipping fields.
  if (digital) {
    return {
      is_digital: true,
      canonical: canonical.currency ? { currency: canonical.currency } : {},
      extra_fields,
      missing_required: [],
      missing_international: [],
    };
  }

  const missing_required = REQUIRED_PHYSICAL_CORE_KEYS.filter((k) => !canonical[k]);
  const missing_international = REQUIRED_INTL_EXTRA_KEYS.filter((k) => !canonical[k]);

  return {
    is_digital: false,
    canonical,
    extra_fields,
    missing_required,
    missing_international,
  };
}

// Strict HTTPS-only SSRF-safe URL validation for external catalog feeds & product links.
const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|\[?fc[0-9a-f:]*\]?|\[?fd[0-9a-f:]*\]?|\[?fe80:[0-9a-f:]*\]?)$/i;

export function validateSafeCatalogUrl(rawUrl) {
  const raw = cleanText(rawUrl, 500);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.')) return '';
    if (PRIVATE_HOST_RE.test(host)) return '';
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function normalizeCatalogProductType(rawType, raw = {}) {
  const type = cleanText(rawType, 32).toLowerCase();
  const category = cleanText(raw?.product_category ?? raw?.category, 32).toLowerCase();
  if (
    type === 'course'
    || type.startsWith('course_')
    || type === 'edtech'
    || type.startsWith('edtech_')
    || category === 'course'
    || category === 'edtech'
    || String(raw?.course_id || '').trim()
    || String(raw?.row_type || '').trim().toLowerCase() === 'course'
  ) {
    return 'course';
  }
  if (
    type === 'digital'
    || type.startsWith('digital_')
    || ['virtual', 'downloadable', 'download', 'ebook', 'pdf', 'saas', 'subscription', 'service', 'membership'].includes(type)
    || raw?.is_virtual === true
    || raw?.is_downloadable === true
  ) {
    return 'digital';
  }
  return 'physical';
}

export function normalizeExternalCatalogProduct(raw = {}, { source = 'custom', defaultCurrency = 'BDT' } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(raw.id ?? raw.sku ?? raw.slug, 120);
  const title = cleanText(raw.title ?? raw.name, 160);
  const productUrl = validateSafeCatalogUrl(raw.product_url ?? raw.permalink ?? raw.url);
  if (!id || !title || !productUrl) return null;

  const priceNum = Number(raw.price);
  const price = Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) / 100 : 0;
  const currencyRaw = cleanText(raw.currency || defaultCurrency, 8).toUpperCase();
  const currency = /^[A-Z]{3,5}$/.test(currencyRaw) ? currencyRaw : 'BDT';
  const stockRaw = String(raw.stock_status || '').trim().toLowerCase();
  const numericStock = raw.stock !== undefined && raw.stock !== null && raw.stock !== '' ? Number(raw.stock) : null;
  let stockStatus = 'instock';
  if (stockRaw === 'outofstock' || stockRaw === 'out_of_stock' || (numericStock !== null && Number.isFinite(numericStock) && numericStock <= 0)) {
    stockStatus = 'outofstock';
  } else if (stockRaw === 'onbackorder') {
    stockStatus = 'onbackorder';
  }
  const stock = numericStock !== null && Number.isFinite(numericStock) && numericStock >= 0
    ? Math.trunc(numericStock)
    : (stockStatus === 'outofstock' ? 0 : -1);

  const productType = normalizeCatalogProductType(raw.product_type ?? raw.type, raw);

  return {
    id,
    sku: cleanText(raw.sku, 80),
    title,
    price,
    currency,
    stock_status: stockStatus,
    stock,
    category: cleanText(raw.category, 80) || 'general',
    description_short: cleanText(raw.description_short ?? raw.short_description ?? raw.description, 400),
    image_url: validateSafeCatalogUrl(raw.image_url ?? raw.image ?? raw.thumbnail),
    product_url: productUrl,
    product_type: productType,
    requires_login: raw.requires_login === true || raw.requires_login === 'true',
    source: ['woocommerce', 'custom', 'nocode'].includes(source) ? source : 'custom',
    active: raw.active !== false && stockStatus !== 'outofstock',
  };
}
