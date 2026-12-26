// Shared fixtures for the checkoutworker tests (not a test file).

import { signCheckoutSignature, currentTimestamp } from '../../shared/checkoutSignature.js';

export const BRAND = '12-000012';
export const CLIENT_ID = '1b2c3d4e-0000-4000-8000-000000000001';
export const LINK_ID = 'pl_testlink01';
export const INVOICE_NO = 'PL-20261224-ABCD1234';
export const JWT_SECRET = 'jwt-secret-with-at-least-32-characters-long';
export const HMAC_SECRET = 'hmac-secret-with-at-least-32-characters-long';
export const CLIENT_HMAC_SECRET = `whsec_${'ab'.repeat(32)}`;
export const BASE = 'https://checkout.socialagent.site';

export function makeKv(records = {}) {
  const store = new Map(
    Object.entries(records).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
  );
  const state = { reads: 0, puts: [] };
  return {
    store,
    puts: state.puts,
    get reads() {
      return state.reads;
    },
    set reads(value) {
      state.reads = value;
    },
    async get(key) {
      state.reads += 1;
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, options = {}) {
      state.puts.push({ key, options });
      store.set(key, value);
    },
    async list({ limit = 1000 } = {}) {
      return { keys: [...store.keys()].slice(0, limit).map((name) => ({ name })), list_complete: true, cursor: '' };
    },
  };
}

export function makeMfsStub(initial = {}) {
  const calls = { pending: [], sms: [], trusted: [], status: 0 };
  const stub = {
    calls,
    online: initial.online !== false,
    pending: [],
    async status(arg = {}) {
      calls.status += 1;
      const now = typeof arg === 'number' ? arg : (arg.now || Date.now());
      return {
        ok: true,
        online: stub.online,
        last_heartbeat_at: stub.online ? now - 1000 : now - 120000,
        pending_invoices: stub.pending.length,
        devices: stub.online ? [{ device_id: 'device-1', online: true, last_heartbeat_at: now - 1000, numbers: [] }] : [],
      };
    },
    async addPendingInvoice(invoice) {
      calls.pending.push(invoice);
      stub.pending.push(invoice);
      return { ok: true, pending_invoices: stub.pending.length };
    },
    async handleSms(payload = {}) {
      const sms = payload.sms || payload;
      calls.sms.push(payload);
      const invoice = stub.pending.find((item) => Number(item.payable_amount) <= Number(sms.amount));
      if (!invoice) return { ok: true, matched: false, reason: 'no_matching_invoice' };
      stub.pending = stub.pending.filter((item) => item.invoice_no !== invoice.invoice_no);
      return { ok: true, matched: true, invoice_no: invoice.invoice_no, amount: sms.amount, trx_id: sms.trx_id };
    },
    async handleSmsTrusted(payload = {}) {
      calls.trusted.push(payload);
      return stub.handleSms(payload);
    },
    async fetch() {
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    },
  };
  return stub;
}

export function makeBrandInvoiceStub(initial = {}) {
  const calls = { upsert: [], paid: [], list: [] };
  const invoices = new Map(initial.invoices || []);
  const stub = {
    calls,
    invoices,
    async upsertInvoice(summary) {
      calls.upsert.push(summary);
      invoices.set(summary.invoice_no, summary);
      return { ok: true, invoice: summary };
    },
    async markPaid(payload) {
      calls.paid.push(payload);
      const existing = invoices.get(payload.invoice_no) || { invoice_no: payload.invoice_no, created_at: new Date().toISOString() };
      const summary = { ...existing, status: 'paid', paid_at: payload.patch?.paid_at || new Date().toISOString() };
      invoices.set(payload.invoice_no, summary);
      return { ok: true, already: false, invoice: summary, customer_order: { ok: true, status: 201 } };
    },
    async listInvoices({ status = '', limit = 100 } = {}) {
      calls.list.push({ status, limit });
      return {
        ok: true,
        brand_unique_code: BRAND,
        invoices: [...invoices.values()].filter((item) => !status || item.status === status).slice(0, limit),
      };
    },
  };
  return stub;
}

export function makeEnv({ records = {}, serviceRecords = {}, mfs = makeMfsStub(), brandInvoices = makeBrandInvoiceStub(), overrides = {} } = {}) {
  const brandRecord = {
    brand_unique_code: BRAND,
    client_id: CLIENT_ID,
    status: 'on',
    hostname: 'shop.example.com',
    name: 'Demo Brand',
    currency: 'BDT',
    badge_enabled: true,
    verify_phone: true,
    verify_trx_id: true,
    active_gateways: [
      { id: 'bkash', category: 'personal_mfs' },
      { id: 'nagad', category: 'personal_mfs' },
      { id: 'bkash_merchant', category: 'local_merchant' },
      { id: 'stripe', category: 'international' },
    ],
    ...(records[`brand:${BRAND}`] || {}),
  };

  const env = {
    BRAND_KV: makeKv({
      ...records,
      [`brand:${BRAND}`]: brandRecord,
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, status: 'on', hostname: 'shop.example.com' },
      ...serviceRecords,
    }),
    CLIENT_MFS_OBJECT: {
      idFromName: (name) => `id:${name}`,
      get: () => mfs,
    },
    BRAND_INVOICE_OBJECT: {
      idFromName: (name) => `id:${name}`,
      get: () => brandInvoices,
    },
    AUTH_WORKER: null,
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    ASSETS_BASE_URL: 'https://socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    DEFAULT_CURRENCY: 'BDT',
    INVOICE_TTL_SECONDS: '3600',
    PAYLINK_TTL_SECONDS: '3600',
    ...overrides,
  };
  env.__mfs = mfs;
  env.__brandInvoices = brandInvoices;
  return env;
}

export function makePaylink(overrides = {}) {
  return {
    link_id: LINK_ID,
    brand_unique_code: BRAND,
    title: 'Demo product',
    description: 'A demo payment link',
    image_url: '',
    payable_amount: 150,
    currency: 'BDT',
    product_type: 'digital',
    fields: [
      { name: 'customer_name', label: 'Your name', type: 'text', required: false, placeholder: '', options: [] },
      { name: 'customer_phone', label: 'Phone', type: 'tel', required: true, placeholder: '', options: [] },
    ],
    require_login: false,
    webhook_url: '',
    success_url: '',
    telegram_chat_id: '',
    drive_url: '',
    status: 'active',
    created_at: '2026-12-24T00:00:00.000Z',
    updated_at: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

export function makeInvoice(overrides = {}) {
  return {
    invoice_no: INVOICE_NO,
    order_id: INVOICE_NO,
    brand_unique_code: BRAND,
    link_id: LINK_ID,
    status: 'pending',
    product_type: 'digital',
    product_name: 'Demo product',
    description: 'A demo payment link',
    currency: 'BDT',
    product_price: 150,
    courier_charge: 0,
    advance_amount: 0,
    total_amount: 150,
    payable_amount: 150,
    cod_due: 0,
    requires_payment: true,
    customer_name: '',
    customer_phone: '',
    customer_email: '',
    fields: {},
    ref: '',
    require_login: false,
    customer_token: '',
    webhook_url: '',
    success_url: '',
    telegram_chat_id: '',
    drive_url: '',
    links: {},
    web_ts: currentTimestamp(),
    social_ts: currentTimestamp(),
    created_at: '2026-12-24T00:00:00.000Z',
    updated_at: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}


function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function signTestJwt(payload = {}, secret = JWT_SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body = {
    sub: 'customer@example.com',
    iss: 'social-agent',
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + 3600,
    brand_unique_code: BRAND,
    ...payload,
  };
  const encoder = new TextEncoder();
  const headerSegment = base64Url(encoder.encode(JSON.stringify(header)));
  const payloadSegment = base64Url(encoder.encode(JSON.stringify(body)));
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${headerSegment}.${payloadSegment}`));
  return `${headerSegment}.${payloadSegment}.${base64Url(new Uint8Array(signature))}`;
}

export async function signLink({ channel, brandUniqueCode = BRAND, recordId, payableAmount, ts = currentTimestamp() }) {
  const sig = await signCheckoutSignature({ channel, brandUniqueCode, recordId, payableAmount, ts }, HMAC_SECRET);
  return { sig, ts };
}

export function jsonRequest(path, { method = 'POST', body, token, headers = {} } = {}) {
  return new Request(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function getRequest(path, headers = {}) {
  return new Request(`${BASE}${path}`, { headers });
}

// Ready-to-use env with the paylink + invoice records every page test needs.
export function makePageEnv({ paylink = {}, invoice = {}, brand = {}, mfs = makeMfsStub(), brandInvoices = makeBrandInvoiceStub(), overrides = {} } = {}) {
  const paylinkRecord = makePaylink(paylink);
  const invoiceRecord = makeInvoice(invoice);
  return makeEnv({
    records: {
      [`paylink:${BRAND}:${paylinkRecord.link_id}`]: paylinkRecord,
      [`invoice:${BRAND}:${invoiceRecord.invoice_no}`]: invoiceRecord,
      [`order:${BRAND}:${invoiceRecord.order_id}`]: invoiceRecord.invoice_no,
      [`brand:${BRAND}`]: {
        brand_unique_code: BRAND,
        client_id: CLIENT_ID,
        status: 'on',
        hostname: 'shop.example.com',
        name: 'Demo Brand',
        badge_enabled: true,
        verify_phone: true,
        verify_trx_id: true,
        active_gateways: [
          { id: 'bkash', category: 'personal_mfs' },
          { id: 'bkash_merchant', category: 'local_merchant' },
          { id: 'stripe', category: 'international' },
        ],
        ...brand,
      },
    },
    mfs,
    brandInvoices,
    overrides,
  });
}

