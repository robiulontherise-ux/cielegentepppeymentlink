import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest as handleBillingRequest } from '../src/index.js';
import {
  createBillingState,
  markBillingInvoicePaid,
  removeRevokedServicesFromKvs,
  revokeBillingInvoice,
  upsertBillingInvoice,
} from '../src/pricing-core.js';
import { buildSubscriptionsOverview } from '../../shared/subscriptionAnalytics.js';

const TEST_HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '', limit = 1000 } = {}) {
      const keys = [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .slice(0, limit)
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function hmacHex(secret, value) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function makeFakeBillingNamespace(envRef) {
  const states = new Map();
  return {
    states,
    idFromName(name) {
      return { name };
    },
    get(id) {
      const clientId = String(id?.name || '');
      const getState = () => {
        if (!states.has(clientId)) states.set(clientId, createBillingState());
        return states.get(clientId);
      };
      return {
        async getInvoice({ invoice_no }) {
          const inv = getState().invoices?.[invoice_no] || null;
          return inv ? { ok: true, invoice: inv } : { ok: false, error: 'invoice_not_found' };
        },
        async revokeInvoice({ invoice_no, brand_code }) {
          const res = revokeBillingInvoice(getState(), invoice_no, { brandCode: brand_code });
          if (!res.ok) return { ok: false, error: res.error };
          states.set(clientId, res.state);
          const kv = await removeRevokedServicesFromKvs(
            envRef(),
            clientId,
            res.revoked_services,
            invoice_no,
          );
          return {
            ok: true,
            already: res.already,
            invoice: res.invoice,
            revoked_services: res.revoked_services,
            services: res.state.services,
            kv,
          };
        },
      };
    },
  };
}

function seedFixture() {
  const clientA = 'client-brand-2';
  const clientB = 'client-other-brand';
  const brandCode = '2-000002';
  const otherBrandCode = '9-000009';
  const invoiceId = 'BIL-20270101-88A6705C';
  const otherInvoiceId = 'BIL-20270101-OTHER123';
  const now = new Date();
  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const paidAt = now.toISOString();
  const futureIso = new Date(now.getTime() + 30 * 86400_000).toISOString();

  let billingEnv = null;
  const billingNs = makeFakeBillingNamespace(() => billingEnv);

  let stateA = createBillingState();
  stateA = upsertBillingInvoice(stateA, {
    invoice_no: invoiceId,
    client_id: clientA,
    kind: 'services',
    status: 'pending',
    currency: 'BDT',
    amount: 500,
    items: [
      { service_id: 'social_bot_base', name: 'Social Bot Base', price: 500, days: 30 },
      { service_id: 'order_mode_full_cod', name: 'Full COD Order Mode', price: 0, days: 30 },
    ],
    meta: { brand_unique_code: brandCode },
    created_at: paidAt,
  }).state;
  stateA = markBillingInvoicePaid(stateA, invoiceId).state;
  stateA.services.courier = {
    status: 'on',
    expires_at: futureIso,
    invoice_no: 'BIL-20270101-KEEPME01',
    updated_at: paidAt,
  };
  billingNs.states.set(clientA, stateA);

  const serviceKv = makeKv({
    [`billing_invoice:${invoiceId}`]: JSON.stringify({
      invoice_no: invoiceId,
      client_id: clientA,
      brand_unique_code: brandCode,
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 500,
      gross_amount: 500,
      services: ['Social Bot Base', 'Full COD Order Mode'],
      created_at: paidAt,
      paid_at: paidAt,
    }),
    [`billing_invoice:${otherInvoiceId}`]: JSON.stringify({
      invoice_no: otherInvoiceId,
      client_id: clientB,
      brand_unique_code: otherBrandCode,
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 1200,
      gross_amount: 1200,
      services: ['Social Bot Base'],
      created_at: paidAt,
      paid_at: paidAt,
    }),
    [`client:${clientA}:services`]: JSON.stringify({
      client_id: clientA,
      services: {
        social_bot_base: { status: 'on', expires_at: futureIso, invoice_no: invoiceId, updated_at: paidAt },
        order_mode_full_cod: { status: 'on', expires_at: futureIso, invoice_no: invoiceId, updated_at: paidAt },
        courier: { status: 'on', expires_at: futureIso, invoice_no: 'BIL-20270101-KEEPME01', updated_at: paidAt },
      },
    }),
  });

  const brandKv = makeKv({
    [`brand:${brandCode}`]: JSON.stringify({ brand_unique_code: brandCode, brand_name: 'Demo Brand', client_id: clientA }),
    [`brand:${otherBrandCode}`]: JSON.stringify({ brand_unique_code: otherBrandCode, brand_name: 'Other Brand', client_id: clientB }),
    [`client:${clientA}:services`]: JSON.stringify({
      client_id: clientA,
      services: {
        social_bot_base: { status: 'on', expires_at: futureIso, invoice_no: invoiceId, updated_at: paidAt },
        order_mode_full_cod: { status: 'on', expires_at: futureIso, invoice_no: invoiceId, updated_at: paidAt },
        courier: { status: 'on', expires_at: futureIso, invoice_no: 'BIL-20270101-KEEPME01', updated_at: paidAt },
      },
    }),
    [`client:${clientB}:services`]: JSON.stringify({
      client_id: clientB,
      services: {
        social_bot_base: { status: 'on', expires_at: futureIso, invoice_no: otherInvoiceId, updated_at: paidAt },
      },
    }),
  });

  billingEnv = {
    HMAC_SECRET: TEST_HMAC_SECRET,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
    CLIENT_BILLING_OBJECT: billingNs,
  };

  return {
    clientA,
    clientB,
    brandCode,
    otherBrandCode,
    invoiceId,
    otherInvoiceId,
    monthKey,
    serviceKv,
    brandKv,
    billingNs,
    billingEnv,
  };
}

test('billing-worker /internal/services/revoke-invoice enforces HMAC, validates inputs, clears only target services & analytics', async () => {
  const {
    clientA,
    clientB,
    brandCode,
    otherBrandCode,
    invoiceId,
    otherInvoiceId,
    monthKey,
    serviceKv,
    brandKv,
    billingNs,
    billingEnv,
  } = seedFixture();

  const ts = String(Math.floor(Date.now() / 1000));
  const callRevoke = (body) =>
    handleBillingRequest(
      new Request('https://billing.socialagent.site/internal/services/revoke-invoice', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      billingEnv,
    );

  // 1. Invalid HMAC signature -> 401
  const badSig = await callRevoke({
    brand_code: brandCode,
    invoice_id: invoiceId,
    confirm: true,
    ts,
    signature: '0'.repeat(64),
  });
  assert.equal(badSig.status, 401);

  // 2. Missing confirm / brand_code / invoice_id -> 400
  const sig = hmacHex(TEST_HMAC_SECRET, `invoice-revoke|${brandCode}|${invoiceId}|${ts}`);
  assert.equal(
    (await callRevoke({ brand_code: brandCode, invoice_id: invoiceId, confirm: false, ts, signature: sig })).status,
    400,
  );
  assert.equal(
    (await callRevoke({ brand_code: '', invoice_id: invoiceId, confirm: true, ts, signature: sig })).status,
    400,
  );
  assert.equal(
    (await callRevoke({ brand_code: brandCode, invoice_id: '', confirm: true, ts, signature: sig })).status,
    400,
  );

  // 3. Wrong brand_code for invoice -> 403
  const wrongSig = hmacHex(TEST_HMAC_SECRET, `invoice-revoke|${otherBrandCode}|${invoiceId}|${ts}`);
  const wrongBrand = await callRevoke({
    brand_code: otherBrandCode,
    invoice_id: invoiceId,
    confirm: true,
    ts,
    signature: wrongSig,
  });
  assert.equal(wrongBrand.status, 403);

  // 4. Unknown invoice -> 404
  const missingSig = hmacHex(TEST_HMAC_SECRET, `invoice-revoke|${brandCode}|BIL-MISSING-0001|${ts}`);
  const missingInv = await callRevoke({
    brand_code: brandCode,
    invoice_id: 'BIL-MISSING-0001',
    confirm: true,
    ts,
    signature: missingSig,
  });
  assert.equal(missingInv.status, 404);

  // 5. Analytics before revocation include both brands
  const loadInvoices = () => [
    JSON.parse(serviceKv.store.get(`billing_invoice:${invoiceId}`)),
    JSON.parse(serviceKv.store.get(`billing_invoice:${otherInvoiceId}`)),
  ];
  const beforeOverview = buildSubscriptionsOverview({ invoices: loadInvoices(), month: monthKey });
  assert.equal(beforeOverview.summary.current_month_total_brands, 2);

  // 6. Valid revocation clears ONLY services tied to BIL-20270101-88A6705C on 2-000002
  const validRes = await callRevoke({
    brand_code: brandCode,
    invoice_id: invoiceId,
    confirm: true,
    ts,
    signature: sig,
  });
  assert.equal(validRes.status, 200);
  const validBody = await validRes.json();
  assert.equal(validBody.ok, true);
  assert.equal(validBody.status, 'revoked');
  assert.deepEqual(validBody.revoked_services.sort(), ['order_mode_full_cod', 'social_bot_base']);

  // DO state updated, unrelated service kept
  const doState = billingNs.states.get(clientA);
  assert.equal(doState.invoices[invoiceId].status, 'revoked');
  assert.equal(doState.invoices[invoiceId].paid_at, '');
  assert.ok(doState.invoices[invoiceId].revoked_at);
  assert.equal(doState.services.social_bot_base, undefined);
  assert.equal(doState.services.order_mode_full_cod, undefined);
  assert.equal(doState.services.courier.status, 'on');

  // Both KVs updated, unrelated service kept
  for (const kv of [serviceKv, brandKv]) {
    const doc = JSON.parse(await kv.get(`client:${clientA}:services`));
    assert.equal(doc.services.social_bot_base, undefined);
    assert.equal(doc.services.order_mode_full_cod, undefined);
    assert.equal(doc.services.courier.status, 'on');
  }

  // Brand record and other brand remain untouched
  const brandRecord = JSON.parse(await brandKv.get(`brand:${brandCode}`));
  assert.equal(brandRecord.brand_name, 'Demo Brand');
  const otherServices = JSON.parse(await brandKv.get(`client:${clientB}:services`));
  assert.equal(otherServices.services.social_bot_base.status, 'on');
  const otherInvDoc = JSON.parse(await serviceKv.get(`billing_invoice:${otherInvoiceId}`));
  assert.equal(otherInvDoc.status, 'paid');

  // Analytics drop revoked invoice immediately
  const afterOverview = buildSubscriptionsOverview({ invoices: loadInvoices(), month: monthKey });
  assert.equal(afterOverview.summary.current_month_total_brands, 1);
  assert.equal(afterOverview.rows[0].brand_code, otherBrandCode);

  // 7. Idempotent repeat call returns 200 revoked
  const repeatRes = await callRevoke({
    brand_code: brandCode,
    invoice_id: invoiceId,
    confirm: true,
    ts,
    signature: sig,
  });
  assert.equal(repeatRes.status, 200);
  const repeatBody = await repeatRes.json();
  assert.equal(repeatBody.ok, true);
  assert.equal(repeatBody.status, 'revoked');
  assert.equal(repeatBody.already, true);
});

test('POST /api/access/admin/services/revoke-invoice enforces SuperAdmin auth (401/403), exact inputs, and updates analytics', async (t) => {
  let handleAccessRequest;
  try {
    ({ handleRequest: handleAccessRequest } = await import('../../accessmaintainworker/src/index.js'));
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && /'pg'/.test(String(err?.message || ''))) {
      t.skip('pg package is not installed in this local environment (runs in CI)');
      return;
    }
    throw err;
  }

  const {
    authToken,
    baseEnv,
    fakeDb,
    request: accessRequest,
    roleRow,
  } = await import('../../accessmaintainworker/test/helpers.js');

  const {
    clientA,
    clientB,
    brandCode,
    otherBrandCode,
    invoiceId,
    otherInvoiceId,
    monthKey,
    serviceKv,
    brandKv,
  } = seedFixture();

  const superAdminEmail = 'superadmin@example.com';
  const merchantEmail = 'merchant@example.com';
  const db = fakeDb((sql, params) => {
    const email = String(params[0] || '').toLowerCase();
    if (sql.includes('from public.profiles') || sql.includes('lower(p.email)')) {
      if (email === superAdminEmail) return { rows: [roleRow('super_admin', [], 'active', superAdminEmail)] };
      if (email === merchantEmail) return { rows: [roleRow('sub_admin', ['pricing'], 'active', merchantEmail)] };
    }
    return { rows: [] };
  });

  const accessEnv = baseEnv(db, {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
  });
  const superAdminToken = authToken(superAdminEmail);
  const merchantToken = authToken(merchantEmail);

  // Unauthenticated -> 401
  assert.equal(
    (await handleAccessRequest(
      accessRequest('/api/access/admin/services/revoke-invoice', {
        method: 'POST',
        body: { brand_code: brandCode, invoice_id: invoiceId, confirm: true },
      }),
      accessEnv,
    )).status,
    401,
  );

  // Non-SuperAdmin -> 403
  assert.equal(
    (await handleAccessRequest(
      accessRequest('/api/access/admin/services/revoke-invoice', {
        method: 'POST',
        token: merchantToken,
        body: { brand_code: brandCode, invoice_id: invoiceId, confirm: true },
      }),
      accessEnv,
    )).status,
    403,
  );

  // Missing confirm / brand_code / invoice_id -> 400
  assert.equal(
    (await handleAccessRequest(
      accessRequest('/api/access/admin/services/revoke-invoice', {
        method: 'POST',
        token: superAdminToken,
        body: { brand_code: brandCode, invoice_id: invoiceId },
      }),
      accessEnv,
    )).status,
    400,
  );

  // Wrong brand_code -> 403
  assert.equal(
    (await handleAccessRequest(
      accessRequest('/api/access/admin/services/revoke-invoice', {
        method: 'POST',
        token: superAdminToken,
        body: { brand_code: otherBrandCode, invoice_id: invoiceId, confirm: true },
      }),
      accessEnv,
    )).status,
    403,
  );

  // Unknown invoice -> 404
  assert.equal(
    (await handleAccessRequest(
      accessRequest('/api/access/admin/services/revoke-invoice', {
        method: 'POST',
        token: superAdminToken,
        body: { brand_code: brandCode, invoice_id: 'BIL-MISSING-0001', confirm: true },
      }),
      accessEnv,
    )).status,
    404,
  );

  // Valid revocation clears target invoice services & drops it from overview
  const validRes = await handleAccessRequest(
    accessRequest('/api/access/admin/services/revoke-invoice', {
      method: 'POST',
      token: superAdminToken,
      body: { brand_code: brandCode, invoice_id: invoiceId, confirm: true },
    }),
    accessEnv,
  );
  assert.equal(validRes.status, 200);
  const validBody = await validRes.json();
  assert.equal(validBody.ok, true);
  assert.equal(validBody.status, 'revoked');
  assert.deepEqual(validBody.revoked_services.sort(), ['order_mode_full_cod', 'social_bot_base']);

  const clientAServices = JSON.parse(await brandKv.get(`client:${clientA}:services`));
  assert.equal(clientAServices.services.social_bot_base, undefined);
  assert.equal(clientAServices.services.order_mode_full_cod, undefined);
  assert.equal(clientAServices.services.courier.status, 'on');

  const clientBServices = JSON.parse(await brandKv.get(`client:${clientB}:services`));
  assert.equal(clientBServices.services.social_bot_base.status, 'on');
  assert.equal(JSON.parse(await brandKv.get(`brand:${brandCode}`)).brand_name, 'Demo Brand');
  assert.equal(JSON.parse(await serviceKv.get(`billing_invoice:${otherInvoiceId}`)).status, 'paid');

  const afterOverviewRes = await handleAccessRequest(
    accessRequest(`/api/access/admin/subscriptions/overview?month=${monthKey}`, { token: superAdminToken }),
    accessEnv,
  );
  assert.equal(afterOverviewRes.status, 200);
  const afterOverview = await afterOverviewRes.json();
  assert.equal(afterOverview.summary.current_month_total_brands, 1);
  assert.equal(afterOverview.rows[0].brand_code, otherBrandCode);
});
