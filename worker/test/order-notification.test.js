import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOrderSummary,
  normalizeOrderNotificationSwitches,
  sendOrderNotification,
  supportPageUrl,
} from '../shared/orderNotification.js';

function makeEnv({ settings = {}, contact = {}, telegramToken = '' } = {}) {
  const sent = [];
  return {
    sent,
    env: {
      EMAIL_FROM: 'auth@socialagent.site',
      SUPPORT_CALL_URL: 'https://socialagent.site/api/support-call/page',
      TELEGRAM_ALERT_BOT_TOKEN: telegramToken,
      EMAIL: { send: async (message) => { sent.push(message); } },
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

test('email ON sends an HTML order email with the courier tracking', async () => {
  const { env, sent } = makeEnv();
  const result = await sendOrderNotification(env, {
    invoice: {
      invoice_no: 'INV-2',
      customer_email: 'buyer@example.com',
      product_type: 'full_cod',
      items: [{ name: 'Shoe', quantity: 1 }],
    },
    brand: {
      name: 'Shop BD',
      hostname: 'shop.socialagent.site',
      raw: { order_notification_email: true, order_notification_telegram: false },
    },
    courier: { provider: 'steadfast', tracking_code: 'SF-99', tracking_url: 'https://steadfast/t/SF-99' },
  });
  assert.equal(result.email.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.com');
  assert.match(sent[0].html, /Steadfast/);
  assert.match(sent[0].html, /SF-99/);
  assert.match(sent[0].html, /Report an Issue/);
  assert.match(sent[0].html, /Live Audio Call/);
  assert.match(sent[0].html, /Shop BD/);
});

test('email ON with a digital order uses the access link', async () => {
  const { env, sent } = makeEnv();
  await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-3', customer_email: 'buyer@example.com', product_type: 'digital' },
    brand: { name: 'Course Hub', raw: { order_notification_email: true } },
    digitalAccessUrl: 'https://course.example/access/xyz',
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /https:\/\/course\.example\/access\/xyz/);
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
