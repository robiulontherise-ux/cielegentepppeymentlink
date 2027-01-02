import test from 'node:test';
import assert from 'node:assert/strict';

import { buildOrderNotifyJob } from '../checkout-worker/src/order-notify-queue.js';
import {
  renderNotificationTemplate,
  resolveChannelPriority,
  sendOrderNotification,
  sendWhatsAppOrderNotification,
} from '../shared/orderNotification.js';
import { normalizeNotificationSettings } from '../shared/sectionStore.js';
import { readAiSignatureHeaders, verifyAiRequest } from '../shared/aiSignature.js';

const HMAC = 'p1-unit-test-hmac-secret-at-least-32-chars';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
  };
}

// ---------------------------------------------------------------------------
// a) buildOrderNotifyJob retains customer_phone & customer_telegram_chat_id
// ---------------------------------------------------------------------------

test('buildOrderNotifyJob retains customer_phone and customer_telegram_chat_id separately from merchant chat', () => {
  const job = buildOrderNotifyJob({
    brand_unique_code: '12-000111',
    invoice_no: 'INV-P1-10',
    product_type: 'physical',
    product_name: 'Smart Watch',
    customer_name: 'Nadia Islam',
    customer_email: 'nadia@example.com',
    customer_phone: '01711223344',
    customer_telegram_chat_id: 'cust-tg-900',
    // Merchant's own alert chat must NEVER leak into customer_telegram_chat_id.
    telegram_chat_id: 'merchant-tg-1',
    alert_telegram_chat_id: 'merchant-tg-1',
    trx_id: 'TXN7788',
    cod_due: 500,
    total_amount: 1500,
  }, {
    courier: { provider: 'steadfast', tracking_code: 'STF-42', tracking_url: 'https://steadfast.com.bd/t/STF-42' },
  });

  assert.equal(job.invoice.customer_phone, '01711223344');
  assert.equal(job.invoice.customer_email, 'nadia@example.com');
  assert.equal(job.invoice.customer_telegram_chat_id, 'cust-tg-900');
  assert.equal(job.invoice.trx_id, 'TXN7788');
  assert.equal(job.invoice.cod_due, 500);
  assert.equal(job.courier.tracking_code, 'STF-42');

  // If customer_telegram_chat_id is absent, merchant chat_id is NEVER copied into it.
  const withoutCustomerTg = buildOrderNotifyJob({
    brand_unique_code: '12-000111',
    invoice_no: 'INV-P1-11',
    customer_phone: '01711223344',
    telegram_chat_id: 'merchant-tg-999',
  });
  assert.equal(withoutCustomerTg.invoice.customer_telegram_chat_id, '');
});

// ---------------------------------------------------------------------------
// b) routing_strategy fallback & send_all modes
// ---------------------------------------------------------------------------

test('whatsapp_first stops after WhatsApp success and falls back to Email on missing phone or send failure', async () => {
  const sentEmail = [];
  const baileysCalls = [];
  const makeCreditsDo = () => ({
    idFromName: (n) => n,
    get: () => ({
      async fetch() {
        return new Response(JSON.stringify({ ok: true, view: { credits: 10 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    }),
  });

  const envOk = {
    HMAC_SECRET: HMAC,
    AI_CREDITS_DO: makeCreditsDo(),
    EMAIL: { async send(msg) { sentEmail.push(msg); } },
    BAILEYS_BRIDGE_WORKER: {
      async fetch(req) {
        const body = await req.clone().text();
        baileysCalls.push({ url: req.url, body: JSON.parse(body) });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  };

  // Case 1: WhatsApp succeeds -> Email must NOT be sent in whatsapp_first mode.
  const r1 = await sendOrderNotification(envOk, {
    invoice: { invoice_no: 'INV-WA-1', customer_phone: '01700000001', customer_email: 'a@example.com', product_type: 'physical', total_amount: 1000 },
    brand: { name: 'Shop', brandUniqueCode: '12-000111' },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_email: true,
      order_notification_telegram: true,
      routing_strategy: 'whatsapp_first',
    },
  });
  assert.equal(r1.whatsapp.ok, true);
  assert.equal(r1.email, null);
  assert.equal(r1.telegram, null);
  assert.equal(sentEmail.length, 0);
  assert.equal(baileysCalls.length, 1);

  // Case 2: Missing customer_phone -> falls back to Email.
  const r2 = await sendOrderNotification(envOk, {
    invoice: { invoice_no: 'INV-WA-2', customer_phone: '', customer_email: 'fallback@example.com', product_type: 'physical', total_amount: 1000 },
    brand: { name: 'Shop', brandUniqueCode: '12-000111' },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_email: true,
      routing_strategy: 'whatsapp_first',
    },
  });
  assert.equal(r2.whatsapp.ok, false);
  assert.equal(r2.whatsapp.error, 'no_customer_phone');
  assert.equal(r2.email.ok, true);
  assert.equal(sentEmail.length, 1);

  // Case 3: Baileys returns 500 -> falls back to Email.
  const envFail = {
    HMAC_SECRET: HMAC,
    AI_CREDITS_DO: makeCreditsDo(),
    EMAIL: { async send(msg) { sentEmail.push(msg); } },
    BAILEYS_BRIDGE_WORKER: {
      async fetch() { return new Response(JSON.stringify({ ok: false }), { status: 500 }); },
    },
  };
  const r3 = await sendOrderNotification(envFail, {
    invoice: { invoice_no: 'INV-WA-3', customer_phone: '01700000002', customer_email: 'failover@example.com', product_type: 'physical', total_amount: 1000 },
    brand: { name: 'Shop', brandUniqueCode: '12-000111' },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_email: true,
      routing_strategy: 'whatsapp_first',
    },
  });
  assert.equal(r3.whatsapp.ok, false);
  assert.equal(r3.email.ok, true);
  assert.equal(sentEmail.length, 2);
});

test('send_all attempts every enabled channel with a customer identifier', async () => {
  const sent = { wa: 0, email: 0 };
  const env = {
    HMAC_SECRET: HMAC,
    AI_CREDITS_DO: {
      idFromName: (n) => n,
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ ok: true, view: { credits: 10 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    },
    EMAIL: { async send() { sent.email += 1; } },
    BAILEYS_BRIDGE_WORKER: {
      async fetch() { sent.wa += 1; return new Response(JSON.stringify({ ok: true }), { status: 200 }); },
    },
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
  };

  const result = await sendOrderNotification(env, {
    invoice: {
      invoice_no: 'INV-ALL-1',
      customer_phone: '01711111111',
      customer_email: 'all@example.com',
      product_type: 'physical',
      total_amount: 1200,
    },
    brand: { name: 'Shop', brandUniqueCode: '12-000111', clientId: 'c1' },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_email: true,
      routing_strategy: 'send_all',
    },
  });
  assert.equal(result.strategy, 'send_all');
  assert.equal(result.whatsapp.ok, true);
  assert.equal(result.email.ok, true);
  assert.equal(sent.wa, 1);
  assert.equal(sent.email, 1);
});

// ---------------------------------------------------------------------------
// c) whatsapp_notifications_enabled: false skips Baileys /send
// ---------------------------------------------------------------------------

test('whatsapp_notifications_enabled false skips Baileys /send call completely', async () => {
  let baileysCalled = false;
  let emailSent = false;
  const env = {
    HMAC_SECRET: HMAC,
    AI_CREDITS_DO: {
      idFromName: (n) => n,
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ ok: true, view: { credits: 4 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    },
    EMAIL: { async send() { emailSent = true; } },
    BAILEYS_BRIDGE_WORKER: {
      async fetch() { baileysCalled = true; return new Response('{}', { status: 200 }); },
    },
  };
  const result = await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-OFF-1', customer_phone: '01799999999', customer_email: 'only@example.com', product_type: 'physical' },
    brand: { name: 'Shop', brandUniqueCode: '12-000111' },
    settings: {
      whatsapp_notifications_enabled: false,
      order_notification_email: true,
      routing_strategy: 'whatsapp_first',
    },
  });
  assert.equal(baileysCalled, false);
  assert.equal(result.whatsapp, null);
  assert.equal(emailSent, true);
  assert.equal(result.email.ok, true);
});

// ---------------------------------------------------------------------------
// d) Shared baileys_send request uses flush_now: false & valid HMAC signature
// ---------------------------------------------------------------------------

test('sendWhatsAppOrderNotification uses flush_now: false and a valid baileys_send HMAC signature', async () => {
  let captured = null;
  const env = {
    HMAC_SECRET: HMAC,
    BAILEYS_BRIDGE_WORKER: {
      async fetch(req) {
        const raw = await req.clone().text();
        captured = { url: req.url, method: req.method, raw, headers: readAiSignatureHeaders(req) };
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  };

  const res = await sendWhatsAppOrderNotification(env, {
    brandCode: '12-000222',
    to: '01755667788',
    message: 'Your order INV-99 is confirmed.',
  });
  assert.equal(res.ok, true);
  assert.equal(captured.url, 'https://baileys-bridge-worker/internal/baileys/send');
  assert.equal(captured.method, 'POST');

  const parsed = JSON.parse(captured.raw);
  assert.equal(parsed.brand_code, '12-000222');
  assert.equal(parsed.to, '01755667788');
  assert.equal(parsed.flush_now, false);

  const verified = await verifyAiRequest(HMAC, { ...captured.headers, body: captured.raw });
  assert.equal(verified.ok, true);
  assert.equal(captured.headers.action, 'baileys_send');
  assert.equal(captured.headers.brand, '12-000222');
});

// ---------------------------------------------------------------------------
// e) Template rendering escaping & normalizeNotificationSettings
// ---------------------------------------------------------------------------

test('renderNotificationTemplate HTML-escapes variables and normalizeNotificationSettings keeps legacy Cloud API off', () => {
  const rendered = renderNotificationTemplate(
    '<p>Hi {customer_name}, track {tracking_code}</p>',
    { customer_name: '<script>alert(1)</script>', tracking_code: 'STF-1' },
    { html: true },
  );
  assert.doesNotMatch(rendered, /<script>/);
  assert.match(rendered, /&lt;script&gt;/);
  assert.match(rendered, /STF-1/);

  const settings = normalizeNotificationSettings({
    routing_strategy: 'whatsapp_first',
    whatsapp_notifications_enabled: true,
    whatsapp_social_agent_enabled: false,
    whatsapp_enabled: true, // legacy Cloud API must stay false
    alert_telegram_chat_id: 'merchant-42',
  });
  assert.equal(settings.routing_strategy, 'whatsapp_first');
  assert.deepEqual(settings.channel_priority, ['whatsapp', 'email', 'telegram']);
  assert.equal(settings.whatsapp_notifications_enabled, true);
  assert.equal(settings.whatsapp_social_agent_enabled, false);
  assert.equal(settings.whatsapp_enabled, false);
  assert.equal(settings.alert_telegram_chat_id, 'merchant-42');

  const resolved = resolveChannelPriority({ routing_strategy: 'email_first' });
  assert.equal(resolved.mode, 'fallback');
  assert.deepEqual(resolved.order, ['email', 'whatsapp', 'telegram']);
});
