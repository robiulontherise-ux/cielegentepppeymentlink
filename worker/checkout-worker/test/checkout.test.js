import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { verifyCheckoutSignature } from '../../shared/checkoutSignature.js';
import {
  BASE,
  BRAND,
  HMAC_SECRET,
  INVOICE_NO,
  LINK_ID,
  getRequest,
  jsonRequest,
  makeEnv,
  makePageEnv,
  makeMfsStub,
  signLink,
  signTestJwt,
} from './fixtures.js';

const PAY_PATH = `/pay/${BRAND}/${LINK_ID}`;
const WEB_PATH = `/web/${BRAND}/${INVOICE_NO}`;
const SOCIAL_PATH = `/social/${BRAND}/${INVOICE_NO}`;

function assertEmbeddable(response) {
  assert.equal(response.headers.get('x-frame-options'), null);
  assert.equal(response.headers.get('content-security-policy'), 'frame-ancestors *');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
}

test('GET /health answers JSON', async () => {
  const response = await handleRequest(getRequest('/health'), makeEnv());
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.service, 'checkoutworker');
});

test('Step 1 renders the custom info form with escaped fields and ?ref=', async () => {
  const env = makePageEnv({ paylink: { title: 'Demo </script><script>alert(1)</script>', description: 'Pay safely' } });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${PAY_PATH}?sig=${sig}&ts=${ts}&ref=WEBSITE-42`), env);

  assert.equal(response.status, 200);
  assertEmbeddable(response);
  assert.equal(response.headers.get('x-checkout-mode'), 'pay');
  assert.equal(response.headers.get('x-brand-status'), 'on');

  const body = await response.text();
  assert.ok(body.includes('id="sa-checkout-data"'));
  assert.ok(body.includes('id="sa-form"'));
  assert.ok(body.includes('name="customer_phone"'));
  assert.ok(body.includes('name="customer_name"'));
  assert.ok(body.includes('value="WEBSITE-42"'));
  assert.ok(body.includes('"ref":"WEBSITE-42"'));
  assert.ok(body.includes('/api/invoices'));
  assert.ok(!body.includes('<script>alert(1)'));
  assert.ok(body.includes('\\u003c/script\\u003e'));
});

test('Step 1 rejects an invalid signature with 403', async () => {
  const env = makePageEnv();
  const bad = await handleRequest(getRequest(`${PAY_PATH}?sig=${'0'.repeat(64)}&ts=1700000000`), env);
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('x-checkout-error'), 'invalid_signature');
  assertEmbeddable(bad);

  const missing = await handleRequest(getRequest(PAY_PATH), env);
  assert.equal(missing.status, 403);
});

test('require_login=true sends logged-out customers to the No-Code login and back', async () => {
  const env = makePageEnv({ paylink: { require_login: true } });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${PAY_PATH}?sig=${sig}&ts=${ts}`), env);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-login-required'), '1');
  const body = await response.text();
  assert.ok(body.includes('Login required'));
  assert.ok(body.includes('socialagent.site/api/auth/nc/login'));
  assert.ok(body.includes('return_to='));
  assert.ok(body.includes('shop.example.com'));
  assert.ok(body.includes('next%3D'));
});

test('require_login=true renders the form for a logged-in customer (?ct= JWT)', async () => {
  const env = makePageEnv({ paylink: { require_login: true } });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const token = await signTestJwt();
  const response = await handleRequest(
    getRequest(`${PAY_PATH}?sig=${sig}&ts=${ts}&ct=${encodeURIComponent(token)}`),
    env,
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-login-required'), null);
  const body = await response.text();
  assert.ok(body.includes('id="sa-form"'));
  assert.ok(body.includes('"email":"customer@example.com"'));
});

test('require_login=false never redirects to login', async () => {
  const env = makePageEnv({ paylink: { require_login: false } });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${PAY_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-login-required'), null);
  const body = await response.text();
  assert.ok(!body.includes('Login required'));
});

test('Step 2 summary embeds invoice + badge + active gateways (0 extra calls on Continue)', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);

  assert.equal(response.status, 200);
  assertEmbeddable(response);
  assert.equal(response.headers.get('x-checkout-mode'), 'web');
  assert.equal(response.headers.get('x-step'), 'summary');

  const body = await response.text();
  assert.ok(body.includes('Secured by Social Agent'));
  assert.ok(body.includes('#10b981'));
  assert.ok(body.includes('id="sa-continue"'));
  assert.ok(body.includes('id="sa-report"'));
  assert.ok(body.includes('"zero_extra_call":true'));
  assert.ok(body.includes('"badge_enabled":true'));
  assert.ok(body.includes('"active_gateways"'));
  assert.ok(body.includes('/assets/mfs/bkash.png'));
  assert.ok(body.includes('Personal MFS'));
  assert.ok(body.includes('Local Merchant'));
  assert.ok(!body.includes('data-category="international"'));
  assert.ok(!body.includes('International'));
  assert.ok(body.includes('id="sa-gateways" hidden'));
  assert.ok(body.includes(`href="${BASE}${WEB_PATH}?sig=`));
  assert.ok(body.includes(`/social/${BRAND}/${INVOICE_NO}?sig=`));
});

test('badge_enabled=false hides the green seal', async () => {
  const env = makePageEnv({ brand: { badge_enabled: false } });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  const body = await response.text();
  assert.equal(body.includes('class="sa-seal"'), false);
  assert.ok(body.includes('"badge_enabled":false'));
});

test('?step=gateways is refresh-safe and performs zero extra KV reads', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });

  const summary = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  const summaryBody = await summary.text();
  const summaryReads = env.BRAND_KV.reads + env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.reads;
  assert.ok(summaryBody.includes('data-step="summary"'));
  assert.ok(summaryBody.includes('id="sa-gateways" hidden'));

  env.BRAND_KV.reads = 0;
  env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.reads = 0;
  const gateways = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}&step=gateways`), env);
  const gatewaysBody = await gateways.text();
  const gatewaysReads = env.BRAND_KV.reads + env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.reads;

  assert.equal(gateways.status, 200);
  assert.equal(gateways.headers.get('x-step'), 'gateways');
  assert.ok(gatewaysBody.includes('data-step="gateways"'));
  assert.ok(gatewaysBody.includes('id="sa-gateways">'));
  assert.equal(gatewaysReads, summaryReads, 'Continue must not add API/KV calls');
  // Budget: brand record (2 KV) + invoice + pause state + `platform:mfs-providers` + `bangla_qr`.
  // The invariant that matters is `gatewaysReads === summaryReads` above.
  assert.ok(summaryReads <= 6, `summaryReads=${summaryReads}`);
});

test('Step 2 rejects a tampered signature with 403', async () => {
  const env = makePageEnv();
  const { ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${'a'.repeat(64)}&ts=${ts}`), env);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('x-checkout-error'), 'invalid_signature');
});

test('/social opens the same Step 2 page without any login', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'social', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${SOCIAL_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-checkout-mode'), 'social');
  const body = await response.text();
  assert.ok(body.includes('id="sa-gateways"'));
  assert.ok(!body.includes('Login required'));
});

test('Personal MFS shows offline + disabled when the forwarder heartbeat is stale', async () => {
  const mfs = makeMfsStub({ online: false });
  const env = makePageEnv({ mfs });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}&step=gateways`), env);
  const body = await response.text();
  assert.ok(body.includes('"personal_mfs":{"online":false'));
  assert.ok(body.includes('data-offline="1" disabled'));
  assert.ok(body.includes('>Offline<'));
});

test('paid invoices render the Paid! view', async () => {
  const env = makePageEnv({ invoice: { status: 'paid', paid_at: '2026-12-24T10:00:00.000Z' } });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-invoice-status'), 'paid');
  const body = await response.text();
  assert.ok(body.includes('Paid!'));
});

test('brand status "off" answers 403 Service Suspended', async () => {
  const env = makePageEnv({ brand: { status: 'off' } });
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(getRequest(`${WEB_PATH}?sig=${sig}&ts=${ts}`), env);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('x-brand-status'), 'off');
  assert.match(await response.text(), /Service Suspended/);
});


test('POST /api/invoices creates a Pending invoice with signed web + social URLs', async () => {
  const mfs = makeMfsStub();
  const env = makePageEnv({ mfs });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const response = await handleRequest(jsonRequest('/api/invoices', {
    body: {
      brand_unique_code: BRAND,
      link_id: LINK_ID,
      sig,
      ts,
      ref: 'REF-777',
      fields: { customer_name: 'Karim', customer_phone: '01700000000' },
    },
  }), env);

  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.status, 'pending');
  assert.equal(json.requires_payment, true);
  assert.match(json.invoice_no, /^PL-[0-9]{8}-[0-9A-F]{8}$/);
  assert.ok(json.web_url.startsWith(`${BASE}/web/${BRAND}/${json.invoice_no}?sig=`));
  assert.ok(json.social_url.startsWith(`${BASE}/social/${BRAND}/${json.invoice_no}?sig=`));

  const stored = JSON.parse(await env.BRAND_KV.get(`invoice:${BRAND}:${json.invoice_no}`));
  assert.equal(stored.status, 'pending');
  assert.equal(stored.ref, 'REF-777');
  assert.equal(stored.customer_name, 'Karim');
  assert.equal(stored.customer_phone, '01700000000');
  assert.equal(stored.payable_amount, 150);
  assert.equal(mfs.calls.pending.length, 1);
  assert.equal(mfs.calls.pending[0].invoice_no, json.invoice_no);

  const webUrl = new URL(json.web_url);
  const webValid = await verifyCheckoutSignature(
    {
      channel: 'web',
      brandUniqueCode: BRAND,
      recordId: json.invoice_no,
      payableAmount: 150,
      ts: webUrl.searchParams.get('ts'),
    },
    webUrl.searchParams.get('sig'),
    HMAC_SECRET,
    { maxAgeSeconds: 0 },
  );
  assert.equal(webValid, true);
});

test('POST /api/invoices rejects a bad signature and missing required fields', async () => {
  const env = makePageEnv();
  const badSig = await handleRequest(jsonRequest('/api/invoices', {
    body: { brand_unique_code: BRAND, link_id: LINK_ID, sig: 'f'.repeat(64), ts: '1700000000', fields: {} },
  }), env);
  assert.equal(badSig.status, 403);
  assert.equal((await badSig.json()).error, 'invalid_signature');

  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const missingField = await handleRequest(jsonRequest('/api/invoices', {
    body: { brand_unique_code: BRAND, link_id: LINK_ID, sig, ts, fields: { customer_name: 'Karim' } },
  }), env);
  assert.equal(missingField.status, 400);
  assert.equal((await missingField.json()).error, 'missing_field');
});

test('POST /api/invoices enforces require_login on the server', async () => {
  const env = makePageEnv({ paylink: { require_login: true } });
  const { sig, ts } = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });

  const anonymous = await handleRequest(jsonRequest('/api/invoices', {
    body: { brand_unique_code: BRAND, link_id: LINK_ID, sig, ts, fields: { customer_phone: '01700000000' } },
  }), env);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error, 'login_required');

  const token = await signTestJwt();
  const loggedIn = await handleRequest(jsonRequest('/api/invoices', {
    body: {
      brand_unique_code: BRAND,
      link_id: LINK_ID,
      sig,
      ts,
      customer_token: token,
      fields: { customer_phone: '01700000000' },
    },
  }), env);
  assert.equal(loggedIn.status, 201);
  const json = await loggedIn.json();
  const stored = JSON.parse(await env.BRAND_KV.get(`invoice:${BRAND}:${json.invoice_no}`));
  assert.equal(stored.require_login, true);
  assert.equal(stored.customer_email, 'customer@example.com');
  assert.ok(stored.customer_token.length > 20);
});


test('POST /api/paylinks/create verifies JWT_Secret and returns a signed /pay URL', async () => {
  const env = makePageEnv();
  const token = await signTestJwt({ sub: 'owner@example.com' });
  const response = await handleRequest(jsonRequest('/api/paylinks/create', {
    token,
    body: {
      title: 'Premium course',
      description: 'Lifetime access',
      payable_amount: 1200,
      currency: 'usd',
      product_type: 'digital',
      require_login: true,
      fields: [{ name: 'student_id', label: 'Student ID', type: 'text', required: true }],
      webhook_url: 'https://merchant.example/webhook',
      success_url: 'https://merchant.example/thanks',
      telegram_chat_id: '-1001234567890',
      drive_url: 'https://drive.google.com/file/demo',
    },
  }), env);

  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.require_login, true);
  assert.equal(json.currency, 'USD');
  assert.ok(json.pay_url.startsWith(`${BASE}/pay/${BRAND}/`));
  assert.ok(json.pay_url.includes(`sig=${json.sig}`));
  assert.ok(json.pay_url.includes(`ts=${json.ts}`));

  const stored = JSON.parse(await env.BRAND_KV.get(`paylink:${BRAND}:${json.link_id}`));
  assert.equal(stored.require_login, true);
  assert.equal(stored.webhook_url, 'https://merchant.example/webhook');
  assert.equal(stored.telegram_chat_id, '-1001234567890');
  assert.equal(stored.fields[0].name, 'student_id');

  const url = new URL(json.pay_url);
  const valid = await verifyCheckoutSignature(
    {
      channel: 'pay',
      brandUniqueCode: BRAND,
      recordId: json.link_id,
      payableAmount: 1200,
      ts: url.searchParams.get('ts'),
    },
    url.searchParams.get('sig'),
    HMAC_SECRET,
    { maxAgeSeconds: 0 },
  );
  assert.equal(valid, true);
});

test('POST /api/paylinks/create defaults require_login to false', async () => {
  const env = makePageEnv();
  const token = await signTestJwt();
  const response = await handleRequest(jsonRequest('/api/paylinks/create', {
    token,
    body: { title: 'Direct link', payable_amount: 50 },
  }), env);
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.require_login, false);
  const stored = JSON.parse(await env.BRAND_KV.get(`paylink:${BRAND}:${json.link_id}`));
  assert.equal(stored.require_login, false);
});

test('POST /api/paylinks/create rejects missing / invalid / mismatched JWTs', async () => {
  const env = makePageEnv();
  const anonymous = await handleRequest(jsonRequest('/api/paylinks/create', {
    body: { title: 'No auth', payable_amount: 10 },
  }), env);
  assert.equal(anonymous.status, 401);

  const invalid = await handleRequest(jsonRequest('/api/paylinks/create', {
    token: 'not-a-jwt',
    body: { title: 'Bad token', payable_amount: 10 },
  }), env);
  assert.equal(invalid.status, 401);

  const otherBrand = await signTestJwt({ brand_unique_code: '99-999999' });
  const mismatch = await handleRequest(jsonRequest('/api/paylinks/create', {
    token: otherBrand,
    body: { title: 'Other brand', payable_amount: 10, brand_unique_code: BRAND },
  }), env);
  assert.equal(mismatch.status, 403);
  assert.equal((await mismatch.json()).error, 'brand_mismatch');
});

test('POST /api/sms-forwarder accepts a signed payload and rejects unsigned ones', async () => {
  const mfs = makeMfsStub();
  mfs.pending.push({ invoice_no: INVOICE_NO, payable_amount: 150 });
  const env = makePageEnv({ mfs });

  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await (await import('../../shared/checkoutSignature.js')).signCheckoutSignature(
    { channel: 'sms', brandUniqueCode: BRAND, recordId: 'TXN998877', payableAmount: 150, ts },
    HMAC_SECRET,
  );
  const signed = await handleRequest(jsonRequest('/api/sms-forwarder', {
    body: { brand_unique_code: BRAND, trx_id: 'TXN998877', amount: 150, sender_number: '01700000000' },
    headers: { 'x-sa-signature': sig, 'x-sa-timestamp': ts },
  }), env);
  assert.equal(signed.status, 200);
  const signedJson = await signed.json();
  assert.equal(signedJson.matched, true);
  assert.equal(signedJson.invoice_no, INVOICE_NO);
  assert.equal(mfs.calls.sms.length, 1);

  const unsigned = await handleRequest(jsonRequest('/api/sms-forwarder', {
    body: { brand_unique_code: BRAND, trx_id: 'TXN998878', amount: 150 },
  }), env);
  assert.equal(unsigned.status, 401);
});

test('POST /api/sms-forwarder rejects an unsigned request and the retired forwarder token', async () => {
  const mfs = makeMfsStub();
  mfs.pending.push({ invoice_no: INVOICE_NO, payable_amount: 150 });
  const env = makePageEnv({ mfs });
  const response = await handleRequest(jsonRequest('/api/sms-forwarder', {
    token: 'mfs_retired_forwarder_token_value',
    body: { brand_unique_code: BRAND, trx_id: 'TXN111222', amount: 200 },
  }), env);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
  assert.equal(mfs.calls.sms.length, 0);
});


test('dynamic text is HTML-escaped everywhere (no XSS)', async () => {
  const env = makePageEnv({
    paylink: { title: '<img src=x onerror=alert(1)>', description: '</script><script>alert(2)</script>' },
    invoice: { product_name: '<svg onload=alert(3)>', description: '<b>bold</b>' },
  });
  const pay = await signLink({ channel: 'pay', recordId: LINK_ID, payableAmount: 150 });
  const step1 = await (await handleRequest(getRequest(`${PAY_PATH}?sig=${pay.sig}&ts=${pay.ts}`), env)).text();
  assert.ok(!step1.includes('<img src=x onerror=alert(1)>'));
  assert.ok(step1.includes('&lt;img src=x onerror=alert(1)&gt;'));

  const web = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const step2 = await (await handleRequest(getRequest(`${WEB_PATH}?sig=${web.sig}&ts=${web.ts}`), env)).text();
  assert.ok(!step2.includes('<svg onload=alert(3)>'));
  assert.ok(!step2.includes('<b>bold</b>'));
  assert.ok(step2.includes('&lt;b&gt;bold&lt;/b&gt;'));
  assert.ok(!step2.includes('</script><script>'));
});

test('unknown / malformed paths answer clean 404 / 400 pages with embed-friendly headers', async () => {
  const env = makeEnv();
  const root = await handleRequest(getRequest('/'), env);
  assert.equal(root.status, 404);
  assertEmbeddable(root);

  const incomplete = await handleRequest(getRequest(`/pay/${BRAND}`), env);
  assert.equal(incomplete.status, 400);
  assert.match(await incomplete.text(), /Invalid Checkout Link/);

  const apiMissing = await handleRequest(getRequest('/api/nope'), env);
  assert.equal(apiMissing.status, 404);
  assert.equal((await apiMissing.json()).error, 'not_found');
});

test('non-GET page methods are rejected with 405', async () => {
  const response = await handleRequest(new Request(`${BASE}${WEB_PATH}`, { method: 'POST', body: '{}' }), makeEnv());
  assert.equal(response.status, 405);
  assertEmbeddable(response);
});

test('HEAD returns headers without a body', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const response = await handleRequest(new Request(`${BASE}${WEB_PATH}?sig=${sig}&ts=${ts}`, { method: 'HEAD' }), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});

test('GET /api/session verifies the customer JWT', async () => {
  const env = makePageEnv();
  const token = await signTestJwt();
  const ok = await handleRequest(getRequest('/api/session', { authorization: `Bearer ${token}` }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).email, 'customer@example.com');

  const anonymous = await handleRequest(getRequest('/api/session'), env);
  assert.equal(anonymous.status, 401);
});

test('POST /api/mfs/token is retired in favour of the signed /ws/mfs connection', async () => {
  const env = makePageEnv();
  const token = await signTestJwt();
  const response = await handleRequest(jsonRequest('/api/mfs/token', { token }), env);
  assert.equal(response.status, 410);
  const json = await response.json();
  assert.equal(json.error, 'mfs_token_retired');
});

test('GET /api/invoice/:brand/:invoice_no requires a valid signature', async () => {
  const env = makePageEnv();
  const { sig, ts } = await signLink({ channel: 'web', recordId: INVOICE_NO, payableAmount: 150 });
  const ok = await handleRequest(getRequest(`/api/invoice/${BRAND}/${INVOICE_NO}?sig=${sig}&ts=${ts}`), env);
  assert.equal(ok.status, 200);
  const json = await ok.json();
  assert.equal(json.status, 'pending');

  const bad = await handleRequest(getRequest(`/api/invoice/${BRAND}/${INVOICE_NO}?sig=${'b'.repeat(64)}&ts=${ts}`), env);
  assert.equal(bad.status, 403);
});

