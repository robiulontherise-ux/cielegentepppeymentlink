import test from 'node:test';
import assert from 'node:assert/strict';
import { runFulfillment } from '../checkout-worker/src/fulfillment.js';
import { maybeAutoBookCourier } from '../checkout-worker/src/courier-auto.js';
import { handleOrderNotifyQueue } from '../checkout-worker/src/order-notify-queue.js';
import { isStrictPhysicalOrder } from '../shared/courierAuto.js';
import { sendOrderNotification } from '../shared/orderNotification.js';
import { serviceStateKey } from '../shared/serviceAccess.js';

const HMAC = 'phase3-test-hmac-secret-at-least-32-chars-long';
const BRAND_CODE = '2-000909';
const CLIENT_ID = 'cli-phase3';

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeCreditsDo(initial = 10) {
  let balance = initial;
  const charges = [];
  return {
    get balance() { return balance; },
    get charges() { return charges; },
    idFromName(name) { return name; },
    get() {
      return {
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/consume') {
            const body = await req.json().catch(() => ({}));
            if (balance <= 0) {
              return new Response(JSON.stringify({ ok: false, error: 'insufficient_credits', view: { credits: balance } }), {
                status: 402,
                headers: { 'content-type': 'application/json' },
              });
            }
            balance -= 1;
            charges.push(body.reason || 'consume');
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

function makeMatrixEnv({
  credits = 10,
  brandSettings = {},
  services = {},
  telegramOk = true,
  whatsappOk = true,
} = {}) {
  const creditsDo = makeCreditsDo(credits);
  const courierCalls = [];
  const emailCalls = [];
  const whatsappCalls = [];
  const telegramCalls = [];
  const savedInvoices = [];

  const serviceKv = makeKv({
    [serviceStateKey(CLIENT_ID)]: { services },
  });
  const brandKv = makeKv({
    [`brand:${BRAND_CODE}`]: {
      brand_unique_code: BRAND_CODE,
      client_id: CLIENT_ID,
      name: 'Matrix Store',
      hostname: 'matrix.socialagent.site',
      registered: true,
      ...brandSettings,
    },
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.telegram.org')) {
      telegramCalls.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ ok: telegramOk }), {
        status: telegramOk ? 200 : 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    return origFetch(url, init);
  };

  const env = {
    HMAC_SECRET: HMAC,
    TELEGRAM_ALERT_BOT_TOKEN: 'bot-token-test',
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    AI_CREDITS_DO: creditsDo,
    EMAIL: {
      async send(msg) {
        emailCalls.push(msg);
      },
    },
    BAILEYS_BRIDGE_WORKER: {
      async fetch(req) {
        const body = await req.json();
        whatsappCalls.push(body);
        return new Response(JSON.stringify({ ok: whatsappOk }), {
          status: whatsappOk ? 200 : 500,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
    NC_MIDDLE_WORKER: {
      async fetch(req) {
        const body = await req.json();
        courierCalls.push(body);
        return new Response(JSON.stringify({
          ok: true,
          status: 'courier_booked',
          provider: 'steadfast',
          tracking_code: 'SF-MAT-101',
          tracking_url: 'https://steadfast.com.bd/t/SF-MAT-101',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
    INVOICES_KV: {
      async put(k, v) { savedInvoices.push({ k, v: JSON.parse(v) }); },
      async get() { return null; },
    },
  };

  return {
    env,
    creditsDo,
    courierCalls,
    emailCalls,
    whatsappCalls,
    telegramCalls,
    savedInvoices,
    restore() {
      globalThis.fetch = origFetch;
    },
  };
}

function makePhysicalInvoice(overrides = {}) {
  return {
    invoice_no: 'INV-MAT-001',
    order_id: 'ORD-MAT-001',
    brand_unique_code: BRAND_CODE,
    client_id: CLIENT_ID,
    status: 'paid',
    product_type: 'physical',
    product_name: 'Cotton Panjabi',
    customer_name: 'Rahim',
    customer_phone: '01711223344',
    customer_email: 'rahim@example.com',
    customer_telegram_chat_id: '555666777',
    recipient_address: 'Dhanmondi, Dhaka',
    total_amount: 1500,
    paid_amount: 1500,
    cod_due: 0,
    currency: 'BDT',
    courier_auto: { full_cod: false, partial_cod: false, prepaid: false },
    ...overrides,
  };
}

test('Matrix Case 1: Courier ON + Notifications ON (with credits) books courier and sends enabled notifications with exact credit deductions', async () => {
  const ctx = makeMatrixEnv({
    credits: 10,
    brandSettings: {
      auto_courier_on_prepaid: true,
      order_notification_email: true,
      whatsapp_notifications_enabled: true,
      order_notification_telegram: true,
      routing_strategy: 'send_all',
    },
    services: {
      courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
      notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
    },
  });
  try {
    const result = await runFulfillment(
      ctx.env,
      makePhysicalInvoice({ courier_auto: { full_cod: true, partial_cod: true, prepaid: true } }),
    );
    assert.equal(ctx.courierCalls.length, 1);
    assert.equal(ctx.emailCalls.length, 1);
    assert.equal(ctx.whatsappCalls.length, 1);
    assert.equal(ctx.telegramCalls.length, 1);
    assert.equal(result.notification.email.ok, true);
    assert.equal(result.notification.whatsapp.ok, true);
    assert.equal(result.notification.telegram.ok, true);
    // 1 courier credit + 3 notification credits (1 per message sent) = 4 total
    assert.equal(ctx.creditsDo.balance, 6);
    assert.deepEqual(
      ctx.creditsDo.charges.sort(),
      ['courier:auto_book', 'notify:email', 'notify:telegram', 'notify:whatsapp'].sort(),
    );
  } finally {
    ctx.restore();
  }
});

test('Matrix Case 2: Courier ON only books physical courier (1 credit) and sends zero emails/WhatsApp/Telegram', async () => {
  const ctx = makeMatrixEnv({
    credits: 5,
    brandSettings: {
      auto_courier_on_full_cod: true,
      order_notification_email: false,
      whatsapp_notifications_enabled: false,
      order_notification_telegram: false,
    },
    services: {
      courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
      notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
    },
  });
  try {
    const result = await runFulfillment(
      ctx.env,
      makePhysicalInvoice({ courier_auto: { full_cod: true, partial_cod: true, prepaid: true } }),
    );
    assert.equal(ctx.courierCalls.length, 1);
    assert.equal(ctx.emailCalls.length, 0);
    assert.equal(ctx.whatsappCalls.length, 0);
    assert.equal(ctx.telegramCalls.length, 0);
    assert.equal(result.notification.skipped, true);
    assert.equal(result.notification.reason, 'switches_off');
    assert.equal(ctx.creditsDo.balance, 4);
    assert.deepEqual(ctx.creditsDo.charges, ['courier:auto_book']);
  } finally {
    ctx.restore();
  }
});

test('Matrix Case 3: Notifications ON only sends enabled notifications and makes zero courier calls', async () => {
  const ctx = makeMatrixEnv({
    credits: 5,
    brandSettings: {
      order_notification_email: true,
      whatsapp_notifications_enabled: true,
      order_notification_telegram: false,
      routing_strategy: 'send_all',
    },
    services: {
      courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
      notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
    },
  });
  try {
    const result = await runFulfillment(
      ctx.env,
      makePhysicalInvoice({ courier_auto: { full_cod: false, partial_cod: false, prepaid: false } }),
    );
    assert.equal(ctx.courierCalls.length, 0);
    assert.equal(ctx.emailCalls.length, 1);
    assert.equal(ctx.whatsappCalls.length, 1);
    assert.equal(ctx.telegramCalls.length, 0);
    assert.equal(result.notification.email.ok, true);
    assert.equal(result.notification.whatsapp.ok, true);
    assert.equal(ctx.creditsDo.balance, 3);
    assert.deepEqual(ctx.creditsDo.charges.sort(), ['notify:email', 'notify:whatsapp'].sort());
  } finally {
    ctx.restore();
  }
});

test('Matrix Case 4: Both OFF / expired / 0 credits keeps invoice paid with zero emails, messages, or courier calls', async () => {
  const scenarios = [
    {
      name: 'both OFF',
      credits: 10,
      brandSettings: {},
      services: {
        courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
        notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
      },
      courierAuto: { full_cod: false, partial_cod: false, prepaid: false },
    },
    {
      name: 'both expired',
      credits: 10,
      brandSettings: {
        order_notification_email: true,
        whatsapp_notifications_enabled: true,
        order_notification_telegram: true,
        routing_strategy: 'send_all',
      },
      services: {
        courier: { status: 'on', expires_at: '2020-01-01T00:00:00.000Z' },
        notifications: { status: 'on', expires_at: '2020-01-01T00:00:00.000Z' },
      },
      courierAuto: { full_cod: true, partial_cod: true, prepaid: true },
    },
    {
      name: '0 credits',
      credits: 0,
      brandSettings: {
        order_notification_email: true,
        whatsapp_notifications_enabled: true,
        order_notification_telegram: true,
        routing_strategy: 'send_all',
      },
      services: {
        courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
        notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' },
      },
      courierAuto: { full_cod: true, partial_cod: true, prepaid: true },
    },
  ];

  for (const s of scenarios) {
    const ctx = makeMatrixEnv({
      credits: s.credits,
      brandSettings: s.brandSettings,
      services: s.services,
    });
    try {
      const invoice = makePhysicalInvoice({ invoice_no: `INV-OFF-${s.name.replace(/\s+/g, '-')}`, courier_auto: s.courierAuto });
      await runFulfillment(ctx.env, invoice);
      assert.equal(ctx.courierCalls.length, 0, `${s.name}: courier must not be called`);
      assert.equal(ctx.emailCalls.length, 0, `${s.name}: email must not be sent`);
      assert.equal(ctx.whatsappCalls.length, 0, `${s.name}: whatsapp must not be sent`);
      assert.equal(ctx.telegramCalls.length, 0, `${s.name}: telegram must not be sent`);
      assert.equal(ctx.creditsDo.charges.length, 0, `${s.name}: zero credits may be charged`);
    } finally {
      ctx.restore();
    }
  }
});

test('Physical-only filtering strictly rejects non-physical, empty, digital, course, and link-bearing orders before courier booking or credit charge', async () => {
  const blockedOrders = [
    { product_type: '' },
    { product_type: undefined },
    { product_type: 'digital' },
    { product_type: 'course' },
    { product_type: 'edtech' },
    { product_type: 'subscription' },
    { product_type: 'service' },
    { product_type: 'ebook' },
    { product_type: 'physical', course_id: 'course-1' },
    { product_type: 'physical', drive_url: 'https://drive.google.com/file/d/123' },
    { product_type: 'physical', telegram_invite_link: 'https://t.me/+abc' },
    { product_type: 'physical', digital_access_url: 'https://site.test/dl/1' },
  ];

  for (const overrides of blockedOrders) {
    assert.equal(isStrictPhysicalOrder(overrides), false, `expected blocked: ${JSON.stringify(overrides)}`);
    const ctx = makeMatrixEnv({
      credits: 5,
      services: { courier: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' } },
    });
    try {
      const res = await maybeAutoBookCourier(
        ctx.env,
        makePhysicalInvoice({ ...overrides, courier_auto: { full_cod: true, partial_cod: true, prepaid: true } }),
      );
      assert.equal(res.skipped, true);
      assert.equal(res.reason, 'product_type_not_shippable');
      assert.equal(ctx.courierCalls.length, 0);
      assert.equal(ctx.creditsDo.balance, 5);
    } finally {
      ctx.restore();
    }
  }

  assert.equal(isStrictPhysicalOrder({ product_type: 'physical' }), true);
});

test('Zero unbilled emails: email blocked when OFF, expired, disabled, or 0 credits; queue consumer acks cleanly', async () => {
  const ctxExpired = makeMatrixEnv({
    credits: 5,
    brandSettings: { order_notification_email: true },
    services: { notifications: { status: 'on', expires_at: '2020-01-01T00:00:00.000Z' } },
  });
  try {
    let acked = 0;
    let retried = 0;
    await handleOrderNotifyQueue({
      messages: [{
        body: {
          type: 'order_notify',
          brand_unique_code: BRAND_CODE,
          invoice: {
            invoice_no: 'INV-Q-EXP',
            product_type: 'physical',
            customer_email: 'buyer@example.com',
          },
        },
        ack() { acked += 1; },
        retry() { retried += 1; },
      }],
    }, ctxExpired.env);
    assert.equal(ctxExpired.emailCalls.length, 0);
    assert.equal(acked, 1);
    assert.equal(retried, 0);
  } finally {
    ctxExpired.restore();
  }

  const ctxZero = makeMatrixEnv({
    credits: 0,
    brandSettings: { order_notification_email: true },
    services: { notifications: { status: 'on', expires_at: '2099-01-01T00:00:00.000Z' } },
  });
  try {
    let acked = 0;
    let retried = 0;
    await handleOrderNotifyQueue({
      messages: [{
        body: {
          type: 'order_notify',
          brand_unique_code: BRAND_CODE,
          invoice: {
            invoice_no: 'INV-Q-ZERO',
            product_type: 'physical',
            customer_email: 'buyer@example.com',
          },
        },
        ack() { acked += 1; },
        retry() { retried += 1; },
      }],
    }, ctxZero.env);
    assert.equal(ctxZero.emailCalls.length, 0);
    assert.equal(acked, 1);
    assert.equal(retried, 0);

    const direct = await sendOrderNotification(ctxZero.env, {
      invoice: makePhysicalInvoice(),
      brand: { name: 'Matrix Store', clientId: CLIENT_ID, brandUniqueCode: BRAND_CODE },
      settings: { order_notification_email: true },
    });
    assert.equal(direct.email.ok, false);
    assert.equal(direct.email.error, 'insufficient_credits');
    assert.equal(ctxZero.emailCalls.length, 0);
  } finally {
    ctxZero.restore();
  }
});
