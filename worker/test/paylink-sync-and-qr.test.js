import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { publicPayMethods, DEFAULT_SITE_ASSETS_BASE, siteAssetsBase } from '../shared/payMethods.js';
import { invoicePage } from '../billing-worker/src/pages.js';
import { PAY_WRITE_ROUTES } from '../shared/sectionPay.js';
import { handleSectionBridge } from '../checkout-worker/src/section-bridge.js';
import { paylinkKey } from '../checkout-worker/src/paylink.js';
import { verifySignedLink } from '../checkout-worker/src/signature.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function base64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signTestJwt(payload, secret) {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64Url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${header}.${body}`);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  return `${header}.${body}.${base64Url(sig)}`;
}

test('payMethods sets download_qr false for rizon and true for redotpay, bangla_qr, and nagad', () => {
  const methods = publicPayMethods({
    methods: {
      bangla_qr: { qr_image_url: 'https://brand-assets.socialagent.site/pay-methods/bangla_qr/qr.png' },
      nagad: { qr_image_url: 'https://brand-assets.socialagent.site/pay-methods/nagad/qr.png' },
      rizon: {
        qr_image_url: 'https://brand-assets.socialagent.site/pay-methods/rizon/qr.png',
        address: 'rizon@example.com',
      },
      redotpay: {
        qr_image_url: 'https://brand-assets.socialagent.site/pay-methods/redotpay/qr.png',
        address: 'redot-uid-123',
      },
    },
  });
  const byKey = Object.fromEntries(methods.map((item) => [item.method, item]));

  assert.equal(byKey.rizon.download_qr, false);
  assert.equal(byKey.rizon.copy_address, true);
  assert.equal(byKey.redotpay.download_qr, true);
  assert.equal(byKey.redotpay.copy_address, true);
  assert.equal(byKey.bangla_qr.download_qr, true);
  assert.equal(byKey.bangla_qr.copy_address, false);
  assert.equal(byKey.nagad.download_qr, true);
  assert.equal(byKey.nagad.copy_address, false);
});

test('billing invoice page gives Rizon Copy Address (no Download QR) and RedotPay/Nagad Download QR', () => {
  const html = invoicePage({
    invoice: {
      invoice_no: 'INV-1001',
      kind: 'service',
      status: 'pending',
      currency: 'USD',
      amount: 10,
      items: [],
    },
    payMethods: publicPayMethods({}),
    payUrl: 'https://billing.socialagent.site/invoice/INV-1001/pay',
    cancelUrl: 'https://billing.socialagent.site/invoice/INV-1001/cancel',
    sig: 'sig_test',
    ts: '1700000000',
  });
  assert.match(html, /id="rizonCopyAddress"/);
  assert.equal(html.includes('id="rizonDownload"'), false);
  assert.match(html, /id="redotDownload"/);
  assert.match(html, /id="nagadDownload"/);
  assert.equal(html.includes('id="nagadCopyAddress"'), false);
});

test('wrangler configs and payMethods unify R2 public asset domain to brand-assets.socialagent.site', () => {
  assert.equal(DEFAULT_SITE_ASSETS_BASE, 'https://brand-assets.socialagent.site');
  assert.equal(siteAssetsBase({}), 'https://brand-assets.socialagent.site');

  const files = [
    'worker/middle-worker/wrangler.toml',
    'worker/pay-write-worker/wrangler.toml',
    'worker/accessmaintainworker/wrangler.toml',
    'worker/shared/payMethods.js',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(
      content.includes('site-assets.socialagent.site'),
      false,
      `${rel} must not contain site-assets.socialagent.site`,
    );
    assert.equal(
      content.includes('brand-assets.socialagent.site'),
      true,
      `${rel} must reference brand-assets.socialagent.site`,
    );
  }
});

test('payment link upsert/delete syncs canonical BRAND_KV record with HMAC-signed URL usable by checkout and ai-worker', async () => {
  const jwtSecret = 'test-jwt-secret-with-more-than-32-characters-1234';
  const hmacSecret = 'test-hmac-secret-for-checkout-signing-567890';
  const clientId = 'client_demo';
  const brandId = 'brand_demo';
  const brandCode = 'BRD101';

  const brandKv = makeKv();
  const siteKv = makeKv();

  const brandRecord = {
    brand_id: brandId,
    brand_unique_code: brandCode,
    client_id: clientId,
    name: 'Demo Brand',
    currency: 'BDT',
    site_type: 'edtech',
  };
  await brandKv.put(`brand:${brandCode}`, JSON.stringify(brandRecord));
  await brandKv.put(`brand:${clientId}:${brandId}`, JSON.stringify(brandRecord));
  await siteKv.put(`section:brand:${clientId}:brands`, JSON.stringify({
    rows: [{ id: brandId, ...brandRecord }],
  }));

  const checkoutEnv = {
    JWT_Secret: jwtSecret,
    HMAC_SECRET: hmacSecret,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    BRAND_KV: brandKv,
  };

  const payEnv = {
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    CHECKOUT_WORKER: {
      fetch: (req) => handleSectionBridge(req, checkoutEnv),
    },
  };

  const ownerJwt = await signTestJwt(
    {
      iss: 'social-agent',
      sub: 'owner@example.com',
      jti: 'test-jti-1',
      client_id: clientId,
      role: 'client',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    jwtSecret,
  );

  const paymentLinksRoute = PAY_WRITE_ROUTES.find((route) => route.path === '/payment-links');
  assert.ok(paymentLinksRoute, 'POST /payment-links route must exist');

  const request = new Request('https://pay-write.socialagent.site/payment-links', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ownerJwt}`,
      'content-type': 'application/json',
    },
  });

  const upsertRes = await paymentLinksRoute.handler({
    env: payEnv,
    auth: { clientId, email: 'owner@example.com', payload: { client_id: clientId } },
    clientId,
    request,
    body: {
      op: 'upsert',
      brand_id: brandId,
      product_name: 'Fullstack Cohort',
      price: 2500,
      payment_note: 'Instant access after verification',
      redirect_link: 'https://demo.socialagent.site/thanks',
      product_category: 'edtech',
      product_type: 'digital',
      course_id: 'course_fullstack_1',
      require_login: true,
      verify_phone: true,
      verify_trx_id: false,
      custom_fields: [
        { name: 'Full Name', type: 'text', required: true },
        { name: 'Phone', type: 'tel', required: true },
      ],
    },
  });

  assert.equal(upsertRes.ok, true);
  assert.ok(upsertRes.link_id, 'upsert must return link_id');
  assert.ok(
    upsertRes.pay_url.startsWith(`https://checkout.socialagent.site/pay/${brandCode}/${upsertRes.link_id}?`),
    `unexpected pay_url: ${upsertRes.pay_url}`,
  );

  const canonicalKey = paylinkKey(brandCode, upsertRes.link_id);
  const canonical = await brandKv.get(canonicalKey, 'json');
  assert.ok(canonical, 'canonical BRAND_KV paylink must be saved');
  assert.equal(canonical.title, 'Fullstack Cohort');
  assert.equal(canonical.payable_amount, 2500);
  assert.equal(canonical.product_type, 'digital');
  assert.equal(canonical.product_category, 'edtech');
  assert.equal(canonical.course_id, 'course_fullstack_1');
  assert.equal(canonical.require_login, true);
  assert.equal(canonical.verify_phone, true);
  assert.equal(canonical.verify_trx_id, false);
  assert.equal(canonical.success_url, 'https://demo.socialagent.site/thanks');
  assert.equal(canonical.fields[0].key, 'recipient_name');
  assert.equal(canonical.fields[0].name, 'recipient_name');
  assert.equal(canonical.fields[0].label, 'Full Name');

  const parsedUrl = new URL(upsertRes.pay_url);
  const sigCheck = await verifySignedLink(hmacSecret, {
    channel: 'pay',
    brandUniqueCode: brandCode,
    recordId: upsertRes.link_id,
    payableAmount: canonical.payable_amount,
    sig: parsedUrl.searchParams.get('sig'),
    ts: parsedUrl.searchParams.get('ts'),
  });
  assert.equal(sigCheck, true, 'signed pay_url must verify against checkout HMAC_SECRET');

  const deleteRes = await paymentLinksRoute.handler({
    env: payEnv,
    auth: { clientId, email: 'owner@example.com', payload: { client_id: clientId } },
    clientId,
    request,
    body: {
      op: 'delete',
      brand_id: brandId,
      id: upsertRes.row.id,
    },
  });
  assert.equal(deleteRes.ok, true);
  assert.equal(await brandKv.get(canonicalKey, 'json'), null, 'canonical BRAND_KV paylink must be deleted');
});
