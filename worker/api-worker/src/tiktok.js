// TikTok Business Messaging — real OAuth + webhook (no AI Gateway, no Neon).
//
//   GET  /api/social/oauth/tiktok/start?brand=...    -> 302 TikTok authorize URL
//   GET  /api/social/oauth/tiktok/callback           -> exchange code, store token in BRAND_KV
//   GET  /api/social/tiktok/status?brand=...         -> configured / connected (never a token)
//   POST /webhooks/tiktok?brand=...                  -> 200 immediately + dedupe + AI queue
//
// Without TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET every route returns a clean
// `503 tiktok_not_configured` (never a crash, never a fake connect).

import { normalizeBrandCode, readBrandRecord } from '../../shared/brandStore.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { signedAiHeaders } from '../../shared/aiSignature.js';

export const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
export const TIKTOK_SCOPES = 'user.info.basic,biz.creator.info,biz.message.send';
export const TIKTOK_STATE_TTL_SECONDS = 600;
export const TIKTOK_DEFAULT_REDIRECT = 'https://socialagent.site/api/social/oauth/tiktok/callback';
const EVENT_TTL_SECONDS = 24 * 60 * 60;

export function tiktokConfig(env = {}) {
  const clientKey = String(env?.TIKTOK_CLIENT_KEY || '').trim();
  const clientSecret = String(env?.TIKTOK_CLIENT_SECRET || '').trim();
  const redirectUri = String(env?.TIKTOK_REDIRECT_URI || TIKTOK_DEFAULT_REDIRECT).trim();
  return {
    clientKey,
    clientSecret,
    redirectUri,
    configured: Boolean(clientKey && clientSecret),
  };
}

export function tiktokTokenKey(brandCode) {
  return `social:tiktok:${String(brandCode || '').trim()}`;
}

export function tiktokEventKey(eventId) {
  return `social:tiktok:event:${String(eventId || '').trim().slice(0, 120)}`;
}

function base64UrlEncode(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value) {
  const raw = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = raw + '='.repeat((4 - (raw.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

// state = base64url({brand, client_id, ts}) + "." + HMAC(secret, encoded)
export async function signTikTokState(secret, payload) {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const signature = await hmacSha256Hex(secret, `tiktok-state|${encoded}`);
  return `${encoded}.${signature}`;
}

export async function verifyTikTokState(secret, state, now = Date.now()) {
  const [encoded, signature] = String(state || '').split('.');
  if (!encoded || !signature) return { ok: false, error: 'invalid_state' };
  const expected = await hmacSha256Hex(secret, `tiktok-state|${encoded}`);
  if (!timingSafeEqualHex(expected, signature)) return { ok: false, error: 'invalid_state' };
  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    const ts = Number(payload?.ts);
    if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > TIKTOK_STATE_TTL_SECONDS) {
      return { ok: false, error: 'expired_state' };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, error: 'invalid_state' };
  }
}

// Dashboard session check through authworker (same HttpOnly cookie as the dashboard).
// No new shared secret; apiworker never verifies the JWT itself.
export async function requireDashboardClient(request, env) {
  const authWorker = env?.AUTH_WORKER;
  if (!authWorker || typeof authWorker.fetch !== 'function') {
    return { ok: false, status: 503, error: 'auth_worker_unavailable' };
  }
  const cookie = request.headers.get('cookie') || '';
  const authorization = request.headers.get('authorization') || '';
  try {
    const response = await authWorker.fetch(new Request('https://authworker/api/auth/me', {
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(authorization ? { authorization } : {}),
      },
    }));
    const data = await response.json().catch(() => ({}));
    const clientId = String(
      data?.user?.client_id || data?.client_id || data?.profile?.client_id || data?.profile_id || '',
    ).trim();
    if (!response.ok || !clientId) return { ok: false, status: 401, error: 'unauthorized' };
    return { ok: true, clientId, email: String(data?.user?.email || data?.email || data?.profile?.email || '') };
  } catch {
    return { ok: false, status: 502, error: 'auth_worker_unavailable' };
  }
}

export async function buildTikTokAuthorizeUrl(env, { brandCode = '', clientId = '' } = {}) {
  const config = tiktokConfig(env);
  if (!config.configured) return { ok: false, error: 'tiktok_not_configured' };
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return { ok: false, error: 'hmac_secret_not_configured' };
  const state = await signTikTokState(secret, {
    brand: brandCode,
    client_id: clientId,
    ts: Math.floor(Date.now() / 1000),
  });
  const url = new URL(TIKTOK_AUTHORIZE_URL);
  url.searchParams.set('client_key', config.clientKey);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', TIKTOK_SCOPES);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  return { ok: true, url: url.toString(), state };
}

export async function exchangeTikTokCode(env, code) {
  const config = tiktokConfig(env);
  if (!config.configured) return { ok: false, error: 'tiktok_not_configured' };
  try {
    const response = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: config.clientKey,
        client_secret: config.clientSecret,
        code: String(code || ''),
        grant_type: 'authorization_code',
        redirect_uri: config.redirectUri,
      }).toString(),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.access_token) {
      return { ok: false, error: 'tiktok_token_exchange_failed', status: response.status };
    }
    return { ok: true, token: data };
  } catch (error) {
    return { ok: false, error: 'tiktok_token_exchange_failed', reason: String(error?.message || error).slice(0, 120) };
  }
}

export async function storeTikTokToken(env, brandCode, token = {}, clientId = '') {
  const kv = env?.BRAND_KV;
  const brand = String(brandCode || '').trim();
  if (!kv || typeof kv.put !== 'function' || !brand) return { ok: false, error: 'brand_kv_not_configured' };
  const record = {
    access_token: String(token.access_token || ''),
    refresh_token: String(token.refresh_token || ''),
    open_id: String(token.open_id || ''),
    scope: String(token.scope || ''),
    token_type: String(token.token_type || 'Bearer'),
    expires_at: Date.now() + (Number(token.expires_in) || 86400) * 1000,
    client_id: String(clientId || '').trim(),
    updated_at: new Date().toISOString(),
  };
  await kv.put(tiktokTokenKey(brand), JSON.stringify(record));
  return { ok: true, record: { ...record, access_token: '', refresh_token: '' } };
}

export async function readTikTokToken(env, brandCode) {
  const kv = env?.BRAND_KV;
  const brand = String(brandCode || '').trim();
  if (!kv || typeof kv.get !== 'function' || !brand) return null;
  try {
    const raw = await kv.get(tiktokTokenKey(brand));
    return raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
  } catch {
    return null;
  }
}


// ---------- handlers ----------

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function handleTikTokStart(request, env) {
  const config = tiktokConfig(env);
  if (!config.configured) {
    return new Response(JSON.stringify({ ok: false, error: 'tiktok_not_configured', setup: 'Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in the Cloudflare dashboard.' }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_unique_code') || '');
  if (!brandCode) {
    return new Response(JSON.stringify({ ok: false, error: 'missing_brand' }), {
      status: 400,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) {
    return new Response(JSON.stringify({ ok: false, error: 'unknown_brand' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const session = await requireDashboardClient(request, env);
  if (!session.ok) {
    return new Response(JSON.stringify({ ok: false, error: session.error }), {
      status: session.status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  if (brand.clientId && session.clientId !== brand.clientId) {
    return new Response(JSON.stringify({ ok: false, error: 'cross_tenant_denied' }), {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const built = await buildTikTokAuthorizeUrl(env, { brandCode, clientId: session.clientId });
  if (!built.ok) {
    return new Response(JSON.stringify({ ok: false, error: built.error }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  return new Response(null, { status: 302, headers: { location: built.url, 'cache-control': 'no-store' } });
}

export async function handleTikTokCallback(request, env) {
  const config = tiktokConfig(env);
  if (!config.configured) {
    return htmlResponse('<h1>TikTok is not configured</h1><p>Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET, then try again.</p>', 503);
  }
  const url = new URL(request.url);
  const state = String(url.searchParams.get('state') || '');
  const code = String(url.searchParams.get('code') || '');
  const error = String(url.searchParams.get('error') || '');
  if (error) return htmlResponse(`<h1>TikTok connection cancelled</h1><p>${error.replace(/[<>&]/g, '')}</p>`, 400);
  if (!state || !code) return htmlResponse('<h1>Invalid TikTok callback</h1><p>state and code are required.</p>', 400);
  const verified = await verifyTikTokState(env?.HMAC_SECRET, state);
  if (!verified.ok) return htmlResponse('<h1>Invalid or expired state</h1><p>Start the connection again from the dashboard.</p>', 403);
  const brandCode = normalizeBrandCode(verified.payload?.brand || '');
  const brand = brandCode ? await readBrandRecord(env, brandCode) : null;
  if (!brand?.registered) return htmlResponse('<h1>Unknown brand</h1>', 404);
  const exchanged = await exchangeTikTokCode(env, code);
  if (!exchanged.ok) return htmlResponse(`<h1>TikTok token exchange failed</h1><p>${exchanged.error}</p>`, 502);
  const stored = await storeTikTokToken(env, brandCode, exchanged.token, verified.payload?.client_id || brand.clientId);
  if (!stored.ok) return htmlResponse('<h1>Token storage failed</h1>', 503);
  return htmlResponse(`<!doctype html><meta charset="utf-8"><title>TikTok connected</title>
<body style="font-family:system-ui;padding:40px;background:#0f172a;color:#e2e8f0">
<h1>TikTok connected ✅</h1><p>Brand ${brandCode} is connected. You can close this tab and return to the dashboard.</p>
<p><a style="color:#34d399" href="https://socialagent.site/dashboard">Open dashboard</a></p></body>`);
}

export async function handleTikTokStatus(request, env) {
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(url.searchParams.get('brand') || url.searchParams.get('brand_unique_code') || '');
  if (!brandCode) {
    return new Response(JSON.stringify({ ok: false, error: 'missing_brand' }), {
      status: 400, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) {
    return new Response(JSON.stringify({ ok: false, error: 'unknown_brand' }), {
      status: 404, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const session = await requireDashboardClient(request, env);
  if (!session.ok) {
    return new Response(JSON.stringify({ ok: false, error: session.error }), {
      status: session.status, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  if (brand.clientId && session.clientId !== brand.clientId) {
    return new Response(JSON.stringify({ ok: false, error: 'cross_tenant_denied' }), {
      status: 403, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const token = await readTikTokToken(env, brandCode);
  return new Response(JSON.stringify({
    ok: true,
    brand_unique_code: brandCode,
    configured: tiktokConfig(env).configured,
    connected: Boolean(token?.access_token),
    open_id: String(token?.open_id || ''),
    expires_at: Number(token?.expires_at) || 0,
    start_url: `/api/social/oauth/tiktok/start?brand=${encodeURIComponent(brandCode)}`,
  }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}


// Flexible extraction across TikTok Business Messaging payload shapes.
export function extractTikTokMessages(payload = {}, { fallbackChannel = 'tiktok' } = {}) {
  const events = Array.isArray(payload?.events)
    ? payload.events
    : (payload?.event ? [payload.event] : [payload]);
  const messages = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const data = event?.data && typeof event.data === 'object' ? event.data : event;
    const text = String(
      data?.text || data?.content || data?.message?.text || event?.text || '',
    ).trim();
    const sender = String(
      data?.sender_id || data?.from_user_id || data?.user_id || data?.open_id
      || event?.sender_id || event?.from_user_id || '',
    ).trim();
    if (!text || !sender) continue;
    const conversation = String(
      data?.conversation_id || event?.conversation_id || sender,
    ).trim();
    messages.push({
      channel: fallbackChannel,
      sender_id: sender.slice(0, 120),
      conversation_id: conversation.slice(0, 120),
      text: text.slice(0, 4000),
    });
  }
  return messages.slice(0, 20);
}

export function tiktokEventId(payload = {}, headerId = '') {
  const direct = String(headerId || payload?.event_id || payload?.id || payload?.event?.event_id || '').trim();
  if (direct) return direct.slice(0, 120);
  // No id: hash the raw shape so a retried delivery is still deduped.
  const source = JSON.stringify(payload || {});
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `auto-${hash.toString(16)}`;
}

async function forwardToAi(env, { brandCode, clientId, brandId, messages }) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return { ok: false, error: 'hmac_secret_not_configured' };
  const body = JSON.stringify({
    brand: brandCode,
    client_id: clientId,
    brand_id: brandId,
    channel: 'tiktok',
    messages,
  });
  const headers = await signedAiHeaders(secret, { action: 'social_ingest', brand: brandCode, body });
  const target = env?.AI_WORKER;
  try {
    const response = target && typeof target.fetch === 'function'
      ? await target.fetch(new Request('https://socialagent-ai-worker/internal/ai/social/ingest', {
        method: 'POST', headers, body,
      }))
      : await fetch('https://socialagent.site/api/ai/internal/ai/social/ingest', {
        method: 'POST', headers, body,
      });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, queued: Number(data?.queued) || 0 };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}

export async function handleTikTokWebhook(request, env, ctx = null) {
  const raw = await request.text().catch(() => '');
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }
  const url = new URL(request.url);
  const brandCode = normalizeBrandCode(
    url.searchParams.get('brand') || payload?.brand || payload?.brand_unique_code || '',
  );
  const brand = brandCode ? await readBrandRecord(env, brandCode) : null;
  if (!brand?.registered) {
    // Always 200 for an unknown/unrouted brand: TikTok must never retry forever.
    return new Response(JSON.stringify({ ok: true, skipped: 'unknown_brand' }), {
      status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const webhookSecret = String(env?.TIKTOK_WEBHOOK_SECRET || '').trim();
  if (webhookSecret) {
    const signature = String(request.headers.get('x-tiktok-signature') || '').trim().toLowerCase();
    const expected = await hmacSha256Hex(webhookSecret, raw);
    if (!timingSafeEqualHex(expected, signature)) {
      return new Response(JSON.stringify({ ok: false, error: 'invalid_signature' }), {
        status: 401, headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
  }

  const eventId = tiktokEventId(payload, request.headers.get('x-tiktok-event-id') || '');
  const kv = env?.BRAND_KV;
  if (kv && typeof kv.get === 'function') {
    const seen = await kv.get(tiktokEventKey(eventId)).catch(() => null);
    if (seen) {
      return new Response(JSON.stringify({ ok: true, deduped: true, event_id: eventId }), {
        status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (typeof kv.put === 'function') {
      await kv.put(tiktokEventKey(eventId), '1', { expirationTtl: EVENT_TTL_SECONDS }).catch(() => {});
    }
  }

  const messages = extractTikTokMessages(payload, { fallbackChannel: 'tiktok' });
  if (!messages.length) {
    return new Response(JSON.stringify({ ok: true, queued: 0, event_id: eventId }), {
      status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  const work = forwardToAi(env, {
    brandCode,
    clientId: brand.clientId,
    brandId: brand.brandId || '',
    messages,
  });
  // 200 immediately; the AI Queue does the Whisper/Gemma work.
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
  else await work;
  return new Response(JSON.stringify({ ok: true, queued: messages.length, event_id: eventId }), {
    status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export default {
  tiktokConfig,
  tiktokTokenKey,
  tiktokEventKey,
  signTikTokState,
  verifyTikTokState,
  requireDashboardClient,
  buildTikTokAuthorizeUrl,
  exchangeTikTokCode,
  storeTikTokToken,
  readTikTokToken,
  handleTikTokStart,
  handleTikTokCallback,
  handleTikTokStatus,
  extractTikTokMessages,
  tiktokEventId,
  handleTikTokWebhook,
};

