// KV mirror for the mother-client identity.
//
// authworker writes the client's own `hmac_secret` (and Telegram chat id) to
// SOCIAL_AGENT_WEBSITE_SERVICE_KV so ClientMfsObject (checkoutworker) can seed itself
// even before the Android app's first request. The KV value is a per-client signing key,
// never JWT_Secret / HMAC_SECRET.

export function clientSecretKey(clientId) {
  return `client:${String(clientId || '').trim()}:secret`;
}

export function clientContactKey(clientId) {
  return `client:${String(clientId || '').trim()}:contact`;
}

// Reads the `client:{client_id}:contact` record (email / telegram_chat_id /
// alert_telegram_chat_id). Returns `{}` for a missing or corrupt value.
export async function readClientContact(kv, clientId) {
  const id = String(clientId || '').trim();
  if (!kv || !id) return {};
  try {
    const raw = await kv.get(clientContactKey(id));
    const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// Read-modify-write: a login mirror must NEVER drop `alert_telegram_chat_id`, and
// the Alert Bot webhook must never drop the email / login chat id.
export async function updateClientContact(kv, clientId, patch = {}, now = Date.now()) {
  const id = String(clientId || '').trim();
  if (!kv || !id) return false;
  const existing = await readClientContact(kv, id);
  const stamp = new Date(now).toISOString();
  const next = {
    ...existing,
    ...(patch && typeof patch === 'object' ? patch : {}),
    client_id: id,
    updated_at: stamp,
  };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'alert_telegram_chat_id')) {
    next.alert_telegram_updated_at = stamp;
  }
  try {
    await kv.put(clientContactKey(id), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export async function mirrorClientIdentity(kv, {
  clientId,
  email = '',
  hmacSecret = '',
  telegramChatId = '',
  now = Date.now(),
} = {}) {
  const id = String(clientId || '').trim();
  const secret = String(hmacSecret || '').trim();
  if (!kv || !id || !secret) return false;
  const stamp = new Date(now).toISOString();
  try {
    await kv.put(clientSecretKey(id), JSON.stringify({
      client_id: id,
      hmac_secret: secret,
      updated_at: stamp,
    }));
    // Preserve `alert_telegram_chat_id` / `alert_telegram_username` written by the
    // Alert Bot webhook: a new login must never disconnect the alert account.
    const existing = await readClientContact(kv, id);
    await kv.put(clientContactKey(id), JSON.stringify({
      ...existing,
      client_id: id,
      email: String(email || '').trim().toLowerCase(),
      telegram_chat_id: String(telegramChatId || '').trim(),
      updated_at: stamp,
    }));
    return true;
  } catch {
    return false;
  }
}

export async function readMirroredSecret(kv, clientId) {
  const id = String(clientId || '').trim();
  if (!kv || !id) return '';
  try {
    const raw = await kv.get(clientSecretKey(id));
    const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return typeof parsed?.hmac_secret === 'string' ? parsed.hmac_secret.trim() : '';
  } catch {
    return '';
  }
}
