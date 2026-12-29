import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { couponRedeemText, couponValidateText, signCouponRequest } from '../../shared/couponSignature.js';
import { currentTimestamp } from '../../shared/checkoutSignature.js';
import {
  BRAND_ID,
  CLIENT_ID,
  HMAC_SECRET,
  accessDb,
  authToken,
  baseEnv,
  fakeDb,
  request,
  roleRow,
  seedRoleMirror,
  seedTelesalesMirror,
} from './helpers.js';

const OWNER = { brand_id: BRAND_ID, client_id: CLIENT_ID, email: 'owner@example.com', name: 'Owner' };

test('GET /health reports the bindings without leaking any secret value', async () => {
  const env = baseEnv(null, { SITE_ASSETS: { put: async () => {} } });
  const response = await handleRequest(request('/health'), env);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.service, 'accessmaintainworker');
  assert.equal(json.hyperdrive, true);
  assert.equal(json.hmac_secret, true);
  assert.equal(json.jwt_secret, true);
  assert.equal(JSON.stringify(json).includes(HMAC_SECRET), false);
});

test('an unauthenticated /api/access/me answers 401', async () => {
  const env = baseEnv(accessDb());
  const response = await handleRequest(request('/api/access/me'), env);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
});

test('/api/access/me returns the role read from the KV mirror (KV-only)', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com') }));
  await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'sub@example.com', {
    role: 'sub_admin',
    permissions: ['pricing.edit'],
    status: 'active',
    access_version: 2,
  });
  const response = await handleRequest(request('/api/access/me', { token: authToken('sub@example.com') }), env);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.role.role, 'sub_admin');
  assert.deepEqual(json.role.permissions, ['pricing.edit']);
  assert.equal(json.source, 'kv');
  assert.equal(json.access_version, 2);
});

test('a sub_admin without qr.manage is rejected with 403 permission_denied', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com') }));
  const response = await handleRequest(
    request('/api/access/pay-methods', { token: authToken('sub@example.com') }),
    env,
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'permission_denied');
});

test('a sub_admin holding qr.manage can read the payment methods', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['qr.manage'], 'active', 'sub@example.com') }));
  const response = await handleRequest(
    request('/api/access/pay-methods', { token: authToken('sub@example.com') }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.methods.nagad.label, 'Nagad');
  assert.equal(json.public.find((entry) => entry.method === 'nagad').copy_address, false);
  assert.equal(json.public.find((entry) => entry.method === 'rizon').copy_address, false);
});

test('a super_admin can list sub-admins and the permission keys', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'admin@example.com'), roles: [] }));
  const response = await handleRequest(
    request('/api/access/subadmins', { token: authToken('admin@example.com') }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.permission_keys.length, 9);
});

// `platform:mfs-providers` — Super Admin / Sub-Admin (`qr.manage`) ON/OFF + limits.
test('a sub_admin without qr.manage cannot read the MFS providers', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com') }));
  const response = await handleRequest(
    request('/api/access/mfs-providers', { token: authToken('sub@example.com') }),
    env,
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'permission_denied');
});

test('GET /api/access/mfs-providers returns the 7 first-phase wallets ON and three OFF', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'admin@example.com') }));
  const response = await handleRequest(
    request('/api/access/mfs-providers', { token: authToken('admin@example.com') }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.kv_key, 'platform:mfs-providers');
  assert.equal(json.source, 'fallback');
  assert.deepEqual(json.providers.enabled_ids, ['bkash', 'nagad', 'upay', 'rocket', 'tap', 'mcash', 'cellfin']);
  assert.equal(json.providers.providers.length, 10);
  const bkash = json.providers.providers.find((entry) => entry.provider === 'bkash');
  assert.deepEqual(
    [bkash.daily_amount_limit, bkash.daily_count_limit, bkash.monthly_amount_limit, bkash.monthly_count_limit],
    [50000, 100, 300000, 250],
  );
  const mcash = json.providers.providers.find((entry) => entry.provider === 'mcash');
  assert.deepEqual(
    [mcash.enabled, mcash.daily_amount_limit, mcash.daily_count_limit, mcash.monthly_amount_limit, mcash.monthly_count_limit],
    [true, 50000, 25, 200000, 50],
  );
  assert.equal(json.providers.providers.find((entry) => entry.provider === 'pathao_pay').enabled, false);
});

test('PUT /api/access/mfs-providers saves an ON/OFF + limits change into KV', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'admin@example.com') }));
  const saved = await handleRequest(
    request('/api/access/mfs-providers', {
      method: 'PUT',
      token: authToken('admin@example.com'),
      body: {
        providers: {
          bkash: { enabled: true, daily_amount_limit: 40000, daily_count_limit: 80, monthly_amount_limit: 250000, monthly_count_limit: 200 },
          tap: { enabled: true, daily_count_limit: 10 },
        },
      },
    }),
    env,
  );
  assert.equal(saved.status, 200);
  const json = await saved.json();
  assert.equal(json.ok, true);
  assert.deepEqual(json.providers.enabled_ids, ['bkash', 'nagad', 'upay', 'rocket', 'tap', 'mcash', 'cellfin']);
  const bkash = json.providers.providers.find((entry) => entry.provider === 'bkash');
  assert.equal(bkash.daily_amount_limit, 40000);
  assert.equal(bkash.monthly_count_limit, 200);
  assert.equal(json.providers.providers.find((entry) => entry.provider === 'tap').enabled, true);

  // The document is stored in KV and a re-read returns the saved values.
  const stored = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get('platform:mfs-providers'));
  assert.equal(stored.providers.bkash.daily_amount_limit, 40000);
  assert.equal(stored.updated_by, 'admin@example.com');

  const reread = await handleRequest(
    request('/api/access/mfs-providers', { token: authToken('admin@example.com') }),
    env,
  );
  const rereadJson = await reread.json();
  assert.equal(rereadJson.source, 'kv');
  assert.equal(rereadJson.providers.providers.find((entry) => entry.provider === 'tap').enabled, true);
});

test('PUT /api/access/mfs-providers rejects an unknown provider without touching KV', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'admin@example.com') }));
  const response = await handleRequest(
    request('/api/access/mfs-providers', {
      method: 'PUT',
      token: authToken('admin@example.com'),
      body: { provider: 'not_a_wallet', enabled: true },
    }),
    env,
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_provider');
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has('platform:mfs-providers'), false);
});

test('POST /api/access/influencers rejects discount_pct + commission_pct above 100', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'admin@example.com') }));
  const response = await handleRequest(
    request('/api/access/influencers', {
      method: 'POST',
      token: authToken('admin@example.com'),
      body: { email: 'new-influencer@example.com', code: 'SAVE60', discount_pct: 60, commission_pct: 60 },
    }),
    env,
  );
  assert.equal(response.status, 400);
  const json = await response.json();
  assert.equal(json.error, 'pct_total_exceeds_100');
});

test('an influencer cannot edit max_uses / discount_pct / commission_pct (403 admin_only_field)', async () => {
  const env = baseEnv(accessDb({ role: roleRow('influencer', [], 'active', 'inf@example.com') }));
  await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'inf@example.com', {
    role: 'influencer',
    permissions: [],
    status: 'active',
    access_version: 1,
  });
  const response = await handleRequest(
    request('/api/access/influencer/coupon', {
      method: 'PATCH',
      token: authToken('inf@example.com'),
      body: { code: 'SAVE10', max_uses: 99 },
    }),
    env,
  );
  assert.equal(response.status, 403);
  const json = await response.json();
  assert.equal(json.error, 'admin_only_field');
  assert.deepEqual(json.fields, ['max_uses']);
});

test('internal coupon validation requires a valid HMAC signature and applies 10%', async () => {
  const couponRow = {
    id: 'coupon-1',
    code: 'SAVE10',
    influencer_email: 'inf@example.com',
    discount_pct: 10,
    commission_pct: 40,
    max_uses: 10,
    used_count: 2,
    status: 'active',
    valid_from: new Date(Date.now() - 86400000).toISOString(),
    valid_until: '',
  };
  const db = fakeDb(async (sql) => {
    if (sql.toLowerCase().includes('from public.influencer_coupons')) return { rows: [couponRow], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db);
  const ts = currentTimestamp();
  const payload = { code: 'SAVE10', client_id: CLIENT_ID, amount: 1000, currency: 'BDT', ts };
  payload.signature = await signCouponRequest(HMAC_SECRET, couponValidateText(payload));

  const response = await handleRequest(
    request('/internal/coupons/validate', { method: 'POST', body: payload }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.valid, true);
  assert.equal(json.discount_amount, 100);
  assert.equal(json.payable_amount, 900);
  assert.equal(json.commission_pct, 40);

  const tampered = { ...payload, amount: 1 };
  const rejected = await handleRequest(
    request('/internal/coupons/validate', { method: 'POST', body: tampered }),
    env,
  );
  assert.equal(rejected.status, 401);
  assert.equal((await rejected.json()).error, 'invalid_signature');
});

test('TeleSales members only see the granted invoice fields and buttons', async () => {
  const telesales = {
    id: 'access-1',
    brand_id: BRAND_ID,
    member_email: 'member@example.com',
    page_access: 'none',
    allowed_fields: ['invoice_number', 'amount'],
    allowed_actions: [],
    status: 'active',
    granted_by_email: 'owner@example.com',
    updated_at: '',
  };
  const invoice = {
    id: '33333333-3333-4333-8333-333333333333',
    brand_id: BRAND_ID,
    invoice_number: 'INV-1',
    amount: 500,
    customer_phone: '01700000000',
    trx_id: 'TRX-9',
    status: 'pending',
  };
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.includes('from public.profiles p')) return { rows: [], rowCount: 0 };
    if (text.includes('from public.brands b')) return { rows: [OWNER], rowCount: 1 };
    if (text.includes('from public.tele_sales_action_access')) return { rows: [telesales], rowCount: 1 };
    if (text.includes('from public.invoices i')) return { rows: [invoice], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db);
  await seedTelesalesMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, BRAND_ID, 'member@example.com', {
    ...telesales,
    client_id: CLIENT_ID,
    access_version: 3,
  });
  const response = await handleRequest(
    request(`/api/access/telesales/invoices?brand_id=${BRAND_ID}`, { token: authToken('member@example.com') }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.deepEqual(json.invoices, [{ id: invoice.id, invoice_number: 'INV-1', amount: 500 }]);
  assert.deepEqual(json.action_keys, []);
  assert.equal(json.access_version, 3);

  const denied = await handleRequest(
    request('/api/access/telesales/actions', {
      method: 'POST',
      token: authToken('member@example.com'),
      body: { brand_id: BRAND_ID, invoice_id: invoice.id, action: 'verify_manual' },
    }),
    env,
  );
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'permission_denied');
});

test('TeleSales call history is proxied to the client Durable Object, never Neon', async () => {
  const telesales = {
    id: 'access-1',
    brand_id: BRAND_ID,
    member_email: 'member@example.com',
    page_access: 'view',
    allowed_fields: [],
    allowed_actions: [],
    status: 'active',
    granted_by_email: 'owner@example.com',
    updated_at: '',
  };
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.includes('from public.profiles p')) return { rows: [], rowCount: 0 };
    if (text.includes('from public.brands b')) return { rows: [OWNER], rowCount: 1 };
    if (text.includes('from public.tele_sales_action_access')) return { rows: [telesales], rowCount: 1 };
    throw new Error(`unexpected SQL: ${text}`);
  });
  const calls = [];
  const env = baseEnv(db, {
    CHECKOUT_WORKER: {
      fetch: async (upstream) => {
        calls.push(upstream);
        return new Response(JSON.stringify({ ok: true, logs: [{ id: 'log-1', call_status: 'called' }] }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  });
  await seedTelesalesMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, BRAND_ID, 'member@example.com', {
    ...telesales,
    client_id: CLIENT_ID,
    access_version: 1,
  });
  const response = await handleRequest(
    request(`/api/access/telesales/call-logs?brand_id=${BRAND_ID}&invoice_no=INV-1`, {
      token: authToken('member@example.com'),
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.logs[0].id, 'log-1');
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, '/internal/telesales/call-logs');
  assert.ok(calls[0].headers.get('x-access-signature'));
});

test('coupon redemption is idempotent by invoice_no (never double-counts)', async () => {
  const state = { used: 0, conversions: new Set() };
  const couponRow = {
    id: 'coupon-1',
    influencer_profile_id: 'profile-1',
    code: 'SAVE10',
    influencer_email: 'inf@example.com',
    discount_pct: 10,
    commission_pct: 40,
    max_uses: 10,
    used_count: 0,
    status: 'active',
    valid_from: new Date(Date.now() - 86400000).toISOString(),
    valid_until: '',
  };
  const db = fakeDb(async (sql, params) => {
    const text = sql.toLowerCase();
    if (text.includes('from public.influencer_coupons') && text.includes('for update')) {
      return { rows: [{ ...couponRow, used_count: state.used }], rowCount: 1 };
    }
    if (text.startsWith('insert into public.influencer_conversions')) {
      const invoiceNo = params[5];
      if (state.conversions.has(invoiceNo)) return { rows: [], rowCount: 0 };
      state.conversions.add(invoiceNo);
      return { rows: [{ id: 'conversion-1' }], rowCount: 1 };
    }
    if (text.includes('select id, commission_amount from public.influencer_conversions')) {
      return { rows: [{ id: 'conversion-1', commission_amount: 360 }], rowCount: 1 };
    }
    if (text.startsWith('update public.influencer_coupons set used_count')) {
      state.used += 1;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db);
  const payload = {
    code: 'SAVE10',
    invoice_no: 'BIL-20261226-AAAA',
    buyer_email: 'buyer@example.com',
    gross_amount: 1000,
    net_paid_amount: 900,
    discount_amount: 100,
    currency: 'BDT',
  };

  const firstPayload = { ...payload, ts: currentTimestamp() };
  firstPayload.signature = await signCouponRequest(HMAC_SECRET, couponRedeemText(firstPayload));
  const first = await handleRequest(request('/internal/coupons/redeem', { method: 'POST', body: firstPayload }), env);
  assert.equal(first.status, 200);
  const firstJson = await first.json();
  assert.equal(firstJson.already, false);
  assert.equal(firstJson.commission_amount, 360);

  const secondPayload = { ...payload, ts: currentTimestamp() };
  secondPayload.signature = await signCouponRequest(HMAC_SECRET, couponRedeemText(secondPayload));
  const second = await handleRequest(request('/internal/coupons/redeem', { method: 'POST', body: secondPayload }), env);
  assert.equal(second.status, 200);
  const secondJson = await second.json();
  assert.equal(secondJson.already, true);
  assert.equal(state.used, 1);
});
