// Delivers an AI reply back to the channel that received it, using the brand's OWN
// encrypted BYOK credentials from `social:config:{brand_code}` in BRAND_KV.
//
// Channels: Messenger, Instagram DM, Telegram. The WhatsApp Business Cloud API is removed
// (WhatsApp Baileys is a separate service, Prompt 5).
//
// Nothing is hardcoded and no token is ever logged. A delivery failure never fails the
// queue job (the reply is already stored for the dashboard).
//
// Legacy compatibility: a brand that saved the old Social Custom Agent form still has
// `section:site:{client}:{brand}:agent_social`; it is used only when the new BYOK record
// has no credential for that channel.

import { readKvJson } from '../../shared/sectionRuntime.js';
import { AI_ACTIONS, signedAiHeaders } from '../../shared/aiSignature.js';
import { decryptSecret, normalizeSocialConfig, socialConfigKey } from '../../shared/socialAgent.js';
import { telegramSendMessage } from '../../shared/telegramBot.js';

export const SOCIAL_CHANNELS = Object.freeze(['messenger', 'instagram', 'telegram', 'whatsapp_baileys', 'web']);

export function normalizeChannel(value) {
  const channel = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (channel === 'facebook' || channel === 'fb' || channel === 'page') return 'messenger';
  if (channel === 'ig' || channel === 'instagram_dm') return 'instagram';
  if (channel === 'tg') return 'telegram';
  if (channel === 'baileys' || channel === 'whatsapp_baileys') return 'whatsapp_baileys';
  // The WhatsApp Business Cloud API (`wa` / `whatsapp_cloud`) is removed: an old stored
  // value is treated as a plain web reply instead of a deliverable channel.
  return SOCIAL_CHANNELS.includes(channel) ? channel : 'web';
}

// Legacy dashboard document (kept read-only for existing brands).
export async function readSocialAgentConfig(env, { clientId = '', brandId = '' } = {}) {
  if (!clientId || !brandId) return {};
  const document = await readKvJson(
    env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
    `section:site:${String(clientId).toLowerCase()}:${brandId}:agent_social`,
    null,
  );
  return document && typeof document.config === 'object' ? document.config : {};
}

// New BYOK record: decrypts only the credential the reply channel needs.
export async function readBrandSocialConfig(env, { brandCode = '' } = {}) {
  const brand = String(brandCode || '').trim();
  if (!brand) return {};
  const stored = await readKvJson(env?.BRAND_KV, socialConfigKey(brand), null);
  const config = normalizeSocialConfig(stored, brand);
  const channels = config.channels;
  return {
    messengerPageToken: await decryptSecret(env, channels.messenger.page_access_token),
    instagramPageToken: await decryptSecret(env, channels.instagram.page_access_token),
    metaPageToken: await decryptSecret(env, channels.messenger.page_access_token)
      || await decryptSecret(env, channels.instagram.page_access_token),
    telegramBotToken: await decryptSecret(env, channels.telegram.bot_token),
  };
}

// Reply + real product cards (name, real price, server-signed link) as plain text.
export function composeSocialText(result = {}) {
  const parts = [String(result.reply || '').trim()];
  for (const product of Array.isArray(result.products) ? result.products : []) {
    const price = product.price > 0 ? `${product.price} ${product.currency || 'BDT'}` : '';
    const stock = product.stock === 0 ? ' (Out of stock)' : '';
    parts.push([`• ${product.name}${price ? ` — ${price}` : ''}${stock}`, product.link || ''].filter(Boolean).join('\n'));
  }
  return parts.filter(Boolean).join('\n\n').slice(0, 3800);
}

async function postJson(url, body, headers = {}) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

export async function sendSocialReply(env, { channel = 'web', recipient = '', text = '', config = {}, brandCode = '' } = {}) {
  const target = normalizeChannel(channel);
  const body = String(text || '').trim();
  const to = String(recipient || '').trim();
  if (!body || !to || target === 'web') return { ok: false, error: 'not_deliverable' };

  // BYOK record wins; the legacy dashboard document fills only a missing channel token.
  const byok = await readBrandSocialConfig(env, { brandCode });
  const legacy = config && typeof config === 'object' ? config : {};

  if (target === 'messenger' || target === 'instagram') {
    const token = String(
      (target === 'messenger' ? byok.messengerPageToken : byok.instagramPageToken) || byok.metaPageToken || legacy.metaPageToken || '',
    ).trim();
    if (!token) return { ok: false, error: 'meta_token_missing' };
    return postJson(`https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`, {
      recipient: { id: to },
      messaging_type: 'RESPONSE',
      message: { text: body },
    });
  }

  if (target === 'telegram') {
    const token = String(byok.telegramBotToken || legacy.telegramBotToken || '').trim();
    if (!token) return { ok: false, error: 'telegram_token_missing' };
    // 429 `retry_after` is honoured once by the helper, so a busy bot never drops a reply.
    return telegramSendMessage(token, { chatId: to, text: body });
  }

  if (target === 'whatsapp_baileys') {
    const bridge = env?.BAILEYS_BRIDGE_WORKER;
    const secret = String(env?.HMAC_SECRET || '');
    const brand = String(brandCode || '').trim();
    if (!bridge || typeof bridge.fetch !== 'function') return { ok: false, error: 'baileys_bridge_unavailable' };
    if (secret.length < 32 || !brand) return { ok: false, error: 'baileys_signing_unavailable' };
    const payload = JSON.stringify({ brand_code: brand, to, message: body });
    const headers = await signedAiHeaders(secret, {
      action: AI_ACTIONS.BAILEYS_SEND,
      brand,
      body: payload,
    });
    try {
      const response = await bridge.fetch(new Request('https://baileys-bridge-worker/internal/baileys/send', {
        method: 'POST',
        headers,
        body: payload,
      }));
      return { ok: response.ok, status: response.status };
    } catch (error) {
      return { ok: false, error: String(error?.message || error).slice(0, 120) };
    }
  }

  return { ok: false, error: 'unsupported_channel' };
}

export default {
  SOCIAL_CHANNELS,
  normalizeChannel,
  readSocialAgentConfig,
  readBrandSocialConfig,
  composeSocialText,
  sendSocialReply,
};
