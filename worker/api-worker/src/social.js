// apiworker — Social Agent dashboard API (100% BYOK).
//
//   GET  /api/social/config?brand_id=        secret-free view (booleans + masked last-4)
//   POST /api/social/config                  save BYOK creds (preserve masked secrets)
//   POST /api/social/webhook/regenerate      new opaque webhook_code + verify token
//   POST /api/social/disconnect              disconnect one channel cleanly
//
// Every route is same-origin, session-authenticated (authworker `/api/auth/me`), CSRF
// guarded and brand-ownership checked (IDOR-safe). Nothing central is ever used as a
// fallback: a brand's own Meta app secret / page token / bot token is the only credential.
//
// Storage is the existing BRAND_KV (see shared/socialAgent.js). No new KV namespace.

import { apiError, jsonResponse, readJsonBody, timingSafeEqualText } from './http.js';
import { readKvJson, writeKvJson, deleteKvKey } from '../../shared/sectionRuntime.js';
import {
  applyChannelInput,
  channelConfigured,
  decryptSecret,
  encryptSecret,
  encryptionSecret,
  generateTelegramSecretToken,
  generateVerifyToken,
  generateWebhookCode,
  hasEncryptionSecret,
  isMaskedOrBlank,
  isValidWebhookCode,
  metaPageKey,
  normalizeSocialConfig,
  publicSocialConfigView,
  socialConfigKey,
  webhookRecordKey,
  webhookUrlFor,
} from '../../shared/socialAgent.js';
import { telegramDeleteWebhook, telegramGetMe, telegramSetWebhook } from '../../shared/telegramBot.js';

export const SOCIAL_API_PREFIX = '/api/social';
const BRAND_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,119}$/;

export function socialBaseUrl(env) {
  return String(env?.API_PUBLIC_URL || 'https://api.socialagent.site').replace(/\/+$/, '');
}

function allowedOrigins(env) {
  return String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

// A cookie-authenticated write must come from an allowed origin AND carry the dashboard's
// custom header, so a third-party page can never forge it.
export function checkSocialWriteGuard(request, env) {
  const origin = request.headers.get('origin') || '';
  if (origin && !allowedOrigins(env).includes(origin)) {
    return apiError(403, 'csrf_origin_rejected', 'This origin is not allowed to change dashboard data.');
  }
  const custom = (request.headers.get('x-requested-with') || request.headers.get('x-csrf-token') || '').trim();
  if (!custom) {
    return apiError(403, 'csrf_header_missing', 'A state-changing request needs the x-requested-with header.');
  }
  return null;
}

// Owner session via the existing AUTH_WORKER service binding (apiworker keeps no JWT secret).
export async function requireSocialOwner(request, env) {
  const target = env?.AUTH_WORKER;
  if (!target || typeof target.fetch !== 'function') {
    return { ok: false, response: apiError(503, 'auth_unavailable', 'Sign-in verification is not available.') };
  }
  const headers = new Headers({ accept: 'application/json' });
  const cookie = request.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('authorization', authorization);
  try {
    const response = await target.fetch(new Request('https://authworker/api/auth/me', { headers }));
    if (!response.ok) return { ok: false, response: apiError(401, 'unauthorized', 'Sign in first.') };
    const data = await response.json().catch(() => null);
    const clientId = String(data?.user?.client_id || '').trim().toLowerCase();
    const email = String(data?.user?.email || '').trim().toLowerCase();
    if (data?.ok !== true || !clientId) {
      return { ok: false, response: apiError(401, 'unauthorized', 'Sign in first.') };
    }
    return { ok: true, clientId, email };
  } catch {
    return { ok: false, response: apiError(503, 'auth_unavailable', 'Sign-in verification is not available.') };
  }
}

// Reads `brand:{client_id}:{brand_id}` and refuses another client's brand.
export async function requireOwnedBrand(env, clientId, brandId) {
  const id = String(brandId || '').trim();
  if (!id || !BRAND_ID_RE.test(id)) {
    return { ok: false, response: apiError(400, 'invalid_brand_id', 'The brand id is not valid.') };
  }
  const record = await readKvJson(env?.BRAND_KV, `brand:${clientId}:${id}`, null);
  if (!record) {
    return { ok: false, response: apiError(404, 'brand_not_found', 'This brand does not exist for this client.') };
  }
  if (String(record.client_id || clientId) !== clientId) {
    return { ok: false, response: apiError(403, 'cross_tenant_denied', 'This brand belongs to another client.') };
  }
  const brandCode = String(record.brand_unique_code || record.brand_code || '').trim();
  if (!brandCode) {
    return { ok: false, response: apiError(409, 'brand_code_missing', 'This brand has no brand code yet.') };
  }
  return { ok: true, brandCode, record };
}

export async function loadSocialConfig(env, brandCode) {
  const stored = await readKvJson(env?.BRAND_KV, socialConfigKey(brandCode), null);
  return normalizeSocialConfig(stored, brandCode);
}

export async function saveSocialConfig(env, config) {
  const record = normalizeSocialConfig(config, config?.brand_code || '');
  record.updated_at = new Date().toISOString();
  const ok = await writeKvJson(env?.BRAND_KV, socialConfigKey(record.brand_code), record);
  return ok ? record : null;
}

// Ensures the brand has an opaque webhook_code + a unique verify token.
export async function ensureWebhookIdentity(env, config, { clientId = '', brandId = '' } = {}) {
  const next = normalizeSocialConfig(config, config?.brand_code || '');
  let changed = false;
  const now = new Date().toISOString();
  if (!isValidWebhookCode(next.webhook_code)) {
    next.webhook_code = generateWebhookCode();
    changed = true;
  }
  if (!next.verify_token) {
    next.verify_token = generateVerifyToken();
    changed = true;
  }
  if (!next.created_at) next.created_at = now;
  if (clientId) next.client_id = clientId;
  if (brandId) next.brand_id = brandId;
  const mapping = await readKvJson(env?.BRAND_KV, webhookRecordKey(next.webhook_code), null);
  if (changed || !mapping) {
    await writeKvJson(env?.BRAND_KV, webhookRecordKey(next.webhook_code), {
      brand_code: next.brand_code,
      client_id: next.client_id,
      brand_id: next.brand_id,
      created_at: next.created_at,
    });
  }
  return next;
}

// `webhook_code -> { brand, clientId, brandId }` (404 upstream when absent).
export async function readWebhookBrand(env, webhookCode) {
  if (!isValidWebhookCode(webhookCode)) return null;
  const record = await readKvJson(env?.BRAND_KV, webhookRecordKey(webhookCode), null);
  const brand = String(record?.brand_code || '').trim();
  if (!brand) return null;
  return {
    brand,
    clientId: String(record.client_id || '').trim(),
    brandId: String(record.brand_id || '').trim(),
  };
}

// Keeps `meta:page:{id}` in sync so an inbound Messenger/IG event can be mapped back to
// the brand (and deletes the stale id when the user replaces it).
//
// Cross-brand hijack guard: `meta:page:{id}` is a GLOBAL index, so before writing we read
// the existing record. If it already belongs to a DIFFERENT `brand_unique_code` or
// `client_id`, the write is refused with `page_id_already_claimed` (409 upstream) — one
// brand can never steal another brand's page id and receive its inbound messages.
// The stale `previousPageId` is only deleted AFTER the claim check passes, so a rejected
// save never destroys the caller's own existing mapping.
export async function syncMetaPageIndex(env, { brandCode, clientId, brandId, pageId, previousPageId }) {
  const next = String(pageId || '').trim();
  const previous = String(previousPageId || '').trim();
  const brand = String(brandCode || '').trim();
  const client = String(clientId || '').trim();
  if (!next) {
    if (previous) await deleteKvKey(env?.BRAND_KV, metaPageKey(previous));
    return { ok: true, claimed: false };
  }
  const existing = await readKvJson(env?.BRAND_KV, metaPageKey(next), null);
  if (existing) {
    const existingBrand = String(existing.brand_unique_code || '').trim();
    const existingClient = String(existing.client_id || '').trim();
    const sameBrand = Boolean(brand) && existingBrand === brand;
    const sameClient = !existingClient || existingClient === client;
    if (!sameBrand || !sameClient) {
      return { ok: false, error: 'page_id_already_claimed' };
    }
  }
  if (previous && previous !== next) await deleteKvKey(env?.BRAND_KV, metaPageKey(previous));
  const written = await writeKvJson(env?.BRAND_KV, metaPageKey(next), {
    brand_unique_code: brand,
    client_id: client,
    brand_id: brandId,
    updated_at: new Date().toISOString(),
  });
  return written ? { ok: true, claimed: true } : { ok: false, error: 'kv_write_failed' };
}

// Telegram auto-configuration: the ONLY credential the client pastes is the Bot Token.
export async function connectTelegram(env, config, botToken, { baseUrl } = {}) {
  const token = String(botToken || '').trim();
  if (!token) return { ok: false, error: 'telegram_bot_token_missing' };
  const me = await telegramGetMe(token);
  if (!me.ok || !me.username) {
    return { ok: false, error: 'telegram_bot_token_invalid' };
  }
  const next = normalizeSocialConfig(config, config?.brand_code || '');
  next.channels.telegram.bot_username = me.username;
  next.channels.telegram.connected_at = new Date().toISOString();
  if (!next.channels.telegram.secret_token) next.channels.telegram.secret_token = generateTelegramSecretToken();
  const url = webhookUrlFor(baseUrl || socialBaseUrl(env), 'telegram', next.webhook_code);
  const registered = await telegramSetWebhook(token, { url, secretToken: next.channels.telegram.secret_token });
  return {
    ok: true,
    config: next,
    username: me.username,
    webhook_url: url,
    webhook_ok: registered.ok,
    webhook_error: registered.ok ? '' : registered.error,
  };
}

export async function disconnectTelegram(env, config) {
  const next = normalizeSocialConfig(config, config?.brand_code || '');
  const token = await decryptSecret(env, next.channels.telegram.bot_token);
  if (token) await telegramDeleteWebhook(token);
  next.channels.telegram = {
    bot_token: '',
    bot_token_last4: '',
    bot_username: '',
    secret_token: '',
    connected_at: '',
  };
  return next;
}

export function viewOf(env, config, { clientId, brandId } = {}) {
  return publicSocialConfigView(config, { baseUrl: socialBaseUrl(env), clientId, brandId });
}

export { decryptSecret, encryptionSecret, hasEncryptionSecret, isMaskedOrBlank, timingSafeEqualText };


// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function resolveContext(request, env, { write = false } = {}) {
  if (write) {
    const guard = checkSocialWriteGuard(request, env);
    if (guard) return { ok: false, response: guard };
  }
  const owner = await requireSocialOwner(request, env);
  if (!owner.ok) return owner;
  return { ok: true, clientId: owner.clientId, email: owner.email };
}

export const BASE_SOCIAL_CHANNELS = 1;

export function countConfiguredSocialChannels(config) {
  if (!config || typeof config !== 'object' || !config.channels) return 0;
  return ['messenger', 'instagram', 'telegram'].filter((name) => channelConfigured(config, name)).length;
}

export async function readAllowedSocialChannels(env, clientId, now = Date.now()) {
  const rawClientId = String(clientId || '').trim();
  if (!rawClientId) return BASE_SOCIAL_CHANNELS;
  const keys = [`client:${rawClientId}:services`];
  const lower = rawClientId.toLowerCase();
  if (lower !== rawClientId) keys.push(`client:${lower}:services`);
  const kvs = [env?.BRAND_KV, env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV].filter((kv) => kv && typeof kv.get === 'function');
  if (!kvs.length) return BASE_SOCIAL_CHANNELS;
  try {
    const merged = {};
    for (const kv of kvs) {
      for (const key of keys) {
        const raw = await kv.get(key);
        if (!raw) continue;
        const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!doc || typeof doc !== 'object') continue;
        const map = doc.services && typeof doc.services === 'object' ? doc.services : doc;
        for (const [id, entry] of Object.entries(map)) {
          if (entry && typeof entry === 'object' && !merged[id]) {
            merged[id] = entry;
          }
        }
      }
    }
    const isActive = (entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (entry.status !== 'on' && entry.active !== true) return false;
      const expires = Date.parse(entry.expires_at || '');
      return Number.isFinite(expires) && expires > now;
    };
    // Extra channels pause automatically when Social Bot Base / Digital Social Base expires.
    const hasBaseEntry = Boolean(merged.social_bot_base || merged.digital_social_base);
    if (hasBaseEntry && !isActive(merged.social_bot_base) && !isActive(merged.digital_social_base)) {
      return BASE_SOCIAL_CHANNELS;
    }
    const extra = merged.extra_channel;
    if (!isActive(extra)) return BASE_SOCIAL_CHANNELS;
    const qty = Math.floor(Number(extra.qty || extra.quantity || extra.packs || 1));
    return BASE_SOCIAL_CHANNELS + (Number.isFinite(qty) && qty > 0 ? qty : 1);
  } catch {
    return BASE_SOCIAL_CHANNELS;
  }
}

export async function enforceSocialChannelLimit(env, clientId, previousConfig, nextConfig, now = Date.now()) {
  const prevCount = countConfiguredSocialChannels(previousConfig);
  const nextCount = countConfiguredSocialChannels(nextConfig);
  const allowedCount = await readAllowedSocialChannels(env, clientId, now);
  if (nextCount > prevCount && nextCount > allowedCount) {
    return {
      ok: false,
      error: 'extra_channel_required',
      message: 'Base plan includes 1 active social channel. Purchase Extra Channel in Service & Billing to enable another.',
      upgrade_url: '/dashboard?section=my&tab=billing&addon=extra_channel',
      active_count: nextCount,
      allowed_count: allowedCount,
    };
  }
  return { ok: true, active_count: nextCount, allowed_count: allowedCount };
}

async function handleGetConfig(request, env, url) {
  const ctx = await resolveContext(request, env);
  if (!ctx.ok) return ctx.response;
  const owned = await requireOwnedBrand(env, ctx.clientId, url.searchParams.get('brand_id') || '');
  if (!owned.ok) return owned.response;
  let config = await loadSocialConfig(env, owned.brandCode);
  config = await ensureWebhookIdentity(env, config, { clientId: ctx.clientId, brandId: String(url.searchParams.get('brand_id') || '') });
  const saved = await saveSocialConfig(env, config);
  if (!saved) return apiError(503, 'kv_write_failed', 'The Social Agent configuration could not be read.');
  const allowedCount = await readAllowedSocialChannels(env, ctx.clientId);
  return jsonResponse({
    ...viewOf(env, saved, { clientId: ctx.clientId, brandId: saved.brand_id }),
    channel_limits: {
      active_count: countConfiguredSocialChannels(saved),
      allowed_count: allowedCount,
    },
  });
}

async function handleSaveConfig(request, env) {
  const ctx = await resolveContext(request, env, { write: true });
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body.ok) return apiError(400, body.error, 'Send a valid JSON object body.');
  const brandId = String(body.value.brand_id || '').trim();
  const owned = await requireOwnedBrand(env, ctx.clientId, brandId);
  if (!owned.ok) return owned.response;
  if (!hasEncryptionSecret(env)) {
    return apiError(503, 'encryption_secret_missing', 'Secure credential storage is not configured.');
  }

  let config = await ensureWebhookIdentity(env, await loadSocialConfig(env, owned.brandCode), {
    clientId: ctx.clientId,
    brandId,
  });
  const previousConfig = JSON.parse(JSON.stringify(config));
  const incoming = body.value.channels && typeof body.value.channels === 'object' ? body.value.channels : {};
  const warnings = [];

  // Meta channels (Messenger / Instagram) — BYOK only. WhatsApp Business Cloud API is
  // removed; the WhatsApp Baileys bridge ships separately (Prompt 5).
  for (const channel of ['messenger', 'instagram']) {
    const input = incoming[channel];
    if (!input || typeof input !== 'object') continue;
    const previousId = config.channels[channel].page_id || config.channels[channel].account_id;
    config = await applyChannelInput(env, config, channel, input);
    const nextId = config.channels[channel].page_id || config.channels[channel].account_id;
    const indexed = await syncMetaPageIndex(env, {
      brandCode: owned.brandCode,
      clientId: ctx.clientId,
      brandId,
      pageId: nextId,
      previousPageId: previousId,
    });
    if (!indexed.ok) {
      // One page id can never be claimed by two brands: refuse the whole save.
      return apiError(
        409,
        indexed.error || 'page_id_already_claimed',
        'This Meta page/account id is already connected to another brand.',
      );
    }
  }

  // Telegram: Bot Token ONLY. Validate with getMe, then register the webhook automatically.
  const telegramInput = incoming.telegram && typeof incoming.telegram === 'object' ? incoming.telegram : null;
  if (telegramInput && !isMaskedOrBlank(telegramInput.bot_token)) {
    const connected = await connectTelegram(env, config, telegramInput.bot_token, { baseUrl: socialBaseUrl(env) });
    if (!connected.ok) {
      return apiError(400, connected.error, 'This Telegram Bot Token was rejected by Telegram.');
    }
    config = connected.config;
    config.channels.telegram.bot_token = await encryptSecret(env, String(telegramInput.bot_token).trim());
    config.channels.telegram.bot_token_last4 = String(telegramInput.bot_token).trim().slice(-4);
    if (!connected.webhook_ok) warnings.push('telegram_webhook_failed');
  } else if (telegramInput && telegramInput.bot_username !== undefined) {
    config.channels.telegram.bot_username = String(telegramInput.bot_username || '').replace(/^@+/, '').trim().slice(0, 64);
  }

  const limitCheck = await enforceSocialChannelLimit(env, ctx.clientId, previousConfig, config);
  if (!limitCheck.ok) {
    return jsonResponse({
      ok: false,
      error: limitCheck.error,
      message: limitCheck.message,
      upgrade_url: limitCheck.upgrade_url,
      active_count: limitCheck.active_count,
      allowed_count: limitCheck.allowed_count,
    }, 402);
  }

  const saved = await saveSocialConfig(env, config);
  if (!saved) return apiError(503, 'kv_write_failed', 'The Social Agent configuration could not be saved.');
  return jsonResponse({
    ...viewOf(env, saved, { clientId: ctx.clientId, brandId }),
    saved: true,
    warnings,
    telegram_configured: channelConfigured(saved, 'telegram'),
    channel_limits: {
      active_count: limitCheck.active_count,
      allowed_count: limitCheck.allowed_count,
    },
  });
}


// New opaque code + new verify token (+ new Telegram secret_token, re-registered).
async function handleRegenerate(request, env) {
  const ctx = await resolveContext(request, env, { write: true });
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body.ok) return apiError(400, body.error, 'Send a valid JSON object body.');
  const brandId = String(body.value.brand_id || '').trim();
  const owned = await requireOwnedBrand(env, ctx.clientId, brandId);
  if (!owned.ok) return owned.response;
  if (!hasEncryptionSecret(env)) {
    return apiError(503, 'encryption_secret_missing', 'Secure credential storage is not configured.');
  }

  let config = await ensureWebhookIdentity(env, await loadSocialConfig(env, owned.brandCode), {
    clientId: ctx.clientId,
    brandId,
  });
  const oldCode = config.webhook_code;
  const newCode = generateWebhookCode();
  config.webhook_code = newCode;
  config.verify_token = generateVerifyToken();
  if (config.channels.telegram.bot_token) {
    config.channels.telegram.secret_token = generateTelegramSecretToken();
  }
  await writeKvJson(env?.BRAND_KV, webhookRecordKey(newCode), {
    brand_code: owned.brandCode,
    client_id: ctx.clientId,
    brand_id: brandId,
    created_at: config.created_at || new Date().toISOString(),
  });
  if (oldCode && oldCode !== newCode) await deleteKvKey(env?.BRAND_KV, webhookRecordKey(oldCode));

  let telegramWebhook = { attempted: false, ok: false, error: '' };
  const token = await decryptSecret(env, config.channels.telegram.bot_token);
  if (token) {
    telegramWebhook = { attempted: true, ...(await telegramSetWebhook(token, {
      url: webhookUrlFor(socialBaseUrl(env), 'telegram', newCode),
      secretToken: config.channels.telegram.secret_token,
    })) };
  }

  const saved = await saveSocialConfig(env, config);
  if (!saved) return apiError(503, 'kv_write_failed', 'The webhook could not be regenerated.');
  return jsonResponse({
    ...viewOf(env, saved, { clientId: ctx.clientId, brandId }),
    regenerated: true,
    telegram_webhook: telegramWebhook,
  });
}


async function handleDisconnect(request, env) {
  const ctx = await resolveContext(request, env, { write: true });
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body.ok) return apiError(400, body.error, 'Send a valid JSON object body.');
  const brandId = String(body.value.brand_id || '').trim();
  const channel = String(body.value.channel || '').trim().toLowerCase();
  if (!['messenger', 'instagram', 'telegram'].includes(channel)) {
    return apiError(400, 'invalid_channel', 'channel must be messenger, instagram or telegram.');
  }
  const owned = await requireOwnedBrand(env, ctx.clientId, brandId);
  if (!owned.ok) return owned.response;

  let config = await ensureWebhookIdentity(env, await loadSocialConfig(env, owned.brandCode), {
    clientId: ctx.clientId,
    brandId,
  });

  if (channel === 'telegram') {
    config = await disconnectTelegram(env, config);
  } else if (channel === 'messenger') {
    await syncMetaPageIndex(env, {
      brandCode: owned.brandCode,
      clientId: ctx.clientId,
      brandId,
      pageId: '',
      previousPageId: config.channels.messenger.page_id,
    });
    config.channels.messenger = { page_id: '', page_access_token: '', page_token_last4: '', meta_app_secret: '', app_secret_last4: '' };
  } else if (channel === 'instagram') {
    await syncMetaPageIndex(env, {
      brandCode: owned.brandCode,
      clientId: ctx.clientId,
      brandId,
      pageId: '',
      previousPageId: config.channels.instagram.account_id,
    });
    config.channels.instagram = { account_id: '', page_access_token: '', page_token_last4: '', meta_app_secret: '', app_secret_last4: '' };
  }

  const saved = await saveSocialConfig(env, config);
  if (!saved) return apiError(503, 'kv_write_failed', 'The channel could not be disconnected.');
  return jsonResponse({ ...viewOf(env, saved, { clientId: ctx.clientId, brandId }), disconnected: channel });
}


// Router for `/api/social/*`.
export async function handleSocialApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = String(request.method || 'GET').toUpperCase();

  if (path === `${SOCIAL_API_PREFIX}/health`) {
    return jsonResponse({
      ok: true,
      service: 'apiworker',
      surface: 'social-agent',
      byok: true,
      storage: 'kv',
      encryption: hasEncryptionSecret(env),
      channels: ['messenger', 'instagram', 'telegram'],
      whatsapp_baileys: 'coming_soon',
      time: new Date().toISOString(),
    });
  }
  if (path === `${SOCIAL_API_PREFIX}/config`) {
    if (method === 'GET') return handleGetConfig(request, env, url);
    if (method === 'POST') return handleSaveConfig(request, env);
    return apiError(405, 'method_not_allowed', 'Use GET or POST for this endpoint.', { allow: 'GET, POST' });
  }
  if (path === `${SOCIAL_API_PREFIX}/webhook/regenerate`) {
    if (method !== 'POST') return apiError(405, 'method_not_allowed', 'Use POST for this endpoint.', { allow: 'POST' });
    return handleRegenerate(request, env);
  }
  if (path === `${SOCIAL_API_PREFIX}/disconnect`) {
    if (method !== 'POST') return apiError(405, 'method_not_allowed', 'Use POST for this endpoint.', { allow: 'POST' });
    return handleDisconnect(request, env);
  }
  return apiError(404, 'not_found', 'This Social Agent endpoint does not exist.');
}

export default {
  SOCIAL_API_PREFIX,
  socialBaseUrl,
  checkSocialWriteGuard,
  requireSocialOwner,
  requireOwnedBrand,
  loadSocialConfig,
  saveSocialConfig,
  ensureWebhookIdentity,
  readWebhookBrand,
  syncMetaPageIndex,
  connectTelegram,
  disconnectTelegram,
  viewOf,
  handleSocialApi,
};

