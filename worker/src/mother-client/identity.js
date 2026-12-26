// Mother-client identity provisioning (first-login only).
//
// Contract
// --------
// 1. The FIRST time a mother-client account is seen (the Durable Object has no
//    `profileId` / no `hmac_secret` yet) the Worker:
//      - generates a unique `whsec_<hex>` secret with Web Crypto,
//      - stores it in the client's Durable Object,
//      - writes `hmac_secret` (and `telegram_chat_id` for Telegram logins) to
//        `public.profiles` in Neon exactly once.
// 2. Every later login is served from the Durable Object only — no Neon call.
// 3. A Neon failure never blocks a login that already has a `profileId`; the
//    secret stays in the Durable Object and the sync is retried next login.
// 4. `regenerate` writes Neon FIRST and the Durable Object second, so the two
//    never disagree after a successful response.

import { generateHmacSecret, isHmacSecret } from './secret.js';

function normalizeChatId(value) {
  const chatId = String(value ?? '').trim();
  return /^\d{1,20}$/.test(chatId) ? chatId : '';
}

function currentSecret(user) {
  return isHmacSecret(user?.hmacSecret) ? user.hmacSecret : '';
}

/**
 * Ensures the Durable Object holds a `profileId` + `hmac_secret` and mirrors the
 * identity to Neon on the first login (or after a Telegram chat-id change).
 *
 * @param {object}   options
 * @param {object}   options.record          Durable Object stub (AUTH_VERIFY_OBJECT)
 * @param {string}   options.email           account email (synthetic for Telegram)
 * @param {string}   [options.telegramChatId]
 * @param {Function} options.syncProfile     `(payload) => Promise<{ id, hmacSecret, telegramChatId }>`
 * @param {Function} [options.onSyncError]   receives the error when a retry-safe sync fails
 * @returns {Promise<{ profileId: string, hmacSecret: string, neonSynced: boolean }>}
 */
export async function ensureMotherIdentity({
  record,
  email,
  telegramChatId = '',
  syncProfile,
  onSyncError,
}) {
  if (!record || typeof syncProfile !== 'function') {
    throw new Error('ensureMotherIdentity requires a Durable Object record and a syncProfile function.');
  }

  const user = await record.getUser();
  const chatId = normalizeChatId(telegramChatId);
  const storedSecret = currentSecret(user);
  const hmacSecret = storedSecret || await generateHmacSecret();
  if (!storedSecret) await record.saveHmacSecret(hmacSecret);

  const storedChatId = normalizeChatId(user?.telegramChatId);
  if (chatId && storedChatId !== chatId) await record.saveTelegramChatId(chatId);

  const syncedChatId = normalizeChatId(user?.identitySyncedTelegramChatId);
  const profileId = user?.profileId ? String(user.profileId) : '';
  const needsSync = !profileId || !storedSecret || (chatId !== '' && chatId !== syncedChatId);
  if (!needsSync) {
    return { profileId, hmacSecret, neonSynced: false };
  }

  let profile;
  try {
    profile = await syncProfile({ email, hmacSecret, telegramChatId: chatId });
  } catch (error) {
    if (!profileId) throw error;
    if (typeof onSyncError === 'function') onSyncError(error);
    return { profileId, hmacSecret, neonSynced: false };
  }

  const resolvedProfileId = profile?.id ? String(profile.id) : profileId;
  if (!resolvedProfileId) {
    throw new Error('Unable to resolve the profile ID for this email.');
  }
  const resolvedSecret = isHmacSecret(profile?.hmacSecret) ? profile.hmacSecret : hmacSecret;
  await record.saveProfileId(resolvedProfileId);
  if (resolvedSecret !== hmacSecret) await record.saveHmacSecret(resolvedSecret);
  await record.markIdentitySynced(chatId);
  return { profileId: resolvedProfileId, hmacSecret: resolvedSecret, neonSynced: true };
}

/**
 * Rotates the client `hmac_secret`. Neon is written first (so a failed write
 * leaves the Durable Object untouched), then the Durable Object is updated.
 *
 * @param {object}   options
 * @param {object}   options.record               Durable Object stub
 * @param {string}   options.email
 * @param {Function} options.rotateProfileSecret  `(payload) => Promise<{ id, telegramChatId }>`
 * @returns {Promise<{ hmacSecret: string, profileId: string }>}
 */
export async function regenerateMotherHmacSecret({ record, email, rotateProfileSecret }) {
  if (!record || typeof rotateProfileSecret !== 'function') {
    throw new Error('regenerateMotherHmacSecret requires a Durable Object record and a rotateProfileSecret function.');
  }
  const hmacSecret = await generateHmacSecret();
  const profile = await rotateProfileSecret({ email, hmacSecret });
  await record.saveHmacSecret(hmacSecret);
  await record.markIdentitySynced(normalizeChatId(profile?.telegramChatId));
  return {
    hmacSecret,
    profileId: profile?.id ? String(profile.id) : '',
  };
}
