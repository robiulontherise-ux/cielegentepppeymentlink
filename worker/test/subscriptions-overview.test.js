import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  SUBSCRIPTION_CATEGORIES,
  buildSubscriptionsOverview,
  classifySubscriptionCategory,
  computeDelta,
  hasPriorPaidSubscriptionCycle,
} from '../shared/subscriptionAnalytics.js';
import { handleRequest as handleBillingRequest } from '../billing-worker/src/index.js';
import {
  createBillingState,
  markBillingInvoicePaid,
  upsertBillingInvoice,
} from '../billing-worker/src/pricing-core.js';
import {
  couponValidateText,
  signCouponRequest,
} from '../shared/couponSignature.js';
import { PAY_METHODS_KV_KEY } from '../shared/payMethods.js';
import {
  HMAC_SECRET,
  JWT_SECRET,
  authToken,
  baseEnv,
  fakeDb,
  request as accessRequest,
  roleRow,
} from '../accessmaintainworker/test/helpers.js';

function makeListableKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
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

function hmacHex(secret, text) {
  return createHmac('sha256', secret).update(text).digest('hex');
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function signBillingJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function billingAuthToken(clientId = 'client-brand-a') {
  const now = Math.floor(Date.now() / 1000);
  return signBillingJwt({
    sub: 'owner@branda.example',
    client_id: clientId,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

// ---------------------------------------------------------------------------
// 1. 4-Category Mutually-Exclusive Precedence
// ---------------------------------------------------------------------------
test('classifySubscriptionCategory enforces strict precedence: admin_full_discount > admin_discount > influencer_discount > full_payment', () => {
  // 1. 100% Free Grant beats everything
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 0,
      discountPct: 20,
      couponKind: 'influencer',
      grantActive: true,
      grantDiscountPct: 100,
      paidVia: 'free_grant',
      cycleNumber: 1,
    }),
    'admin_full_discount',
  );

  // 2. 100% Admin Coupon beats partial grant and influencer
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 0,
      discountPct: 100,
      couponKind: 'admin',
      grantActive: false,
      paidVia: 'coupon_100',
      cycleNumber: 1,
    }),
    'admin_full_discount',
  );

  // 3. Partial Admin Grant (1%–99%) beats Influencer Discount
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 500,
      discountPct: 50,
      couponKind: 'influencer',
      grantActive: true,
      grantDiscountPct: 50,
      cycleNumber: 1,
    }),
    'admin_discount',
  );

  // 4. Partial Admin Coupon (1%–99%)
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 700,
      discountPct: 30,
      couponKind: 'admin',
      grantActive: false,
      cycleNumber: 2,
      isRenewal: true,
    }),
    'admin_discount',
  );

  // 5. Influencer Discount applies strictly on Month 1
  const janStart = Date.UTC(2027, 0, 5);
  const janEnd = Date.UTC(2027, 1, 1) - 1;
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 800,
      discountPct: 20,
      couponKind: 'influencer',
      grantActive: false,
      cycleNumber: 1,
      isRenewal: false,
      startedAtMs: janStart,
      monthEndMs: janEnd,
    }),
    'influencer_discount',
  );

  // 6. Influencer Discount on Month 2 / Renewal moves strictly to full_payment
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 800,
      discountPct: 20,
      couponKind: 'influencer',
      grantActive: false,
      cycleNumber: 2,
      isRenewal: true,
      startedAtMs: Date.UTC(2027, 1, 5),
      monthEndMs: Date.UTC(2027, 2, 1) - 1,
    }),
    'full_payment',
  );

  // 7. Plain regular payment -> full_payment
  assert.equal(
    classifySubscriptionCategory({
      originalAmount: 1000,
      netAmount: 1000,
      discountPct: 0,
      couponKind: '',
      grantActive: false,
      cycleNumber: 1,
    }),
    'full_payment',
  );
});

// ---------------------------------------------------------------------------
// 2. MoM Delta Math — No NaN / Infinity when prev === 0
// ---------------------------------------------------------------------------
test('computeDelta handles prev === 0 cleanly with zero NaN or Infinity', () => {
  const zeroToZero = computeDelta(0, 0);
  assert.deepEqual(zeroToZero, {
    prev: 0,
    current: 0,
    delta: 0,
    delta_pct: 0,
    trend: 'flat',
  });

  const zeroToPositive = computeDelta(0, 1500);
  assert.equal(zeroToPositive.prev, 0);
  assert.equal(zeroToPositive.current, 1500);
  assert.equal(zeroToPositive.delta, 1500);
  assert.equal(zeroToPositive.delta_pct, null);
  assert.equal(zeroToPositive.trend, 'up');
  assert.equal(Number.isNaN(zeroToPositive.delta_pct), false);

  const positiveGrowth = computeDelta(1000, 1250);
  assert.equal(positiveGrowth.delta, 250);
  assert.equal(positiveGrowth.delta_pct, 25);
  assert.equal(positiveGrowth.trend, 'up');

  const decline = computeDelta(1000, 750);
  assert.equal(decline.delta, -250);
  assert.equal(decline.delta_pct, -25);
  assert.equal(decline.trend, 'down');
});

// ---------------------------------------------------------------------------
// 3. Strict 1st-Month-Only Influencer Rule (unit + billing-worker HTTP + overview)
// ---------------------------------------------------------------------------
test('hasPriorPaidSubscriptionCycle ignores top-up invoices and blocks influencer discount on Month 2+', () => {
  // Only a top-up invoice -> still eligible for Month 1 influencer discount
  const onlyTopup = hasPriorPaidSubscriptionCycle([
    { invoice_no: 'INV-TOP-1', kind: 'exam_wallet_topup', status: 'paid', client_id: 'c1', meta: { brand_unique_code: 'BR1' } },
  ], { brandCode: 'BR1', clientId: 'c1' });
  assert.equal(onlyTopup.eligible, true);
  assert.equal(onlyTopup.cycle_number, 1);

  // Prior paid service subscription -> NOT eligible for influencer discount
  const secondCycle = hasPriorPaidSubscriptionCycle([
    {
      invoice_no: 'INV-SVC-1',
      kind: 'services',
      status: 'paid',
      client_id: 'c1',
      paid_at: '2027-01-05T10:00:00.000Z',
      meta: { brand_unique_code: 'BR1', coupon: { code: 'INFL20', kind: 'influencer' } },
    },
  ], { brandCode: 'BR1', clientId: 'c1' });
  assert.equal(secondCycle.eligible, false);
  assert.equal(secondCycle.cycle_number, 2);
  assert.equal(secondCycle.reason, 'influencer_first_month_only');
  assert.match(secondCycle.message, /first month only/i);
});

test('billing-worker rejects influencer coupon with 400 influencer_first_month_only on Month 2+ (create & apply-coupon)', async () => {
  const CLIENT_ID = 'client-brand-a';
  const kv = makeListableKv({
    'platform:pricing': JSON.stringify({
      currency: 'BDT',
      services: [
        { id: 'social_bot_base', name: 'Social Bot Base', price: 1000, available: true, visible: true },
      ],
      combos: [],
    }),
    [PAY_METHODS_KV_KEY]: JSON.stringify({ methods: {} }),
    'billing_invoice:INV-MONTH2': JSON.stringify({ invoice_no: 'INV-MONTH2', client_id: CLIENT_ID, amount: 1000, status: 'pending' }),
  });

  let state = createBillingState();
  state.client_id = CLIENT_ID;
  // Seed Month 1 paid invoice (used influencer coupon INFL20)
  const inv1 = upsertBillingInvoice(state, {
    invoice_no: 'INV-MONTH1',
    client_id: CLIENT_ID,
    kind: 'services',
    status: 'pending',
    currency: 'BDT',
    amount: 800,
    items: [{ service_id: 'social_bot_base', name: 'Social Bot Base', price: 1000 }],
    meta: {
      brand_unique_code: 'BRANDA',
      coupon: { code: 'INFL20', kind: 'influencer', discount_pct: 20, gross_amount: 1000 },
    },
  });
  state = markBillingInvoicePaid(inv1.state, 'INV-MONTH1', {
    paid_via: 'nagad',
    paid_at: '2027-01-05T10:00:00.000Z',
  }).state;

  // Seed a pending Month 2 invoice (for apply-coupon test)
  const inv2 = upsertBillingInvoice(state, {
    invoice_no: 'INV-MONTH2',
    client_id: CLIENT_ID,
    kind: 'services',
    status: 'pending',
    currency: 'BDT',
    amount: 1000,
    items: [{ service_id: 'social_bot_base', name: 'Social Bot Base', price: 1000 }],
    meta: { brand_unique_code: 'BRANDA' },
  });
  state = inv2.state;

  const stub = {
    async createInvoice(invoice) {
      const r = upsertBillingInvoice(state, invoice);
      state = r.state;
      return { ok: true, invoice: r.invoice };
    },
    async markPaid({ invoice_no, ...rest }) {
      const r = markBillingInvoicePaid(state, invoice_no, rest);
      state = r.state;
      return { ok: true, invoice: r.invoice, enabled: r.enabled };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async getServices() {
      return { ok: true, services: state.services };
    },
    async listInvoices({ status = '', limit = 200 } = {}) {
      let invoices = Object.values(state.invoices);
      if (status) invoices = invoices.filter((i) => i.status === status);
      return { ok: true, invoices: invoices.slice(0, limit) };
    },
    async cancelInvoice({ invoice_no }) {
      return { ok: true, invoice: state.invoices[invoice_no] };
    },
  };

  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: makeListableKv(),
    CLIENT_BILLING_OBJECT: { idFromName: (n) => n, get: () => stub },
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BILLING_HOST: 'billing.socialagent.site',
    ACCESS_WORKER: {
      fetch: async (req) => {
        const u = new URL(req.url);
        const body = await req.json();
        if (u.pathname === '/internal/coupons/validate') {
          const expected = await signCouponRequest(HMAC_SECRET, couponValidateText(body));
          if (expected !== body.signature) return jsonResp({ ok: false, error: 'invalid_signature' }, 401);
          const isAdmin = String(body.code).toUpperCase() === 'ADMIN25';
          return jsonResp({
            ok: true,
            valid: true,
            code: String(body.code).toUpperCase(),
            kind: isAdmin ? 'admin' : 'influencer',
            discount_pct: isAdmin ? 25 : 20,
            commission_pct: isAdmin ? 0 : 40,
            discount_amount: Math.round((Number(body.amount) * (isAdmin ? 25 : 20)) / 100),
            payable_amount: Number(body.amount) - Math.round((Number(body.amount) * (isAdmin ? 25 : 20)) / 100),
          });
        }
        return jsonResp({ ok: false }, 404);
      },
    },
  };

  const token = billingAuthToken(CLIENT_ID);

  // Create invoice on Month 2 with influencer coupon -> 400 influencer_first_month_only
  const createRes = await handleBillingRequest(
    new Request('https://billing.socialagent.site/api/invoices', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        services: ['social_bot_base'],
        coupon_code: 'INFL20',
        brand_unique_code: 'BRANDA',
      }),
    }),
    env,
  );
  assert.equal(createRes.status, 400);
  const createBody = await createRes.json();
  assert.equal(createBody.error, 'influencer_first_month_only');
  assert.match(String(createBody.message || ''), /first month only/i);

  // Apply influencer coupon to pending Month 2 invoice -> 400 influencer_first_month_only
  const applyRes = await handleBillingRequest(
    new Request('https://billing.socialagent.site/api/invoices/INV-MONTH2/apply-coupon', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ coupon_code: 'INFL20' }),
    }),
    env,
  );
  assert.equal(applyRes.status, 400);
  const applyBody = await applyRes.json();
  assert.equal(applyBody.error, 'influencer_first_month_only');
  assert.match(String(applyBody.message || ''), /first month only/i);
});

test('buildSubscriptionsOverview moves former influencer brand from influencer_discount (Month 1) to full_payment (Month 2 renewal)', () => {
  const invoices = [
    {
      invoice_no: 'INV-A-1',
      client_id: 'c-a',
      brand_unique_code: 'BRANDA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 800,
      gross_amount: 1000,
      discount_pct: 20,
      coupon_code: 'INFL20',
      coupon_kind: 'influencer',
      cycle_number: 1,
      is_renewal: false,
      services: ['social_bot_base'],
      paid_at: '2027-01-05T10:00:00.000Z',
    },
    {
      invoice_no: 'INV-A-2',
      client_id: 'c-a',
      brand_unique_code: 'BRANDA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 1000,
      gross_amount: 1000,
      discount_pct: 0,
      coupon_code: '',
      coupon_kind: '',
      cycle_number: 2,
      is_renewal: true,
      services: ['social_bot_base'],
      paid_at: '2027-02-05T10:00:00.000Z',
    },
  ];

  const jan = buildSubscriptionsOverview({
    invoices,
    grants: [],
    brands: { branda: { brand_unique_code: 'BRANDA', name: 'Brand A' } },
    month: '2027-01',
    now: Date.UTC(2027, 0, 20),
  });
  assert.equal(jan.categories.influencer_discount.current_count, 1);
  assert.equal(jan.categories.full_payment.current_count, 0);
  // Previous month (2026-12) has 0 records -> clean delta_pct null (never NaN/Infinity)
  assert.equal(jan.summary.prev_month_total_brands, 0);
  assert.equal(jan.summary.brands_delta_pct, null);
  assert.equal(jan.summary.revenue_delta_pct, null);

  const feb = buildSubscriptionsOverview({
    invoices,
    grants: [],
    brands: { branda: { brand_unique_code: 'BRANDA', name: 'Brand A' } },
    month: '2027-02',
    now: Date.UTC(2027, 1, 10),
  });
  assert.equal(feb.categories.influencer_discount.current_count, 0);
  assert.equal(feb.categories.full_payment.current_count, 1);
  assert.equal(feb.by_category.full_payment[0].brand_code, 'BRANDA');
  assert.equal(feb.by_category.full_payment[0].cycle_label, 'Renewal');
  assert.equal(feb.by_category.full_payment[0].net_amount, 1000);
  assert.equal(feb.summary.prev_month_revenue, 800);
  assert.equal(feb.summary.current_month_revenue, 1000);
  assert.equal(feb.summary.revenue_delta, 200);
  assert.equal(feb.summary.revenue_delta_pct, 25);
});

// ---------------------------------------------------------------------------
// 4. SuperAdmin Endpoint Auth + Allow-listed Fields (Zero Secrets Leaked)
// ---------------------------------------------------------------------------
test('GET /api/access/admin/subscriptions/overview enforces SuperAdmin auth (401/403), validates month, and leaks zero secrets', async (t) => {
  let handleAccessRequest;
  try {
    ({ handleRequest: handleAccessRequest } = await import('../accessmaintainworker/src/index.js'));
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && /'pg'/.test(String(err?.message || ''))) {
      t.skip('pg package is not installed in this local environment (runs in CI)');
      return;
    }
    throw err;
  }
  const superAdminEmail = 'super@platform.example';
  const normalEmail = 'member@platform.example';
  const db = fakeDb(async (sql, params) => {
    const email = String(params[0] || '').toLowerCase();
    if (sql.includes('from public.profiles') || sql.includes('lower(p.email)')) {
      if (email === superAdminEmail) return { rows: [roleRow('super_admin', [], 'active', superAdminEmail)] };
      if (email === normalEmail) return { rows: [roleRow('sub_admin', ['pricing'], 'active', normalEmail)] };
      return { rows: [] };
    }
    return { rows: [] };
  });

  const serviceKv = makeListableKv({
    'billing_invoice:INV-1': JSON.stringify({
      invoice_no: 'INV-1',
      client_id: 'c-1',
      brand_unique_code: 'ALPHA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 1000,
      gross_amount: 1000,
      discount_pct: 0,
      services: ['social_bot_base'],
      paid_at: '2027-02-10T10:00:00.000Z',
      // Deliberate poison fields that must NEVER appear in the SuperAdmin overview payload
      trx_id: 'SECRET_TRX_999',
      sender_number: '01799999999',
      api_token: 'tok_super_secret_xyz',
      pin: '4321',
    }),
    'billing_invoice:INV-2': JSON.stringify({
      invoice_no: 'INV-2',
      client_id: 'c-2',
      brand_unique_code: 'BETA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 800,
      gross_amount: 1000,
      discount_pct: 20,
      coupon_code: 'VIP20',
      coupon_kind: 'influencer',
      cycle_number: 1,
      is_renewal: false,
      services: ['social_bot_base'],
      paid_at: '2027-02-11T10:00:00.000Z',
    }),
    'billing_invoice:INV-3': JSON.stringify({
      invoice_no: 'INV-3',
      client_id: 'c-3',
      brand_unique_code: 'GAMMA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 500,
      gross_amount: 1000,
      discount_pct: 50,
      coupon_code: 'ADMIN50',
      coupon_kind: 'admin',
      coupon_duration_type: 'n_months',
      coupon_duration_months: 3,
      services: ['social_bot_base'],
      paid_at: '2027-02-12T10:00:00.000Z',
    }),
    'billing_invoice:INV-4': JSON.stringify({
      invoice_no: 'INV-4',
      client_id: 'c-4',
      brand_unique_code: 'DELTA',
      kind: 'services',
      status: 'paid',
      currency: 'BDT',
      amount: 0,
      gross_amount: 1000,
      discount_pct: 100,
      paid_via: 'free_grant',
      free_grant: { active: true, discount_pct: 100, duration_type: 'lifetime' },
      services: ['social_bot_base'],
      paid_at: '2027-02-13T10:00:00.000Z',
    }),
  });

  const brandKv = makeListableKv({
    'brand:ALPHA': JSON.stringify({ brand_unique_code: 'ALPHA', brand_name: 'Alpha Store', secret_key: 'brand_secret_no_leak' }),
    'brand:BETA': JSON.stringify({ brand_unique_code: 'BETA', brand_name: 'Beta Shop' }),
    'brand:GAMMA': JSON.stringify({ brand_unique_code: 'GAMMA', brand_name: 'Gamma Academy' }),
    'brand:DELTA': JSON.stringify({ brand_unique_code: 'DELTA', brand_name: 'Delta Partner' }),
  });

  const env = baseEnv(db, {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    BRAND_KV: brandKv,
  });

  // Unauthenticated -> 401
  const res401 = await handleAccessRequest(
    accessRequest('/api/access/admin/subscriptions/overview?month=2027-02'),
    env,
  );
  assert.equal(res401.status, 401);

  // Sub-Admin (not SuperAdmin) -> 403
  const res403 = await handleAccessRequest(
    accessRequest('/api/access/admin/subscriptions/overview?month=2027-02', {
      token: authToken(normalEmail),
    }),
    env,
  );
  assert.equal(res403.status, 403);

  // Invalid month format -> 400
  const res400 = await handleAccessRequest(
    accessRequest('/api/access/admin/subscriptions/overview?month=not-a-month', {
      token: authToken(superAdminEmail),
    }),
    env,
  );
  assert.equal(res400.status, 400);

  // SuperAdmin -> 200 with exact 4 categories & zero leaked secrets
  const res200 = await handleAccessRequest(
    accessRequest('/api/access/admin/subscriptions/overview?month=2027-02', {
      token: authToken(superAdminEmail),
    }),
    env,
  );
  assert.equal(res200.status, 200);
  const rawText = await res200.text();
  assert.equal(rawText.includes('SECRET_TRX_999'), false);
  assert.equal(rawText.includes('01799999999'), false);
  assert.equal(rawText.includes('tok_super_secret_xyz'), false);
  assert.equal(rawText.includes('brand_secret_no_leak'), false);
  assert.equal(rawText.includes('"pin"'), false);

  const body = JSON.parse(rawText);
  assert.equal(body.ok, true);
  assert.equal(body.month, '2027-02');
  for (const cat of SUBSCRIPTION_CATEGORIES) {
    assert.equal(body.categories[cat].current_count, 1, `expected 1 brand in ${cat}`);
  }
  assert.equal(body.summary.current_month_total_brands, 4);
  assert.equal(body.summary.current_month_revenue, 2300); // 1000 + 800 + 500 + 0
  assert.equal(body.summary.brands_delta_pct, null);
  assert.equal(body.summary.revenue_delta_pct, null);
  assert.equal(body.by_category.influencer_discount[0].coupon_code, 'VIP20');
  assert.equal(body.by_category.admin_discount[0].coupon_code, 'ADMIN50');
  assert.equal(body.by_category.admin_full_discount[0].net_amount, 0);
});

// ---------------------------------------------------------------------------
// 5. Exam Wallet Top-Up Invoice Settlement Calls Signed Credit Hook
// ---------------------------------------------------------------------------
test('billing-worker calls HMAC-signed /api/nc/v1/internal/edtech/exam-wallet/credit when Exam Wallet top-up invoice is settled via verified SMS match', async () => {
  const CLIENT_ID = 'client-edtech-1';
  const creditCalls = [];
  const kv = makeListableKv({
    'platform:pricing': JSON.stringify({ currency: 'BDT', services: [], combos: [] }),
    [PAY_METHODS_KV_KEY]: JSON.stringify({ platform_billing_brand_id: 'PLATFORM_BILLING', methods: {} }),
    'billing_invoice:INV-EXAM-1': JSON.stringify({
      invoice_no: 'INV-EXAM-1',
      client_id: CLIENT_ID,
      brand_unique_code: 'EDU1',
      kind: 'exam_wallet_topup',
      amount: 1250,
      status: 'pending',
    }),
  });

  let state = createBillingState();
  state.client_id = CLIENT_ID;
  const invRes = upsertBillingInvoice(state, {
    invoice_no: 'INV-EXAM-1',
    client_id: CLIENT_ID,
    kind: 'exam_wallet_topup',
    status: 'pending',
    currency: 'BDT',
    amount: 1250,
    items: [{ service_id: 'exam_wallet_topup', name: 'Exam Wallet Top-Up', price: 1250 }],
    meta: { brand_unique_code: 'EDU1', amount_usd: 10, exam_wallet: true },
  });
  state = invRes.state;

  const stub = {
    async createInvoice(invoice) {
      const r = upsertBillingInvoice(state, invoice);
      state = r.state;
      return { ok: true, invoice: r.invoice };
    },
    async markPaid({ invoice_no, ...rest }) {
      const r = markBillingInvoicePaid(state, invoice_no, rest);
      state = r.state;
      return { ok: true, invoice: r.invoice, enabled: r.enabled };
    },
    async getInvoice({ invoice_no }) {
      const invoice = state.invoices[invoice_no] || null;
      return invoice ? { ok: true, invoice } : { ok: false, invoice: null };
    },
    async getServices() {
      return { ok: true, services: state.services };
    },
    async listInvoices() {
      return { ok: true, invoices: Object.values(state.invoices) };
    },
  };

  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv,
    BRAND_KV: makeListableKv(),
    CLIENT_BILLING_OBJECT: { idFromName: (n) => n, get: () => stub },
    EDTECH_WORKER: {
      async fetch(req) {
        const u = new URL(req.url);
        const body = await req.json();
        if (u.pathname === '/api/nc/v1/internal/edtech/exam-wallet/credit') {
          const expected = hmacHex(
            HMAC_SECRET,
            `exam-wallet-credit|${body.brand_unique_code}|${Number(body.amount_usd).toFixed(2)}|${body.reference}|${body.ts}`,
          );
          assert.equal(body.signature, expected);
          creditCalls.push(body);
          return jsonResp({ ok: true, balance_usd: 10 });
        }
        return jsonResp({ ok: false }, 404);
      },
    },
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BILLING_HOST: 'billing.socialagent.site',
  };

  const ts = String(Math.floor(Date.now() / 1000));
  const brand = 'PLATFORM_BILLING';
  const senderPhone = '01711112222';
  const amount = 1250;
  const trxId = 'TRXEXAM1';
  const signature = hmacHex(HMAC_SECRET, `billing-sms|${brand}|${senderPhone}|${amount}|${trxId}|${ts}`);

  const smsRes = await handleBillingRequest(
    new Request('https://billing.socialagent.site/internal/billing/sms-match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        brand_unique_code: brand,
        sender_phone: senderPhone,
        amount,
        trx_id: trxId,
        ts,
        signature,
      }),
    }),
    env,
  );
  assert.equal(smsRes.status, 200);
  const smsBody = await smsRes.json();
  assert.equal(smsBody.ok, true);
  assert.equal(smsBody.matched, true);
  assert.equal(creditCalls.length, 1);
  assert.equal(creditCalls[0].brand_unique_code, 'EDU1');
  assert.equal(creditCalls[0].amount_usd, 10);
  assert.equal(creditCalls[0].reference, 'INV-EXAM-1');
});
