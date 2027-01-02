// Customer order notification (WhatsApp via Baileys, Email, Telegram), controlled by:
//   - `whatsapp_notifications_enabled` (independent from `whatsapp_social_agent_enabled`)
//   - `order_notification_email`
//   - `order_notification_telegram`
//   - `routing_strategy` (`whatsapp_first` | `email_first` | `telegram_first` | `send_all`)
//   - optional `channel_priority` ordered array (`['whatsapp', 'email', 'telegram']`)
//
// In fallback modes, channels are tried in order and delivery stops after the first
// successful customer notification. In `send_all`, every enabled channel with an
// identifier is attempted. Merchant alert Telegram copy stays strictly separate from
// `invoice.customer_telegram_chat_id`.
//
// Never throws: a notification failure must never roll back a confirmed payment or order.

import {
  buildOrderNotificationEmail,
  buildOrderNotificationTelegram,
  escHtml,
} from './emailTemplates.js';
import { resolveAlertTarget, sendTelegramAlert } from './alertTarget.js';
import { AI_ACTIONS, signedAiHeaders } from './aiSignature.js';
import { isNonShippableOrder } from './canonicalSchema.js';
import { checkServiceActive } from './serviceAccess.js';

export const SUPPORT_PAGE_DEFAULT = 'https://socialagent.site/api/support-call/page';
// Customer ORDER receipts are sent from the payments mailbox. OTP mail keeps
// `auth@socialagent.site` / `no-reply@` and billing keeps `billing@socialagent.site`.
export const ORDER_NOTIFY_DEFAULT_FROM = 'payments@socialagent.site';
export const SUPPORTED_NOTIFY_CHANNELS = Object.freeze(['whatsapp', 'email', 'telegram']);
export const CREDIT_GATED_NOTIFY_CHANNELS = Object.freeze(['whatsapp', 'whatsapp_baileys', 'email', 'telegram', 'messenger', 'instagram']);
export const ROUTING_STRATEGIES = Object.freeze(['whatsapp_first', 'email_first', 'telegram_first', 'send_all']);

// Atomically deducts 1 notification credit for paid-credit channels (WhatsApp,
// Email, Telegram, Messenger, Instagram DM). Blocks cleanly when balance is 0.
export async function consumeNotificationCredit(env, brandCode, channel = '', { requireCredits = true } = {}) {
  const ch = String(channel || '').trim().toLowerCase();
  if (!CREDIT_GATED_NOTIFY_CHANNELS.includes(ch)) {
    return { ok: true, charged: false, skipped: true, reason: 'channel_free' };
  }
  const code = String(brandCode || '').trim();
  const namespace = env?.AI_CREDITS_DO;
  if (!namespace || typeof namespace.idFromName !== 'function' || !code) {
    if (requireCredits) {
      return { ok: false, charged: false, error: 'credits_unavailable' };
    }
    return { ok: true, charged: false, skipped: true, reason: 'credits_binding_absent' };
  }
  try {
    const stub = namespace.get(namespace.idFromName(`credits:${code}`));
    const response = await stub.fetch(new Request(`https://ai-credits/consume?brand=${encodeURIComponent(code)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brand_unique_code: code, reason: `notify:${ch}` }),
    }));
    const data = await response.json().catch(() => null);
    if (!data || data.ok !== true) {
      return {
        ok: false,
        charged: false,
        error: data?.error || 'insufficient_credits',
        credits: Number(data?.view?.credits ?? data?.record?.credits ?? 0),
      };
    }
    return {
      ok: true,
      charged: true,
      credits: Number(data?.view?.credits ?? data?.record?.credits ?? 0),
    };
  } catch {
    return { ok: false, charged: false, error: 'credits_unavailable' };
  }
}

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

export function normalizeChannelPriority(input, fallback = SUPPORTED_NOTIFY_CHANNELS) {
  const out = [];
  const list = Array.isArray(input) ? input : [];
  for (const item of list) {
    const ch = String(item || '').trim().toLowerCase();
    if (SUPPORTED_NOTIFY_CHANNELS.includes(ch) && !out.includes(ch)) out.push(ch);
  }
  for (const ch of fallback) {
    if (SUPPORTED_NOTIFY_CHANNELS.includes(ch) && !out.includes(ch)) out.push(ch);
  }
  return out;
}

export function resolveChannelPriority(settings = {}) {
  const raw = settings && typeof settings === 'object' ? settings : {};
  const strategy = String(raw.routing_strategy || '').trim().toLowerCase();
  if (strategy === 'send_all' || truthy(raw.send_all_channels)) {
    return {
      mode: 'send_all',
      strategy: 'send_all',
      order: normalizeChannelPriority(raw.channel_priority, ['whatsapp', 'email', 'telegram']),
    };
  }
  if (strategy === 'whatsapp_first') {
    return {
      mode: 'fallback',
      strategy: 'whatsapp_first',
      order: normalizeChannelPriority(raw.channel_priority, ['whatsapp', 'email', 'telegram']),
    };
  }
  if (strategy === 'email_first') {
    return {
      mode: 'fallback',
      strategy: 'email_first',
      order: normalizeChannelPriority(raw.channel_priority, ['email', 'whatsapp', 'telegram']),
    };
  }
  if (strategy === 'telegram_first') {
    return {
      mode: 'fallback',
      strategy: 'telegram_first',
      order: normalizeChannelPriority(raw.channel_priority, ['telegram', 'email', 'whatsapp']),
    };
  }
  if (Array.isArray(raw.channel_priority) && raw.channel_priority.length > 0) {
    return {
      mode: 'fallback',
      strategy: 'custom',
      order: normalizeChannelPriority(raw.channel_priority, ['whatsapp', 'email', 'telegram']),
    };
  }
  // Legacy records with no routing_strategy keep send-all so merchant copy is never dropped.
  return {
    mode: 'send_all',
    strategy: 'send_all',
    order: ['whatsapp', 'email', 'telegram'],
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

// Safe variable substitution for custom email HTML and WhatsApp/Telegram templates.
export function renderNotificationTemplate(template, vars = {}, { html = false } = {}) {
  const raw = String(template || '');
  if (!raw) return '';
  return raw.replace(/\{([a-z0-9_]+)\}/gi, (match, key) => {
    const k = String(key || '').toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(vars, k)) return match;
    const val = String(vars[k] ?? '');
    return html ? escHtml(val) : val;
  });
}

function buildTemplateVars(invoice, payload) {
  const amount = `${payload.currency} ${payload.totalAmount}`;
  const due = Number(invoice?.cod_due) || 0;
  return {
    customer_name: String(invoice?.customer_name || 'Customer').trim(),
    brand_name: payload.brandName || 'Social Agent',
    invoice_id: payload.invoiceId,
    order_summary: payload.orderSummary,
    amount,
    trx_id: String(invoice?.trx_id || invoice?.transaction_id || '').trim(),
    due_amount: due > 0 ? `${payload.currency} ${due}` : '0',
    courier_name: payload.courier?.provider || '',
    tracking_code: payload.courier?.tracking_code || '',
    tracking_url: payload.courier?.tracking_url || '',
    download_url: payload.digitalAccessUrl || '',
    report_url: payload.reportUrl || '',
  };
}

function pickTemplateText(settings = {}, productType = '', payload = {}, vars = {}, invoice = {}) {
  const templates = settings?.templates && typeof settings.templates === 'object' ? settings.templates : {};
  const isDigital = isNonShippableOrder({ ...invoice, product_type: productType });
  const due = Number(invoice?.cod_due) || 0;
  const custom = isDigital
    ? templates.digital_delivery
    : (due > 0 && !vars.trx_id ? templates.order_created : templates.payment_success);
  if (custom && String(custom).trim()) {
    return renderNotificationTemplate(custom, vars, { html: false }).trim();
  }
  return buildOrderNotificationTelegram(payload);
}

/**
 * Sends a WhatsApp order notification through the existing HMAC-signed
 * `POST /internal/baileys/send` endpoint on `baileys-bridge-worker`.
 * Always passes `flush_now: false` so Baileys' 1.5–2.5s pacing queue runs safely.
 */
export async function sendWhatsAppOrderNotification(env, { brandCode = '', to = '', message = '' } = {}) {
  const bridge = env?.BAILEYS_BRIDGE_WORKER;
  const secret = String(env?.HMAC_SECRET || '');
  const brand = String(brandCode || '').trim();
  const recipient = String(to || '').trim();
  const body = String(message || '').trim();
  if (!recipient) return { ok: false, error: 'no_customer_phone' };
  if (!body) return { ok: false, error: 'empty_message' };
  if (!bridge || typeof bridge.fetch !== 'function') return { ok: false, error: 'baileys_bridge_unavailable' };
  if (secret.length < 32 || !brand) return { ok: false, error: 'baileys_signing_unavailable' };

  const payload = JSON.stringify({
    brand_code: brand,
    to: recipient,
    message: body,
    flush_now: false,
  });
  const headers = await signedAiHeaders(secret, {
    action: AI_ACTIONS.BAILEYS_SEND,
    brand,
    body: payload,
  });
  try {
    const response = await bridge.fetch(new Request('https://baileys-bridge-worker/internal/baileys/send', {
      method: 'POST',
      headers,
      body: payload,
    }));
    if (!response.ok) return { ok: false, status: response.status, error: 'baileys_send_failed' };
    return { ok: true, status: response.status, to: recipient };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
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
// clientId, brandUniqueCode, raw). `settings` may be passed explicitly; otherwise `brand.raw` is used.
export async function sendOrderNotification(env, {
  invoice = {},
  brand = {},
  courier = null,
  settings = null,
  digitalAccessUrl = '',
  from = '',
  requireCredits = true,
} = {}) {
  const source = settings || brand?.raw || {};
  const switches = normalizeOrderNotificationSwitches(source);
  const whatsappEnabled = truthy(source.whatsapp_notifications_enabled);

  if (!switches.order_notification_email && !switches.order_notification_telegram && !whatsappEnabled) {
    return { skipped: true, reason: 'switches_off' };
  }

  const brandName = String(brand?.name || '').trim();
  const brandCode = String(brand?.brandUniqueCode || brand?.brand_unique_code || invoice?.brand_unique_code || '').trim();
  const hostname = String(brand?.hostname || '').trim();
  const invoiceId = String(invoice?.invoice_no || invoice?.order_id || '').trim();
  const productType = String(invoice?.product_type || '').trim().toLowerCase();
  const orderSummary = buildOrderSummary(invoice);
  const reportUrl = supportPageUrl(env, invoiceId);
  const callUrl = reportUrl;
  const isDigital = isNonShippableOrder(invoice);
  const accessUrl = isDigital
    ? String(
      digitalAccessUrl
      || invoice?.delivery?.drive_url
      || invoice?.links?.google_drive_link
      || invoice?.drive_url
      || '',
    ).trim()
    : '';
  const hasCourierData = !isDigital && courier && (courier.tracking_code || courier.consignment_id || courier.tracking_url);

  const payload = {
    brandName,
    hostname,
    invoiceId,
    orderSummary,
    productType,
    courier: hasCourierData
      ? {
        provider: courier.provider,
        tracking_code: courier.tracking_code || courier.consignment_id || '',
        tracking_url: courier.tracking_url || '',
        consignment_id: courier.consignment_id || '',
      }
      : null,
    digitalAccessUrl: accessUrl,
    reportUrl,
    callUrl,
    totalAmount: Number(invoice?.paid_amount ?? invoice?.total_amount ?? invoice?.payable_amount ?? 0) || 0,
    currency: invoice?.currency || 'BDT',
  };

  const vars = buildTemplateVars(invoice, payload);
  const routing = resolveChannelPriority(source);
  const notifyAccess = (whatsappEnabled || switches.order_notification_email || switches.order_notification_telegram)
    ? await checkServiceActive(env, {
      serviceId: 'notifications',
      clientId: String(brand?.clientId || '').trim(),
    })
    : { ok: true, allowed: true, state: 'active', reason: 'switches_off', http_status: 200 };
  const customerPhone = String(invoice?.customer_phone || '').trim();
  const customerEmail = String(invoice?.customer_email || '').trim();
  // Strictly separate from merchant alert_telegram_chat_id.
  const customerChatId = String(invoice?.customer_telegram_chat_id || '').trim();

  const results = {
    email: null,
    telegram: null,
    whatsapp: null,
    strategy: routing.strategy,
    order: routing.order,
    ...(notifyAccess.allowed ? {} : {
      notifications_blocked: true,
      notifications_reason: notifyAccess.reason,
      notifications_http_status: notifyAccess.http_status,
      notifications_state: notifyAccess.state,
    }),
  };

  const attemptEmail = async () => {
    if (!notifyAccess.allowed) {
      return {
        ok: false,
        skipped: true,
        reason: notifyAccess.reason,
        http_status: notifyAccess.http_status,
        state: notifyAccess.state,
      };
    }
    // ORDER receipts never go out as `auth@` (that mailbox is OTP only).
    const sender = String(
      from || env?.ORDER_NOTIFY_EMAIL_FROM || ORDER_NOTIFY_DEFAULT_FROM,
    ).trim() || ORDER_NOTIFY_DEFAULT_FROM;
    if (!customerEmail) return { ok: false, error: 'no_customer_email' };
    if (!env?.EMAIL || typeof env.EMAIL.send !== 'function') return { ok: false, error: 'email_binding_missing' };
    const credit = await consumeNotificationCredit(env, brandCode, 'email', { requireCredits });
    if (!credit.ok) return { ok: false, error: credit.error, credits: credit.credits };
    const defaultMsg = buildOrderNotificationEmail(payload);
    const subject = String(source.email_subject || '').trim() || defaultMsg.subject;
    const customHtml = String(source.email_html_body || '').trim();
    const html = customHtml
      ? renderNotificationTemplate(customHtml, vars, { html: true })
      : defaultMsg.html;
    try {
      await env.EMAIL.send({
        from: { email: sender, name: brandName || 'Social Agent' },
        to: customerEmail,
        subject,
        text: defaultMsg.text,
        html,
      });
      return {
        ok: true,
        to: customerEmail,
        ...(credit.charged ? { credit_charged: true, credits_remaining: credit.credits } : {}),
      };
    } catch (error) {
      return { ok: false, error: String(error?.message || error).slice(0, 160) };
    }
  };

  const attemptWhatsApp = async () => {
    if (!notifyAccess.allowed) {
      return {
        ok: false,
        skipped: true,
        reason: notifyAccess.reason,
        http_status: notifyAccess.http_status,
        state: notifyAccess.state,
      };
    }
    if (!customerPhone) return { ok: false, error: 'no_customer_phone' };
    const credit = await consumeNotificationCredit(env, brandCode, 'whatsapp', { requireCredits });
    if (!credit.ok) return { ok: false, error: credit.error, credits: credit.credits };
    const text = pickTemplateText(source, productType, payload, vars, invoice);
    const sent = await sendWhatsAppOrderNotification(env, {
      brandCode,
      to: customerPhone,
      message: text,
    });
    return credit.charged ? { ...sent, credit_charged: true, credits_remaining: credit.credits } : sent;
  };

  const attemptTelegramCustomerOrMerchant = async () => {
    if (!notifyAccess.allowed) {
      return {
        ok: false,
        skipped: true,
        reason: notifyAccess.reason,
        http_status: notifyAccess.http_status,
        state: notifyAccess.state,
      };
    }
    const text = pickTemplateText(source, productType, payload, vars, invoice);
    if (customerChatId) {
      const credit = await consumeNotificationCredit(env, brandCode, 'telegram', { requireCredits });
      if (!credit.ok) return { ok: false, error: credit.error, credits: credit.credits, target: 'customer' };
      const sent = await sendTelegramAlert(env, { chatId: customerChatId, text });
      return {
        ok: sent.ok === true,
        target: 'customer',
        ...(credit.charged ? { credit_charged: true, credits_remaining: credit.credits } : {}),
      };
    }
    // Back-compat: if no customer_telegram_chat_id was supplied, send to merchant alert chat.
    const contact = await readContact(env, brand?.clientId);
    const target = resolveAlertTarget(contact, env);
    if (target.channel === 'telegram' && target.chat_id) {
      const credit = await consumeNotificationCredit(env, brandCode, 'telegram', { requireCredits });
      if (!credit.ok) return { ok: false, error: credit.error, credits: credit.credits, target: 'merchant' };
      const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text });
      return {
        ok: sent.ok === true,
        target: 'merchant',
        ...(credit.charged ? { credit_charged: true, credits_remaining: credit.credits } : {}),
      };
    }
    return { ok: false, error: 'no_telegram_target' };
  };

  let firstCustomerDelivered = false;
  for (const ch of routing.order) {
    if (routing.mode === 'fallback' && firstCustomerDelivered) break;
    if (ch === 'whatsapp' && whatsappEnabled) {
      results.whatsapp = await attemptWhatsApp();
      if (results.whatsapp?.ok) firstCustomerDelivered = true;
    } else if (ch === 'email' && switches.order_notification_email) {
      results.email = await attemptEmail();
      if (results.email?.ok) firstCustomerDelivered = true;
    } else if (ch === 'telegram' && switches.order_notification_telegram) {
      results.telegram = await attemptTelegramCustomerOrMerchant();
      if (results.telegram?.ok) firstCustomerDelivered = true;
    }
  }

  return results;
}

export default {
  ORDER_NOTIFY_DEFAULT_FROM,
  SUPPORTED_NOTIFY_CHANNELS,
  CREDIT_GATED_NOTIFY_CHANNELS,
  ROUTING_STRATEGIES,
  normalizeOrderNotificationSwitches,
  normalizeChannelPriority,
  resolveChannelPriority,
  renderNotificationTemplate,
  buildOrderSummary,
  supportPageUrl,
  consumeNotificationCredit,
  sendWhatsAppOrderNotification,
  sendOrderNotification,
};
