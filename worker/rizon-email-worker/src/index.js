// rizon@socialagent.site — Cloudflare Email Worker (Email Routing -> this Worker).
//
// Every incoming email is checked BEFORE anything else:
//   1. sender domain must be rizon.com / *.rizon.com or redotpay.com / *.redotpay.com
//      (everything else is dropped, no billing call is made);
//   2. the body must contain a USD amount;
//   3. the `Authentication-Results` header is forwarded so billingworker can require
//      SPF + DKIM (REQUIRE_EMAIL_AUTH=true);
//   4. the webhook body is HMAC signed with the same HMAC_SECRET as billingworker.
//
// It never stores the email content and never prints a secret.

import {
  ALLOWED_SENDER_DOMAINS,
  emailBodyText,
  emailSignatureText,
  extractAmount,
  isAllowedSender,
  methodForSender,
  normalizeEmail,
  parseAuthResults,
  signEmailWebhook,
} from './core.js';
import { withSecretCompat } from '../../shared/secretCompat.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function readRaw(message) {
  try {
    if (!message?.raw) return '';
    return await new Response(message.raw).text();
  } catch {
    return '';
  }
}

function headerValue(message, name) {
  try {
    return message?.headers?.get?.(name) || '';
  } catch {
    return '';
  }
}

export async function handleEmail(message, env = {}) {
  // Secret-name compatibility: `hmac_secret` is accepted as `HMAC_SECRET` (same shim
  // as checkoutworker / apiworker / billingworker).
  env = withSecretCompat(env);
  const from = normalizeEmail(message?.from || '');
  if (!isAllowedSender(from)) {
    return { ok: false, dropped: true, reason: 'sender_domain_blocked', from };
  }
  const method = methodForSender(from);
  if (!method) {
    return { ok: false, dropped: true, reason: 'unsupported_method', from };
  }
  const raw = await readRaw(message);
  const bodyText = emailBodyText(raw);
  const subject = headerValue(message, 'subject');
  const amount = extractAmount(`${subject}\n${bodyText}`);
  if (!amount) {
    return { ok: false, dropped: true, reason: 'amount_not_found', from };
  }
  const authHeader = headerValue(message, 'authentication-results');
  const auth = parseAuthResults(authHeader);
  const secret = String(env?.PAYMENT_WEBHOOK_SECRET || env?.HMAC_SECRET || '');
  if (!secret) {
    return { ok: false, dropped: true, reason: 'webhook_secret_not_configured', from };
  }
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = await signEmailWebhook(secret, { method, from, amount, ts });
  const base = String(env?.BILLING_URL || 'https://billing.socialagent.site').replace(/\/+$/, '');
  const payload = {
    method,
    from,
    amount,
    subject: String(subject || '').slice(0, 200),
    authentication_results: String(authHeader || '').slice(0, 1000),
    spf_pass: auth.spf,
    dkim_pass: auth.dkim,
    ts,
    signature,
  };
  try {
    const response = await fetch(`${base}/internal/pay/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await response.json().catch(() => ({}));
    return { ok: response.ok && json.matched === true, status: response.status, from, method, amount, result: json };
  } catch (error) {
    return { ok: false, error: String(error?.message || error), from, method, amount };
  }
}

export default {
  async email(message, env, ctx) {
    const result = await handleEmail(message, env);
    if (!result.ok && !result.dropped) {
      console.warn('rizon email webhook failed', result.status || '', result.error || result.result?.error || '');
    }
    // The Email Worker never replies; billingworker owns the customer-facing status.
    return undefined;
  },
  async fetch(request, env) {
    env = withSecretCompat(env);
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname === '/') {
      return jsonResponse({
        ok: true,
        service: 'rizon-email-worker',
        allowed_sender_domains: ALLOWED_SENDER_DOMAINS,
        billing_url: String(env?.BILLING_URL || 'https://billing.socialagent.site'),
        configured: Boolean(env?.PAYMENT_WEBHOOK_SECRET || env?.HMAC_SECRET),
        signature_text: emailSignatureText({ method: 'rizon', from: 'no-reply@rizon.com', amount: 10.07, ts: '0' }),
      });
    }
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  },
};
