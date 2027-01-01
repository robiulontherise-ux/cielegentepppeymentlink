// Pure payment-session logic for billingworker's direct checkout (no checkoutworker).
//
// Two payment rails are supported:
//   1. `nagad`      — the customer locks a Nagad sender number for 10 minutes, then
//                     scans the Bangla QR. The SMS that arrives from that exact number
//                     with the exact amount marks the invoice paid.
//   2. `rizon` /
//      `redotpay`   — the customer sends the invoice amount + a unique 1..99 cent
//                     suffix (e.g. USD 10.07). The `rizon@socialagent.site` Email
//                     Worker forwards the parsed email; only rizon.com / redotpay.com
//                     senders with the exact unique amount are accepted.
//
// No secret ever reaches the browser: every session id is a 32-hex capability and the
// internal webhooks are HMAC signed with the Worker's HMAC_SECRET.

import { roundMoney } from './pricing-core.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';

export const PAYMENT_METHODS = Object.freeze(['nagad', 'rizon', 'redotpay']);
export const PAYMENT_TTL_MS = 10 * 60 * 1000;
export const PAYMENT_TTL_SECONDS = 15 * 60; // KV TTL keeps a paid/expired row for 15 min.
export const QR_METHODS = Object.freeze(['nagad']);
export const EMAIL_METHODS = Object.freeze(['rizon', 'redotpay']);
export const EMAIL_SENDER_DOMAINS = Object.freeze(['rizon.com', 'redotpay.com']);
export const DEFAULT_ADMIN_PAYMENT_TEST_EMAIL = 'robiulhasan314169254@gmail.com';
export const MAX_CENTS = 99;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX_RE = /^[0-9a-f]+$/;

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function hex(bytes) {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function createPaymentSessionId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}

export function normalizePaymentMethod(value) {
  const method = text(value, 24).toLowerCase();
  return PAYMENT_METHODS.includes(method) ? method : '';
}

// Bangladesh phone numbers are stored as 01XXXXXXXXX (11 digits). 8801XXXXXXXXX and
// +8801XXXXXXXXX are normalised to the same value so the SMS match never misses.
export function normalizeSenderPhone(value) {
  let digits = String(value === null || value === undefined ? '' : value).replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('880') && digits.length === 13) digits = `0${digits.slice(3)}`;
  if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`;
  return /^01[3-9][0-9]{8}$/.test(digits) ? digits : '';
}

export function emailDomainOf(value) {
  const email = text(value, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) return '';
  return email.split('@').pop() || '';
}

export function resolveAdminPaymentTestEmail(env = {}) {
  const hasOverride = env && typeof env === 'object' && Object.prototype.hasOwnProperty.call(env, 'ADMIN_PAYMENT_TEST_EMAIL');
  const raw = hasOverride ? String(env.ADMIN_PAYMENT_TEST_EMAIL ?? '').trim().toLowerCase() : DEFAULT_ADMIN_PAYMENT_TEST_EMAIL;
  if (!raw || raw === 'none' || raw === 'off') return '';
  return EMAIL_RE.test(raw) ? raw : '';
}

export function isAdminPaymentTestSender(value, env = {}) {
  const email = text(value, 200).toLowerCase();
  const allowed = resolveAdminPaymentTestEmail(env);
  return Boolean(email && allowed && email === allowed);
}

// Read-only security posture summary for SuperAdmin UI badge.
// NEVER returns raw email addresses, secrets, or tokens.
export function paymentEmailSecurityStatus(env = {}) {
  const adminTestActive = Boolean(resolveAdminPaymentTestEmail(env));
  const requireEmailAuth = String(env?.REQUIRE_EMAIL_AUTH || '').trim().toLowerCase() === 'true';
  return {
    admin_payment_test_email_active: adminTestActive,
    admin_payment_test_email_mode: adminTestActive ? 'active' : 'off',
    require_email_auth: requireEmailAuth,
    require_email_auth_mode: requireEmailAuth ? 'enabled' : 'disabled',
  };
}

// Strict allow-list: `rizon.com`, `*.rizon.com`, `redotpay.com`, `*.redotpay.com`,
// plus the exact configured `ADMIN_PAYMENT_TEST_EMAIL` (disabled when 'none'/'off').
export function isAllowedEmailSender(value, env = {}) {
  if (isAdminPaymentTestSender(value, env)) return true;
  const domain = emailDomainOf(value);
  if (!domain) return false;
  return EMAIL_SENDER_DOMAINS.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

// Parses an `Authentication-Results` header into `{ spf, dkim }` (true/false/null).
export function parseEmailAuthResults(raw) {
  const value = String(raw === null || raw === undefined ? '' : raw).toLowerCase();
  const read = (mechanism) => {
    const match = value.match(new RegExp(`\\b${mechanism}\\s*=\\s*(pass|fail|softfail|neutral|none|temperror|permerror)`));
    if (!match) return null;
    return match[1] === 'pass';
  };
  const spf = read('spf');
  const dkim = read('dkim');
  return { spf, dkim, pass: spf === true && dkim === true };
}

export function randomCents() {
  const bytes = new Uint8Array(1);
  crypto.getRandomValues(bytes);
  return (bytes[0] % MAX_CENTS) + 1; // 1..99
}

export function amountWithCents(baseAmount, cents) {
  const base = roundMoney(baseAmount);
  const safeCents = Math.min(Math.max(Math.trunc(Number(cents) || 0), 0), MAX_CENTS);
  return roundMoney(base + safeCents / 100);
}

// Builds a pending session. `invoice.amount` is ALWAYS the server price; the browser
// never supplies it.
export function buildPaymentSession({
  invoice,
  method,
  senderPhone = '',
  now = Date.now(),
  sessionId = '',
  cents = 0,
  uniqueCents = 0,
} = {}) {
  const normalizedMethod = normalizePaymentMethod(method);
  if (!normalizedMethod) return { ok: false, error: 'invalid_method' };
  const baseAmount = roundMoney(invoice?.amount);
  if (!(baseAmount > 0)) return { ok: false, error: 'invalid_amount' };
  const invoiceNo = text(invoice?.invoice_no, 128);
  if (!invoiceNo) return { ok: false, error: 'missing_invoice' };

  let phone = '';
  if (normalizedMethod === 'nagad') {
    phone = normalizeSenderPhone(senderPhone);
    if (!phone) return { ok: false, error: 'invalid_phone' };
  }

  const suffix = EMAIL_METHODS.includes(normalizedMethod)
    ? Math.min(Math.max(Math.trunc(Number(cents || uniqueCents) || randomCents()), 1), MAX_CENTS)
    : 0;
  const amount = suffix ? amountWithCents(baseAmount, suffix) : baseAmount;
  const id = text(sessionId, 64) || createPaymentSessionId();
  if (!HEX_RE.test(id) || id.length < 16) return { ok: false, error: 'invalid_session_id' };

  return {
    ok: true,
    error: '',
    session: {
      session_id: id,
      invoice_no: invoiceNo,
      client_id: text(invoice?.client_id, 120),
      kind: (invoice?.kind === 'edtech_topup' || invoice?.kind === 'exam_wallet_topup') ? invoice.kind : 'services',
      method: normalizedMethod,
      status: 'pending',
      currency: text(invoice?.currency, 8).toUpperCase() || 'USD',
      base_amount: baseAmount,
      amount,
      unique_cents: suffix,
      sender_phone: phone,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + PAYMENT_TTL_MS).toISOString(),
      paid_at: '',
      trx_id: '',
      qr_payload: '',
    },
  };
}

export function sessionIsActive(session, now = Date.now()) {
  if (!session || session.status !== 'pending') return false;
  const expires = Date.parse(session.expires_at || '');
  return Number.isFinite(expires) && expires > now;
}

export function countdownSeconds(session, now = Date.now()) {
  const expires = Date.parse(session?.expires_at || '');
  if (!Number.isFinite(expires)) return 0;
  return Math.max(Math.ceil((expires - now) / 1000), 0);
}

// Bangla QR / Nagad app payload. A real merchant QR requires the merchant's own
// Nagad credentials; this payload carries the locked receiver + exact amount so the
// customer app can prefill the transfer, and the SMS webhook remains the source of
// truth for `Paid!`.
export function buildQrPayload(session) {
  if (!session || session.method !== 'nagad' || !session.sender_phone) return '';
  const amount = roundMoney(session.amount).toFixed(2);
  const params = [
    `to=${encodeURIComponent(session.sender_phone)}`,
    `amount=${encodeURIComponent(amount)}`,
    `currency=${encodeURIComponent(session.currency || 'BDT')}`,
    `invoice=${encodeURIComponent(session.invoice_no)}`,
    `ref=${encodeURIComponent(session.session_id)}`,
  ];
  return `nagad://pay?${params.join('&')}`;
}

export function normalizeTrxId(value) {
  const clean = String(value === null || value === undefined ? '' : value).trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9_-]{6,40}$/.test(clean) ? clean : '';
}

export function paymentNote(session, { address = '' } = {}) {
  if (!session) return '';
  if (session.method === 'nagad') {
    return `Scan with Nagad App within 10 minutes, or click Download QR and upload the QR image in Nagad App to pay exactly ${session.currency} ${roundMoney(session.amount).toFixed(2)} from ${session.sender_phone}.`;
  }
  const label = session.method === 'rizon' ? 'Rizon' : 'RedotPay';
  const target = text(address, 200);
  const destination = target ? `${label} (${target})` : `${label}`;
  return `Send exactly ${session.currency} ${roundMoney(session.amount).toFixed(2)} to ${destination}. The extra ${session.unique_cents} cent(s) uniquely identify invoice ${session.invoice_no}.`;
}


export function copyAmountText(session) {
  if (!session) return '';
  return roundMoney(session.amount).toFixed(2);
}

// Public view returned to the invoice page / dashboard. `client_id` is intentionally
// omitted: the session id is the capability.
export function paymentSessionView(session, now = Date.now(), { address = '' } = {}) {
  if (!session) return null;
  const active = sessionIsActive(session, now);
  const isPaid = session.status === 'paid';
  const status = active ? 'pending' : (isPaid ? 'paid' : 'expired');
  const displayStatus = isPaid ? 'paid' : (active ? 'verifying' : 'expired');
  return {
    ok: true,
    session_id: session.session_id,
    invoice_no: session.invoice_no,
    method: session.method,
    status,
    display_status: displayStatus,
    currency: session.currency,
    amount: roundMoney(session.amount),
    base_amount: roundMoney(session.base_amount),
    unique_cents: Number(session.unique_cents) || 0,
    sender_phone: session.sender_phone || '',
    note: paymentNote(session, { address }),
    copy_amount: copyAmountText(session),
    qr_payload: session.qr_payload || buildQrPayload(session),
    created_at: session.created_at,
    expires_at: session.expires_at,
    paid_at: session.paid_at || '',
    trx_id: session.trx_id || '',
    seconds_left: active ? countdownSeconds(session, now) : 0,
    paid: isPaid,
    can_backup_trx: session.method === 'nagad' && !active && !isPaid,
  };
}

// ---------- matching (SMS / email webhooks) ----------

export function matchSmsToSession(session, { senderPhone, amount, now = Date.now() } = {}) {
  if (!session || session.method !== 'nagad') return { matched: false, reason: 'wrong_method' };
  if (!sessionIsActive(session, now)) return { matched: false, reason: 'session_expired' };
  const phone = normalizeSenderPhone(senderPhone);
  if (!phone || phone !== session.sender_phone) return { matched: false, reason: 'phone_mismatch' };
  if (roundMoney(amount) !== roundMoney(session.amount)) return { matched: false, reason: 'amount_mismatch' };
  return { matched: true, reason: '' };
}

export function matchEmailToSession(session, { from, amount, now = Date.now(), env = {} } = {}) {
  if (!session || !EMAIL_METHODS.includes(session.method)) return { matched: false, reason: 'wrong_method' };
  if (!sessionIsActive(session, now)) return { matched: false, reason: 'session_expired' };
  if (!isAllowedEmailSender(from, env)) return { matched: false, reason: 'sender_domain_blocked' };
  if (roundMoney(amount) !== roundMoney(session.amount)) return { matched: false, reason: 'amount_mismatch' };
  return { matched: true, reason: '' };
}

// ---------- internal webhook signatures ----------

export function smsSignatureText({ provider = 'nagad', senderPhone = '', amount = 0, trxId = '', ts = '' } = {}) {
  return `pay-sms|${text(provider, 24).toLowerCase()}|${normalizeSenderPhone(senderPhone)}|${roundMoney(amount)}|${text(trxId, 80)}|${text(ts, 20)}`;
}

export function emailSignatureText({ method = '', from = '', amount = 0, ts = '' } = {}) {
  return `pay-email|${normalizePaymentMethod(method)}|${text(from, 200).toLowerCase()}|${roundMoney(amount)}|${text(ts, 20)}`;
}

export async function signPaymentWebhook(secret, signingText) {
  if (!secret) return '';
  return hmacSha256Hex(secret, signingText);
}

// The invoice page sends `sig` + `ts` back with the session request so the public page
// can start a session without exposing the dashboard JWT.
export function paymentSessionRequestText({ invoiceNo, method, senderPhone = '', ts = '' } = {}) {
  return `pay-session|${text(invoiceNo, 128)}|${normalizePaymentMethod(method)}|${normalizeSenderPhone(senderPhone)}|${text(ts, 20)}`;
}

export async function signPaymentSessionRequest(secret, payload) {
  if (!secret) return '';
  return hmacSha256Hex(secret, paymentSessionRequestText(payload));
}

