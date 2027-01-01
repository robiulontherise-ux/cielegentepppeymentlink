// PDF rule: Site CAPI (`site_capi` / legacy `capi`) requires the CNAME Edge Cache
// (`cname_edge_cache` / legacy `custom-domain`); `social_capi` never does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import {
  activeServiceIds,
  buildPendingInvoice,
  checkServiceRequirements,
  signBillingLink,
} from '../src/pricing-core.js';
import { BASE, CLIENT_ID, HMAC_SECRET, authToken, makeEnv } from './payment-helpers.js';

const CATALOGUE = {
  currency: 'USD',
  services: [
    { id: 'custom-domain', name: 'CNAME Edge Cache (legacy id)', price: 2, available: true },
    { id: 'cname_edge_cache', name: 'CNAME Edge Cache', price: 2, available: true },
    { id: 'capi', name: 'Site CAPI (legacy id)', price: 2, available: true },
    { id: 'site_capi', name: 'Site CAPI', price: 2, available: true },
    { id: 'social_capi', name: 'Social CAPI', price: 2, available: true },
    { id: 'social_bot_base', name: 'Social Bot Base', price: 4, available: true },
  ],
};

function makeCapiEnv() {
  const { env } = makeEnv();
  env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.set('platform:pricing', JSON.stringify(CATALOGUE));
  return env;
}

function invoiceRequest(serviceIds) {
  return new Request(`${BASE}/api/invoices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
    body: JSON.stringify({ service_ids: serviceIds }),
  });
}

test('checkServiceRequirements enforces the CNAME rule for Site CAPI only', () => {
  assert.deepEqual(checkServiceRequirements(['site_capi'], []), {
    ok: false, error: 'cname_required', service_id: 'site_capi', missing: ['cname_edge_cache'],
  });
  assert.equal(checkServiceRequirements(['site_capi', 'cname_edge_cache'], []).ok, true);
  // Legacy ids behave identically: `capi` == Site CAPI, `custom-domain` == CNAME edge cache.
  assert.equal(checkServiceRequirements(['capi'], []).error, 'cname_required');
  assert.equal(checkServiceRequirements(['capi', 'custom-domain'], []).ok, true);
  // Already-active CNAME satisfies the rule.
  assert.equal(checkServiceRequirements(['capi'], ['custom-domain']).ok, true);
  assert.equal(checkServiceRequirements(['site_capi'], ['cname_edge_cache']).ok, true);
  // Social CAPI never needs CNAME, but requires an active Base Plan.
  assert.equal(checkServiceRequirements(['social_capi'], []).error, 'base_plan_required');
  assert.equal(checkServiceRequirements(['social_capi'], ['social_bot_base']).ok, true);
  assert.equal(checkServiceRequirements(['social_capi'], ['digital_social_base']).ok, true);
  assert.equal(checkServiceRequirements(['social_capi', 'capi'], ['social_bot_base']).error, 'cname_required');
  // Nothing requested -> nothing to enforce.
  assert.equal(checkServiceRequirements([], []).ok, true);
});

test('activeServiceIds ignores OFF and expired services', () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();
  const ids = activeServiceIds({
    'custom-domain': { status: 'on', expires_at: future },
    capi: { status: 'on', expires_at: past },
    notifications: { status: 'off', expires_at: future },
  });
  assert.deepEqual(ids, ['custom-domain']);
});

test('buying Site CAPI without the CNAME edge cache returns 400 cname_required', async () => {
  const env = makeCapiEnv();
  const response = await handleRequest(invoiceRequest(['capi']), env);
  assert.equal(response.status, 400);
  const json = await response.json();
  assert.equal(json.error, 'cname_required');
  assert.equal(json.service_id, 'site_capi');
  assert.deepEqual(json.missing, ['cname_edge_cache']);

  const split = await handleRequest(invoiceRequest(['site_capi']), env);
  assert.equal(split.status, 400);
  assert.equal((await split.json()).error, 'cname_required');
});

test('buying Site CAPI with the CNAME edge cache (either id) succeeds', async () => {
  for (const pair of [['capi', 'custom-domain'], ['site_capi', 'cname_edge_cache']]) {
    const response = await handleRequest(invoiceRequest(pair), makeCapiEnv());
    assert.equal(response.status, 201, `${pair.join(' + ')} must be allowed`);
    const json = await response.json();
    assert.equal(json.ok, true);
    assert.equal(json.invoice.status, 'pending');
  }
});

test('buying Social CAPI never needs a CNAME, only an active Base Plan', async () => {
  const blocked = await handleRequest(invoiceRequest(['social_capi']), makeCapiEnv());
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, 'base_plan_required');

  const env = makeCapiEnv();
  const stub = env.CLIENT_BILLING_OBJECT.get(CLIENT_ID);
  stub.state().services.social_bot_base = {
    status: 'on',
    expires_at: new Date(Date.now() + 10 * 86400000).toISOString(),
  };
  const response = await handleRequest(invoiceRequest(['social_capi']), env);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).ok, true);
});

test('an already active CNAME edge cache lets Site CAPI be bought alone', async () => {
  const env = makeCapiEnv();
  const stub = env.CLIENT_BILLING_OBJECT.get(CLIENT_ID);
  stub.state().services['custom-domain'] = {
    status: 'on',
    expires_at: new Date(Date.now() + 10 * 86400000).toISOString(),
  };
  const response = await handleRequest(invoiceRequest(['capi']), env);
  assert.equal(response.status, 201);
});

test('paying (enabling) a Site CAPI invoice without CNAME returns 400 cname_required', async () => {
  const env = makeCapiEnv();
  const stub = env.CLIENT_BILLING_OBJECT.get(CLIENT_ID);
  const invoice = buildPendingInvoice({
    clientId: CLIENT_ID,
    kind: 'services',
    items: [{ service_id: 'capi', name: 'Site CAPI', price: 2, days: 30 }],
    amount: 2,
    currency: 'USD',
  });
  await stub.createInvoice(invoice);
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put(`billing_invoice:${invoice.invoice_no}`, JSON.stringify({
    client_id: CLIENT_ID,
    amount: invoice.amount,
    kind: 'services',
    created_at: invoice.created_at,
  }));
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signBillingLink({
    clientId: CLIENT_ID,
    invoiceNo: invoice.invoice_no,
    amount: invoice.amount,
    ts,
  }, HMAC_SECRET);
  const response = await handleRequest(new Request(
    `${BASE}/api/invoices/${encodeURIComponent(invoice.invoice_no)}/pay?sig=${sig}&ts=${ts}`,
    { method: 'POST' },
  ), env);
  assert.equal(response.status, 400);
  const json = await response.json();
  assert.equal(json.error, 'cname_required');
  // Nothing was enabled by the rejected payment.
  assert.equal(stub.state().invoices[invoice.invoice_no].status, 'pending');
  assert.equal(stub.state().services.capi, undefined);
});
