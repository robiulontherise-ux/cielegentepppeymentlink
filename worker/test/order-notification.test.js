import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOrderSummary,
  normalizeOrderNotificationSwitches,
  sendOrderNotification,
  supportPageUrl,
} from '../shared/orderNotification.js';

function makeCreditsDo(initial = 5) {
  let balance = initial;
  return {
    get balance() { return balance; },
    idFromName(name) { return name; },
    get() {
      return {
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/consume') {
            if (balance <= 0) {
              return new Response(JSON.stringify({ ok: false, error: 'insufficient_credits', view: { credits: balance } }), {
                status: 402,
                headers: { 'content-type': 'application/json' },
              });
            }
            balance -= 1;
            return new Response(JSON.stringify({ ok: true, view: { credits: balance } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: false }), { status: 404 });
        },
      };
    },
  };
}

function makeEnv({ settings = {}, contact = {}, telegramToken = '', credits = 5 } = {}) {
  const sent = [];
  const creditsDo = makeCreditsDo(credits);
  return {
    sent,
    creditsDo,
    env: {
      EMAIL_FROM: 'auth@socialagent.site',
      SUPPORT_CALL_URL: 'https://socialagent.site/api/support-call/page',
      TELEGRAM_ALERT_BOT_TOKEN: telegramToken,
      EMAIL: { send: async (message) => { sent.push(message); } },
      AI_CREDITS_DO: creditsDo,
      SOCIAL_AGENT_WEBSITE_SERVICE_KV: {
        get: async (key) => (key === 'client:c1:contact' ? JSON.stringify(contact) : null),
      },
    },
  };
}

test('order notification switches default OFF and only turn ON explicitly', () => {
  assert.deepEqual(normalizeOrderNotificationSwitches({}), {
    order_notification_email: false,
    order_notification_telegram: false,
  });
  assert.deepEqual(normalizeOrderNotificationSwitches({ order_notification_email: 'true', order_notification_telegram: 1 }), {
    order_notification_email: true,
    order_notification_telegram: true,
  });
});

test('order summary + support page link are built from the invoice', () => {
  assert.equal(buildOrderSummary({ items: [{ name: 'T-Shirt', quantity: 2 }] }), '2 x T-Shirt');
  assert.equal(
    supportPageUrl({ SUPPORT_CALL_URL: 'https://socialagent.site/api/support-call/page' }, 'INV-1'),
    'https://socialagent.site/api/support-call/page?invoice_id=INV-1',
  );
});

test('nothing is sent while the merchant switches are OFF', async () => {
  const { env, sent } = makeEnv();
  const result = await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-1', customer_email: 'buyer@example.com', product_type: 'full_cod' },
    brand: { name: 'Shop', hostname: 'shop.socialagent.site', raw: {} },
  });
  assert.equal(result.skipped, true);
  assert.equal(sent.length, 0);
});

test('email ON sends an HTML order email with the courier tracking and deducts 1 credit', async () => {
  const { env, sent, creditsDo } = makeEnv({ credits: 3 });
  const result = await sendOrderNotification(env, {
    invoice: {
      invoice_no: 'INV-2',
      brand_unique_code: '2-000101',
      customer_email: 'buyer@example.com',
      product_type: 'full_cod',
      items: [{ name: 'Shoe', quantity: 1 }],
    },
    brand: {
      name: 'Shop BD',
      brandUniqueCode: '2-000101',
      hostname: 'shop.socialagent.site',
      raw: { order_notification_email: true, order_notification_telegram: false },
    },
    courier: { provider: 'steadfast', tracking_code: 'SF-99', tracking_url: 'https://steadfast/t/SF-99' },
  });
  assert.equal(result.email.ok, true);
  assert.equal(result.email.credit_charged, true);
  assert.equal(creditsDo.balance, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.com');
  assert.match(sent[0].html, /Steadfast/);
  assert.match(sent[0].html, /SF-99/);
  assert.match(sent[0].html, /Report an Issue/);
  assert.match(sent[0].html, /Live Audio Call/);
  assert.match(sent[0].html, /Shop BD/);
});

test('email ON with a digital order uses the access link when funded', async () => {
  const { env, sent, creditsDo } = makeEnv({ credits: 2 });
  await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-3', brand_unique_code: '2-000102', customer_email: 'buyer@example.com', product_type: 'digital' },
    brand: { name: 'Course Hub', brandUniqueCode: '2-000102', raw: { order_notification_email: true } },
    digitalAccessUrl: 'https://course.example/access/xyz',
  });
  assert.equal(sent.length, 1);
  assert.equal(creditsDo.balance, 1);
  assert.match(sent[0].html, /https:\/\/course\.example\/access\/xyz/);
});

test('email ON at 0 credits sends zero emails', async () => {
  const { env, sent } = makeEnv({ credits: 0 });
  const result = await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-ZERO', brand_unique_code: '2-000103', customer_email: 'buyer@example.com', product_type: 'physical' },
    brand: { name: 'Shop BD', brandUniqueCode: '2-000103', raw: { order_notification_email: true } },
  });
  assert.equal(result.email.ok, false);
  assert.equal(result.email.error, 'insufficient_credits');
  assert.equal(sent.length, 0);
});

test('telegram switch reports a clear reason when no target is connected', async () => {
  const { env } = makeEnv({ contact: {} });
  const result = await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-4', product_type: 'full_cod' },
    brand: { name: 'Shop', clientId: 'c1', raw: { order_notification_telegram: true } },
  });
  assert.equal(result.telegram.ok, false);
  assert.equal(result.telegram.error, 'no_telegram_target');
});
