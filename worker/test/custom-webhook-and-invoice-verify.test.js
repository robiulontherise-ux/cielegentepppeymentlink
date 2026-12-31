// Unit tests for:
//   1. SSRF-safe HTTPS-only webhook URL validation (shared/webhookUrl.js)
//   2. My Section real webhook endpoints (GET/POST/DELETE/TEST /api/my/*/webhooks)
//   3. checkout-worker sendSignedWebhook fallback to saved My Section brand webhook
//   4. api-worker Bearer-authenticated GET /v1/invoices/:id & GET /v1/orders/:id

import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWebhookUrl, publicBrandWebhook, brandWebhookByCodeKey } from '../shared/webhookUrl.js';
import { hmacSha256Hex } from '../shared/checkoutSignature.js';
import { MY_READ_ROUTES, MY_WRITE_ROUTES } from '../shared/sectionMy.js';
import { sendSignedWebhook, webhookSigningText } from '../checkout-worker/src/fulfillment.js';
import apiWorker from '../api-worker/src/index.js';

const SECRET_A = 'whsec_brand_a_super_secret_key_with_32plus_chars';
const SECRET_B = 'whsec_brand_b_super_secret_key_with_32plus_chars';
const API_KEY_A = 'api_key_brand_a_secret_1234567890';
const API_KEY_B = 'api_key_brand_b_secret_1234567890';
const HMAC_SECRET = 'platform_hmac_secret_for_unit_tests_32chars';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

function getRoute(routes, method, path) {
  const found = routes.find((r) => r.method === method && r.path === path);
  assert.ok(found, `Route ${method} ${path} should exist`);
  return found.handler;
}

test('validateWebhookUrl allows public HTTPS and blocks HTTP, private IPs, metadata, and credentials', () => {
  assert.equal(validateWebhookUrl('https://merchant.example.com/webhooks/sa').ok, true);
  assert.equal(validateWebhookUrl('https://shop.example:8443/hook?v=1').ok, true);

  const blocked = [
    '',
    'http://merchant.example.com/hook',
    'javascript:alert(1)',
    'https://user:pass@merchant.example.com/hook',
    'https://localhost/hook',
    'https://app.localhost/hook',
    'https://127.0.0.1/hook',
    'https://10.0.0.1/hook',
    'https://172.16.5.4/hook',
    'https://192.168.1.10/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://0.0.0.0/hook',
    'https://100.64.0.1/hook',
    'https://2130706433/hook',
    'https://0x7f000001/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://service.internal/hook',
    'https://printer.local/hook',
    'https://intranet/hook',
  ];
  for (const url of blocked) {
    const res = validateWebhookUrl(url);
    assert.equal(res.ok, false, `Expected blocked URL: ${url}`);
  }
});

test('My Section webhooks: save, list (write-only secret), test (HMAC checkout.test), and delete', async () => {
  const brandKv = makeKv({
    'brand:cli-1:b1': {
      id: 'b1',
      brand_id: 'b1',
      name: 'Brand One',
      brand_unique_code: 'BR-ONE',
      client_id: 'cli-1',
      currency: 'BDT',
      webhook_secret: SECRET_A,
      status: 'on',
    },
  });
  const serviceKv = makeKv();
  const env = { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };

  const readWebhooks = getRoute(MY_READ_ROUTES, 'GET', '/webhooks');
  const writeWebhooks = getRoute(MY_WRITE_ROUTES, 'POST', '/webhooks');

  // Rejects HTTP and private IP
  const badHttp = await writeWebhooks({ env, clientId: 'cli-1', body: { op: 'save', brand_id: 'b1', payload_url: 'http://shop.example/hook' } });
  assert.equal(badHttp.status, 400);
  const badIp = await writeWebhooks({ env, clientId: 'cli-1', body: { op: 'save', brand_id: 'b1', payload_url: 'https://169.254.169.254/hook' } });
  assert.equal(badIp.status, 400);

  // Rejects unowned / missing brand
  const unowned = await writeWebhooks({ env, clientId: 'cli-2', body: { op: 'save', brand_id: 'b1', payload_url: 'https://shop.example/hook' } });
  assert.equal(unowned.status, 404);

  // Rejects short custom secret
  const shortSec = await writeWebhooks({
    env,
    clientId: 'cli-1',
    body: { op: 'save', brand_id: 'b1', payload_url: 'https://shop.example/hook', webhook_secret: 'too-short' },
  });
  assert.equal(shortSec.status, 400);

  // Saves valid HTTPS endpoint with write-only custom secret
  const customSecret = 'whsec_custom_merchant_secret_at_least_32_chars';
  const saved = await writeWebhooks({
    env,
    clientId: 'cli-1',
    body: { op: 'save', brand_id: 'b1', payload_url: 'https://shop.example/hook', webhook_secret: customSecret },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.webhook.payload_url, 'https://shop.example/hook');
  assert.equal(saved.webhook.has_secret, true);
  assert.equal('webhook_secret' in saved.webhook, false, 'Secret must never be returned');
  assert.equal(saved.webhook.secret_hint, `••••${customSecret.slice(-4)}`);

  // Updating URL with blank secret preserves existing secret
  const updated = await writeWebhooks({
    env,
    clientId: 'cli-1',
    body: { op: 'save', brand_id: 'b1', payload_url: 'https://shop.example/hook-v2', webhook_secret: '' },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.webhook.payload_url, 'https://shop.example/hook-v2');
  assert.equal(updated.webhook.secret_hint, `••••${customSecret.slice(-4)}`);

  // GET /webhooks returns saved endpoint with write-only secret
  const listed = await readWebhooks({ env, clientId: 'cli-1' });
  assert.equal(listed.ok, true);
  assert.equal(listed.webhooks.length, 1);
  assert.equal('webhook_secret' in listed.webhooks[0], false);
  assert.equal(listed.webhooks[0].payload_url, 'https://shop.example/hook-v2');

  // Test webhook sends HMAC-SHA256 signed checkout.test with redirect: manual
  const stub = stubFetch(() => new Response('ok', { status: 200 }));
  try {
    const testRes = await writeWebhooks({ env, clientId: 'cli-1', body: { op: 'test', brand_id: 'b1' } });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.status, 200);
    assert.equal(testRes.event, 'checkout.test');
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, 'https://shop.example/hook-v2');
    assert.equal(stub.calls[0].init.redirect, 'manual');
    const headers = stub.calls[0].init.headers;
    const body = JSON.parse(stub.calls[0].init.body);
    assert.equal(headers['x-sa-event'], 'checkout.test');
    const expectedSig = await hmacSha256Hex(
      customSecret,
      webhookSigningText({ invoice_no: body.invoice_no, status: 'test', amount: 0, ref: 'webhook-test', ts: headers['x-sa-timestamp'] }),
    );
    assert.equal(headers['x-sa-signature'], expectedSig);
  } finally {
    stub.restore();
  }

  // Test webhook reports honest non-2xx status
  const failStub = stubFetch(() => new Response('err', { status: 500 }));
  try {
    const failRes = await writeWebhooks({ env, clientId: 'cli-1', body: { op: 'test', brand_id: 'b1' } });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, 500);
    assert.equal(failRes.webhook.last_test_status, 500);
  } finally {
    failStub.restore();
  }

  // Delete removes webhook from KV
  const deleted = await writeWebhooks({ env, clientId: 'cli-1', body: { op: 'delete', brand_id: 'b1' } });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deleted, true);
  const afterDelete = await readWebhooks({ env, clientId: 'cli-1' });
  assert.equal(afterDelete.webhooks.length, 0);
  assert.equal(await brandKv.get(brandWebhookByCodeKey('BR-ONE')), null);
});

test('fulfillment sendSignedWebhook falls back to saved My Section brand webhook when invoice has no webhook_url', async () => {
  const savedSecret = 'whsec_saved_in_my_section_with_32plus_chars';
  const brandKv = makeKv({
    'brand:BR-FB': {
      brand_unique_code: 'BR-FB',
      client_id: 'cli-fb',
      brand_id: 'bfb',
      webhook_secret: SECRET_A,
    },
  });
  const serviceKv = makeKv({
    'webhook:brand:BR-FB': {
      brand_id: 'bfb',
      brand_unique_code: 'BR-FB',
      client_id: 'cli-fb',
      payload_url: 'https://fallback.example.com/hook',
      webhook_secret: savedSecret,
      enabled: true,
    },
  });
  const env = { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv };

  const stub = stubFetch(() => new Response('{}', { status: 200 }));
  try {
    const invoice = {
      invoice_no: 'INV-FB-1',
      order_id: 'ORD-FB-1',
      brand_unique_code: 'BR-FB',
      status: 'paid',
      paid_amount: 450,
      payable_amount: 450,
      currency: 'BDT',
      ref: 'ref-fb',
      webhook_url: '',
    };
    const res = await sendSignedWebhook(env, invoice);
    assert.equal(res.ok, true);
    assert.equal(res.source, 'brand_settings');
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, 'https://fallback.example.com/hook');
    assert.equal(stub.calls[0].init.redirect, 'manual');
    const headers = stub.calls[0].init.headers;
    const expectedSig = await hmacSha256Hex(
      savedSecret,
      webhookSigningText({ invoice_no: 'INV-FB-1', status: 'paid', amount: 450, ref: 'ref-fb', ts: headers['x-sa-timestamp'] }),
    );
    assert.equal(headers['x-sa-signature'], expectedSig);
  } finally {
    stub.restore();
  }
});

test('fulfillment sendSignedWebhook blocks private/HTTP invoice webhook_url', async () => {
  const env = {
    BRAND_KV: makeKv({ 'brand:BR-SSRF': { brand_unique_code: 'BR-SSRF', webhook_secret: SECRET_A } }),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
  };
  const stub = stubFetch(() => new Response('{}', { status: 200 }));
  try {
    const res = await sendSignedWebhook(env, {
      invoice_no: 'INV-SSRF-1',
      brand_unique_code: 'BR-SSRF',
      payable_amount: 100,
      webhook_url: 'http://127.0.0.1/steal',
    });
    assert.equal(res.skipped, true);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test('api-worker GET /v1/invoices/:id and /v1/orders/:id enforce Bearer api_key and brand isolation', async () => {
  const brandKv = makeKv({
    'brand:BR-A': {
      brand_unique_code: 'BR-A',
      api_key: API_KEY_A,
      webhook_secret: SECRET_A,
      currency: 'BDT',
      status: 'on',
    },
    'brand:BR-B': {
      brand_unique_code: 'BR-B',
      api_key: API_KEY_B,
      webhook_secret: SECRET_B,
      currency: 'BDT',
      status: 'on',
    },
    'invoice:BR-A:INV-UNPAID-1': {
      invoice_no: 'INV-UNPAID-1',
      order_id: 'ORD-A-1',
      brand_unique_code: 'BR-A',
      status: 'pending',
      payable_amount: 900,
      total_amount: 900,
      currency: 'BDT',
      cart_items: [{ name: 'Course Pack', qty: 1, price: 900 }],
      customer_name: 'Karim',
      customer_email: 'karim@example.com',
      webhook_url: 'https://secret.example/hook',
      web_sig: 'internal-sig',
      links: {
        telegram_link: 'https://t.me/secret_unpaid',
        google_drive_link: 'https://drive.google.com/secret_unpaid',
      },
    },
    'order:BR-A:ORD-A-1': 'INV-UNPAID-1',
    'invoice:BR-A:INV-PAID-2': {
      invoice_no: 'INV-PAID-2',
      order_id: 'ORD-A-2',
      brand_unique_code: 'BR-A',
      status: 'paid',
      payable_amount: 1200,
      paid_amount: 1200,
      currency: 'BDT',
      order_items: [{ variant_label: 'Shirt', qty: 2, unit_price: 600, line_total: 1200 }],
      customer_name: 'Nadia',
      customer_email: 'nadia@example.com',
      paid_at: '2026-12-30T12:00:00.000Z',
    },
    'invoice:BR-B:INV-B-9': {
      invoice_no: 'INV-B-9',
      order_id: 'ORD-B-9',
      brand_unique_code: 'BR-B',
      status: 'paid',
      payable_amount: 500,
      paid_amount: 500,
      currency: 'BDT',
      paid_at: '2026-12-30T12:30:00.000Z',
    },
  });
  const env = { BRAND_KV: brandKv, HMAC_SECRET };

  // Missing API key -> 401
  const noAuth = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-UNPAID-1'), env);
  assert.equal(noAuth.status, 401);

  // Wrong API key -> 401
  const badAuth = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-UNPAID-1', {
    headers: { authorization: 'Bearer wrong_key' },
  }), env);
  assert.equal(badAuth.status, 401);

  // Non-GET method -> 405
  const wrongMethod = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-UNPAID-1', {
    method: 'POST',
    headers: { authorization: `Bearer ${API_KEY_A}` },
  }), env);
  assert.equal(wrongMethod.status, 405);

  // Cross-brand invoice lookup with valid Brand A key -> 404 (never leaks Brand B)
  const crossBrand = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-B-9', {
    headers: { authorization: `Bearer ${API_KEY_A}` },
  }), env);
  assert.equal(crossBrand.status, 404);

  // Unknown invoice -> 404
  const missingReal = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-NOPE', {
    headers: { authorization: `Bearer ${API_KEY_A}` },
  }), env);
  assert.equal(missingReal.status, 404);

  // Unpaid invoice via /v1/orders/:order_id alias — clean JSON, NO secrets, NO delivery URLs
  const unpaidRes = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/orders/ORD-A-1', {
    headers: { authorization: `Bearer ${API_KEY_A}` },
  }), env);
  assert.equal(unpaidRes.status, 200);
  const unpaid = await unpaidRes.json();
  assert.equal(unpaid.ok, true);
  assert.equal(unpaid.invoice_no, 'INV-UNPAID-1');
  assert.equal(unpaid.status, 'pending');
  assert.equal(unpaid.paid, false);
  assert.equal(unpaid.amount, 900);
  assert.equal(unpaid.currency, 'BDT');
  assert.equal(unpaid.order_items[0].name, 'Course Pack');
  assert.equal(unpaid.customer_name, 'Karim');
  assert.equal(unpaid.customer_email, 'karim@example.com');
  assert.equal(unpaid.paid_at, '');
  assert.equal('links' in unpaid, false);
  assert.equal('webhook_url' in unpaid, false);
  assert.equal('web_sig' in unpaid, false);

  // Paid invoice via /v1/invoices/:invoice_no with explicit x-brand-code header
  const paidRes = await apiWorker.fetch(new Request('https://api.socialagent.site/v1/invoices/INV-PAID-2', {
    headers: { authorization: `Bearer ${API_KEY_A}`, 'x-brand-code': 'BR-A' },
  }), env);
  assert.equal(paidRes.status, 200);
  const paid = await paidRes.json();
  assert.equal(paid.paid, true);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.amount, 1200);
  assert.equal(paid.paid_at, '2026-12-30T12:00:00.000Z');
  assert.equal(paid.order_items[0].variant_label, 'Shirt');
  assert.equal(publicBrandWebhook({ payload_url: 'https://a.example', webhook_secret: SECRET_A }).has_secret, true);
});
