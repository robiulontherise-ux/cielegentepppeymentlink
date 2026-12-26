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

export const COURIER_PROVIDERS = Object.freeze(['steadfast', 'pathao', 'redx']);

export const COURIER_ENDPOINTS = Object.freeze({
  steadfast: 'https://portal.packzy.com/api/v1/create_order',
  pathao: 'https://api-hermes.pathao.com/aladdin/api/v1/orders',
  redx: 'https://openapi.redx.com.bd/v1.0.0-beta/parcel',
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
  }
  return missing;
}

export function courierReady(config) {
  return missingCourierCredentials(config).length === 0;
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
    recipient_phone: text(input.recipient_phone || input.phone, 32),
    recipient_address: text(input.recipient_address || input.address, 300),
    delivery_area: text(input.delivery_area || input.area, 120),
    delivery_area_id: text(input.delivery_area_id, 80),
    cod_amount: money(input.cod_amount),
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
    return {
      ok: true,
      provider: 'pathao',
      url: COURIER_ENDPOINTS.pathao,
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${value.access_token}` },
      body: {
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
      },
    };
  }

  return {
    ok: true,
    provider: 'redx',
    url: COURIER_ENDPOINTS.redx,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'api-access-token': value.access_token },
    body: {
      customer_name: item.recipient_name,
      customer_phone: item.recipient_phone,
      delivery_area: item.delivery_area || 'Dhaka',
      delivery_area_id: Number(value.delivery_area_id) || value.delivery_area_id,
      customer_address: item.recipient_address,
      merchant_invoice_id: item.order_id || `order-${currentTimestamp()}`,
      cash_collection_amount: item.cod_amount,
      parcel_weight: item.weight,
      value: item.cod_amount,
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
    store_id: value.store_id,
    delivery_area_id: value.delivery_area_id,
    updated_at: value.updated_at,
  };
}


