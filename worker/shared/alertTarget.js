// Strict 3-tier alert delivery priority.
//
// Used by billingworker (7-day / 3-day / 1-day expiry reminders), middle-worker
// (low-stock + order alerts) and authworker (the Profile -> Brand status card).
//
//   1. `alert_telegram_chat_id` — the Telegram account the client explicitly
//      connected from Profile -> Brand through the Alert Bot deep link. This is
//      the account that "stays with them", so it always wins.
//   2. `telegram_chat_id` — the client's LOGIN chat id, present only when the
//      account was created/signed in through Telegram.
//   3. `email` — the client's account email address.
//
// `ALERT_TELEGRAM_CHAT_ID` is deliberately NOT part of that list: it is an
// optional PLATFORM-OWNER fallback and is only used when all three tiers above
// are absent (for example a brand with no client contact record at all).
//
// Pure module: no Cloudflare imports, so `node --test` covers the priority.

export const ALERT_TIERS = Object.freeze([
  'profile_telegram',
  'login_telegram',
  'email',
  'platform_owner',
]);

const CHAT_ID_RE = /^-?\d{1,20}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{4,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeChatId(value) {
  const id = String(value === null || value === undefined ? '' : value).trim();
  return CHAT_ID_RE.test(id) ? id : '';
}

export function normalizeAlertUsername(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim().replace(/^@+/, '');
  return USERNAME_RE.test(raw) ? raw : '';
}

export function normalizeAlertEmail(value) {
  const email = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return EMAIL_RE.test(email) && email.length <= 200 ? email : '';
}

// Never expose the full numeric chat id to the browser.
export function maskChatId(value) {
  const id = normalizeChatId(value);
  if (!id) return '';
  const tail = id.slice(-4);
  return `••••${tail}`;
}

/**
 * Resolves the alert target from a `client:{client_id}:contact` record.
 *
 * @param {object} contact  KV contact record (or the DO user projection)
 * @param {object} env      Worker env (only `ALERT_TELEGRAM_CHAT_ID` is read)
 * @returns {{ tier: string, channel: 'telegram'|'email'|'dashboard', chat_id: string,
 *             username: string, email: string }}
 */
export function resolveAlertTarget(contact = {}, env = {}) {
  const record = contact && typeof contact === 'object' ? contact : {};

  const profileChatId = normalizeChatId(record.alert_telegram_chat_id);
  if (profileChatId) {
    return {
      tier: 'profile_telegram',
      channel: 'telegram',
      chat_id: profileChatId,
      username: normalizeAlertUsername(record.alert_telegram_username),
      email: '',
    };
  }

  const loginChatId = normalizeChatId(record.telegram_chat_id);
  if (loginChatId) {
    return { tier: 'login_telegram', channel: 'telegram', chat_id: loginChatId, username: '', email: '' };
  }

  const email = normalizeAlertEmail(record.email);
  if (email) {
    return { tier: 'email', channel: 'email', chat_id: '', username: '', email };
  }

  const ownerChatId = normalizeChatId(env?.ALERT_TELEGRAM_CHAT_ID);
  if (ownerChatId) {
    return { tier: 'platform_owner', channel: 'telegram', chat_id: ownerChatId, username: '', email: '' };
  }

  return { tier: 'none', channel: 'dashboard', chat_id: '', username: '', email: '' };
}

// The Alert Bot token. `TELEGRAM_GROUP_BOT_TOKEN` is only a legacy fallback so an
// existing EdTech deployment keeps working; the Alert Bot always wins.
export function alertBotToken(env = {}) {
  return String(env?.TELEGRAM_ALERT_BOT_TOKEN || env?.TELEGRAM_GROUP_BOT_TOKEN || '').trim();
}

export function alertBotUsername(env = {}) {
  return String(env?.TELEGRAM_ALERT_BOT_USERNAME || '').replace(/^@+/, '').trim();
}

// Human label for the Profile -> Brand card.
export function alertStatusText({ chatId = '', username = '' } = {}) {
  const id = normalizeChatId(chatId);
  if (!id) return 'Not connected';
  const handle = normalizeAlertUsername(username);
  return handle ? `Connected: @${handle}` : 'Connected';
}

// Sends one Telegram message through the Alert Bot. Never throws: a failed alert
// must never fail the billing alarm or the order.
export async function sendTelegramAlert(env, { chatId, text } = {}) {
  const token = alertBotToken(env);
  const id = normalizeChatId(chatId);
  const body = String(text === null || text === undefined ? '' : text).slice(0, 3800);
  if (!token || !id || !body) return { ok: false, error: 'not_configured' };
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: id, text: body, disable_web_page_preview: true }),
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

export default {
  ALERT_TIERS,
  normalizeChatId,
  normalizeAlertUsername,
  normalizeAlertEmail,
  maskChatId,
  resolveAlertTarget,
  alertBotToken,
  alertBotUsername,
  alertStatusText,
  sendTelegramAlert,
};
