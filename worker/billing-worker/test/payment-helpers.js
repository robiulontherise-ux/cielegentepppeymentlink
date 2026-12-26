import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';
import {
  applyServiceStateToKvs,
  buildPendingInvoice,
  createBillingState,
  dueServiceReminders,
  markBillingInvoicePaid,
  upsertBillingInvoice,
} from '../src/pricing-core.js';
import {
  buildPaymentSession,
  isAllowedEmailSender,
  matchEmailToSession,
  matchSmsToSession,
  normalizeSenderPhone,
  parseEmailAuthResults,
} from '../src/payment-core.js';

const BASE = 'https://billing.socialagent.site';
const CLIENT_ID = 'client-1';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authToken() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: 'owner@example.com',
    client_id: CLIENT_ID,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: 'jti-1',
  });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
  };
}

function createStub(clientId, env) {
  let state = createBillingState();
  state.client_id = clientId;
  return {
    state: () => state,
    async createInvoice(invoice) {
      const result = upsertBillingInvoice(state, invoice);
      state = result.state;
      return { ok: true, invoice: result.invoice };
    },
    async markPaid({ invoice_no, patch = {} }) {
      const result = markBillingInvoicePaid(state, invoice_no, { patch });
      state = result.state;
      let kv = { ok: false };
      if (result.enabled.length) {
        kv = await applyServiceStateToKvs(env, clientId, result.enabled.map((entry) => ({
          ...entry,
          status: 'on',
          invoice_no,
        })));
      }
      return { ok: true, invoice: result.invoice, enabled: result.enabled, kv };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async getServices() { return { ok: true, services: state.services }; },
    async listInvoices() { return { ok: true, invoices: [] }; },
    async cancelInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no];
      if (!invoice) return { ok: false, error: 'invoice_not_found' };
      return { ok: true, invoice };
    },
  };
}

function makeEnv() {
  const serviceKv = makeKv({
    'platform:pricing': JSON.stringify({
      currency: 'USD',
      services: [
        { id: 'no-code-website', name: 'No-Code Website Builder', price: 5, available: true },
        { id: 'personal-mfs', name: 'Personal MFS', price: 2, available: true },
        { id: 'notifications', name: 'Notifications', price: 2, available: true },
      ],
    }),
  });
  const brandKv = makeKv();
  const stubs = new Map();
  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    CLIENT_BILLING_OBJECT: {
      idFromName: (name) => name,
      get: (name) => {
        if (!stubs.has(name)) stubs.set(name, createStub(name, env));
        return stubs.get(name);
      },
    },
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BILLING_HOST: 'billing.socialagent.site',
  };
  return { env, serviceKv, brandKv };
}

function post(path, { token, body } = {}) {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
}

async function createInvoice(env, serviceIds = ['personal-mfs']) {
  const response = await handleRequest(post('/api/invoices', {
    token: authToken(),
    body: { service_ids: serviceIds },
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  const url = new URL(`${BASE}${json.pay_url}`);
  return {
    invoice: json.invoice,
    sig: url.searchParams.get('sig'),
    ts: url.searchParams.get('ts'),
  };
}

function webhookSignature(text) {
  return createHmac('sha256', HMAC_SECRET).update(text).digest('hex');
}

export {
  BASE,
  CLIENT_ID,
  JWT_SECRET,
  HMAC_SECRET,
  signJwt,
  authToken,
  makeKv,
  makeEnv,
  post,
  createInvoice,
  webhookSignature,
};
