// Delivers an AI reply back to the channel that received it, using the brand's OWN
// credentials from the Social Custom Agent config (`section:site:{client}:{brand}:agent_social`).
//
// Nothing is hardcoded and no token is ever logged. A delivery failure never fails the
// queue job (the reply is already stored for the dashboard).

import { readKvJson } from '../../shared/sectionRuntime.js';

export const SOCIAL_CHANNELS = Object.freeze(['messenger', 'instagram', 'whatsapp', 'telegram', 'web']);

export function normalizeChannel(value) {
  const channel = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (channel === 'facebook' || channel === 'fb' || channel === 'page') return 'messenger';
  if (channel === 'ig' || channel === 'instagram_dm') return 'instagram';
  if (channel === 'wa' || channel === 'whatsapp_cloud') return 'whatsapp';
  if (channel === 'tg') return 'telegram';
  return SOCIAL_CHANNELS.includes(channel) ? channel : 'web';
}

export async function readSocialAgentConfig(env, { clientId = '', brandId = '' } = {}) {
  if (!clientId || !brandId) return {};
  const document = await readKvJson(
    env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
    `section:site:${String(clientId).toLowerCase()}:${brandId}:agent_social`,
    null,
  );
  return document && typeof document.config === 'object' ? document.config : {};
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

async function postJson(url, body) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

export async function sendSocialReply(env, { channel = 'web', recipient = '', text = '', config = {} } = {}) {
  const target = normalizeChannel(channel);
  const body = String(text || '').trim();
  const to = String(recipient || '').trim();
  if (!body || !to || target === 'web') return { ok: false, error: 'not_deliverable' };

  if (target === 'messenger' || target === 'instagram') {
    const token = String(config.metaPageToken || '').trim();
    if (!token) return { ok: false, error: 'meta_token_missing' };
    return postJson(`https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`, {
      recipient: { id: to },
      messaging_type: 'RESPONSE',
      message: { text: body },
    });
  }

  if (target === 'whatsapp') {
    const token = String(config.whatsappAccessToken || '').trim();
    const phoneId = String(config.whatsappPhoneId || '').trim();
    if (!token || !phoneId) return { ok: false, error: 'whatsapp_config_missing' };
    return postJson(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body },
    });
  }

  if (target === 'telegram') {
    const token = String(config.telegramBotToken || '').trim();
    if (!token) return { ok: false, error: 'telegram_token_missing' };
    return postJson(`https://api.telegram.org/bot${token}/sendMessage`, {
      chat_id: to,
      text: body,
      disable_web_page_preview: false,
    });
  }

  return { ok: false, error: 'unsupported_channel' };
}

export default {
  SOCIAL_CHANNELS,
  normalizeChannel,
  readSocialAgentConfig,
  composeSocialText,
  sendSocialReply,
};
