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

import { resolveInvoiceAmounts, roundMoney } from './pricing-core.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';

export const PAYMENT_METHODS = Object.freeze(['nagad', 'rizon', 'redotpay']);
export const PAYMENT_TTL_MS = 10 * 60 * 1000;
export const PAYMENT_TTL_SECONDS = 15 * 60; // KV TTL keeps a paid/expired row for 15 min.
export const QR_METHODS = Object.freeze(['nagad']);
export const EMAIL_METHODS = Object.freeze(['rizon', 'redotpay']);
export const EMAIL_SENDER_DOMAINS = Object.freeze(['rizon.com', 'redotpay.com']);
export const DEFAULT_ADMIN_PAYMENT_TEST_EMAIL = 'robiulhasan314169254@gmail.com';
export const MAX_CENTS = 99;
export const MAX_MICRO_SLOTS_4 = 99; // .0001 .. .0099 (4 decimals, < 1 cent)
export const MAX_MICRO_SLOTS_5 = 999; // .00001 .. .00999 (5 decimals fallback)
export const MICRO_AMOUNT_EPSILON = 0.000005; // strict < 0.00001 tolerance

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

// Micro-decimal offset arithmetic (integer-scaled to eliminate floating-point drift).
//   decimals = 4, offset = 1..99   -> +0.0001 .. +0.0099 (leading double-zero, < 1 cent)
//   decimals = 5, offset = 1..999  -> +0.00001 .. +0.00999 (overflow fallback)
export function amountWithMicroOffset(baseAmount, offset = 1, decimals = 4) {
  const base = roundMoney(baseAmount);
  const safeDecimals = decimals === 5 ? 5 : 4;
  const maxSlot = safeDecimals === 5 ? MAX_MICRO_SLOTS_5 : MAX_MICRO_SLOTS_4;
  const safeOffset = Math.min(Math.max(Math.trunc(Number(offset) || 1), 1), maxSlot);
  const scale = safeDecimals === 5 ? 100000 : 10000;
  const scaledBase = Math.round(base * scale);
  return (scaledBase + safeOffset) / scale;
}

export function formatExactAmount(value, { currency = 'USD', decimals = null } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return '0.00';
  const cur = text(currency, 8).toUpperCase();
  if (cur === 'BDT') return roundMoney(num).toFixed(2);
  if (decimals === 5) return num.toFixed(5);
  if (decimals === 4) return num.toFixed(4);
  const scaled4 = Math.round(num * 10000) / 10000;
  if (Math.abs(num - scaled4) > MICRO_AMOUNT_EPSILON) return num.toFixed(5);
  const scaled2 = Math.round(num * 100) / 100;
  if (Math.abs(num - scaled2) > MICRO_AMOUNT_EPSILON) return num.toFixed(4);
  return num.toFixed(2);
}

export function amountsEqualExact(a, b) {
  const numA = Number(a);
  const numB = Number(b);
  if (!Number.isFinite(numA) || !Number.isFinite(numB)) return false;
  return Math.abs(numA - numB) < MICRO_AMOUNT_EPSILON;
}

export function microOffsetCandidates() {
  const list = [];
  // Primary: lowest unused 4-decimal offset .0001 .. .0099
  for (let i = 1; i <= MAX_MICRO_SLOTS_4; i += 1) {
    list.push({ offset: i, decimals: 4 });
  }
  // Overflow fallback: 5-decimal offsets .00001 .. .00999 (excluding multiples of 10
  // which are numerically identical to the 4-decimal slots already tried).
  for (let i = 1; i <= MAX_MICRO_SLOTS_5; i += 1) {
    if (i % 10 === 0) continue;
    list.push({ offset: i, decimals: 5 });
  }
  return list;
}

// Builds a pending session. `invoice.amount` is ALWAYS the server price; the browser
// never supplies it. Currency is strictly enforced by payment method:
//   - nagad (Bangla QR) -> BDT
//   - rizon / redotpay  -> USD (+ unique micro-decimal .0001–.0099 / .00001–.00999)
export function buildPaymentSession({
  invoice,
  method,
  senderPhone = '',
  now = Date.now(),
  sessionId = '',
  cents = 0,
  uniqueCents = 0,
  microOffset = 0,
  microDecimals = 4,
} = {}) {
  const normalizedMethod = normalizePaymentMethod(method);
  if (!normalizedMethod) return { ok: false, error: 'invalid_method' };
  const dual = resolveInvoiceAmounts(invoice);
  const isEmailMethod = EMAIL_METHODS.includes(normalizedMethod);
  const sessionCurrency = isEmailMethod ? 'USD' : 'BDT';
  const baseAmount = isEmailMethod ? dual.amount_usd : dual.amount_bdt;
  if (!(baseAmount > 0)) return { ok: false, error: 'invalid_amount' };
  const invoiceNo = text(invoice?.invoice_no, 128);
  if (!invoiceNo) return { ok: false, error: 'missing_invoice' };

  let phone = '';
  if (normalizedMethod === 'nagad') {
    phone = normalizeSenderPhone(senderPhone);
    if (!phone) return { ok: false, error: 'invalid_phone' };
  }

  let amount = baseAmount;
  let resolvedDecimals = 2;
  let resolvedOffset = 0;
  if (isEmailMethod) {
    resolvedDecimals = microDecimals === 5 ? 5 : 4;
    const maxSlot = resolvedDecimals === 5 ? MAX_MICRO_SLOTS_5 : MAX_MICRO_SLOTS_4;
    const rawSlot = Number(microOffset || cents || uniqueCents || 1);
    resolvedOffset = Math.min(Math.max(Math.trunc(Number.isFinite(rawSlot) ? rawSlot : 1), 1), maxSlot);
    amount = amountWithMicroOffset(baseAmount, resolvedOffset, resolvedDecimals);
  }
  const amountStr = formatExactAmount(amount, {
    currency: sessionCurrency,
    decimals: isEmailMethod ? resolvedDecimals : null,
  });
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
      currency: sessionCurrency,
      base_amount: baseAmount,
      amount,
      amount_str: amountStr,
      amount_bdt: dual.amount_bdt,
      amount_usd: dual.amount_usd,
      micro_decimals: isEmailMethod ? resolvedDecimals : 0,
      unique_offset: resolvedOffset,
      unique_cents: resolvedOffset,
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
    return `Scan with Nagad App within 10 minutes, or click Download QR and upload the QR image in Nagad App to pay exactly BDT ${roundMoney(session.amount).toFixed(2)} from ${session.sender_phone}.`;
  }
  const label = session.method === 'rizon' ? 'Rizon' : 'RedotPay';
  const target = text(address, 200);
  const destination = target ? `${label} (${target})` : `${label}`;
  const exactStr = copyAmountText(session);
  return `Send exactly USD ${exactStr} to ${destination}. This unique micro-decimal amount automatically verifies invoice ${session.invoice_no}.`;
}


export function copyAmountText(session) {
  if (!session) return '';
  if (session.amount_str && typeof session.amount_str === 'string') return session.amount_str;
  return formatExactAmount(session.amount, {
    currency: session.currency,
    decimals: EMAIL_METHODS.includes(session.method) ? (session.micro_decimals || null) : null,
  });
}

// Public view returned to the invoice page / dashboard. `client_id` is intentionally
// omitted: the session id is the capability.
export function paymentSessionView(session, now = Date.now(), { address = '' } = {}) {
  if (!session) return null;
  const active = sessionIsActive(session, now);
  const isPaid = session.status === 'paid';
  const status = active ? 'pending' : (isPaid ? 'paid' : 'expired');
  const displayStatus = isPaid ? 'paid' : (active ? 'verifying' : 'expired');
  const isEmailMethod = EMAIL_METHODS.includes(session.method);
  const exactStr = copyAmountText(session);
  return {
    ok: true,
    session_id: session.session_id,
    invoice_no: session.invoice_no,
    method: session.method,
    status,
    display_status: displayStatus,
    currency: session.currency,
    amount: isEmailMethod ? Number(exactStr) : roundMoney(session.amount),
    amount_str: exactStr,
    display_amount: exactStr,
    base_amount: roundMoney(session.base_amount),
    amount_bdt: Number.isFinite(Number(session.amount_bdt)) ? roundMoney(session.amount_bdt) : 0,
    amount_usd: Number.isFinite(Number(session.amount_usd)) ? roundMoney(session.amount_usd) : 0,
    micro_decimals: isEmailMethod ? (Number(session.micro_decimals) || 4) : 0,
    unique_offset: Number(session.unique_offset ?? session.unique_cents) || 0,
    unique_cents: Number(session.unique_cents) || 0,
    sender_phone: session.sender_phone || '',
    note: paymentNote(session, { address }),
    copy_amount: exactStr,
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
  if (!amountsEqualExact(amount, session.amount)) return { matched: false, reason: 'amount_mismatch' };
  return { matched: true, reason: '' };
}

// ---------- internal webhook signatures ----------

export function smsSignatureText({ provider = 'nagad', senderPhone = '', amount = 0, trxId = '', ts = '' } = {}) {
  return `pay-sms|${text(provider, 24).toLowerCase()}|${normalizeSenderPhone(senderPhone)}|${roundMoney(amount)}|${text(trxId, 80)}|${text(ts, 20)}`;
}

export function emailSignatureText({ method = '', from = '', amount = 0, ts = '' } = {}) {
  const num = Number(amount);
  const canonicalAmount = Number.isFinite(num) ? num : 0;
  return `pay-email|${normalizePaymentMethod(method)}|${text(from, 200).toLowerCase()}|${canonicalAmount}|${text(ts, 20)}`;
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

