// Social Agent — 100% BYOK (bring your own keys) storage helpers.
//
// Everything lives in the EXISTING `BRAND_KV` namespace. No new KV namespace, no new
// Durable Object, no database table:
//
//   social:webhook:{webhook_code}  -> { brand_code, client_id, brand_id, created_at }
//   social:config:{brand_code}     -> the brand's own channel config (secrets encrypted)
//   meta:page:{page_id}            -> { brand_unique_code, client_id, brand_id } (index)
//   social:dedupe:{kind}:{code}:{id} -> "1" (short TTL, webhook replay protection)
//
// Public webhook URLs never carry a brand id or a predictable slug — only the opaque,
// cryptographically random `webhook_code` (24 random bytes, base64url).
//
// BYOK tokens / app secrets are encrypted at rest with AES-GCM. The key is derived with
// HKDF-SHA256 from the platform's existing server-side secret (`HMAC_SECRET`), so no new
// secret has to be provisioned. A missing secret fails CLOSED: nothing is written and a
// stored ciphertext can never be decrypted with a global/central fallback.
//
// Pure module (WebCrypto only) so `node --test` can exercise it without a Worker runtime.

export const WEBHOOK_CODE_BYTES = 24;
export const VERIFY_TOKEN_BYTES = 24;
export const TELEGRAM_SECRET_BYTES = 24;
export const DEDUPE_TTL_SECONDS = 600;

export const SOCIAL_WEBHOOK_PREFIX = 'social:webhook:';
export const SOCIAL_CONFIG_PREFIX = 'social:config:';
export const META_PAGE_PREFIX = 'meta:page:';
export const SOCIAL_DEDUPE_PREFIX = 'social:dedupe:';

export const WEBHOOK_CODE_RE = /^[A-Za-z0-9_-]{20,80}$/;
const ENC_PREFIX = 'enc:v1:';
const HKDF_SALT = 'social-agent-byok-v1';
const HKDF_INFO = 'aes-gcm-256';
const MASK = '••••';

export const SOCIAL_CHANNELS = Object.freeze(['messenger', 'instagram', 'telegram', 'whatsapp']);

// ---------------------------------------------------------------------------
// Random tokens
// ---------------------------------------------------------------------------

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomBase64Url(byteLength = WEBHOOK_CODE_BYTES) {
  const size = Math.max(8, Math.min(64, Number(byteLength) || WEBHOOK_CODE_BYTES));
  return toBase64Url(crypto.getRandomValues(new Uint8Array(size)));
}

// 24 random bytes -> 32 URL-safe characters. Never a brand id, never a slug.
export function generateWebhookCode() {
  return randomBase64Url(WEBHOOK_CODE_BYTES);
}

export function generateVerifyToken() {
  return `sa_verify_${randomBase64Url(VERIFY_TOKEN_BYTES)}`;
}

// Telegram allows A-Z a-z 0-9 _ - in `secret_token` (1-256 chars).
export function generateTelegramSecretToken() {
  return `sa_tg_${randomBase64Url(TELEGRAM_SECRET_BYTES)}`;
}

export function isValidWebhookCode(value) {
  return typeof value === 'string' && WEBHOOK_CODE_RE.test(value);
}


// ---------------------------------------------------------------------------
// AES-GCM (key derived from the existing server-side secret)
// ---------------------------------------------------------------------------

export function encryptionSecret(env = {}) {
  return String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
}

export function hasEncryptionSecret(env = {}) {
  return encryptionSecret(env).length >= 32;
}

async function deriveAesKey(secret) {
  const encoder = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(HKDF_SALT), info: encoder.encode(HKDF_INFO) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function base64UrlToBytes(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

// Returns `enc:v1:<iv_b64url>:<ciphertext_b64url>` or '' for an empty value.
// Throws `encryption_secret_missing` when the platform secret is absent (fail closed).
export async function encryptSecret(env, plaintext) {
  const value = String(plaintext === null || plaintext === undefined ? '' : plaintext);
  if (!value) return '';
  const secret = encryptionSecret(env);
  if (secret.length < 32) throw new Error('encryption_secret_missing');
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  return `${ENC_PREFIX}${toBase64Url(iv)}:${toBase64Url(new Uint8Array(cipher))}`;
}

// Returns the plaintext, or '' when the value is missing / not decryptable.
// A value that is not an `enc:v1:` ciphertext is NEVER returned (no plaintext fallback).
export async function decryptSecret(env, stored) {
  const raw = String(stored === null || stored === undefined ? '' : stored);
  if (!raw.startsWith(ENC_PREFIX)) return '';
  const secret = encryptionSecret(env);
  if (secret.length < 32) return '';
  const body = raw.slice(ENC_PREFIX.length);
  const separator = body.indexOf(':');
  if (separator <= 0) return '';
  const ivText = body.slice(0, separator);
  const cipherText = body.slice(separator + 1);
  if (!ivText || !cipherText) return '';
  try {
    const key = await deriveAesKey(secret);
    const iv = base64UrlToBytes(ivText);
    const cipher = base64UrlToBytes(cipherText);
    if (!iv || !cipher) return '';
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    return new TextDecoder().decode(plain);
  } catch {
    return '';
  }
}

export function isEncryptedValue(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

export function maskTail(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return '';
  return `${MASK}${text.slice(-4)}`;
}

// A masked/blank field means "keep what is already stored".
export function isMaskedOrBlank(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return true;
  return text.startsWith(MASK) || /^[*•]+$/.test(text);
}

// ---------------------------------------------------------------------------
// BRAND_KV keys
// ---------------------------------------------------------------------------

export function webhookRecordKey(webhookCode) {
  return `${SOCIAL_WEBHOOK_PREFIX}${webhookCode}`;
}

export function socialConfigKey(brandCode) {
  return `${SOCIAL_CONFIG_PREFIX}${brandCode}`;
}

export function metaPageKey(pageOrPhoneId) {
  return `${META_PAGE_PREFIX}${pageOrPhoneId}`;
}

export function dedupeKey(kind, webhookCode, id) {
  return `${SOCIAL_DEDUPE_PREFIX}${kind}:${webhookCode}:${id}`;
}

// ---------------------------------------------------------------------------
// Config record
// ---------------------------------------------------------------------------

const CHANNEL_FIELDS = Object.freeze({
  messenger: [
    { key: 'page_id', type: 'text', max: 64 },
    { key: 'page_access_token', type: 'secret', last4: 'page_token_last4' },
    { key: 'meta_app_secret', type: 'secret', last4: 'app_secret_last4' },
  ],
  instagram: [
    { key: 'account_id', type: 'text', max: 64 },
    { key: 'page_access_token', type: 'secret', last4: 'page_token_last4' },
    { key: 'meta_app_secret', type: 'secret', last4: 'app_secret_last4' },
  ],
  whatsapp: [
    { key: 'phone_number_id', type: 'text', max: 64 },
    { key: 'waba_id', type: 'text', max: 64 },
    { key: 'access_token', type: 'secret', last4: 'access_token_last4' },
    { key: 'meta_app_secret', type: 'secret', last4: 'app_secret_last4' },
  ],
  telegram: [
    { key: 'bot_token', type: 'secret', last4: 'bot_token_last4' },
  ],
});

function emptyChannel(channel) {
  const out = {};
  for (const field of CHANNEL_FIELDS[channel] || []) out[field.key] = '';
  return out;
}

export function emptySocialConfig(brandCode = '') {
  return {
    brand_code: String(brandCode || '').trim(),
    client_id: '',
    brand_id: '',
    webhook_code: '',
    verify_token: '',
    channels: {
      messenger: emptyChannel('messenger'),
      instagram: emptyChannel('instagram'),
      whatsapp: emptyChannel('whatsapp'),
      telegram: { bot_token: '', bot_token_last4: '', bot_username: '', secret_token: '', connected_at: '' },
    },
    created_at: '',
    updated_at: '',
  };
}

export function normalizeSocialConfig(record, brandCode = '') {
  const raw = record && typeof record === 'object' ? record : {};
  const base = emptySocialConfig(brandCode || raw.brand_code || '');
  const channels = raw.channels && typeof raw.channels === 'object' ? raw.channels : {};
  const out = {
    ...base,
    client_id: String(raw.client_id || '').trim(),
    brand_id: String(raw.brand_id || '').trim(),
    webhook_code: isValidWebhookCode(raw.webhook_code) ? raw.webhook_code : '',
    verify_token: String(raw.verify_token || '').trim(),
    created_at: String(raw.created_at || '').trim(),
    updated_at: String(raw.updated_at || '').trim(),
  };
  for (const channel of SOCIAL_CHANNELS) {
    const source = channels[channel] && typeof channels[channel] === 'object' ? channels[channel] : {};
    const merged = { ...emptyChannel(channel) };
    if (channel === 'telegram') {
      merged.bot_username = String(source.bot_username || '').replace(/^@+/, '').trim().slice(0, 64);
      merged.secret_token = String(source.secret_token || '').trim();
      merged.connected_at = String(source.connected_at || '').trim();
    }
    for (const field of CHANNEL_FIELDS[channel] || []) {
      if (field.type === 'secret') {
        merged[field.key] = isEncryptedValue(source[field.key]) ? source[field.key] : '';
        merged[field.last4] = String(source[field.last4] || '').trim().slice(0, 8);
      } else {
        merged[field.key] = String(source[field.key] || '').trim().slice(0, field.max || 64);
      }
    }
    out.channels[channel] = merged;
  }
  return out;
}

// Merges one channel's submitted fields into the stored record. A masked/blank secret
// keeps the existing ciphertext (the user never has to retype it).
export async function applyChannelInput(env, config, channel, input = {}) {
  if (!SOCIAL_CHANNELS.includes(channel)) return config;
  const next = normalizeSocialConfig(config, config?.brand_code || '');
  const target = next.channels[channel];
  const source = input && typeof input === 'object' ? input : {};
  for (const field of CHANNEL_FIELDS[channel] || []) {
    if (!(field.key in source)) continue;
    const incoming = source[field.key];
    if (field.type === 'secret') {
      if (isMaskedOrBlank(incoming)) continue;
      const plaintext = String(incoming).trim();
      if (!plaintext) continue;
      target[field.key] = await encryptSecret(env, plaintext);
      target[field.last4] = plaintext.slice(-4);
    } else {
      target[field.key] = String(incoming === null || incoming === undefined ? '' : incoming).trim().slice(0, field.max || 64);
    }
  }
  return next;
}

export function channelConfigured(config, channel) {
  const channels = config?.channels || {};
  const entry = channels[channel] || {};
  if (channel === 'messenger') return Boolean(entry.page_id && entry.page_access_token && entry.meta_app_secret);
  if (channel === 'instagram') return Boolean(entry.account_id && entry.page_access_token && entry.meta_app_secret);
  if (channel === 'whatsapp') return Boolean(entry.phone_number_id && entry.access_token && entry.meta_app_secret);
  if (channel === 'telegram') return Boolean(entry.bot_token && entry.bot_username);
  return false;
}

export function webhookUrlFor(baseUrl, kind, webhookCode) {
  const base = String(baseUrl || 'https://api.socialagent.site').replace(/\/+$/, '');
  const code = String(webhookCode || '').trim();
  if (!kind || !code) return '';
  return `${base}/webhooks/${kind}/${code}`;
}


// Secret-free projection for every dashboard GET. Booleans + masked last-4 only.
export function publicSocialConfigView(config, { baseUrl = 'https://api.socialagent.site', clientId = '', brandId = '' } = {}) {
  const record = normalizeSocialConfig(config, config?.brand_code || '');
  const code = record.webhook_code;
  const view = {
    ok: true,
    brand_code: record.brand_code,
    client_id: clientId || record.client_id,
    brand_id: brandId || record.brand_id,
    webhook_code: code,
    webhook_urls: {
      meta: webhookUrlFor(baseUrl, 'meta', code),
      telegram: webhookUrlFor(baseUrl, 'telegram', code),
    },
    verify_token: record.verify_token,
    channels: {},
    updated_at: record.updated_at,
  };
  for (const channel of SOCIAL_CHANNELS) {
    const entry = record.channels[channel] || {};
    const item = { configured: channelConfigured(record, channel) };
    if (channel === 'messenger') {
      Object.assign(item, {
        page_id: entry.page_id || '',
        has_page_token: Boolean(entry.page_access_token),
        page_token_last4: entry.page_token_last4 || '',
        has_app_secret: Boolean(entry.meta_app_secret),
        app_secret_last4: entry.app_secret_last4 || '',
      });
    } else if (channel === 'instagram') {
      Object.assign(item, {
        account_id: entry.account_id || '',
        has_page_token: Boolean(entry.page_access_token),
        page_token_last4: entry.page_token_last4 || '',
        has_app_secret: Boolean(entry.meta_app_secret),
        app_secret_last4: entry.app_secret_last4 || '',
      });
    } else if (channel === 'whatsapp') {
      Object.assign(item, {
        phone_number_id: entry.phone_number_id || '',
        waba_id: entry.waba_id || '',
        has_access_token: Boolean(entry.access_token),
        access_token_last4: entry.access_token_last4 || '',
        has_app_secret: Boolean(entry.meta_app_secret),
        app_secret_last4: entry.app_secret_last4 || '',
      });
    } else if (channel === 'telegram') {
      Object.assign(item, {
        bot_username: entry.bot_username || '',
        has_bot_token: Boolean(entry.bot_token),
        bot_token_last4: entry.bot_token_last4 || '',
        connected_at: entry.connected_at || '',
      });
    }
    view.channels[channel] = item;
  }
  return view;
}

export default {
  WEBHOOK_CODE_BYTES,
  VERIFY_TOKEN_BYTES,
  TELEGRAM_SECRET_BYTES,
  DEDUPE_TTL_SECONDS,
  SOCIAL_CHANNELS,
  WEBHOOK_CODE_RE,
  randomBase64Url,
  generateWebhookCode,
  generateVerifyToken,
  generateTelegramSecretToken,
  isValidWebhookCode,
  encryptionSecret,
  hasEncryptionSecret,
  encryptSecret,
  decryptSecret,
  isEncryptedValue,
  maskTail,
  isMaskedOrBlank,
  webhookRecordKey,
  socialConfigKey,
  metaPageKey,
  dedupeKey,
  emptySocialConfig,
  normalizeSocialConfig,
  applyChannelInput,
  channelConfigured,
  webhookUrlFor,
  publicSocialConfigView,
};

