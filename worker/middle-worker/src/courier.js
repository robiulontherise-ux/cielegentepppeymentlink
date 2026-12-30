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

export const COURIER_ENDPOINTS = Object.freeze({
  steadfast: 'https://portal.packzy.com/api/v1/create_order',
  pathao: 'https://api-hermes.pathao.com/aladdin/api/v1/orders',
  redx: 'https://openapi.redx.com.bd/v1.0.0-beta/parcel',
  paperfly: 'https://api.paperfly.com.bd/restapi/OrderInsertion',
  paperfly_status: 'https://api.paperfly.com.bd/restapi/OrderStatus',
  paperfly_cancel: 'https://api.paperfly.com.bd/restapi/CancelOrder',
  ecourier: 'https://api.ecourier.com.bd/api/order/add-order',
  ecourier_tracking: 'https://api.ecourier.com.bd/api/order/tracking',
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
});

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
  return COURIER_PROVIDERS.includes(text) ? text : '';
}

function flagOn(value) {
  return !(value === false || value === 'false' || value === 0 || value === '0');
}

// Keeps only the fields the selected provider needs, trimmed and length-capped.
export function normalizeCourierConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = (value, max = 200) => String(value === null || value === undefined ? '' : value).trim().slice(0, max);
  return {
    provider: normalizeCourierProvider(input.provider),
    api_key: text(input.api_key, 200),
    secret_key: text(input.secret_key, 200),
    store_id: text(input.store_id, 80),
    access_token: text(input.access_token, 500),
    delivery_area_id: text(input.delivery_area_id, 80),
    recipient_city: text(input.recipient_city, 80),
    recipient_zone: text(input.recipient_zone, 80),
    recipient_area: text(input.recipient_area, 80),
    // Paperfly: paperflykey + merchant username/password.
    paperfly_key: text(input.paperfly_key, 200),
    merchant_username: text(input.merchant_username, 120),
    merchant_password: text(input.merchant_password, 200),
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

export function normalizeParcel(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = (value, max = 200) => String(value === null || value === undefined ? '' : value).trim().slice(0, max);
  const money = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  };
  return {
    order_id: text(input.order_id || input.invoice_no, 120),
    recipient_name: text(input.recipient_name || input.name, 120),
    recipient_phone: normalizeBdPhone(input.recipient_phone || input.phone).slice(0, 32),
    recipient_address: text(input.recipient_address || input.address, 300),
    delivery_area: text(input.delivery_area || input.area, 120),
    delivery_area_id: text(input.delivery_area_id, 80),
    recipient_city: text(input.recipient_city, 80),
    recipient_zone: text(input.recipient_zone, 80),
    recipient_area: text(input.recipient_area, 80),
    cod_amount: money(input.cod_amount),
    total_amount: money(input.total_amount),
    declared_value: money(input.declared_value),
    weight: money(input.weight) || 0.5,
    note: text(input.note, 200),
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

// Builds the exact HTTP request for a provider. Exported so the payload can be unit
// tested without any network call.
export function buildCourierRequest(config, parcel) {
  const value = normalizeCourierConfig(config);
  const item = normalizeParcel(parcel);
  const missing = missingCourierCredentials(value);
  if (missing.length) {
    return { ok: false, error: 'courier_credentials_missing', provider: value.provider, missing };
  }
  const missingParcel = missingParcelFields(item);
  if (missingParcel.length) {
    return { ok: false, error: 'courier_parcel_incomplete', provider: value.provider, missing: missingParcel };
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
    const pathaoBody = {
      store_id: Number(value.store_id) || value.store_id,
      merchant_order_id: item.order_id || `order-${currentTimestamp()}`,
      recipient_name: item.recipient_name,
      recipient_phone: item.recipient_phone,
      recipient_address: item.recipient_address,
      delivery_type: 48,
      item_type: 2,
      item_quantity: 1,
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

  return {
    ok: true,
    provider: 'redx',
    url: COURIER_ENDPOINTS.redx,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'API-ACCESS-TOKEN': formatBearerToken(value.access_token) },
    body: {
      customer_name: item.recipient_name,
      customer_phone: item.recipient_phone,
      delivery_area: mapRedxDeliveryArea(item.delivery_area),
      delivery_area_id: Number(value.delivery_area_id) || value.delivery_area_id,
      customer_address: item.recipient_address,
      merchant_invoice_id: item.order_id || `order-${currentTimestamp()}`,
      cash_collection_amount: item.cod_amount,
      parcel_weight: toGrams(item.weight),
      value: Math.max(0, Number(item.declared_value || item.total_amount || item.cod_amount || 0)),
    },
  };
}

// Reads the provider's tracking id from its own response shape.
export function readTracking(result, provider) {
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
  const request = buildCourierRequest(config, parcel);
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
        message: String(data?.message || data?.error || data?.errors || '').slice(0, 300),
      };
    }
    const tracking = readTracking(data, request.provider);
    if (!tracking.tracking_code) {
      return { ok: false, error: 'courier_tracking_missing', provider: request.provider, status: response.status };
    }
    return { ok: true, provider: request.provider, status: response.status, ...tracking };
  } catch (error) {
    return { ok: false, error: 'courier_api_unreachable', provider: request.provider, message: String(error?.message || error) };
  }
}

// Public view: never leaks the secret keys.
export function courierStatusView(config) {
  const value = normalizeCourierConfig(config);
  const missing = missingCourierCredentials(value);
  return {
    configured: Boolean(value.provider),
    provider: value.provider,
    ready: missing.length === 0,
    missing,
    has_api_key: Boolean(value.api_key),
    has_secret_key: Boolean(value.secret_key),
    has_access_token: Boolean(value.access_token),
    has_paperfly_key: Boolean(value.paperfly_key),
    has_merchant_username: Boolean(value.merchant_username),
    has_merchant_password: Boolean(value.merchant_password),
    store_id: value.store_id,
    delivery_area_id: value.delivery_area_id,
    setup_guide: COURIER_SETUP_GUIDES[value.provider] || null,
    updated_at: value.updated_at,
  };
}


