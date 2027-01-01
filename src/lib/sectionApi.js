// Frontend client for the eight section Workers (Mother Dashboard + Customer Portal).
//
//   My Section      /api/my/read/*      /api/my/write/*
//   Pay Section     /api/pay/read/*     /api/pay/write/*
//   Site Section    /api/site/read/*    /api/site/write/*
//   Customer Portal /api/customer/read/*  /api/customer/write/*
//
// These Workers store everything in KV + the existing checkoutworker Durable Objects —
// NO Neon, NO Supabase. Every call is same-origin with the HttpOnly session cookie and
// the `x-requested-with: sa-section` CSRF header the Workers require.

const BASES = {
  my: { read: '/api/my/read', write: '/api/my/write' },
  pay: { read: '/api/pay/read', write: '/api/pay/write' },
  site: { read: '/api/site/read', write: '/api/site/write' },
  customer: { read: '/api/customer/read', write: '/api/customer/write' },
};

export class SectionApiError extends Error {
  constructor(message, status, code) {
    super(message || 'The section service is unavailable.');
    this.name = 'SectionApiError';
    this.status = status;
    this.code = code || '';
  }
}

function buildUrl(base, path, query) {
  const url = new URL(`${base}${path}`, window.location.origin);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function call(section, mode, path, { method = 'GET', query = null, body = null } = {}) {
  const base = BASES[section]?.[mode];
  if (!base) throw new SectionApiError(`Unknown section "${section}".`, 0, 'unknown_section');
  const headers = { accept: 'application/json', 'x-requested-with': 'sa-section' };
  if (body !== null) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(buildUrl(base, path, query), {
      method,
      credentials: 'same-origin',
      headers,
      body: body === null ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new SectionApiError(error?.message || 'The section service is unreachable.', 0, 'network_error');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok === false) {
    throw new SectionApiError(
      data?.message || data?.error || 'The request was rejected.',
      response.status,
      data?.error || '',
    );
  }
  return data;
}

export const sectionGet = (section, path, query) => call(section, 'read', path, { query });
export const sectionPost = (section, path, body) => call(section, 'write', path, { method: 'POST', body });

// ---------------------------------------------------------------------------
// Pay Section (Payment Hub)
// ---------------------------------------------------------------------------

export const payApi = {
  // Personal MFS numbers / merchant gateways
  listPaymentNumbers: async (brandId) => (await sectionGet('pay', '/payment-numbers', { brand_id: brandId })).rows || [],
  savePaymentNumber: async (row) => (await sectionPost('pay', '/payment-numbers', { op: 'upsert', ...row })).row,
  deletePaymentNumber: (brandId, id) => sectionPost('pay', '/payment-numbers', { op: 'delete', brand_id: brandId, id }),
  gateways: (brandId) => sectionGet('pay', '/gateways', { brand_id: brandId }),

  // Personal / Business Bangla QR (R2 upload + 4 limits; no Copy Address)
  getBanglaQr: (brandId) => sectionGet('pay', '/bangla-qr', { brand_id: brandId }),
  saveBanglaQr: (payload) => sectionPost('pay', '/bangla-qr', payload),

  // Payment links
  listPaymentLinks: async (brandId) => (await sectionGet('pay', '/payment-links', { brand_id: brandId })).rows || [],
  savePaymentLink: async (row) => (await sectionPost('pay', '/payment-links', { op: 'upsert', ...row })).row,
  deletePaymentLink: (brandId, id) => sectionPost('pay', '/payment-links', { op: 'delete', brand_id: brandId, id }),

  // Invoices (InvoiceStoreObject / BrandInvoiceObject)
  listInvoices: async ({ brandId = '', status = '', limit = 200 } = {}) =>
    (await sectionGet('pay', '/invoices', { brand_id: brandId, status, limit })).rows || [],
  saveInvoice: (record) => sectionPost('pay', '/invoices', { op: 'upsert', row: record }),
  setInvoiceStatus: ({ brandId = '', id = '', invoiceNo = '', status, patch = {} }) =>
    sectionPost('pay', '/invoices', { op: 'status', brand_id: brandId, id, invoice_no: invoiceNo, status, patch }),
  cancelInvoice: ({ brandId = '', id = '', invoiceNo = '', reason = 'merchant_cancelled' }) =>
    sectionPost('pay', '/invoices', { op: 'cancel', brand_id: brandId, id, invoice_no: invoiceNo, cancel_reason: reason }),
  verifyInvoice: ({ brandId = '', id = '', invoiceNo = '', patch = {} }) =>
    sectionPost('pay', '/invoices', { op: 'verify', brand_id: brandId, id, invoice_no: invoiceNo, patch }),
  deleteInvoices: (brandId, ids) => sectionPost('pay', '/invoices', { op: 'delete', brand_id: brandId, ids }),

  // Courier
  getCourierSettings: async (brandId) => (await sectionGet('pay', '/courier-settings', { brand_id: brandId })).settings,
  saveCourierSettings: async (payload) => (await sectionPost('pay', '/courier-settings', payload)).settings,
  listCourierBookings: (brandId) => sectionGet('pay', '/courier-bookings', { brand_id: brandId }),
  saveCourierBooking: async (row) => (await sectionPost('pay', '/courier-bookings', { op: 'upsert', ...row })).row,
  manualBookCourier: (payload) => sectionPost('pay', '/courier-bookings', { op: 'manual_book', ...payload }),
  bulkPrintCourierBookings: ({ brandId, ids, rows = [] }) =>
    sectionPost('pay', '/courier-bookings', { op: 'bulk_print', brand_id: brandId, ids, rows }),

  // Notifications (Telegram + Email only)
  getNotifications: async (brandId) => (await sectionGet('pay', '/notifications', { brand_id: brandId })).settings,
  saveNotifications: async (brandId, settings) =>
    (await sectionPost('pay', '/notifications', { brand_id: brandId, settings })).settings,

  // Full COD + Digital Telegram
  getFullCod: async (brandId) => (await sectionGet('pay', '/full-cod', { brand_id: brandId })).full_cod,
  setFullCod: async (brandId, active) => (await sectionPost('pay', '/full-cod', { brand_id: brandId, full_cod_active: active })).full_cod,
  getDigitalTelegram: async (brandId) => (await sectionGet('pay', '/digital-telegram', { brand_id: brandId })).digital,
  saveDigitalTelegram: async (brandId, patch) =>
    (await sectionPost('pay', '/digital-telegram', { brand_id: brandId, ...patch })).digital,

  // Service purchase/toggle state (KV only)
  setServiceState: (serviceId, status) => sectionPost('pay', '/services', { service_id: serviceId, status }),

  // Brand-level settings owned by the Payment Hub (merchant creds / gateway + courier flags)
  getGateways: (brandId) => sectionGet('pay', '/gateways', { brand_id: brandId }),
  saveBrandSettings: async (brandId, patch) =>
    sectionPost('pay', '/brand-settings', { brand_id: brandId, ...patch }),
};


// ---------------------------------------------------------------------------
// My Section
// ---------------------------------------------------------------------------

export const myApi = {
  getProfile: async () => (await sectionGet('my', '/profile')).profile,
  saveProfile: async (profile) => (await sectionPost('my', '/profile', profile)).profile,
  getSummary: async () => (await sectionGet('my', '/summary')).summary,
  listBrands: () => sectionGet('my', '/brands'),
  getSettings: () => sectionGet('my', '/settings'),
  saveSettings: async (settings) => (await sectionPost('my', '/settings', settings)).settings,
  listWebhooks: async () => (await sectionGet('my', '/webhooks')).webhooks || [],
  saveWebhook: async (payload) => (await sectionPost('my', '/webhooks', { op: 'save', ...payload })).webhook,
  deleteWebhook: (brandId) => sectionPost('my', '/webhooks', { op: 'delete', brand_id: brandId }),
  testWebhook: (brandId) => sectionPost('my', '/webhooks', { op: 'test', brand_id: brandId }),
  getServices: () => sectionGet('my', '/services'),
  toggleService: (serviceId, status) => sectionPost('my', '/services', { service_id: serviceId, status }),
  saveCategoryFeatures: async (features) => (await sectionPost('my', '/category-features', features)).features,
};

// ---------------------------------------------------------------------------
// Site Section
// ---------------------------------------------------------------------------

export const siteApi = {
  getMode: async (brandId) => (await sectionGet('site', '/mode', { brand_id: brandId })).mode,
  saveMode: async (payload) => (await sectionPost('site', '/mode', payload)).mode,
  getDomain: async (brandId) => (await sectionGet('site', '/domain', { brand_id: brandId })).domain,
  saveDomain: async (payload) => (await sectionPost('site', '/domain', payload)).domain,
  getTracking: async (brandId) => (await sectionGet('site', '/tracking', { brand_id: brandId })).tracking,
  saveTracking: async (payload) => (await sectionPost('site', '/tracking', payload)).tracking,
  getCatalog: (brandId) => sectionGet('site', '/catalog', { brand_id: brandId }),
  saveCatalogRow: async (payload) => (await sectionPost('site', '/catalog', payload)).row,
  deleteCatalogRow: (brandId, id) => sectionPost('site', '/catalog', { op: 'delete', brand_id: brandId, id }),
  getCourses: (brandId) => sectionGet('site', '/courses', { brand_id: brandId }),
  saveCourseRow: async (payload) => (await sectionPost('site', '/courses', payload)).row,
  deleteCourseRow: (brandId, id) => sectionPost('site', '/courses', { op: 'delete', brand_id: brandId, id }),
  getCategoryFeatures: () => sectionGet('site', '/categories'),
  saveCategoryFeatures: async (features) => (await sectionPost('site', '/categories', features)).features,
};

// ---------------------------------------------------------------------------
// Customer Portal
// ---------------------------------------------------------------------------

export const customerApi = {
  bootstrap: (params) => sectionGet('customer', '/bootstrap', params),
  listOrders: (params) => sectionGet('customer', '/orders', params),
  listAccess: (params) => sectionGet('customer', '/access', params),
  features: (params) => sectionGet('customer', '/features', params),
  createOrder: (payload) => sectionPost('customer', '/orders', payload),
  cancelOrder: (payload) => sectionPost('customer', '/orders/cancel', payload),
  claimAccess: (payload) => sectionPost('customer', '/access/claim', payload),
};

// ---------------------------------------------------------------------------
// Admin Panel -> which ecommerce / digital buttons a customer portal shows
// ---------------------------------------------------------------------------

export const CATEGORY_FEATURE_CATALOG = {
  ecommerce: [
    'orders',
    'invoices',
    'order_moderator',
    'cancel_order',
    'courier_tracking',
    'payment_link',
    'support',
  ],
  digital: [
    'courses',
    'recorded_classes',
    'live_classes',
    'join_live_class',
    'invoices',
    'order_moderator',
    'cancel_order',
    'certificates',
    'support',
  ],
};

export async function loadCategoryFeatures() {
  const data = await siteApi.getCategoryFeatures();
  return { features: data.features || {}, labels: data.labels || {}, defaults: data.defaults || {} };
}

export async function saveCategoryFeatures(features) {
  return siteApi.saveCategoryFeatures({ features });
}

export default { payApi, myApi, siteApi, customerApi, loadCategoryFeatures, saveCategoryFeatures, CATEGORY_FEATURE_CATALOG };

