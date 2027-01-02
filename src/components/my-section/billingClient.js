// Browser client for billingworker (billing.socialagent.site).
//
// The dashboard never sends a price: `createServiceInvoice()` only sends the
// selected service ids and the Worker re-reads `platform:pricing` from KV.
// The session JWT is taken from the HttpOnly cookie (credentials: 'include') or a
// readable token in localStorage; no secret ever lives in this file.

const BILLING_BASE = String(
  import.meta?.env?.VITE_BILLING_WORKER_URL || 'https://billing.socialagent.site',
).replace(/\/+$/, '');

const STORAGE_KEYS = ['sa_session_token', 'session_token', 'nc_session_token', 'auth_token', 'token'];
const COOKIE_KEYS = ['nc_session', 'session'];

function readCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return '';
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      try {
        return decodeURIComponent(trimmed.slice(name.length + 1)).trim();
      } catch {
        return trimmed.slice(name.length + 1).trim();
      }
    }
  }
  return '';
}

export function getBillingSessionToken() {
  for (const key of COOKIE_KEYS) {
    const value = readCookie(key);
    if (value) return value;
  }
  if (typeof window === 'undefined' || !window.localStorage) return '';
  for (const key of STORAGE_KEYS) {
    try {
      const value = window.localStorage.getItem(key);
      if (value && value.split('.').length === 3) return value.trim();
    } catch {
      // ignore storage errors
    }
  }
  return '';
}

export function billingUrl(path) {
  const clean = String(path || '');
  if (/^https?:\/\//i.test(clean)) return clean;
  // Invoice pages live on the billing host; API calls go through the same-origin
  // `/api/billing` proxy on socialagent.site (the HttpOnly session cookie is forwarded).
  if (clean.startsWith('/api/')) return clean.replace(/^\/api/, '/api/billing');
  return `${BILLING_BASE}${clean.startsWith('/') ? '' : '/'}${clean}`;
}

async function billingRequest(path, options = {}) {
  const headers = { 'x-requested-with': 'sa-billing' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(billingUrl(path), {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export function fetchBillingPricing() {
  return billingRequest('/api/pricing');
}

export function fetchBillingServices(brandCode = '') {
  const clean = String(brandCode || '').trim();
  const suffix = clean ? `?brand_code=${encodeURIComponent(clean)}` : '';
  return billingRequest(`/api/services${suffix}`);
}

export function fetchBillingInvoices(limit = 100) {
  return billingRequest(`/api/invoices?limit=${limit}`);
}

export function createServiceInvoice(serviceIds, couponCode = '', opts = {}) {
  const body = { service_ids: serviceIds };
  // The coupon code is the ONLY extra field: the Worker re-validates it against the
  // `coupon:{CODE}` KV mirror and computes the payable amount itself.
  if (couponCode) body.coupon_code = String(couponCode).trim().toUpperCase();
  const brandCode = String(opts?.brand_code || opts?.brand_unique_code || '').trim();
  if (brandCode) {
    body.brand_code = brandCode;
    body.brand_unique_code = brandCode;
  }
  return billingRequest('/api/invoices', { method: 'POST', body });
}

export function createExamWalletTopupInvoice({ amount_usd, brand_code } = {}) {
  const brandCode = String(brand_code || '').trim();
  return billingRequest('/api/invoices/exam-wallet-topup', {
    method: 'POST',
    body: {
      amount_usd: Number(amount_usd),
      brand_code: brandCode,
      brand_unique_code: brandCode,
    },
  });
}

export function createLiveTopupInvoice({ package_id, minutes, brand_code } = {}) {
  const brandCode = String(brand_code || '').trim();
  const body = {
    brand_code: brandCode,
    brand_unique_code: brandCode,
  };
  const numericMinutes = Number(minutes);
  if (minutes !== undefined && minutes !== null && minutes !== '' && Number.isFinite(numericMinutes) && numericMinutes > 0) {
    body.minutes = Math.round(numericMinutes);
  } else {
    body.package_id = String(package_id || 'live-600').trim().toLowerCase();
  }
  return billingRequest('/api/invoices/live-topup', {
    method: 'POST',
    body,
  });
}

export function cancelBillingInvoice(invoiceNo) {
  return billingRequest(`/api/invoices/${encodeURIComponent(invoiceNo)}/cancel`, {
    method: 'POST',
    body: {},
  });
}

export default {
  billingUrl,
  fetchBillingPricing,
  fetchBillingServices,
  fetchBillingInvoices,
  createServiceInvoice,
  createExamWalletTopupInvoice,
  createLiveTopupInvoice,
  cancelBillingInvoice,
};
