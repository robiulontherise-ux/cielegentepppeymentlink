import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SOCIAL_AGENT_PLANS } from '../../src/lib/pricingCatalog.js';
import { isDigitalOrder } from '../checkout-worker/src/product.js';
import { deliverDigital, runFulfillment } from '../checkout-worker/src/fulfillment.js';
import { publicInvoice } from '../checkout-worker/src/invoice.js';
import { renderPaidPage } from '../checkout-worker/src/pages.js';
import { handleNoCodeAuthRoute } from '../src/nocode-auth/routes.js';
import { handleTelegramAuthRoute } from '../src/telegram-login/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function makeTgFlowStore() {
  const store = new Map();
  return {
    store,
    async kvGet(key) { return store.has(key) ? structuredClone(store.get(key)) : null; },
    async kvPut(key, value) { store.set(key, structuredClone(value)); },
    async kvDelete(key) { store.delete(key); },
    async kvTake(key) {
      if (!store.has(key)) return null;
      const v = structuredClone(store.get(key));
      store.delete(key);
      return v;
    },
    async consumeRateLimit(key, max, windowMs) {
      const now = Date.now();
      const cur = store.get(key);
      const count = cur && cur.resetAt > now ? cur.count : 0;
      const resetAt = cur && cur.resetAt > now ? cur.resetAt : now + windowMs;
      const allowed = count < max;
      const next = allowed ? count + 1 : count;
      store.set(key, { count: next, resetAt });
      return {
        allowed,
        count: next,
        remaining: Math.max(0, max - next),
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      };
    },
  };
}

function makeAuthEnv() {
  const serviceKv = new Map();
  const brand = '12-000042';
  const host = 'shop.socialagent.site';
  const returnTo = `https://${host}/auth/callback`;
  serviceKv.set(host, JSON.stringify({ hostname: host, brand_unique_code: brand, status: 'on' }));
  const accounts = new Map();
  const handoffs = new Map();
  const getStub = (map, key) => ({
    async getUser() { return map.get(key)?.user || null; },
    async markEmailVerified(email) {
      const cur = map.get(key) || {};
      cur.user = { email, emailVerified: true };
      map.set(key, cur);
    },
    async storeSetupToken(data) {
      const cur = map.get(key) || {};
      cur.setup = data;
      map.set(key, cur);
    },
    async getSetupToken() { return map.get(key)?.setup || null; },
    async clearSetupToken() {
      const cur = map.get(key);
      if (cur) delete cur.setup;
    },
    async storeSession(jtiHash, expMs) {
      const cur = map.get(key) || {};
      cur.sessions = cur.sessions || {};
      cur.sessions[jtiHash] = expMs;
      map.set(key, cur);
    },
  });
  const env = {
    JWT_Secret: 'unit-test-jwt-secret-must-be-at-least-32-chars-long',
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: {
      async get(key) { return serviceKv.get(key) ?? null; },
    },
    NOCODE_AUTH_OBJECT: {
      idFromName(name) { return name; },
      get(name) {
        return name.startsWith('nc-handoff:') ? getStub(handoffs, name) : getStub(accounts, name);
      },
    },
  };
  const helpers = {
    json(data, status = 200) {
      return new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    },
    async readJson(request) {
      return request.json().catch(() => ({}));
    },
    normalizeEmail(v) { return String(v || '').trim().toLowerCase(); },
    async hashText(v) { return sha256(String(v)); },
    randomToken(n = 32) { return randomBytes(n).toString('base64url'); },
    timingSafeEqualText(a, b) { return typeof a === 'string' && typeof b === 'string' && a === b; },
    isOriginAllowed(request, _env, { requireOrigin = false } = {}) {
      const origin = request.headers.get('origin');
      if (!origin) return !requireOrigin;
      return origin === 'https://socialagent.site';
    },
    async signJwt() { return 'unit.test.jwt'; },
  };
  return { env, helpers, brand, host, returnTo };
}

test('F & E-Commerce pricing & billing copy omits Telegram/Drive/PDF-delivery/course copy while Digital & Course includes it', () => {
  const ecomText = JSON.stringify(SOCIAL_AGENT_PLANS.ecommerce);
  const digitalText = JSON.stringify(SOCIAL_AGENT_PLANS.digital);

  assert.doesNotMatch(ecomText, /telegram/i);
  assert.doesNotMatch(ecomText, /google drive/i);
  assert.doesNotMatch(ecomText, /pdf file/i);
  assert.doesNotMatch(ecomText, /course automation/i);
  assert.doesNotMatch(ecomText, /digital download/i);
  assert.match(ecomText, /multi-variant cart/i);
  assert.match(ecomText, /courier automation/i);
  assert.match(ecomText, /PDF invoice/i);
  assert.match(ecomText, /\/report/i);
  assert.match(ecomText, /custom-website API checkout/i);

  assert.match(digitalText, /telegram automation/i);
  assert.match(digitalText, /one-time invite/i);
  assert.match(digitalText, /PDF files/i);
  assert.match(digitalText, /Google Drive/i);
  assert.match(digitalText, /digital download links/i);
  assert.match(digitalText, /Payment Link/i);

  const billingSrc = readFileSync(path.join(ROOT, 'src/components/my-section/ServiceBillingTab.jsx'), 'utf8');
  const copySection = billingSrc.match(/const CATEGORY_SERVICE_COPY = \{([\s\S]*?)\n\};/)?.[1] || '';
  const ecomBlock = copySection.match(/ecommerce:\s*\{([\s\S]*?)\n  \},\n  digital:/)?.[1] || '';
  const digitalBlock = copySection.match(/digital:\s*\{([\s\S]*?)\n  \},/)?.[1] || '';
  assert.ok(ecomBlock && digitalBlock, 'CATEGORY_SERVICE_COPY defines both ecommerce and digital blocks');
  assert.doesNotMatch(ecomBlock, /telegram/i);
  assert.doesNotMatch(ecomBlock, /google drive/i);
  assert.doesNotMatch(ecomBlock, /digital download/i);
  assert.match(ecomBlock, /courier automation/i);
  assert.match(ecomBlock, /\/report/i);
  assert.match(digitalBlock, /Telegram automation/i);
  assert.match(digitalBlock, /Google Drive/i);
  assert.match(digitalBlock, /PDF files/i);

  const loginSrc = readFileSync(path.join(ROOT, 'src/pages/EmailLogin.jsx'), 'utf8');
  assert.match(loginSrc, /category === 'digital' \? 'FB, IG বা Telegram-এর অতিরিক্ত channel' : 'FB বা IG-এর অতিরিক্ত channel'/);
});

test('Physical checkout orders never trigger, expose, or redirect Telegram/Drive digital delivery links', async () => {
  const originalFetch = globalThis.fetch;
  let telegramCalled = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('api.telegram.org')) telegramCalled += 1;
    return new Response(JSON.stringify({ ok: true, result: { invite_link: 'https://t.me/+secret123' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    for (const productType of ['physical_cod', 'physical_advance', 'physical_full_payment']) {
      const physicalInvoice = {
        invoice_no: `PL-PHYS-${productType}`,
        brand_unique_code: 'BR-001',
        status: 'paid',
        product_category: 'ecommerce',
        product_type: productType,
        product_name: 'Cotton Shirt',
        currency: 'BDT',
        payable_amount: 1200,
        cod_due: productType === 'physical_full_payment' ? 0 : 1200,
        drive_url: 'https://drive.google.com/file/d/SHOULD-NOT-LEAK',
        telegram_chat_id: '-100123456',
        course_id: 'stale-course-id',
        delivery: {
          telegram_invite_link: 'https://t.me/+SHOULD-NOT-LEAK',
          drive_url: 'https://drive.google.com/file/d/SHOULD-NOT-LEAK',
        },
        links: {
          telegram_link: 'https://t.me/+SHOULD-NOT-LEAK',
          google_drive_link: 'https://drive.google.com/file/d/SHOULD-NOT-LEAK',
        },
      };

      assert.equal(isDigitalOrder(physicalInvoice), false, `${productType} must never be treated as digital`);
      const delivery = await deliverDigital({ TELEGRAM_GROUP_BOT_TOKEN: 'bot-token' }, physicalInvoice);
      assert.equal(delivery.skipped, true);
      assert.equal(delivery.reason, 'physical_order');
      assert.equal(delivery.drive_url, '');
      assert.equal(delivery.telegram_invite_link, '');

      const pub = publicInvoice(physicalInvoice);
      assert.equal(pub.links.google_drive_link, '');
      assert.equal(pub.links.telegram_link, '');

      const html = renderPaidPage({
        invoice: {
          ...physicalInvoice,
          public: pub,
          course_url: 'https://shop.example.com/account/course/stale-course-id',
          redirect_url: 'https://t.me/+SHOULD-NOT-LEAK',
        },
        brand: { brandUniqueCode: 'BR-001', public: { name: 'Shop' } },
      });
      assert.doesNotMatch(html, /SHOULD-NOT-LEAK/);
      assert.doesNotMatch(html, /Telegram one-time invite/i);
      assert.doesNotMatch(html, /Digital delivery:/i);
      assert.doesNotMatch(html, /Open your course/i);
      assert.doesNotMatch(html, /window\.location\.replace/);
      assert.match(html, /Download Invoice \(PDF\)/);
      assert.match(html, /\/report\?invoice=PL-PHYS-/);
    }
    assert.equal(telegramCalled, 0, 'Telegram invite API must never be called for physical orders');

    // Unpaid digital order must stay gated
    const unpaidDigital = {
      invoice_no: 'PL-DIG-UNPAID',
      status: 'pending',
      product_category: 'edtech',
      product_type: 'digital',
      drive_url: 'https://drive.google.com/file/d/PAID-ONLY',
      telegram_chat_id: '-100123456',
    };
    assert.equal(isDigitalOrder(unpaidDigital), true);
    const unpaidDelivery = await deliverDigital({ TELEGRAM_GROUP_BOT_TOKEN: 'bot-token' }, unpaidDigital);
    assert.equal(unpaidDelivery.skipped, true);
    assert.equal(unpaidDelivery.reason, 'not_paid');
    assert.equal(unpaidDelivery.drive_url, '');
    assert.equal(publicInvoice(unpaidDigital).links.google_drive_link, '');

    // Paid digital order delivers Drive + one-time Telegram invite link
    const paidDigital = {
      ...unpaidDigital,
      invoice_no: 'PL-DIG-PAID',
      status: 'paid',
    };
    const paidDelivery = await deliverDigital({ TELEGRAM_GROUP_BOT_TOKEN: 'bot-token' }, paidDigital);
    assert.equal(paidDelivery.ok, true);
    assert.equal(paidDelivery.drive_url, 'https://drive.google.com/file/d/PAID-ONLY');
    assert.equal(paidDelivery.telegram_invite_link, 'https://t.me/+secret123');
    assert.equal(telegramCalled, 1);

    const paidHtml = renderPaidPage({
      invoice: {
        ...paidDigital,
        delivery: paidDelivery,
        public: publicInvoice({ ...paidDigital, delivery: paidDelivery }),
      },
      brand: { brandUniqueCode: 'BR-001', public: { name: 'Academy' } },
    });
    assert.match(paidHtml, /https:\/\/t\.me\/\+secret123/);
    assert.match(paidHtml, /https:\/\/drive\.google\.com\/file\/d\/PAID-ONLY/);

    // runFulfillment skips digital delivery for physical orders
    const fulf = await runFulfillment(
      { TELEGRAM_GROUP_BOT_TOKEN: 'bot-token', BRAND_KV: { async get() { return null; }, async put() {} } },
      {
        invoice_no: 'PL-PHYS-FULF',
        brand_unique_code: 'BR-001',
        status: 'paid',
        product_category: 'ecommerce',
        product_type: 'physical_full_payment',
        drive_url: 'https://drive.google.com/file/d/NEVER',
        telegram_chat_id: '-100123456',
      },
    );
    assert.equal(fulf.delivery.skipped, true);
    assert.equal(fulf.delivery.reason, 'physical_order');
    assert.equal(telegramCalled, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Telegram login buttons render inline SVG logo + full unclipped text on both main site and No-Code hosted page', async () => {
  // Main site EmailLogin.jsx + styles.css
  const loginSrc = readFileSync(path.join(ROOT, 'src/pages/EmailLogin.jsx'), 'utf8');
  const cssSrc = readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  assert.match(loginSrc, /className="telegram-button"[\s\S]*?<svg[\s\S]*?Continue with Telegram/);
  assert.match(cssSrc, /\.telegram-button\s*\{[^}]*display:\s*inline-flex[^}]*white-space:\s*nowrap[^}]*overflow:\s*visible/);

  // No-Code hosted login page
  const { env, helpers, brand, returnTo } = makeAuthEnv();
  const res = await handleNoCodeAuthRoute(
    new Request(`https://socialagent.site/api/auth/nc/login?brand=${brand}&return_to=${encodeURIComponent(returnTo)}`),
    env,
    helpers,
  );
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /\.telegram-button\{[^}]*display:inline-flex[^}]*white-space:nowrap[^}]*min-height:44px[^}]*overflow:visible/);
  assert.match(html, /<button id="tgStartBtn" class="telegram-button" type="button">\s*<svg width="18" height="18"[^>]*flex-shrink:0[^>]*>[\s\S]*?<span>Continue with Telegram<\/span>/);
  assert.match(html, /credentials:\s*'same-origin'/);
  assert.match(html, /window\.open\(loginUrl,\s*'_blank'/);
  assert.match(html, /startTelegramPoll\(\)/);

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new Function(scriptMatch[1]));
});

test('No-Code & mother Telegram login report exact missing config keys safely without leaking secrets', async () => {
  const { env, helpers, brand, returnTo } = makeAuthEnv();
  const missingRes = await handleNoCodeAuthRoute(
    new Request('https://socialagent.site/api/auth/nc/telegram/request-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://socialagent.site' },
      body: JSON.stringify({ brand_unique_code: brand, return_to: returnTo }),
    }),
    env,
    helpers,
  );
  assert.equal(missingRes.status, 503);
  const missingBody = await missingRes.json();
  assert.equal(missingBody.error, 'TELEGRAM_LOGIN_NOT_CONFIGURED');
  assert.deepEqual(missingBody.missing, ['TELEGRAM_AUTH_BOT_TOKEN', 'TELEGRAM_AUTH_BOT_USERNAME', 'AUTH_VERIFY_OBJECT']);
  assert.match(missingBody.message, /TELEGRAM_AUTH_BOT_TOKEN/);
  assert.match(missingBody.message, /TELEGRAM_AUTH_BOT_USERNAME/);

  const motherMissing = await handleTelegramAuthRoute(
    new Request('https://socialagent.site/api/auth/telegram/request-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://socialagent.site' },
      body: JSON.stringify({}),
    }),
    { JWT_Secret: env.JWT_Secret },
    helpers,
  );
  assert.equal(motherMissing.status, 503);
  const motherBody = await motherMissing.json();
  assert.equal(motherBody.error, 'TELEGRAM_LOGIN_NOT_CONFIGURED');
  assert.deepEqual(motherBody.missing, ['TELEGRAM_AUTH_BOT_TOKEN', 'TELEGRAM_AUTH_BOT_USERNAME', 'AUTH_VERIFY_OBJECT']);
  assert.match(motherBody.message, /missing:/i);
});
