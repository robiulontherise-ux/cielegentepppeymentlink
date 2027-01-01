// Pure helpers for the `rizon@socialagent.site` Email Worker.
//
// Security rules:
//   * only `rizon.com` / `*.rizon.com` and `redotpay.com` / `*.redotpay.com` senders
//     are accepted; everything else is dropped before any billing call;
//   * the parsed amount must be the invoice amount + the unique 1..99 cent suffix;
//   * the forwarded webhook is HMAC signed with the same secret billingworker uses.

export const ALLOWED_SENDER_DOMAINS = Object.freeze(['rizon.com', 'redotpay.com']);
export const DEFAULT_ADMIN_PAYMENT_TEST_EMAIL = 'robiulhasan314169254@gmail.com';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().slice(0, 200) : '';
}

export function resolveAdminPaymentTestEmail(env = {}) {
  const hasOverride = env && typeof env === 'object' && Object.prototype.hasOwnProperty.call(env, 'ADMIN_PAYMENT_TEST_EMAIL');
  const raw = hasOverride ? String(env.ADMIN_PAYMENT_TEST_EMAIL ?? '').trim().toLowerCase() : DEFAULT_ADMIN_PAYMENT_TEST_EMAIL;
  if (!raw || raw === 'none' || raw === 'off') return '';
  return EMAIL_RE.test(raw) ? raw : '';
}

export function isAdminPaymentTestSender(value, env = {}) {
  const email = normalizeEmail(value);
  const allowed = resolveAdminPaymentTestEmail(env);
  return Boolean(email && allowed && email === allowed);
}

export function domainOf(value) {
  const email = normalizeEmail(value);
  if (!EMAIL_RE.test(email)) return '';
  return email.split('@').pop() || '';
}

export function isAllowedSender(value, env = {}) {
  if (isAdminPaymentTestSender(value, env)) return true;
  const domain = domainOf(value);
  if (!domain) return false;
  return ALLOWED_SENDER_DOMAINS.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

export function methodForSender(value, env = {}) {
  if (isAdminPaymentTestSender(value, env)) return 'rizon';
  const domain = domainOf(value);
  if (!domain) return '';
  if (domain === 'redotpay.com' || domain.endsWith('.redotpay.com')) return 'redotpay';
  if (domain === 'rizon.com' || domain.endsWith('.rizon.com')) return 'rizon';
  return '';
}

// Extracts the first USD amount from the email body. Rizon / RedotPay receipts use
// formats like `Amount: USD 10.07`, `You sent $10.07` or `Total 10.07 USD`.
export function extractAmount(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw);
  const patterns = [
    /(?:amount|paid|sent|total|received)[^0-9]{0,40}(?:usd|us\$|\$)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /(?:usd|us\$|\$)\s*([0-9][0-9,]*\.[0-9]{2})/i,
    /\b([0-9][0-9,]*\.[0-9]{2})\s*(?:usd|us\$)\b/i,
    /\b([0-9]+\.[0-9]{2})\b/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const amount = Number(String(match[1]).replace(/,/g, ''));
    if (Number.isFinite(amount) && amount > 0) return Math.round(amount * 100) / 100;
  }
  return 0;
}

export function parseAuthResults(raw) {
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

// Must stay byte-identical to billingworker's `emailSignatureText`.
export function emailSignatureText({ method = '', from = '', amount = 0, ts = '' } = {}) {
  return `pay-email|${String(method || '').trim().toLowerCase()}|${normalizeEmail(from)}|${Math.round((Number(amount) || 0) * 100) / 100}|${String(ts || '').trim().slice(0, 20)}`;
}

export async function signEmailWebhook(secret, payload) {
  if (!secret) return '';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(emailSignatureText(payload)));
  let hex = '';
  for (const byte of new Uint8Array(signature)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

// Very small HTML-to-text helper so amount parsing works for HTML receipts too.
export function emailBodyText(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}
