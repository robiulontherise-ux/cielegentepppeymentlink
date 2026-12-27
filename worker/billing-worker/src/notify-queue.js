// `billing-notify-queue` — platform billing activation notifications (ALWAYS ON).
//
// A verified plan payment (platform Bangla-QR SMS match / signed Pay button / Rizon &
// RedotPay email webhook) enqueues ONE `billing_activation` job here. The HTML receipt
// (billing@socialagent.site) + the Telegram receipt (when the client connected the Alert
// Bot) are then sent by the queue consumer, so a slow mail API can never block or undo a
// confirmed payment.
//
//   Queue  billing-notify-queue   max_concurrency 5 · max_retries 3
//   DLQ    notify-dlq             every failed notification job is kept there
//   From   billing@socialagent.site (ALERT_EMAIL_FROM, falls back to the constant below)
//
// The message body carries only the invoice summary + service names. No token, no Neon
// URL and no client secret is ever put on the queue.

import { normalizeAlertEmail, resolveAlertTarget, sendTelegramAlert } from '../../shared/alertTarget.js';
import { buildBillingActivationEmail, buildBillingActivationTelegram } from '../../shared/emailTemplates.js';

export const BILLING_NOTIFY_QUEUE = 'billing-notify-queue';
export const BILLING_NOTIFY_DLQ = 'notify-dlq';
export const BILLING_NOTIFY_MAX_CONCURRENCY = 5;
export const BILLING_NOTIFY_MAX_RETRIES = 3;
export const BILLING_NOTIFY_EMAIL_FROM = 'billing@socialagent.site';
export const BILLING_DASHBOARD_URL = 'https://socialagent.site/dashboard';

function text(value, max = 200) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function money(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

// Plan invoices only: an EdTech top-up or an AI-credit pack is not a service activation.
export function isPlanInvoice(invoice) {
  const kind = text(invoice?.kind, 40).toLowerCase();
  return Boolean(invoice) && kind !== 'edtech_topup' && kind !== 'ai_credits';
}

// The exact service rows shown in the receipt (item name + own 30-day expiry).
export function activationServices(invoice, { enabled = [], periodDays = 30 } = {}) {
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const fromItems = items
    .map((item) => ({
      name: text(item?.name || item?.service_id || item?.id, 120),
      period_days: Number(item?.days) || Number(periodDays) || 30,
      expires_at: text(item?.expires_at, 40),
    }))
    .filter((entry) => entry.name);
  if (fromItems.length) return fromItems;
  return (Array.isArray(enabled) ? enabled : [])
    .map((id) => ({ name: text(id, 120), period_days: Number(periodDays) || 30, expires_at: '' }))
    .filter((entry) => entry.name);
}

export function buildBillingActivationJob(invoice, { enabled = [], periodDays = 30 } = {}) {
  const days = Number(periodDays) || 30;
  return {
    type: 'billing_activation',
    client_id: text(invoice?.client_id, 80),
    invoice_no: text(invoice?.invoice_no, 80),
    kind: text(invoice?.kind, 40) || 'plan',
    amount: money(invoice?.paid_amount ?? invoice?.amount),
    currency: text(invoice?.currency, 8) || 'BDT',
    period_days: days,
    services: activationServices(invoice, { enabled, periodDays: days }),
    enabled: (Array.isArray(enabled) ? enabled : []).map((id) => text(id, 60)).filter(Boolean),
    brand_name: 'Social Agent',
    hostname: 'socialagent.site',
    dashboard_url: BILLING_DASHBOARD_URL,
    queued_at: new Date().toISOString(),
  };
}

async function readContact(env, clientId) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const id = text(clientId, 80);
  if (!kv || typeof kv.get !== 'function' || !id) return {};
  try {
    const raw = await kv.get(`client:${id}:contact`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}


// Sends the HTML receipt + the Telegram receipt. Never throws: the caller decides whether
// the message is acked or retried (3 attempts, then notify-dlq).
export async function sendBillingActivationNotification(env, job = {}) {
  const services = Array.isArray(job.services) ? job.services : [];
  const days = Number(job.period_days) || 30;
  const amount = money(job.amount);
  const currency = text(job.currency, 8) || 'BDT';
  const invoiceId = text(job.invoice_no, 80);
  const brandName = text(job.brand_name, 80) || 'Social Agent';
  const hostname = text(job.hostname, 253) || 'socialagent.site';
  const dashboardUrl = text(job.dashboard_url, 300) || BILLING_DASHBOARD_URL;

  const contact = await readContact(env, job.client_id);
  const target = resolveAlertTarget(contact, env);
  const email = target.email || normalizeAlertEmail(contact.email);
  const from = text(env?.ALERT_EMAIL_FROM, 200) || BILLING_NOTIFY_EMAIL_FROM;
  const results = { email: null, telegram: null, invoice_no: invoiceId };

  const receipt = buildBillingActivationEmail({
    brandName,
    hostname,
    services,
    invoiceId,
    amount,
    currency,
    periodDays: days,
    dashboardUrl,
  });

  if (email && env?.EMAIL && typeof env.EMAIL.send === 'function') {
    try {
      await env.EMAIL.send({
        from: { email: from, name: 'Social Agent Billing' },
        to: email,
        subject: receipt.subject,
        text: receipt.text,
        html: receipt.html,
      });
      results.email = { ok: true, to: email };
    } catch (error) {
      results.email = { ok: false, error: String(error?.message || error).slice(0, 160) };
    }
  } else {
    results.email = { ok: false, error: email ? 'email_binding_missing' : 'no_client_email' };
  }

  if (target.channel === 'telegram' && target.chat_id) {
    const tgText = buildBillingActivationTelegram({
      brandName,
      services,
      invoiceId,
      amount,
      currency,
      periodDays: days,
      dashboardUrl,
    });
    const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text: tgText });
    results.telegram = { ok: sent.ok === true, tier: target.tier };
  } else {
    results.telegram = { ok: false, error: 'no_telegram_target' };
  }

  return results;
}


// Called from the payment paths. Prefers the queue (always ON for platform billing) and
// falls back to an inline send when the binding is absent (local `wrangler dev`), so a
// receipt is never silently lost.
export async function enqueueBillingActivation(env, invoice, { enabled = [], periodDays } = {}) {
  if (!isPlanInvoice(invoice)) return { skipped: true, reason: 'not_plan_invoice' };
  const job = buildBillingActivationJob(invoice, {
    enabled,
    periodDays: Number(periodDays) || Number(env?.SERVICE_PERIOD_DAYS) || 30,
  });
  const queue = env?.BILLING_NOTIFY_QUEUE;
  if (queue && typeof queue.send === 'function') {
    try {
      await queue.send(job);
      return { queued: true, queue: BILLING_NOTIFY_QUEUE, invoice_no: job.invoice_no };
    } catch {
      // Queue hiccup: send it inline so the client still gets the receipt.
    }
  }
  return sendBillingActivationNotification(env, job);
}

export async function handleBillingNotifyQueue(batch, env) {
  for (const message of batch.messages) {
    const job = message.body || {};
    try {
      if (job.type !== 'billing_activation') {
        message.ack();
        continue;
      }
      const result = await sendBillingActivationNotification(env, job);
      const delivered = result?.email?.ok === true || result?.telegram?.ok === true;
      // A delivery attempt that reached nobody is retried (max_retries 3) and finally
      // lands in `notify-dlq` for the platform owner.
      if (delivered) message.ack();
      else message.retry();
    } catch {
      message.retry();
    }
  }
}

export default {
  BILLING_NOTIFY_QUEUE,
  BILLING_NOTIFY_DLQ,
  BILLING_NOTIFY_MAX_CONCURRENCY,
  BILLING_NOTIFY_MAX_RETRIES,
  BILLING_NOTIFY_EMAIL_FROM,
  isPlanInvoice,
  activationServices,
  buildBillingActivationJob,
  sendBillingActivationNotification,
  enqueueBillingActivation,
  handleBillingNotifyQueue,
};
