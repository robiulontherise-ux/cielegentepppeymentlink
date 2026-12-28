// Customer order notification (email + Telegram), controlled by the merchant's
// `order_notification_email` / `order_notification_telegram` switches.
//
//   ON  -> an HTML email to the customer (courier tracking for physical orders, or the
//          digital access link) and a Telegram copy to the merchant's connected alert
//          chat. Both include the brand name + hostname, a Report an Issue button and
//          the Live Audio Call link.
//   OFF -> nothing is sent.
//
// Never throws: a notification failure must never roll back a confirmed payment.
// Pure builders live in shared/emailTemplates.js (unit tested separately).

import {
  buildOrderNotificationEmail,
  buildOrderNotificationTelegram,
} from './emailTemplates.js';
import { resolveAlertTarget, sendTelegramAlert } from './alertTarget.js';

export const SUPPORT_PAGE_DEFAULT = 'https://socialagent.site/api/support-call/page';
// Customer ORDER receipts are sent from the payments mailbox. OTP mail keeps
// `auth@socialagent.site` / `no-reply@` and billing keeps `billing@socialagent.site`.
export const ORDER_NOTIFY_DEFAULT_FROM = 'payments@socialagent.site';

function truthy(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

export function normalizeOrderNotificationSwitches(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    order_notification_email: truthy(source.order_notification_email),
    order_notification_telegram: truthy(source.order_notification_telegram),
  };
}

// One-line human summary of the invoice items for the notification body.
export function buildOrderSummary(invoice = {}) {
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const parts = items
    .map((item) => {
      const name = String(item?.name || item?.product_name || item?.slug || '').trim();
      const qty = Number(item?.quantity || item?.qty) || 1;
      return name ? `${qty} x ${name}` : '';
    })
    .filter(Boolean);
  if (parts.length) return parts.join(', ').slice(0, 400);
  const product = String(invoice.product_name || '').trim();
  return product ? product.slice(0, 400) : '';
}

// Builds the support page link for this invoice (verify -> report -> Live Audio Call).
export function supportPageUrl(env, invoiceId) {
  const base = String(env?.SUPPORT_CALL_URL || env?.SUPPORT_REPORT_URL || SUPPORT_PAGE_DEFAULT).trim();
  const id = String(invoiceId || '').trim();
  if (!id) return base;
  const join = base.includes('?') ? '&' : '?';
  return `${base}${join}invoice_id=${encodeURIComponent(id)}`;
}

async function readContact(env, clientId) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const id = String(clientId || '').trim();
  if (!kv || typeof kv.get !== 'function' || !id) return {};
  try {
    const raw = await kv.get(`client:${id}:contact`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// `brand` is the normalized brand record from shared/brandStore.js (name, hostname,
// clientId, raw). `settings` may be passed explicitly; otherwise the brand raw is used.
export async function sendOrderNotification(env, {
  invoice = {},
  brand = {},
  courier = null,
  settings = null,
  digitalAccessUrl = '',
  from = '',
} = {}) {
  const switches = normalizeOrderNotificationSwitches(settings || brand?.raw || {});
  if (!switches.order_notification_email && !switches.order_notification_telegram) {
    return { skipped: true, reason: 'switches_off' };
  }

  const brandName = String(brand?.name || '').trim();
  const hostname = String(brand?.hostname || '').trim();
  const invoiceId = String(invoice?.invoice_no || invoice?.order_id || '').trim();
  const productType = String(invoice?.product_type || '').trim().toLowerCase();
  const orderSummary = buildOrderSummary(invoice);
  const reportUrl = supportPageUrl(env, invoiceId);
  const callUrl = reportUrl;
  const accessUrl = String(
    digitalAccessUrl
    || invoice?.delivery?.drive_url
    || invoice?.links?.google_drive_link
    || invoice?.drive_url
    || '',
  ).trim();

  const payload = {
    brandName,
    hostname,
    invoiceId,
    orderSummary,
    productType,
    courier: courier && courier.tracking_code
      ? { provider: courier.provider, tracking_code: courier.tracking_code, tracking_url: courier.tracking_url || '', consignment_id: courier.consignment_id || '' }
      : null,
    digitalAccessUrl: accessUrl,
    reportUrl,
    callUrl,
    totalAmount: Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount ?? 0) || 0,
    currency: invoice?.currency || 'BDT',
  };

  const results = { email: null, telegram: null };

  if (switches.order_notification_email) {
    const to = String(invoice?.customer_email || '').trim();
    // ORDER receipts never go out as `auth@` (that mailbox is OTP only). The caller
    // (order-notify-queue) passes `payments@socialagent.site`; a missing value falls back
    // to the payments default, never to `EMAIL_FROM` (which is the OTP sender).
    const sender = String(
      from || env?.ORDER_NOTIFY_EMAIL_FROM || ORDER_NOTIFY_DEFAULT_FROM,
    ).trim() || ORDER_NOTIFY_DEFAULT_FROM;
    if (to && env?.EMAIL && typeof env.EMAIL.send === 'function') {
      const message = buildOrderNotificationEmail(payload);
      try {
        await env.EMAIL.send({
          from: { email: sender, name: brandName || 'Social Agent' },
          to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        results.email = { ok: true, to };
      } catch (error) {
        results.email = { ok: false, error: String(error?.message || error).slice(0, 160) };
      }
    } else {
      results.email = { ok: false, error: to ? 'email_binding_missing' : 'no_customer_email' };
    }
  }

  if (switches.order_notification_telegram) {
    const contact = await readContact(env, brand?.clientId);
    const target = resolveAlertTarget(contact, env);
    if (target.channel === 'telegram' && target.chat_id) {
      const text = buildOrderNotificationTelegram(payload);
      const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text });
      results.telegram = { ok: sent.ok === true };
    } else {
      results.telegram = { ok: false, error: 'no_telegram_target' };
    }
  }

  return results;
}

export default {
  ORDER_NOTIFY_DEFAULT_FROM,
  normalizeOrderNotificationSwitches,
  buildOrderSummary,
  supportPageUrl,
  sendOrderNotification,
};
