import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, createInvoiceNo } from '../src/index.js';
import { computePricing, normalizeCurrency, normalizeCart } from '../src/checkout.js';
import { resetBrandIndexCache } from '../../shared/brandStore.js';
import { verifyCheckoutSignature } from '../../shared/checkoutSignature.js';

const BASE = 'https://api.socialagent.site';
const BRAND = '12-000012';
const API_KEY = 'pk_live_test_key_for_apiworker_tests';
const HMAC_SECRET = 'hmac-secret-with-at-least-32-characters-long';

function makeKv(records = {}) {
  const store = new Map(
    Object.entries(records).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
  );
  const puts = [];
  return {
    store,
    puts,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, options = {}) {
      puts.push({ key, options });
      store.set(key, value);
    },
    async list({ limit = 1000 } = {}) {
      return { keys: [...store.keys()].slice(0, limit).map((name) => ({ name })), list_complete: true, cursor: '' };
    },
  };
}

function makeEnv({ records = {}, serviceRecords = {}, overrides = {} } = {}) {
  const env = {
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, api_key: API_KEY, name: 'Demo Brand', currency: 'BDT', status: 'on' },
      ...records,
    }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv({
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, status: 'on', hostname: 'shop.example.com' },
      ...serviceRecords,
    }),
    HMAC_SECRET,
    DEFAULT_CURRENCY: 'BDT',
    CHECKOUT_HOST: 'checkout.socialagent.site',
    INVOICE_TTL_SECONDS: '3600',
    ALLOWED_ORIGINS: 'https://socialagent.site',
    ...overrides,
  };
  resetBrandIndexCache(env.BRAND_KV);
  resetBrandIndexCache(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
  return env;
}

function post(body, { key = API_KEY, headers = {} } = {}) {
  return new Request(`${BASE}/v1/create-checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function create(body, options) {
  const response = await handleRequest(post(body, options), makeEnv());
  return { response, json: await response.json() };
}

test('GET /health returns JSON only', async () => {
  const response = await handleRequest(new Request(`${BASE}/health`), makeEnv());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.service, 'apiworker');
  assert.equal(json.checkout_host, 'checkout.socialagent.site');
});

test('digital checkout creates a signed /web checkout URL', async () => {
  const { response, json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-1001',
    product_type: 'digital',
    product_name: 'Course access',
    amount: 150,
    currency: 'usd',
  });
  assert.equal(response.status, 201);
  assert.equal(json.ok, true);
  assert.equal(json.success, true);
  assert.equal(json.requires_payment, true);
  assert.equal(json.currency, 'USD');
  assert.equal(json.payable_amount, 150);
  assert.equal(json.cod_due, 0);
  assert.match(json.invoice_no, /^INV-[0-9]{8}-[0-9A-F]{8}$/);
  assert.ok(json.checkout_url.startsWith(`https://checkout.socialagent.site/web/${BRAND}/${json.invoice_no}?sig=`));
  assert.ok(json.checkout_url.includes(`&ts=${json.checkout_ts}`));

  const url = new URL(json.checkout_url);
  assert.equal(url.searchParams.get('sig'), json.checkout_signature);
  const valid = await verifyCheckoutSignature(
    {
      channel: 'web',
      brandUniqueCode: BRAND,
      recordId: json.invoice_no,
      payableAmount: json.payable_amount,
      ts: json.checkout_ts,
    },
    json.checkout_signature,
    HMAC_SECRET,
    { maxAgeSeconds: 60 },
  );
  assert.equal(valid, true);
});

test('invoice + order mapping are saved in BRAND_KV with a TTL', async () => {
  const env = makeEnv();
  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'ORDER-2002',
    product_type: 'digital',
    amount: 99,
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();

  const invoiceRaw = await env.BRAND_KV.get(`invoice:${BRAND}:${json.invoice_no}`);
  assert.ok(invoiceRaw);
  const invoice = JSON.parse(invoiceRaw);
  assert.equal(invoice.status, 'pending');
  assert.equal(invoice.order_id, 'ORDER-2002');
  assert.equal(invoice.source, 'apiworker');
  assert.equal(await env.BRAND_KV.get(`order:${BRAND}:ORDER-2002`), json.invoice_no);

  const invoicePut = env.BRAND_KV.puts.find((entry) => entry.key.startsWith('invoice:'));
  assert.equal(invoicePut.options.expirationTtl, 3600);
});

test('physical_advance splits payable and COD due', async () => {
  const { json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-3003',
    product_type: 'physical_advance',
    product_price: 1250,
    courier_charge: 120,
    advance_amount: 150,
    currency: 'BDT',
  });
  assert.equal(json.total_amount, 1370);
  assert.equal(json.payable_amount, 150);
  assert.equal(json.cod_due, 1220);
  assert.equal(json.requires_payment, true);
});

test('advance >= total becomes zero COD due', async () => {
  const { json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-3004',
    product_type: 'physical_advance',
    product_price: 1000,
    courier_charge: 100,
    advance_amount: 5000,
  });
  assert.equal(json.payable_amount, 1100);
  assert.equal(json.cod_due, 0);
});

test('physical_full_payment charges product + courier', async () => {
  const { json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-3005',
    product_type: 'physical_full_payment',
    product_price: 1250,
    courier_charge: 120,
  });
  assert.equal(json.payable_amount, 1370);
  assert.equal(json.cod_due, 0);
});

test('physical_cod needs no payment and returns no checkout URL', async () => {
  const { response, json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-3006',
    product_type: 'physical_cod',
    product_price: 1250,
    courier_charge: 120,
  });
  assert.equal(response.status, 201);
  assert.equal(json.requires_payment, false);
  assert.equal(json.checkout_url, null);
  assert.equal(json.status, 'confirmed');
  assert.equal(json.payable_amount, 0);
  assert.equal(json.cod_due, 1370);
});

test('cart policy aggregates items when product_price is absent', async () => {
  const { json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-4004',
    product_type: 'digital',
    currency: 'EUR',
    cart: [
      { name: 'Pen', price: 10, qty: 2 },
      { name: 'Book', price: 25.5, qty: 1 },
    ],
  });
  assert.equal(json.product_price, 45.5);
  assert.equal(json.payable_amount, 45.5);
  assert.equal(json.currency, 'EUR');
});

test('multi-currency: invalid currency falls back to the brand/default currency', async () => {
  const { json } = await create({
    brand_unique_code: BRAND,
    order_id: 'ORDER-4005',
    product_type: 'digital',
    amount: 10,
    currency: 'rupees',
  });
  assert.equal(json.currency, 'BDT');
});

test('validation: order_id, product_type, amounts and customer fields', async () => {
  const missing = await create({ brand_unique_code: BRAND, product_type: 'digital', amount: 10 });
  assert.equal(missing.response.status, 400);
  assert.equal(missing.json.error, 'missing_order_id');

  const badType = await create({ brand_unique_code: BRAND, order_id: 'O-1', product_type: 'rental', amount: 10 });
  assert.equal(badType.response.status, 400);
  assert.equal(badType.json.error, 'invalid_product_type');

  const badAmount = await create({ brand_unique_code: BRAND, order_id: 'O-2', product_type: 'digital', amount: 0 });
  assert.equal(badAmount.response.status, 400);
  assert.equal(badAmount.json.error, 'invalid_amount');

  const badEmail = await create({
    brand_unique_code: BRAND, order_id: 'O-3', product_type: 'digital', amount: 5, customer_email: 'nope',
  });
  assert.equal(badEmail.response.status, 400);
  assert.equal(badEmail.json.error, 'invalid_customer_email');
});

test('auth: missing / invalid api key and unknown brand', async () => {
  const noKey = await create({ brand_unique_code: BRAND, order_id: 'O-10', product_type: 'digital', amount: 5 }, { key: '' });
  assert.equal(noKey.response.status, 401);
  assert.equal(noKey.json.error, 'missing_api_key');

  const wrongKey = await create(
    { brand_unique_code: BRAND, order_id: 'O-10', product_type: 'digital', amount: 5 },
    { key: 'pk_live_wrong' },
  );
  assert.equal(wrongKey.response.status, 401);
  assert.equal(wrongKey.json.error, 'invalid_api_key');

  const unknown = await create({ brand_unique_code: '99-999999', order_id: 'O-10', product_type: 'digital', amount: 5 });
  assert.equal(unknown.response.status, 404);
  assert.equal(unknown.json.error, 'unknown_brand');
});

test('brand api_key is found through the authworker BRAND_KV index', async () => {
  const env = makeEnv({
    records: {
      'brand:client-1:brand-1': {
        brand_unique_code: BRAND,
        api_key: API_KEY,
        webhook_secret: 'whsec_demo',
        status: 'on',
      },
    },
  });
  // Remove the canonical records so the index scan has to find the authworker record.
  await env.BRAND_KV.store.delete(`brand:${BRAND}`);
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.delete(`brand:${BRAND}`);
  resetBrandIndexCache(env.BRAND_KV);
  resetBrandIndexCache(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV);

  const response = await handleRequest(post({
    brand_unique_code: BRAND,
    order_id: 'O-INDEX',
    product_type: 'digital',
    amount: 7,
  }), env);
  assert.equal(response.status, 201);
});

test('invalid JSON, wrong method and unknown routes answer JSON errors', async () => {
  const invalid = await handleRequest(post('{not json', {}), makeEnv());
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_json');

  const wrongMethod = await handleRequest(new Request(`${BASE}/v1/create-checkout`), makeEnv());
  assert.equal(wrongMethod.status, 405);

  const missing = await handleRequest(new Request(`${BASE}/nope`), makeEnv());
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');

  const healthPost = await handleRequest(new Request(`${BASE}/health`, { method: 'POST', body: '{}' }), makeEnv());
  assert.equal(healthPost.status, 405);
});

test('CORS reflects only allowed origins', async () => {
  const allowed = await handleRequest(
    new Request(`${BASE}/health`, { headers: { origin: 'https://socialagent.site' } }),
    makeEnv(),
  );
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://socialagent.site');

  const blocked = await handleRequest(
    new Request(`${BASE}/health`, { headers: { origin: 'https://evil.example' } }),
    makeEnv(),
  );
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);

  const preflight = await handleRequest(
    new Request(`${BASE}/v1/create-checkout`, { method: 'OPTIONS', headers: { origin: 'https://socialagent.site' } }),
    makeEnv(),
  );
  assert.equal(preflight.status, 204);
});

test('HMAC_SECRET missing blocks payable invoices but not COD', async () => {
  const env = makeEnv({ overrides: { HMAC_SECRET: '' } });
  const payable = await handleRequest(post({
    brand_unique_code: BRAND, order_id: 'O-HMAC', product_type: 'digital', amount: 5,
  }), env);
  assert.equal(payable.status, 503);
  assert.equal((await payable.json()).error, 'hmac_secret_not_configured');

  const cod = await handleRequest(post({
    brand_unique_code: BRAND, order_id: 'O-HMAC-COD', product_type: 'physical_cod', product_price: 100,
  }), env);
  assert.equal(cod.status, 201);
});

test('pure helpers: currency, cart and pricing', () => {
  assert.equal(normalizeCurrency('usdt'), 'USDT');
  assert.equal(normalizeCurrency('rupees', 'eur'), 'EUR');
  assert.equal(normalizeCart([{ name: 'A', price: 2, qty: 3 }]).total, 6);
  assert.deepEqual(computePricing({ productType: 'physical_cod', productPrice: 100, courierCharge: 10 }), {
    total_amount: 110,
    payable_amount: 0,
    cod_due: 110,
    requires_payment: false,
  });
  assert.match(createInvoiceNo(Date.UTC(2026, 11, 24)), /^INV-20261224-[0-9A-F]{8}$/);
});


test('create-checkout mirrors the invoice into checkoutworker BrandInvoiceObject', async () => {
  const calls = [];
  const env = makeEnv({
    overrides: {
      CHECKOUT_WORKER: {
        fetch: async (request) => {
          calls.push({ url: request.url, auth: request.headers.get('authorization'), body: await request.text() });
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
    },
  });
  const response = await handleRequest(post({ brand_unique_code: BRAND, order_id: 'O-SYNC', product_type: 'digital', amount: 10 }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.brand_invoice_synced, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/internal\/brand-invoices\/sync$/);
  assert.equal(calls[0].auth, `Bearer ${API_KEY}`);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.invoice.brand_unique_code, BRAND);
  assert.equal(body.invoice.invoice_no, json.invoice_no);
  assert.equal(body.invoice.payable_amount, 10);
});

test('a BrandInvoiceObject sync failure never fails create-checkout', async () => {
  const env = makeEnv({
    overrides: {
      CHECKOUT_WORKER: {
        fetch: async () => { throw new Error('checkoutworker down'); },
      },
    },
  });
  const response = await handleRequest(post({ brand_unique_code: BRAND, order_id: 'O-SYNC-FAIL', product_type: 'digital', amount: 5 }), env);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).brand_invoice_synced, false);
});

test('create-checkout fails closed (403) when brand is disabled or Payment Link entitlement is expired in KV', async () => {
  const clientId = 'client-ent-1';
  const disabledEnv = makeEnv({
    records: {
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, api_key: API_KEY, client_id: clientId, status: 'off' },
    },
  });
  const disabledRes = await handleRequest(post({ brand_unique_code: BRAND, order_id: 'O-OFF', product_type: 'digital', amount: 10 }), disabledEnv);
  assert.equal(disabledRes.status, 403);
  assert.equal((await disabledRes.json()).error, 'brand_disabled');

  const expiredIso = new Date(Date.now() - 60_000).toISOString();
  const expiredEnv = makeEnv({
    records: {
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, api_key: API_KEY, client_id: clientId, status: 'on' },
      [`client:${clientId}:services`]: {
        services: {
          order_mode_payment_link: { status: 'on', expires_at: expiredIso },
          site_payment: { status: 'off', expires_at: expiredIso },
        },
      },
    },
  });
  const expiredRes = await handleRequest(post({ brand_unique_code: BRAND, order_id: 'O-EXP', product_type: 'digital', amount: 10 }), expiredEnv);
  assert.equal(expiredRes.status, 403);
  assert.equal((await expiredRes.json()).error, 'payment_link_inactive');

  const activeIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const activeEnv = makeEnv({
    records: {
      [`brand:${BRAND}`]: { brand_unique_code: BRAND, api_key: API_KEY, client_id: clientId, status: 'on' },
      [`client:${clientId}:services`]: {
        services: {
          order_mode_payment_link: { status: 'on', expires_at: activeIso },
        },
      },
    },
  });
  const activeRes = await handleRequest(post({ brand_unique_code: BRAND, order_id: 'O-OK', product_type: 'digital', amount: 10 }), activeEnv);
  assert.equal(activeRes.status, 201);
});

