// Paid-order fulfillment for checkoutworker.
//
// Runs exactly once per invoice (guarded by `fulfilled_at`):
//   1. No-Code hook  — require_login === true: forward the customer's own JWT to
//      authworker POST /api/auth/nc/orders/record so `orders_list` / `access_list`
//      in NoCodeAuthObject are updated. No INTERNAL_AUTH_SECRET is introduced.
//   2. Signed webhook — HMAC-SHA256 JSON POST to the paylink's `webhook_url`.
//   3. Digital delivery — Telegram one-time invite (`member_limit: 1`) and/or Drive URL.
//   4. Auto courier — partial_cod / prepaid orders are booked when the per-type switch is
//      ON; otherwise the invoice is marked `pending_courier` for the 1-click button.
//
// A fulfillment failure never rolls back a confirmed payment.

import { currentTimestamp, hmacSha256Hex } from '../../shared/checkoutSignature.js';
import { readBrandRecord } from '../../shared/brandStore.js';
import { readBrandWebhook, validateWebhookUrl } from '../../shared/webhookUrl.js';
import { saveInvoice } from './invoice.js';
import { pushCustomerOrder } from './customer-order.js';
import { maybeAutoBookCourier, PENDING_COURIER as PENDING_COURIER_FALLBACK } from './courier-auto.js';
import { isStrictPhysicalOrder } from '../../shared/courierAuto.js';
import { isDigitalOrder } from './product.js';
// Customer order notification now goes through `order-notify-queue` (DLQ `notify-dlq`) so a
// slow mail API can never delay a paid order. The inline send is only the dev fallback.
import { enqueueOrderNotification, enqueueSocialPaidConfirm } from './order-notify-queue.js';

export function buildWebhookPayload(invoice) {
  return {
    invoice_no: invoice.invoice_no,
    status: 'paid',
    amount: Number(invoice.paid_amount ?? invoice.payable_amount ?? 0),
    ref: invoice.ref || '',
    customer_email: invoice.customer_email || '',
    customer_phone: invoice.customer_phone || '',
    product_name: invoice.product_name || '',
    brand_unique_code: invoice.brand_unique_code,
    order_id: invoice.order_id || invoice.invoice_no,
    currency: invoice.currency || '',
    paid_at: invoice.paid_at || new Date().toISOString(),
  };
}

export function webhookSigningText({ invoice_no, status, amount, ref, ts }) {
  return `${invoice_no}|${status}|${amount}|${ref}|${ts}`;
}

export const WEBHOOK_MAX_ATTEMPTS = 3;
export const WEBHOOK_RETRY_DELAY_MS = 2000;
export const WEBHOOK_TIMEOUT_MS = 5000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A transient failure is worth another try; a 4xx (except 429) is not.
export function isRetryableWebhookStatus(status) {
  const code = Number(status) || 0;
  if (code === 0) return true; // network error / abort / DNS
  if (code === 429) return true; // rate limited
  return code >= 500;
}

async function postJsonOnce(url, body, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

// Merchant webhook delivery: up to 3 attempts, 2s apart, only for transient failures
// (network error / 429 / 5xx). The 5s abort and the HMAC headers are unchanged, and a
// plain 4xx is never retried.
async function postJson(url, body, headers = {}) {
  let last = { ok: false, status: 0, error: 'not_attempted' };
  for (let attempt = 1; attempt <= WEBHOOK_MAX_ATTEMPTS; attempt += 1) {
    last = await postJsonOnce(url, body, headers);
    if (last.ok || !isRetryableWebhookStatus(last.status)) {
      return { ...last, attempts: attempt };
    }
    if (attempt < WEBHOOK_MAX_ATTEMPTS) await sleep(WEBHOOK_RETRY_DELAY_MS);
  }
  return { ...last, attempts: WEBHOOK_MAX_ATTEMPTS };
}

export async function sendSignedWebhook(env, invoice) {
  const brand = await readBrandRecord(env, invoice?.brand_unique_code);
  let targetUrl = String(invoice?.webhook_url || '').trim();
  let savedWebhook = null;
  if (!targetUrl) {
    savedWebhook = await readBrandWebhook(env, {
      clientId: brand.clientId || '',
      brandId: String(brand.raw?.brand_id || brand.raw?.id || '').trim(),
      brandCode: invoice?.brand_unique_code || '',
    });
    if (savedWebhook && savedWebhook.enabled !== false && savedWebhook.payload_url) {
      targetUrl = String(savedWebhook.payload_url).trim();
    }
  }
  if (!targetUrl) return { skipped: true, reason: 'no_webhook_url' };

  const checkedUrl = validateWebhookUrl(targetUrl);
  if (!checkedUrl.ok) return { skipped: true, reason: checkedUrl.error };

  const secret = (savedWebhook?.webhook_secret && String(savedWebhook.webhook_secret).trim())
    || brand.webhookSecret
    || env?.HMAC_SECRET
    || '';
  if (!secret) return { skipped: true, reason: 'no_webhook_secret' };

  const payload = buildWebhookPayload(invoice);
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    webhookSigningText({
      invoice_no: payload.invoice_no,
      status: payload.status,
      amount: payload.amount,
      ref: payload.ref,
      ts,
    }),
  );
  const result = await postJson(
    checkedUrl.url,
    { ...payload, signature, timestamp: ts },
    { 'x-sa-signature': signature, 'x-sa-timestamp': ts, 'x-sa-event': 'checkout.paid' },
  );
  return { ...result, signature, timestamp: ts, source: savedWebhook ? 'brand_settings' : 'invoice' };
}

export async function runNoCodeHook(env, invoice) {
  return pushCustomerOrder(env, invoice, invoice?.customer_token || '');
}

export async function deliverDigital(env, invoice) {
  const emptyDelivery = { drive_url: '', telegram_invite_link: '' };
  if (!isDigitalOrder(invoice)) {
    return { skipped: true, reason: 'physical_order', ...emptyDelivery };
  }
  if (invoice?.status !== 'paid') {
    return { skipped: true, reason: 'not_paid', ...emptyDelivery };
  }
  const delivery = {
    drive_url: invoice.drive_url || invoice?.links?.google_drive_link || '',
    telegram_invite_link: '',
  };
  const chatId = String(invoice.telegram_chat_id || '').trim();
  // The EdTech group bot is a DIFFERENT secret from authworker's TELEGRAM_AUTH_BOT_TOKEN.
  const botToken = String(env?.TELEGRAM_GROUP_BOT_TOKEN || env?.TELEGRAM_BOT_TOKEN || '').trim();
  if (!chatId) return { skipped: true, reason: 'no_telegram_chat_id', ...delivery };
  if (!botToken) return { skipped: true, reason: 'telegram_group_bot_token_missing', ...delivery };

  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/createChatInviteLink`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        member_limit: 1,
        name: `order-${String(invoice.invoice_no || '').slice(0, 24)}`,
      }),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.ok) return { ...delivery, ok: false, status: response.status };
    return { ...delivery, ok: true, telegram_invite_link: json.result?.invite_link || '' };
  } catch (error) {
    return { ...delivery, ok: false, error: String(error?.message || error) };
  }
}

export async function runFulfillment(env, invoice) {
  if (!invoice?.invoice_no) return { skipped: true, reason: 'missing_invoice' };
  if (invoice.fulfilled_at) return { skipped: true, reason: 'already_fulfilled' };

  const isDigital = isDigitalOrder(invoice);
  const canAutoCourier = !isDigital && isStrictPhysicalOrder(invoice);
  const digitalAllowed = isDigital && invoice.status === 'paid';
  const [noCode, webhook, delivery, courier] = await Promise.all([
    runNoCodeHook(env, invoice),
    sendSignedWebhook(env, invoice),
    digitalAllowed
      ? deliverDigital(env, invoice)
      : Promise.resolve({ skipped: true, reason: isDigital ? 'not_paid' : 'physical_order', drive_url: '', telegram_invite_link: '' }),
    canAutoCourier
      ? maybeAutoBookCourier(env, invoice)
      : Promise.resolve({ status: 'skipped', skipped: true, reason: 'product_type_not_shippable', switch: '' }),
  ]);

  // Customer order notification (only when the merchant switched it ON). Queued on
  // `order-notify-queue` with the real courier tracking from the booking above, or the
  // digital access link (strictly for paid digital/EdTech orders); the consumer sends the email + Telegram copy.
  let notification = { skipped: true, reason: 'not_attempted' };
  try {
    const brand = await readBrandRecord(env, invoice.brand_unique_code);
    notification = await enqueueOrderNotification(env, {
      invoice,
      brand,
      courier: canAutoCourier ? courier : null,
      digitalAccessUrl: digitalAllowed ? (delivery?.drive_url || delivery?.telegram_invite_link || '') : '',
    });
  } catch (error) {
    notification = { skipped: true, reason: 'notification_failed', error: String(error?.message || error).slice(0, 160) };
  }

  // Social invoice -> "payment received" reply into the SAME customer chat
  // (`order-notify-queue`, max_retries 3, DLQ `notify-dlq`, idempotent per invoice_no).
  let socialConfirm = { skipped: true, reason: 'not_social_invoice' };
  try {
    const brand = await readBrandRecord(env, invoice.brand_unique_code);
    socialConfirm = await enqueueSocialPaidConfirm(env, { invoice, brand });
  } catch (error) {
    socialConfirm = { skipped: true, reason: 'social_confirm_failed', error: String(error?.message || error).slice(0, 160) };
  }

  const updated = {
    ...invoice,
    fulfillment: { no_code: noCode, webhook, delivery, notification, social_confirm: socialConfirm },
    delivery,
    courier: canAutoCourier ? courier : null,
    courier_status: canAutoCourier ? (courier?.status || PENDING_COURIER_FALLBACK) : 'not_applicable',
    order_notification: notification,
    social_paid_confirm: socialConfirm,
    fulfilled_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  try {
    await saveInvoice(env, updated);
  } catch {
    // KV hiccup: the webhook/No-Code calls already happened, do not throw.
  }
  return updated.fulfillment;
}

