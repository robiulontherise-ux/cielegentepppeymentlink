// Canonical Durable Object key formats for the `authworker` accounts.
//
// Mother client (socialagent.site dashboard / Android app) — `AUTH_VERIFY_OBJECT`:
//   email:<email>    e.g. email:owner@example.com
//   tg:<chat_id>     e.g. tg:123456789
//   (no `brand_unique_code` segment: the mother site has no brand scope)
//
// No-Code customer (white-label site) — `NOCODE_AUTH_OBJECT`:
//   <brand_unique_code>:email:<email>
//   <brand_unique_code>:tg:<chat_id>
//
// The `*Legacy*` helpers return the pre-2026 key formats (`<email>` and
// `<brand_unique_code>:<email>`). They are READ-ONLY fallbacks: an account that
// already exists under a legacy key keeps using it (so no session, OTP or
// password is ever lost during a rollout), while every new account is created
// with the canonical prefixed key.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TELEGRAM_ID_RE = /^\d{1,20}$/;
const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;

export function normalizeAccountEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isTelegramChatId(value) {
  return TELEGRAM_ID_RE.test(String(value ?? '').trim());
}

export function isAccountEmail(value) {
  return EMAIL_RE.test(normalizeAccountEmail(value));
}

export function isBrandCode(value) {
  return BRAND_CODE_RE.test(String(value ?? '').trim());
}

// ---------- mother client ----------

export function motherEmailKey(email) {
  return `email:${normalizeAccountEmail(email)}`;
}

export function motherTelegramKey(chatId) {
  return `tg:${String(chatId ?? '').trim()}`;
}

export function motherLegacyEmailKey(email) {
  return normalizeAccountEmail(email);
}

// Resolves the mother-client DO key from a verified JWT payload. Telegram
// sessions carry `telegram_chat_id`, email sessions only carry `sub`.
export function motherKeyForPayload(payload) {
  const chatId = String(payload?.telegram_chat_id ?? '').trim();
  if (isTelegramChatId(chatId)) return motherTelegramKey(chatId);
  const sub = normalizeAccountEmail(payload?.sub);
  return EMAIL_RE.test(sub) ? motherEmailKey(sub) : '';
}

// ---------- No-Code customer ----------

export function customerEmailKey(brandCode, email) {
  return `${String(brandCode ?? '').trim()}:email:${normalizeAccountEmail(email)}`;
}

export function customerTelegramKey(brandCode, chatId) {
  return `${String(brandCode ?? '').trim()}:tg:${String(chatId ?? '').trim()}`;
}

export function customerLegacyEmailKey(brandCode, email) {
  return `${String(brandCode ?? '').trim()}:${normalizeAccountEmail(email)}`;
}

export function customerKeyForSession(session) {
  const brandCode = String(session?.brandCode ?? '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return '';
  const chatId = String(session?.telegramChatId ?? '').trim();
  if (isTelegramChatId(chatId)) return customerTelegramKey(brandCode, chatId);
  const email = normalizeAccountEmail(session?.email);
  return EMAIL_RE.test(email) ? customerEmailKey(brandCode, email) : '';
}

// Telegram never shares a verified email, so a Telegram identity gets its own
// synthetic address and is never auto-merged with an email account.
export function syntheticTelegramEmail(chatId) {
  return `telegram-${String(chatId ?? '').trim()}@users.invalid`;
}
