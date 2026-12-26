import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import {
  BRAND,
  CLIENT_ID,
  INVOICE_NO,
  getRequest,
  jsonRequest,
  makeBrandInvoiceStub,
  makeInvoice,
  makeMfsStub,
  makePageEnv,
  signLink,
  signTestJwt,
} from './fixtures.js';

async function step2(env, extra = '') {
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  return handleRequest(getRequest(`/web/${BRAND}/${INVOICE_NO}?sig=${sig}&ts=${ts}${extra}`), env);
}

test('Step 3 embeds the MFS status URL, both verify modes and the checkout socket', async () => {
  const env = makePageEnv();
  const response = await step2(env);
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.ok(html.includes(`/api/mfs/status?client_id=${CLIENT_ID}\\u0026brand_id=${BRAND}`), 'status URL is embedded');
  assert.match(html, /"verify_phone":true/);
  assert.match(html, /"verify_trx_id":true/);
  assert.ok(html.includes(`/ws/checkout/${INVOICE_NO}?brand_id=${BRAND}`), 'checkout socket URL is embedded');
  assert.match(html, /data-mfs-mode="verify_phone"/);
  assert.match(html, /data-mfs-mode="verify_trx_id"/);
  assert.match(html, /Phone Number \(10 minutes\)/);
  assert.match(html, /TrxID \(24 hours\)/);
  assert.match(html, /id="sa-report"/);
  assert.match(html, /id="sa-continue"/);
  assert.match(html, /"zero_extra_call":true/);
});

test('the green scalloped seal only renders when badge_enabled === true', async () => {
  const withBadge = await (await step2(makePageEnv())).text();
  assert.match(withBadge, /class="sa-seal"/);
  assert.match(withBadge, /Secured by Social Agent/);
  assert.match(withBadge, /#10b981/i);

  const withoutBadge = await (await step2(makePageEnv({ brand: { badge_enabled: false } }))).text();
  assert.equal(withoutBadge.includes('class="sa-seal"'), false);
});

test('?step=gateways is refresh safe and Continue stays a zero-call view flip', async () => {
  const html = await (await step2(makePageEnv(), '&step=gateways')).text();
  assert.match(html, /"initial_step":"gateways"/);
  assert.match(html, /<section id="sa-gateways">/);
  assert.match(html, /showGateways\(true\)/);
  assert.match(html, /history\.replaceState/);
});

test('OFFLINE Personal MFS renders a warning path and disabled gateway buttons', async () => {
  const mfs = makeMfsStub({ online: false });
  const html = await (await step2(makePageEnv({ mfs }))).text();
  assert.match(html, /"personal_mfs":\{"online":false/);
  assert.match(html, /data-category="personal_mfs" data-offline="1" disabled/);
  assert.match(html, /Offline/);
  assert.match(html, /sa-mfs-warning/);
  assert.match(html, /markOffline/);
});

test('only verify_phone enabled shows a single mode, only verify_trx_id shows the other', async () => {
  const phoneOnly = await (await step2(makePageEnv({ invoice: { verify_phone: true, verify_trx_id: false } }))).text();
  assert.match(phoneOnly, /"verify_phone":true/);
  assert.match(phoneOnly, /"verify_trx_id":false/);

  const trxOnly = await (await step2(makePageEnv({ invoice: { verify_phone: false, verify_trx_id: true } }))).text();
  assert.match(trxOnly, /"verify_phone":false/);
  assert.match(trxOnly, /"verify_trx_id":true/);
});

test('GET /api/mfs/status calls the ClientMfsObject once and returns devices/numbers', async () => {
  const mfs = makeMfsStub();
  const env = makePageEnv({ mfs });
  const response = await handleRequest(getRequest(`/api/mfs/status?client_id=${CLIENT_ID}&brand_id=${BRAND}`), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.client_id, CLIENT_ID);
  assert.equal(body.brand_id, BRAND);
  assert.equal(body.online, true);
  assert.equal(Array.isArray(body.devices), true);
  assert.equal(mfs.calls.status, 1);
});

test('GET /api/mfs/status resolves client_id from the brand when omitted', async () => {
  const mfs = makeMfsStub();
  const env = makePageEnv({ mfs });
  const response = await handleRequest(getRequest(`/api/mfs/status?brand=${BRAND}`), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).client_id, CLIENT_ID);
});

test('POST /api/internal/brand-invoices/sync requires the brand api key and mirrors the invoice', async () => {
  const brandInvoices = makeBrandInvoiceStub();
  const mfs = makeMfsStub();
  const env = makePageEnv({ brandInvoices, mfs, brand: { api_key: 'pk_live_internal_sync' } });
  const invoice = makeInvoice();

  const unauthorized = await handleRequest(
    jsonRequest('/api/internal/brand-invoices/sync', { body: { invoice } }),
    env,
  );
  assert.equal(unauthorized.status, 401);

  const ok = await handleRequest(
    jsonRequest('/api/internal/brand-invoices/sync', { token: 'pk_live_internal_sync', body: { invoice } }),
    env,
  );
  assert.equal(ok.status, 200);
  const json = await ok.json();
  assert.equal(json.ok, true);
  assert.equal(brandInvoices.calls.upsert.length, 1);
  assert.equal(brandInvoices.calls.upsert[0].invoice_no, INVOICE_NO);
  assert.equal(mfs.calls.pending.length, 1, 'Personal MFS pending invoice is registered too');
  assert.equal(mfs.calls.pending[0].brand_id, BRAND);
});

test('GET /api/brand-invoices requires a JWT and scopes the list to the owner', async () => {
  const brandInvoices = makeBrandInvoiceStub({
    invoices: [[INVOICE_NO, { invoice_no: INVOICE_NO, status: 'pending', created_at: new Date().toISOString() }]],
  });
  const env = makePageEnv({ brandInvoices });

  const anonymous = await handleRequest(getRequest(`/api/brand-invoices?brand=${BRAND}`), env);
  assert.equal(anonymous.status, 401);

  const otherBrandToken = await signTestJwt({ sub: 'owner@example.com', brand_unique_code: '99-000099' });
  const otherBrand = await handleRequest(
    getRequest(`/api/brand-invoices?brand=${BRAND}`, { authorization: `Bearer ${otherBrandToken}` }),
    env,
  );
  assert.equal(otherBrand.status, 403);

  const ownerToken = await signTestJwt({ sub: 'owner@example.com', client_id: CLIENT_ID });
  const owner = await handleRequest(
    getRequest(`/api/brand-invoices?brand=${BRAND}`, { authorization: `Bearer ${ownerToken}` }),
    env,
  );
  assert.equal(owner.status, 200);
  const body = await owner.json();
  assert.equal(body.ok, true);
  assert.equal(body.invoices.length, 1);
  assert.equal(brandInvoices.calls.list.length, 1);
});

