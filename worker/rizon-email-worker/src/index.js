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
import { extractToken, verifyJwt } from '../../checkout-worker/src/jwt.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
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

async function verifyPaymentEmail(message, env = {}) {
  // Secret-name compatibility: `hmac_secret` is accepted as `HMAC_SECRET` (same shim
  // as checkoutworker / apiworker / billingworker).
  env = withSecretCompat(env);
  const from = normalizeEmail(message?.from || '');
  if (!isAllowedSender(from, env)) {
    return { ok: false, dropped: true, reason: 'sender_domain_blocked', from };
  }
  const method = methodForSender(from, env);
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

// ---------- read-only payment-mail log (the verification above is untouched) ----------

const VIEW_PERMISSIONS = ['invoices.view', 'invoices.audit', 'support_calls.manage'];

function mailLogStatus(result) {
  if (result?.ok === true) return 'matched';
  if (result?.dropped === true) return 'dropped';
  if (Number(result?.status) > 0) return 'unmatched';
  return 'error';
}

async function recordPaymentMail(env, entry) {
  try {
    if (!env?.RIZON_MAIL_LOG) return;
    const stub = env.RIZON_MAIL_LOG.get(env.RIZON_MAIL_LOG.idFromName('rizon-payment-mail'));
    await stub.record({ entry });
  } catch (error) {
    // A log failure must never change or block payment verification.
    console.warn('rizon mail log failed', String(error?.message || error));
  }
}

export async function handleEmail(message, env = {}) {
  const from = normalizeEmail(message?.from || '');
  const subject = headerValue(message, 'subject');
  const receivedAt = new Date().toISOString();
  const result = await verifyPaymentEmail(message, env);
  await recordPaymentMail(env, {
    id: crypto.randomUUID(),
    received_at: receivedAt,
    sender_email: from,
    subject: String(subject || '').slice(0, 200),
    method: result.method || methodForSender(from, env),
    amount: Number(result.amount) || 0,
    status: mailLogStatus(result),
    reason: result.reason || result.result?.reason || result.error || '',
    invoice_no: result.result?.invoice_no || '',
    http_status: Number(result.status) || 0,
    trx_id: result.result?.trx_id || '',
  });
  return result;
}

// ---------- admin authorization (JWT + accessmaintainworker RBAC) ----------

async function authorizeAdmin(request, env, permissions) {
  const token = extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  if (!env?.ACCESS_WORKER || typeof env.ACCESS_WORKER.fetch !== 'function') {
    return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker binding is not configured.') };
  }
  const wanted = Array.isArray(permissions) ? permissions.filter(Boolean) : [permissions].filter(Boolean);
  const secret = String(env?.HMAC_SECRET || '');
  const ts = String(Math.floor(Date.now() / 1000));
  let email = '';
  if (env?.JWT_Secret) {
    const payload = await verifyJwt(token, env.JWT_Secret);
    if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
    email = String(payload.sub || '').trim().toLowerCase().slice(0, 200);
  }
  for (const permission of wanted) {
    const signature = secret && email
      ? await hmacSha256Hex(secret, `support-authorize|${email}|${permission}|${ts}`)
      : '';
    let data = {};
    try {
      const response = await env.ACCESS_WORKER.fetch('https://accessmaintainworker/internal/support-authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, permission, ts, signature, token }),
      });
      data = await response.json().catch(() => ({}));
      if (response.ok && data?.allowed === true) {
        return { email: data.email || email, role: data.role || null, permission };
      }
      if (response.status === 401) {
        return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
      }
    } catch {
      return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker is unreachable.') };
    }
  }
  return { error: jsonError(403, 'permission_denied', 'Your role does not include this permission.', { permission: wanted }) };
}

function mailStub(env) {
  return env.RIZON_MAIL_LOG.get(env.RIZON_MAIL_LOG.idFromName('rizon-payment-mail'));
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with',
    'access-control-allow-methods': 'GET,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

async function handleAdminMessages(request, env, url) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.RIZON_MAIL_LOG) return jsonError(503, 'mail_log_not_configured', 'The payment mail log is not configured.');
  const listed = await mailStub(env).list({ limit: Number(url.searchParams.get('limit')) || 100 });
  return jsonResponse({
    ok: true,
    messages: listed?.messages || [],
    limit: listed?.limit || 100,
    viewer: { email: auth.email, permission: auth.permission },
  });
}

async function handleAdminStats(request, env) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.RIZON_MAIL_LOG) return jsonError(503, 'mail_log_not_configured', 'The payment mail log is not configured.');
  const stats = await mailStub(env).stats();
  return jsonResponse({ ok: true, ...(stats || {}), viewer: { email: auth.email, permission: auth.permission } });
}

// ---------- router ----------

export async function handleRequest(request, env = {}) {
  env = withSecretCompat(env);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  let response;
  if (method === 'GET' && (path === '/health' || path === '/' || path === '/api/rizon-mail/health')) {
    response = jsonResponse({
      ok: true,
      service: 'rizon-email-worker',
      allowed_sender_domains: ALLOWED_SENDER_DOMAINS,
      billing_url: String(env?.BILLING_URL || 'https://billing.socialagent.site'),
      configured: Boolean(env?.PAYMENT_WEBHOOK_SECRET || env?.HMAC_SECRET),
      mail_log: Boolean(env?.RIZON_MAIL_LOG),
      access_worker: Boolean(env?.ACCESS_WORKER),
      signature_text: emailSignatureText({ method: 'rizon', from: 'no-reply@rizon.com', amount: 10.07, ts: '0' }),
    });
  } else if (method === 'GET' && path === '/api/rizon-mail/admin/messages') {
    response = await handleAdminMessages(request, env, url);
  } else if (method === 'GET' && path === '/api/rizon-mail/admin/stats') {
    response = await handleAdminStats(request, env);
  } else {
    response = jsonError(404, 'not_found', 'This endpoint does not exist.');
  }
  return withCors(response, request, env);
}

export default {
  async email(message, env) {
    const result = await handleEmail(message, env);
    if (!result.ok && !result.dropped) {
      console.warn('rizon email webhook failed', result.status || '', result.error || result.result?.error || '');
    }
    // The Email Worker never replies; billingworker owns the customer-facing status.
    return undefined;
  },
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
