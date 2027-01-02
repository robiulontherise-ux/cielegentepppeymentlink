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
import {
  ORDER_NOTIFY_DEFAULT_FROM,
  consumeNotificationCredit,
  normalizeOrderNotificationSwitches,
  sendOrderNotification,
} from '../../shared/orderNotification.js';
import { readKvJson, writeKvJson } from '../../shared/sectionRuntime.js';
import { decryptSecret, normalizeSocialConfig, socialConfigKey } from '../../shared/socialAgent.js';
import { isNonShippableOrder } from '../../shared/canonicalSchema.js';
import { sendSocialReply } from '../../ai-worker/src/social-send.js';

export const ORDER_NOTIFY_QUEUE = 'order-notify-queue';
export const ORDER_NOTIFY_DLQ = 'notify-dlq';
export const ORDER_NOTIFY_MAX_CONCURRENCY = 10;
export const ORDER_NOTIFY_MAX_RETRIES = 3;
export const ORDER_NOTIFY_EMAIL_FROM = 'payments@socialagent.site';
// Idempotency for the Social "payment received" reply: one confirmation per invoice_no,
// kept for 90 days (longer than any invoice TTL) so a queue retry can never double-send.
export const SOCIAL_PAID_CONFIRM_PREFIX = 'social:paid-confirm:';
export const SOCIAL_PAID_CONFIRM_TTL_SECONDS = 90 * 24 * 60 * 60;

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
  const isDigital = isNonShippableOrder(invoice);
  const hasCourier = !isDigital && courier && (courier.tracking_code || courier.consignment_id || courier.tracking_url);
  return {
    type: 'order_notify',
    brand_unique_code: text(invoice?.brand_unique_code, 64),
    courier: hasCourier
      ? {
        provider: text(courier.provider, 40),
        tracking_code: text(courier.tracking_code || courier.consignment_id, 120),
        consignment_id: text(courier.consignment_id, 120),
        tracking_url: text(courier.tracking_url, 300),
      }
      : null,
    digital_access_url: isDigital ? text(digitalAccessUrl, 500) : '',
    invoice: {
      invoice_no: text(invoice?.invoice_no, 80),
      order_id: text(invoice?.order_id, 80),
      product_type: text(invoice?.product_type, 40),
      product_name: text(invoice?.product_name, 200),
      items,
      customer_name: text(invoice?.customer_name, 120),
      customer_email: text(invoice?.customer_email, 200),
      customer_phone: text(invoice?.customer_phone, 40),
      // Customer's own Telegram chat id ONLY — never reuse the merchant's alert chat id.
      customer_telegram_chat_id: text(invoice?.customer_telegram_chat_id, 64),
      trx_id: text(invoice?.trx_id || invoice?.transaction_id, 120),
      cod_due: Number(invoice?.cod_due) || 0,
      paid_amount: Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount) || 0,
      currency: text(invoice?.currency, 8) || 'BDT',
      delivery: invoice?.delivery && typeof invoice.delivery === 'object' ? invoice.delivery : {},
      links: invoice?.links && typeof invoice.links === 'object' ? invoice.links : {},
      drive_url: text(invoice?.drive_url, 500),
    },
    queued_at: new Date().toISOString(),
  };
}

// One Social invoice -> one "payment received" reply job. `chat_id` is the CUSTOMER's own
// social chat (never the merchant's `telegram_chat_id`, which stays a separate field).
export function buildSocialPaidConfirmJob(invoice, { brand = null } = {}) {
  return {
    type: 'social_paid_confirm',
    brand_unique_code: text(invoice?.brand_unique_code, 64),
    brand_name: text(brand?.name, 120),
    invoice_no: text(invoice?.invoice_no, 80),
    channel: text(invoice?.channel, 20),
    chat_id: text(invoice?.chat_id, 120),
    amount: Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount) || 0,
    currency: text(invoice?.currency, 8) || 'BDT',
    product_name: text(invoice?.product_name, 200),
    queued_at: new Date().toISOString(),
  };
}

// Human confirmation sent back into the exact chat that created the invoice.
export function buildSocialPaidConfirmText(job = {}) {
  const amount = Number(job.amount) || 0;
  const money = `${job.currency || 'BDT'} ${amount.toLocaleString('en-US')}`;
  const product = String(job.product_name || '').trim();
  return [
    `✅ Payment received — Invoice ${job.invoice_no}`,
    product ? `Item: ${product}` : '',
    `Amount: ${money}`,
    'Thank you! Your order is confirmed. / পেমেন্ট নিশ্চিত হয়েছে। ধন্যবাদ!',
  ].filter(Boolean).join('\n');
}

// Consumer for `social_paid_confirm`. Idempotent by invoice_no: a retried job is a no-op
// once the confirmation was actually delivered.
export async function handleSocialPaidConfirm(env, job = {}) {
  const invoiceNo = text(job.invoice_no, 80);
  const brandCode = text(job.brand_unique_code, 64);
  const channel = text(job.channel, 20);
  const chatId = text(job.chat_id, 120);
  if (!invoiceNo || !brandCode || !chatId) return { ok: false, skipped: true, error: 'not_deliverable' };

  const doneKey = `${SOCIAL_PAID_CONFIRM_PREFIX}${invoiceNo}`;
  const already = await readKvJson(env?.BRAND_KV, doneKey, null);
  if (already && already.sent_at) return { ok: true, skipped: true, reason: 'already_sent' };

  // THAT brand's own BYOK credential only (decrypted inside readBrandSocialConfig).
  const stored = await readKvJson(env?.BRAND_KV, socialConfigKey(brandCode), null);
  const config = normalizeSocialConfig(stored, brandCode);
  if (!config.webhook_code) return { ok: false, skipped: true, error: 'social_not_configured' };
  // Probe that the channel actually holds a decryptable token before attempting delivery.
  const channelToken = channel === 'telegram'
    ? await decryptSecret(env, config.channels.telegram.bot_token)
    : await decryptSecret(env, config.channels[channel]?.page_access_token);
  if (!channelToken) return { ok: false, skipped: true, error: 'channel_token_missing' };

  const credit = await consumeNotificationCredit(env, brandCode, channel, { requireCredits: true });
  if (!credit.ok) {
    return { ok: false, skipped: true, error: credit.error || 'insufficient_credits', credits: credit.credits };
  }

  const sent = await sendSocialReply(env, {
    channel,
    recipient: chatId,
    text: buildSocialPaidConfirmText(job),
    brandCode,
  });
  if (!sent?.ok) return { ok: false, error: sent?.error || 'send_failed', status: sent?.status || 0 };
  await writeKvJson(env?.BRAND_KV, doneKey, {
    invoice_no: invoiceNo,
    brand_unique_code: brandCode,
    channel,
    sent_at: new Date().toISOString(),
  }, { expirationTtl: SOCIAL_PAID_CONFIRM_TTL_SECONDS });
  return { ok: true, delivered: true };
}

// Enqueues the confirmation (or sends inline when the queue binding is missing).
// Returns `{ skipped: true }` for a non-social invoice.
export async function enqueueSocialPaidConfirm(env, { invoice, brand = null } = {}) {
  if (invoice?.source !== 'social' || !invoice?.chat_id || !invoice?.channel) {
    return { skipped: true, reason: 'not_social_invoice' };
  }
  const job = buildSocialPaidConfirmJob(invoice, { brand });
  const queue = env?.ORDER_NOTIFY_QUEUE;
  if (queue && typeof queue.send === 'function') {
    try {
      await queue.send(job);
      return { queued: true, queue: ORDER_NOTIFY_QUEUE, invoice_no: job.invoice_no };
    } catch {
      // fall through to the inline send
    }
  }
  return handleSocialPaidConfirm(env, job);
}

// Consumer: reads the live brand record (so a switch flipped OFF after checkout still
// wins) and sends the notification. Never throws.
export async function handleOrderNotifyQueue(batch, env) {
  for (const message of batch.messages) {
    const job = message.body || {};
    try {
      if (job.type === 'social_paid_confirm') {
        const result = await handleSocialPaidConfirm(env, job);
        if (result.ok || result.skipped) message.ack();
        else message.retry();
        continue;
      }
      if (job.type !== 'order_notify' || !job.invoice?.invoice_no) {
        message.ack();
        continue;
      }
      const brand = await readBrandRecord(env, job.brand_unique_code);
      const switches = normalizeOrderNotificationSwitches(brand?.raw || {});
      const whatsappOn = brand?.raw?.whatsapp_notifications_enabled === true || brand?.raw?.whatsapp_notifications_enabled === 'true';
      if (!switches.order_notification_email && !switches.order_notification_telegram && !whatsappOn) {
        // The merchant switched everything OFF after the order was paid: nothing to send.
        message.ack();
        continue;
      }
      const result = await sendOrderNotification(env, {
        invoice: job.invoice,
        brand,
        courier: job.courier,
        settings: brand?.raw || {},
        digitalAccessUrl: job.digital_access_url,
        from: ORDER_NOTIFY_EMAIL_FROM,
      });
      const delivered = result?.whatsapp?.ok === true || result?.email?.ok === true || result?.telegram?.ok === true;
      const blockedForCredits = result?.whatsapp?.error === 'insufficient_credits'
        || result?.email?.error === 'insufficient_credits'
        || result?.telegram?.error === 'insufficient_credits'
        || result?.notifications_blocked === true;
      if (delivered || result?.skipped || blockedForCredits) message.ack();
      else message.retry();
    } catch {
      message.retry();
    }
  }
}

// Called from runFulfillment() and Full COD order creation. Returns `{ queued: true }` when
// the job was accepted, or `{ skipped: true, reason: 'switches_off' }` when all switches are OFF.
export async function enqueueOrderNotification(env, { invoice, brand, courier = null, digitalAccessUrl = '' } = {}) {
  const switches = normalizeOrderNotificationSwitches(brand?.raw || {});
  const whatsappOn = brand?.raw?.whatsapp_notifications_enabled === true || brand?.raw?.whatsapp_notifications_enabled === 'true';
  if (!switches.order_notification_email && !switches.order_notification_telegram && !whatsappOn) {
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
    from: ORDER_NOTIFY_EMAIL_FROM,
  });
}

export default {
  ORDER_NOTIFY_QUEUE,
  ORDER_NOTIFY_DLQ,
  ORDER_NOTIFY_MAX_CONCURRENCY,
  ORDER_NOTIFY_MAX_RETRIES,
  ORDER_NOTIFY_EMAIL_FROM,
  ORDER_NOTIFY_DEFAULT_FROM,
  SOCIAL_PAID_CONFIRM_PREFIX,
  SOCIAL_PAID_CONFIRM_TTL_SECONDS,
  buildOrderNotifyJob,
  buildSocialPaidConfirmJob,
  buildSocialPaidConfirmText,
  handleSocialPaidConfirm,
  enqueueSocialPaidConfirm,
  handleOrderNotifyQueue,
  enqueueOrderNotification,
};
