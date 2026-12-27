// Delivers an AI reply back to the channel that received it, using the brand's OWN
// credentials from the Social Custom Agent config (`section:site:{client}:{brand}:agent_social`).
//
// Nothing is hardcoded and no token is ever logged. A delivery failure never fails the
// queue job (the reply is already stored for the dashboard).

import { readKvJson } from '../../shared/sectionRuntime.js';

export const SOCIAL_CHANNELS = Object.freeze(['messenger', 'instagram', 'whatsapp', 'telegram', 'tiktok', 'web']);

export function normalizeChannel(value) {
  const channel = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (channel === 'facebook' || channel === 'fb' || channel === 'page') return 'messenger';
  if (channel === 'ig' || channel === 'instagram_dm') return 'instagram';
  if (channel === 'wa' || channel === 'whatsapp_cloud') return 'whatsapp';
  if (channel === 'tg') return 'telegram';
  if (channel === 'tt' || channel === 'tiktok_dm') return 'tiktok';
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

// ---------- TikTok Business Messaging (brand's own OAuth token) ----------

export function tiktokTokenKey(brandCode) {
  return `social:tiktok:${String(brandCode || '').trim()}`;
}

export async function readTikTokToken(env, brandCode) {
  const kv = env?.BRAND_KV;
  const brand = String(brandCode || '').trim();
  if (!kv || typeof kv.get !== 'function' || !brand) return null;
  try {
    const raw = await kv.get(tiktokTokenKey(brand));
    const record = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return record && typeof record === 'object' ? record : null;
  } catch {
    return null;
  }
}

async function refreshTikTokToken(env, brandCode, record) {
  const clientKey = String(env?.TIKTOK_CLIENT_KEY || '').trim();
  const clientSecret = String(env?.TIKTOK_CLIENT_SECRET || '').trim();
  const refreshToken = String(record?.refresh_token || '').trim();
  if (!clientKey || !clientSecret || !refreshToken) return null;
  try {
    const response = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }).toString(),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.access_token) return null;
    const next = {
      ...record,
      access_token: data.access_token,
      refresh_token: data.refresh_token || refreshToken,
      expires_at: Date.now() + (Number(data.expires_in) || 86400) * 1000,
      updated_at: new Date().toISOString(),
    };
    if (env?.BRAND_KV && typeof env.BRAND_KV.put === 'function') {
      await env.BRAND_KV.put(tiktokTokenKey(brandCode), JSON.stringify(next));
    }
    return next;
  } catch {
    return null;
  }
}

export async function sendTikTokReply(env, { brandCode = '', recipient = '', text = '' } = {}) {
  const to = String(recipient || '').trim();
  const body = String(text || '').trim();
  if (!to || !body) return { ok: false, error: 'not_deliverable' };
  let record = await readTikTokToken(env, brandCode);
  if (!record?.access_token) return { ok: false, error: 'tiktok_token_missing' };
  if (Number(record.expires_at) && Number(record.expires_at) <= Date.now() + 60 * 1000) {
    record = await refreshTikTokToken(env, brandCode, record);
    if (!record?.access_token) return { ok: false, error: 'tiktok_refresh_failed' };
  }
  const endpoint = String(env?.TIKTOK_MESSAGE_API || 'https://open.tiktokapis.com/v2/business/message/send/');
  return postJson(endpoint, {
    recipient_id: to,
    message: { type: 'text', text: body },
  }, { authorization: `Bearer ${record.access_token}` });
}

export async function sendSocialReply(env, { channel = 'web', recipient = '', text = '', config = {}, brandCode = '' } = {}) {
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

  if (target === 'tiktok') {
    // Brand's own OAuth token in BRAND_KV (`social:tiktok:{brand}`); refreshed with the
    // brand's refresh_token when it is about to expire.
    return sendTikTokReply(env, { brandCode, recipient: to, text: body });
  }

  return { ok: false, error: 'unsupported_channel' };
}

export default {
  SOCIAL_CHANNELS,
  normalizeChannel,
  readSocialAgentConfig,
  composeSocialText,
  sendSocialReply,
  readTikTokToken,
  sendTikTokReply,
  tiktokTokenKey,
};
