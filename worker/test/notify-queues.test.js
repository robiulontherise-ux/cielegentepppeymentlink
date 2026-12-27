import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BILLING_NOTIFY_DLQ,
  BILLING_NOTIFY_MAX_CONCURRENCY,
  BILLING_NOTIFY_MAX_RETRIES,
  BILLING_NOTIFY_QUEUE,
  buildBillingActivationJob,
  enqueueBillingActivation,
  handleBillingNotifyQueue,
  isPlanInvoice,
} from '../billing-worker/src/notify-queue.js';
import {
  ORDER_NOTIFY_DLQ,
  ORDER_NOTIFY_MAX_CONCURRENCY,
  ORDER_NOTIFY_MAX_RETRIES,
  ORDER_NOTIFY_QUEUE,
  buildOrderNotifyJob,
  enqueueOrderNotification,
  handleOrderNotifyQueue,
} from '../checkout-worker/src/order-notify-queue.js';
import { EXAM_EVAL_DLQ, EXAM_EVAL_MAX_CONCURRENCY } from '../middle-worker/src/exam.js';

// One fake queue binding: records every send() so the producer side is asserted directly.
function fakeQueue() {
  const sent = [];
  return {
    sent,
    binding: { send: async (body) => { sent.push(body); } },
  };
}

function billingEnv({ contact = { email: 'owner@example.com' }, withQueue = true } = {}) {
  const queue = fakeQueue();
  const mails = [];
  const env = {
    SERVICE_PERIOD_DAYS: '30',
    ALERT_EMAIL_FROM: 'billing@socialagent.site',
    EMAIL: { send: async (message) => { mails.push(message); } },
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: {
      get: async (key) => (key === 'client:c1:contact' ? JSON.stringify(contact) : null),
    },
  };
  if (withQueue) env.BILLING_NOTIFY_QUEUE = queue.binding;
  return { env, queue, mails };
}

function checkoutEnv({ settings = { order_notification_email: true }, contact = {} } = {}) {
  const queue = fakeQueue();
  const mails = [];
  const brand = {
    brand_unique_code: '12-000001',
    name: 'Meco Store',
    hostname: 'shop.socialagent.site',
    client_id: 'c1',
    ...settings,
  };
  const env = {
    EMAIL_FROM: 'payments@socialagent.site',
    SUPPORT_CALL_URL: 'https://socialagent.site/api/support-call/page',
    EMAIL: { send: async (message) => { mails.push(message); } },
    ORDER_NOTIFY_QUEUE: queue.binding,
    BRAND_KV: {
      get: async (key) => (key === 'brand:12-000001' ? JSON.stringify(brand) : null),
      list: async () => ({ keys: [] }),
    },
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: {
      get: async (key) => (key === 'client:c1:contact' ? JSON.stringify(contact) : null),
      list: async () => ({ keys: [] }),
    },
  };
  return { env, queue, mails };
}

// A tiny batch helper that mirrors the Cloudflare Queues message API (ack / retry).
function batchOf(bodies) {
  const results = [];
  const messages = bodies.map((body) => ({
    body,
    acked: false,
    retried: false,
    ack() { this.acked = true; },
    retry() { this.retried = true; },
  }));
  return { messages, results };
}

test('the three new queues + the shared DLQ use the documented limits', () => {
  assert.equal(BILLING_NOTIFY_QUEUE, 'billing-notify-queue');
  assert.equal(ORDER_NOTIFY_QUEUE, 'order-notify-queue');
  assert.equal(BILLING_NOTIFY_DLQ, 'notify-dlq');
  assert.equal(ORDER_NOTIFY_DLQ, 'notify-dlq');
  assert.equal(EXAM_EVAL_DLQ, 'notify-dlq');
  assert.equal(BILLING_NOTIFY_MAX_CONCURRENCY, 5);
  assert.equal(ORDER_NOTIFY_MAX_CONCURRENCY, 10);

test('billing activation job keeps the invoice, amount and per-service rows (plan only)', () => {
  assert.equal(isPlanInvoice({ kind: 'plan' }), true);
  assert.equal(isPlanInvoice({ kind: 'edtech_topup' }), false);
  assert.equal(isPlanInvoice({ kind: 'ai_credits' }), false);
  assert.equal(isPlanInvoice(null), false);

  const job = buildBillingActivationJob({
    client_id: 'c1',
    invoice_no: 'BILL-2026-9',
    kind: 'plan',
    paid_amount: 500,
    currency: 'BDT',
    items: [{ name: 'Personal MFS', days: 30 }, { name: 'Notifications' }],
  }, { enabled: ['personal-mfs'] });
  assert.equal(job.type, 'billing_activation');
  assert.equal(job.invoice_no, 'BILL-2026-9');
  assert.equal(job.amount, 500);
  assert.equal(job.services.length, 2);
  assert.equal(job.services[0].name, 'Personal MFS');
  assert.equal(job.dashboard_url, 'https://socialagent.site/dashboard');
  // Nothing secret ever leaves on the queue.
  assert.equal(JSON.stringify(job).includes('secret'), false);
});

test('enqueueBillingActivation sends ONE job to billing-notify-queue', async () => {
  const { env, queue, mails } = billingEnv();
  const result = await enqueueBillingActivation(env, {
    client_id: 'c1',
    invoice_no: 'BILL-1',
    kind: 'plan',
    paid_amount: 500,
    items: [{ name: 'Personal MFS', days: 30 }],
  }, { enabled: ['personal-mfs'] });
  assert.equal(result.queued, true);
  assert.equal(result.queue, 'billing-notify-queue');
  assert.equal(queue.sent.length, 1);
  // Queued means the payment path did NOT wait for the mail API.
  assert.equal(mails.length, 0);
});

test('billing consumer sends the HTML receipt and acks the message', async () => {
  const { env, mails } = billingEnv({ contact: { email: 'owner@example.com' } });
  const batch = batchOf([{
    type: 'billing_activation',
    client_id: 'c1',
    invoice_no: 'BILL-2',
    amount: 500,
    currency: 'BDT',
    period_days: 30,
    services: [{ name: 'Personal MFS', period_days: 30 }],
  }]);
  await handleBillingNotifyQueue(batch, env);
  assert.equal(batch.messages[0].acked, true);
  assert.equal(batch.messages[0].retried, false);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@example.com');
  assert.equal(mails[0].from.email, 'billing@socialagent.site');
  assert.match(mails[0].html, /BILL-2/);
  assert.match(mails[0].html, /Personal MFS/);
  assert.match(mails[0].html, /500 BDT/);
  assert.match(mails[0].html, /https:\/\/socialagent\.site\/dashboard/);
});

test('a billing receipt that reaches nobody is retried (3 tries, then notify-dlq)', async () => {
  const { env } = billingEnv({ contact: {} });
  const batch = batchOf([{ type: 'billing_activation', client_id: 'c1', invoice_no: 'BILL-3' }]);
  await handleBillingNotifyQueue(batch, env);
  assert.equal(batch.messages[0].acked, false);
  assert.equal(batch.messages[0].retried, true);
});

  assert.equal(EXAM_EVAL_MAX_CONCURRENCY, 8);
  assert.equal(BILLING_NOTIFY_MAX_RETRIES, 3);

test('order job carries the courier tracking for a physical order', () => {
  const job = buildOrderNotifyJob({
    brand_unique_code: '12-000001',
    invoice_no: 'INV-5',
    product_type: 'full_cod',
    items: [{ name: 'T-Shirt', quantity: 2 }],
    customer_email: 'buyer@example.com',
    paid_amount: 1200,
  }, {
    courier: { provider: 'paperfly', tracking_code: 'PF-77', tracking_url: 'https://paperfly/track/PF-77' },
  });
  assert.equal(job.type, 'order_notify');
  assert.equal(job.courier.provider, 'paperfly');
  assert.equal(job.courier.tracking_code, 'PF-77');
  assert.equal(job.invoice.invoice_no, 'INV-5');
  assert.equal(job.invoice.items[0].quantity, 2);
});

test('order job keeps only the access link for a digital / EdTech order', () => {
  const job = buildOrderNotifyJob({
    brand_unique_code: '12-000001',
    invoice_no: 'INV-6',
    product_type: 'course',
  }, { digitalAccessUrl: 'https://course.example/access/xyz' });
  assert.equal(job.courier, null);
  assert.equal(job.digital_access_url, 'https://course.example/access/xyz');
});

test('order notification is skipped while the merchant switches are OFF', async () => {
  const { env, queue, mails } = checkoutEnv({ settings: {} });
  const result = await enqueueOrderNotification(env, {
    invoice: { invoice_no: 'INV-7', brand_unique_code: '12-000001', product_type: 'full_cod' },
    brand: { name: 'Meco Store', clientId: 'c1', raw: {} },
  });
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'switches_off');
  assert.equal(queue.sent.length, 0);
  assert.equal(mails.length, 0);
});

test('order notification is queued when the merchant switched email ON', async () => {
  const { env, queue, mails } = checkoutEnv();
  const result = await enqueueOrderNotification(env, {
    invoice: {
      invoice_no: 'INV-8',
      brand_unique_code: '12-000001',
      product_type: 'full_cod',
      customer_email: 'buyer@example.com',
      items: [{ name: 'Shoe', quantity: 1 }],
    },
    brand: { name: 'Meco Store', clientId: 'c1', raw: { order_notification_email: true } },
    courier: { provider: 'steadfast', tracking_code: 'SF-1' },
  });
  assert.equal(result.queued, true);
  assert.equal(result.queue, 'order-notify-queue');
  assert.equal(queue.sent.length, 1);
  assert.equal(mails.length, 0);
});

test('order consumer sends the HTML receipt with tracking + Report an Issue', async () => {
  const { env, mails } = checkoutEnv();
  const batch = batchOf([{
    type: 'order_notify',
    brand_unique_code: '12-000001',
    courier: { provider: 'ecourier', tracking_code: 'EC-9', tracking_url: '' },
    digital_access_url: '',
    invoice: {
      invoice_no: 'INV-9',
      product_type: 'partial_cod',
      customer_email: 'buyer@example.com',
      items: [{ name: 'Bag', quantity: 1 }],
      currency: 'BDT',
    },
  }]);
  await handleOrderNotifyQueue(batch, env);
  assert.equal(batch.messages[0].acked, true);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'buyer@example.com');
  assert.match(mails[0].html, /eCourier/);
  assert.match(mails[0].html, /EC-9/);
  assert.match(mails[0].html, /Report an Issue/);
  assert.match(mails[0].html, /Meco Store/);
});

test('order consumer acks (never retries) when the merchant switched it OFF meanwhile', async () => {
  const { env, mails } = checkoutEnv({ settings: {} });
  const batch = batchOf([{
    type: 'order_notify',
    brand_unique_code: '12-000001',
    invoice: { invoice_no: 'INV-10', product_type: 'digital', customer_email: 'buyer@example.com' },
  }]);
  await handleOrderNotifyQueue(batch, env);
  assert.equal(batch.messages[0].acked, true);
  assert.equal(mails.length, 0);
});

  assert.equal(ORDER_NOTIFY_MAX_RETRIES, 3);
});
