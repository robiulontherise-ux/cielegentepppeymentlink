// `order-notify-queue` — customer order notification (merchant switch ON/OFF).
//
// A paid order enqueues ONE `order_notify` job. The consumer sends the HTML receipt to the
// customer (courier Tracking / Consignment ID for a physical order, a safe access link for
// a digital / EdTech order) and the Telegram copy to the merchant's connected alert chat.
//
//   Queue  order-notify-queue    max_concurrency 10 · max_retries 3
//   DLQ    notify-dlq            every failed notification job is kept there
//   From   payments@socialagent.site when set (EMAIL_FROM otherwise)
//
// The job body is a small invoice snapshot — never the customer's payment data, never a
// secret. `sendOrderNotification()` (shared/orderNotification.js) does the actual work and
// still honours the `order_notification_email` / `order_notification_telegram` switches.

import { readBrandRecord } from '../../shared/brandStore.js';
import { normalizeOrderNotificationSwitches, sendOrderNotification } from '../../shared/orderNotification.js';

export const ORDER_NOTIFY_QUEUE = 'order-notify-queue';
export const ORDER_NOTIFY_DLQ = 'notify-dlq';
export const ORDER_NOTIFY_MAX_CONCURRENCY = 10;
export const ORDER_NOTIFY_MAX_RETRIES = 3;
export const ORDER_NOTIFY_EMAIL_FROM = 'payments@socialagent.site';

function text(value, max = 400) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

// Only the fields the email / Telegram builders read are copied onto the queue.
export function buildOrderNotifyJob(invoice, { courier = null, digitalAccessUrl = '' } = {}) {
  const items = Array.isArray(invoice?.items)
    ? invoice.items.slice(0, 20).map((item) => ({
      name: text(item?.name || item?.product_name || item?.slug, 160),
      quantity: Number(item?.quantity || item?.qty) || 1,
    }))
    : [];
  return {
    type: 'order_notify',
    brand_unique_code: text(invoice?.brand_unique_code, 64),
    courier: courier && (courier.tracking_code || courier.consignment_id)
      ? {
        provider: text(courier.provider, 40),
        tracking_code: text(courier.tracking_code || courier.consignment_id, 120),
        consignment_id: text(courier.consignment_id, 120),
        tracking_url: text(courier.tracking_url, 300),
      }
      : null,
    digital_access_url: text(digitalAccessUrl, 500),
    invoice: {
      invoice_no: text(invoice?.invoice_no, 80),
      order_id: text(invoice?.order_id, 80),
      product_type: text(invoice?.product_type, 40),
      product_name: text(invoice?.product_name, 200),
      items,
      customer_email: text(invoice?.customer_email, 200),
      paid_amount: Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount) || 0,
      currency: text(invoice?.currency, 8) || 'BDT',
      delivery: invoice?.delivery && typeof invoice.delivery === 'object' ? invoice.delivery : {},
      links: invoice?.links && typeof invoice.links === 'object' ? invoice.links : {},
      drive_url: text(invoice?.drive_url, 500),
    },
    queued_at: new Date().toISOString(),
  };
}

// Consumer: reads the live brand record (so a switch flipped OFF after checkout still
// wins) and sends the notification. Never throws.
export async function handleOrderNotifyQueue(batch, env) {
  for (const message of batch.messages) {
    const job = message.body || {};
    try {
      if (job.type !== 'order_notify' || !job.invoice?.invoice_no) {
        message.ack();
        continue;
      }
      const brand = await readBrandRecord(env, job.brand_unique_code);
      const switches = normalizeOrderNotificationSwitches(brand?.raw || {});
      if (!switches.order_notification_email && !switches.order_notification_telegram) {
        // The merchant switched it OFF after the order was paid: nothing to send.
        message.ack();
        continue;
      }
      const result = await sendOrderNotification(env, {
        invoice: job.invoice,
        brand,
        courier: job.courier,
        settings: brand?.raw || {},
        digitalAccessUrl: job.digital_access_url,
      });
      const delivered = result?.email?.ok === true || result?.telegram?.ok === true;
      if (delivered || result?.skipped) message.ack();
      else message.retry();
    } catch {
      message.retry();
    }
  }
}

// Called from runFulfillment(). Returns `{ queued: true }` when the job was accepted, or
// `{ skipped: true, reason: 'switches_off' }` when both merchant switches are OFF.
export async function enqueueOrderNotification(env, { invoice, brand, courier = null, digitalAccessUrl = '' } = {}) {
  const switches = normalizeOrderNotificationSwitches(brand?.raw || {});
  if (!switches.order_notification_email && !switches.order_notification_telegram) {
    return { skipped: true, reason: 'switches_off' };
  }
  const job = buildOrderNotifyJob(invoice, { courier, digitalAccessUrl });
  const queue = env?.ORDER_NOTIFY_QUEUE;
  if (queue && typeof queue.send === 'function') {
    try {
      await queue.send(job);
      return { queued: true, queue: ORDER_NOTIFY_QUEUE, invoice_no: job.invoice.invoice_no };
    } catch {
      // Queue hiccup: send it inline so the customer still gets the receipt.
    }
  }
  return sendOrderNotification(env, {
    invoice,
    brand,
    courier,
    settings: brand?.raw || {},
    digitalAccessUrl,
  });
}

export default {
  ORDER_NOTIFY_QUEUE,
  ORDER_NOTIFY_DLQ,
  ORDER_NOTIFY_MAX_CONCURRENCY,
  ORDER_NOTIFY_MAX_RETRIES,
  ORDER_NOTIFY_EMAIL_FROM,
  buildOrderNotifyJob,
  handleOrderNotifyQueue,
  enqueueOrderNotification,
};
