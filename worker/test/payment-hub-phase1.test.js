import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeGateways } from '../shared/brandStore.js';
import { gatewayList, PAY_WRITE_ROUTES } from '../shared/sectionPay.js';
import { normalizePaymentLink } from '../shared/sectionStore.js';
import { handleAdminCreatePost } from '../middle-worker/src/index.js';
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
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true };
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

test('GatewaySettings is Bangladesh-only (no International/Stripe/PayPal/Payoneer/Cryptomus) and renders faithful BD PGW badges with callback URLs', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/payment-hub/GatewaySettings.jsx'), 'utf8');
  // International Gateway UI removed for Bangladesh-only deployment
  assert.doesNotMatch(src, /payoneer|cryptomus/i);
  assert.doesNotMatch(src, /selectedInternationalProvider|handleSaveInternational|internationalFieldConfig/);
  assert.doesNotMatch(src, /id:\s*"(?:stripe|paypal)"/);
  // Faithful shared SVG brand marks and callback/IPN box
  assert.match(src, /import\s+\{[^}]*GatewayBrandBadge[^}]*\}\s+from\s+"\.\.\/\.\.\/lib\/gatewayBranding\.jsx"/);
  assert.match(src, /import\s+\{[^}]*buildGatewayCallbackUrls[^}]*\}\s+from\s+"\.\.\/\.\.\/lib\/gatewayBranding\.jsx"/);
  assert.match(src, /<GatewayBrandBadge\s+provider=\{providerId\}/);
  assert.match(src, /data-testid="local-pgw-callback-box"/);
  for (const provider of ['sslcommerz', 'shurjopay', 'aamarpay']) {
    assert.match(src, new RegExp(`id:\\s*"${provider}"`));
    assert.match(src, new RegExp(`localPgwGuides\\.${provider}`));
  }
  assert.match(src, /selectedMerchantProvider === "sslcommerz"/);
  assert.match(src, /selectedMerchantProvider === "shurjopay"/);
  assert.match(src, /Not Configured/);
  assert.match(src, /aria-label="Environment mode"/);
  // Local Personal MFS yearly cap and Business Bangla QR disclaimer stay intact
  assert.match(src, /merchant_api_active:\s*/);
  assert.match(src, /বাধ্যতামূলক সতর্কবার্তা/);
});

test('PaymentLinks shows 3-channel guide, clear payment modes, Address/textarea fields, and syncToSocialAgent ON by default', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/payment-hub/PaymentLinks.jsx'), 'utf8');
  assert.match(src, /Social Media Only \(no website\)/);
  assert.match(src, /No-Code Website/);
  assert.match(src, /Custom Website/);
  assert.match(src, /Advance Payment \(\+ COD\)/);
  assert.match(src, /Full Payment \(Prepaid\)/);
  assert.match(src, /Full COD \/ Collect Details Only/);
  assert.match(src, /useState\(true\)/);
  assert.match(src, /Keep enabled so Social Agent \/ Web Agent uses this automatically as your catalog item — no duplicate catalog needed\./);
  assert.match(src, /sync_to_social_agent:\s*syncToSocialAgent/);
  assert.match(src, /value="textarea"/);
});

test('normalizeGateways and gatewayList correctly honor both bKash Merchant and Nagad Merchant', () => {
  const nagadBrand = { merchant_api: true, merchant_provider: 'nagad', personal_api: true };
  const bkashBrand = { merchant_api: true, merchant_provider: 'bkash', personal_api: false };

  const nagadGws = normalizeGateways(nagadBrand);
  assert.ok(nagadGws.some((g) => g.category === 'local_merchant' && g.id === 'nagad_merchant'));
  assert.ok(!nagadGws.some((g) => g.category === 'local_merchant' && g.id === 'bkash_merchant'));

  const bkashGws = normalizeGateways(bkashBrand);
  assert.ok(bkashGws.some((g) => g.category === 'local_merchant' && g.id === 'bkash_merchant'));

  const nagadList = gatewayList(nagadBrand);
  assert.ok(nagadList.some((g) => g.category === 'local_merchant' && g.id === 'nagad_merchant'));
  assert.ok(!nagadList.some((g) => g.category === 'local_merchant' && g.id === 'nagad'));

  const bkashList = gatewayList(bkashBrand);
  assert.ok(bkashList.some((g) => g.category === 'local_merchant' && g.id === 'bkash_merchant'));
});

test('normalizePaymentLink defaults sync_to_social_agent to true, keeps explicit false, and accepts textarea fields', () => {
  const defaulted = normalizePaymentLink({
    product_name: 'Book',
    price: 500,
    custom_fields: [{ name: 'Address', type: 'textarea', required: true }],
  });
  assert.equal(defaulted.sync_to_social_agent, true);
  assert.equal(defaulted.custom_fields[0].type, 'textarea');

  const disabled = normalizePaymentLink({
    product_name: 'Private Link',
    price: 500,
    sync_to_social_agent: false,
  });
  assert.equal(disabled.sync_to_social_agent, false);
});

test('POST /payment-links allows zero-price Full COD links while still rejecting zero-price prepaid links', async () => {
  const jwtSecret = 'test-jwt-secret-with-more-than-32-characters-1234';
  const hmacSecret = 'test-hmac-secret-for-checkout-signing-567890';
  const clientId = 'client_cod';
  const brandId = 'brand_cod';
  const brandCode = 'BRDCOD1';

  const brandKv = makeKv();
  const siteKv = makeKv();
  const brandRecord = { brand_id: brandId, brand_unique_code: brandCode, client_id: clientId, name: 'COD Brand', currency: 'BDT' };
  await brandKv.put(`brand:${brandCode}`, JSON.stringify(brandRecord));
  await brandKv.put(`brand:${clientId}:${brandId}`, JSON.stringify(brandRecord));
  await siteKv.put(`section:brand:${clientId}:brands`, JSON.stringify({ rows: [{ id: brandId, ...brandRecord }] }));

  const checkoutEnv = { JWT_Secret: jwtSecret, HMAC_SECRET: hmacSecret, CHECKOUT_HOST: 'checkout.socialagent.site', BRAND_KV: brandKv };
  const payEnv = {
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    CHECKOUT_WORKER: { fetch: (req) => handleSectionBridge(req, checkoutEnv) },
  };
  const ownerJwt = await signTestJwt({
    iss: 'social-agent',
    sub: 'cod@example.com',
    jti: 'cod-jti-1',
    client_id: clientId,
    role: 'client',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, jwtSecret);
  const route = PAY_WRITE_ROUTES.find((r) => r.path === '/payment-links');
  const req = new Request('https://pay-write.socialagent.site/payment-links', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerJwt}`, 'content-type': 'application/json' },
  });

  const badPrepaid = await route.handler({
    env: payEnv,
    auth: { clientId, email: 'cod@example.com', payload: { client_id: clientId } },
    clientId,
    request: req,
    body: { brand_id: brandId, product_name: 'Prepaid Zero', product_type: 'physical_full_payment', price: 0 },
  });
  assert.equal(badPrepaid.status, 400);

  const okCod = await route.handler({
    env: payEnv,
    auth: { clientId, email: 'cod@example.com', payload: { client_id: clientId } },
    clientId,
    request: req,
    body: { brand_id: brandId, product_name: 'COD Order Form', product_type: 'physical_cod', price: 0, sync_to_social_agent: true },
  });
  assert.equal(okCod.ok, true);
  assert.equal(okCod.row.sync_to_social_agent, true);
  assert.ok(okCod.pay_url.includes('https://checkout.socialagent.site/pay/'));
});

test('No-Code post publish with sync_to_social_agent upserts canonical BRAND_KV paylink, catalog item, and payment_links row', async () => {
  const jwtSecret = 'test-jwt-secret-with-more-than-32-characters-1234';
  const hmacSecret = 'test-hmac-secret-for-checkout-signing-567890';
  const clientId = 'client_nc';
  const brandId = 'brand_nc';
  const brandCode = 'BRDNC1';
  const ownerEmail = 'owner@nc.test';

  const brandKv = makeKv();
  const poolKv = makeKv();
  const serviceKv = makeKv();

  await brandKv.put(`brand:${brandCode}`, JSON.stringify({
    brand_id: brandId,
    brand_unique_code: brandCode,
    client_id: clientId,
    name: 'NC Shop',
    currency: 'BDT',
  }));
  await poolKv.put(`nc:pool:site:${brandCode}`, JSON.stringify({
    brand_unique_code: brandCode,
    brand_id: brandId,
    client_id: clientId,
    owner_email: ownerEmail,
    site_type: 'ecommerce',
    status: 'on',
    subdomain: 'ncshop.socialagent.site',
    site_url: 'https://ncshop.socialagent.site',
  }));

  const checkoutEnv = {
    JWT_Secret: jwtSecret,
    HMAC_SECRET: hmacSecret,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    BRAND_KV: brandKv,
  };
  const middleEnv = {
    JWT_Secret: jwtSecret,
    HMAC_SECRET: hmacSecret,
    BRAND_KV: brandKv,
    NC_POOL_STATE_KV: poolKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    CHECKOUT_WORKER: { fetch: (req) => handleSectionBridge(req, checkoutEnv) },
  };
  const ownerJwt = await signTestJwt({
    iss: 'social-agent',
    sub: ownerEmail,
    jti: 'nc-jti-1',
    client_id: clientId,
    brand_unique_code: brandCode,
    role: 'client',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, jwtSecret);

  // 1. Publish with sync_to_social_agent = true
  const createReq = new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/posts', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ownerJwt}`,
      'x-brand-code': brandCode,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      slug: 'cotton-panjabi',
      title: 'Cotton Panjabi',
      category: 'fashion',
      price: 1450,
      product_type: 'physical_advance',
      sync_to_social_agent: true,
    }),
  });
  const createRes = await handleAdminCreatePost(createReq, middleEnv);
  const created = await createRes.json();
  assert.equal(createRes.status, 201);
  assert.equal(created.ok, true);
  assert.equal(created.paylink_sync.synced, true);
  assert.equal(created.post.link_id, 'nc_cotton-panjabi');
  assert.ok(created.post.pay_url.includes('https://checkout.socialagent.site/pay/'));

  // Verify real BRAND_KV canonical paylink record & HMAC signature
  const storedPaylink = await brandKv.get(paylinkKey(brandCode, 'nc_cotton-panjabi'), 'json');
  assert.ok(storedPaylink, 'canonical BRAND_KV paylink must exist');
  assert.equal(storedPaylink.payable_amount, 1450);
  assert.equal(storedPaylink.product_type, 'physical_advance');

  const url = new URL(created.post.pay_url);
  const validSig = await verifySignedLink(hmacSecret, {
    channel: 'pay',
    brandUniqueCode: brandCode,
    recordId: 'nc_cotton-panjabi',
    payableAmount: 1450,
    sig: url.searchParams.get('sig'),
    ts: url.searchParams.get('ts'),
    maxAgeSeconds: 0,
  });
  assert.equal(validSig, true);

  // Verify catalog & payment_links mirror rows reference the exact same link_id
  const catalogDoc = await serviceKv.get(`section:site:${clientId}:${brandId}:catalog`, 'json');
  assert.equal(catalogDoc.rows.length, 1);
  assert.equal(catalogDoc.rows[0].link_id, 'nc_cotton-panjabi');
  assert.equal(catalogDoc.rows[0].pay_url, created.post.pay_url);

  const paylinksDoc = await serviceKv.get(`section:pay:${clientId}:payment_links`, 'json');
  assert.equal(paylinksDoc.rows.length, 1);
  assert.equal(paylinksDoc.rows[0].link_id, 'nc_cotton-panjabi');
  assert.equal(paylinksDoc.rows[0].sync_to_social_agent, true);

  // 2. Publish with sync_to_social_agent = false -> skips paylink upsert
  const skipReq = new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/posts', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ownerJwt}`,
      'x-brand-code': brandCode,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      slug: 'private-notice',
      title: 'Private Notice',
      category: 'news',
      price: 900,
      product_type: 'digital',
      sync_to_social_agent: false,
    }),
  });
  const skipRes = await handleAdminCreatePost(skipReq, middleEnv);
  const skipped = await skipRes.json();
  assert.equal(skipRes.status, 201);
  assert.equal(skipped.paylink_sync.synced, false);
  assert.equal(skipped.paylink_sync.reason, 'sync_disabled');
  assert.equal(await brandKv.get(paylinkKey(brandCode, 'nc_private-notice')), null);
});
