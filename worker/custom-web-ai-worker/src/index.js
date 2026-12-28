// custom-web-ai-worker — route: socialagent.site/api/web-agent/*
//
//   GET  /health                              -> { ok, service, neon: false }
//   GET  /api/web-agent/widget.js?key=<id>    -> the 1-line <script> embed
//   POST /api/web-agent/message               -> { key, text, history }
//   POST /api/web-agent/voice                 -> { key, audio_base64, mime_type }
//
// A request is accepted ONLY when:
//   1. the per-brand `sa_web_...` key (or its public_id) exists and is active,
//   2. the browser `Origin` / `Referer` host is one of that brand's registered domains
//      (otherwise `403 domain_not_allowed`),
//   3. the AI service is ON and the wallet has credits,
//   4. the per-key + IP rate limit is not exceeded.
// Valid requests are forwarded to `socialagent-ai-worker` through the `AI_WORKER`
// service binding, HMAC-signed with the shared HMAC_SECRET — or, when that secret is
// intentionally not present, with the brand's own `webagent:proxy:{brand}` secret
// (see resolveAiSecret), which the AI worker accepts for that brand only.

import {
  DOMAIN_ERROR,
  hostFromRequest,
  isHostRegistered,
  readRegisteredHosts,
} from '../../shared/domainAllowlist.js';
import { signedAiHeaders, AI_ACTIONS } from '../../shared/aiSignature.js';
import { jsonError, jsonResponse, readJsonBody, readKvJson } from '../../shared/sectionRuntime.js';
import {
  generateWebAgentKey, // eslint-disable-line no-unused-vars
  isWebAgentApiKey,
  normalizeWebAgentRecord,
  sha256Hex,
  webAgentHashRecordKey,
  webAgentKeyRecordKey,
  webAgentProxyRecordKey,
} from '../../shared/webAgentKey.js';
import { widgetScript } from './widget.js';

export const SERVICE_NAME = 'custom-web-ai-worker';
export const MAX_MESSAGE_CHARS = 1500;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIO_CHARS = 4 * Math.ceil(MAX_AUDIO_BYTES / 3);

// Best-effort per-isolate rate limit (no KV write per request).
const buckets = new Map();
export function rateLimit(key, { limit = 40, windowMs = 60000, now = Date.now() } = {}) {
  const id = String(key || '');
  const current = buckets.get(id);
  if (!current || now > current.reset) {
    buckets.set(id, { count: 1, reset: now + windowMs });
    return { ok: true, remaining: Math.max(0, limit - 1) };
  }
  current.count += 1;
  return { ok: current.count <= limit, remaining: Math.max(0, limit - current.count) };
}
export function resetRateLimit() {
  buckets.clear();
}

function rateLimitValue(env) {
  const value = Number(env?.RATE_LIMIT_PER_MINUTE);
  return Number.isFinite(value) && value >= 5 ? Math.trunc(value) : 40;
}

// Looks a key up by `public_id` (browser) or by the raw `sa_web_...` key (server-to-server).
export async function resolveWebAgentKey(env, key) {
  const raw = String(key === null || key === undefined ? '' : key).trim();
  if (!raw) return null;
  const kvKey = isWebAgentApiKey(raw)
    ? webAgentHashRecordKey(await sha256Hex(raw))
    : webAgentKeyRecordKey(raw);
  if (!kvKey) return null;
  const record = await readKvJson(env?.BRAND_KV, kvKey, null);
  if (!record) return null;
  const normalized = normalizeWebAgentRecord(record);
  return normalized.public_id && normalized.key_hash ? normalized : null;
}

// The browser host must be one of the brand's registered domains.
export async function checkOrigin(env, record, request) {
  const host = hostFromRequest(request);
  if (!host) return { ok: false, host: '', error: 'origin_missing' };
  const hosts = [...(record.registered_hostnames || [])];
  if (!hosts.length) {
    hosts.push(...await readRegisteredHosts(env, {
      brandCode: record.brand_unique_code,
      clientId: record.client_id,
      brandId: record.brand_id,
    }));
  }
  if (isHostRegistered(host, hosts)) return { ok: true, host, error: '' };
  return { ok: false, host, error: DOMAIN_ERROR };
}

function corsFor(record, request) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  let host = '';
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (!isHostRegistered(host, record?.registered_hostnames || [])) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, record, request) {
  const headers = corsFor(record, request);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

// Resolves the secret used to sign the AI hop.
//
//   1. The platform `HMAC_SECRET` when this Worker has it (byte-identical to
//      apiworker / checkoutworker), or
//   2. the brand's own `webagent:proxy:{brand}` secret — created together with the
//      `sa_web_...` key — which socialagent-ai-worker accepts for that brand only.
//
// So a Custom Website works even when the global secret is deliberately NOT copied
// into this Worker, and a missing secret is reported instead of silently failing.
export async function resolveAiSecret(env, brand) {
  const global = String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
  if (global.length >= 32) return { secret: global, source: 'hmac' };
  const key = webAgentProxyRecordKey(brand);
  if (!key) return { secret: '', source: '' };
  const record = await readKvJson(env?.BRAND_KV, key, null);
  const perBrand = String(record?.secret || '').trim();
  return perBrand.length >= 32 ? { secret: perBrand, source: 'brand_proxy' } : { secret: '', source: '' };
}

// Forwards a signed request to socialagent-ai-worker (service binding only).
export async function callAiWorker(env, path, action, payload) {
  const target = env?.AI_WORKER;
  const brand = String(payload?.brand || '').trim();
  const { secret, source } = await resolveAiSecret(env, brand);
  if (!target || typeof target.fetch !== 'function' || !secret) {
    return { ok: false, status: 503, error: 'ai_worker_unavailable', data: { secret_source: source } };
  }
  const body = JSON.stringify(payload || {});
  const headers = await signedAiHeaders(secret, { action, brand, body });
  try {
    const response = await target.fetch(new Request(`https://socialagent-ai-worker${path}`, {
      method: 'POST',
      headers,
      body,
    }));
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data?.ok !== false, status: response.status, error: data?.error || '', data: data || {} };
  } catch (error) {
    return { ok: false, status: 502, error: String(error?.message || error).slice(0, 120), data: {} };
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function jsResponse(body, status = 200, extra = {}) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
  });
}

// GET /api/web-agent/widget.js?key=<public_id>
async function handleWidget(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || url.searchParams.get('public_id') || '';
  const record = await resolveWebAgentKey(env, key);
  if (!record || record.status !== 'active') {
    return jsResponse('/* invalid web-agent key */', 401, { 'cache-control': 'no-store' });
  }
  const agent = await readKvJson(
    env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
    `section:site:${String(record.client_id).toLowerCase()}:${record.brand_id}:agent_web`,
    null,
  );
  const config = agent && typeof agent.config === 'object' ? agent.config : {};
  const script = widgetScript({
    publicId: record.public_id,
    apiBase: '/api/web-agent',
    name: config.agentName || config.name || 'AI Assistant',
    color: config.themeColor || config.color || '#10b981',
    position: config.widgetPosition || config.position || 'right',
  });
  return jsResponse(script, 200, { 'cache-control': 'public, max-age=60' });
}

// Shared gate for /message and /voice.
async function gate(env, request, { key = '' } = {}) {
  const record = await resolveWebAgentKey(env, key);
  if (!record) return { ok: false, response: jsonError(401, 'invalid_key', 'A valid web-agent key is required.') };
  if (record.status !== 'active') {
    return { ok: false, response: jsonError(401, 'key_revoked', 'This web-agent key has been rotated or revoked.') };
  }
  const origin = await checkOrigin(env, record, request);
  if (!origin.ok) {
    return {
      ok: false,
      response: jsonError(403, origin.error, 'This domain is not registered for this brand.'),
      record,
    };
  }
  const ip = String(request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const limited = rateLimit(`${record.public_id}:${ip || 'unknown'}`, { limit: rateLimitValue(env) });
  if (!limited.ok) {
    return { ok: false, response: jsonError(429, 'rate_limited', 'Too many requests. Please slow down.'), record };
  }
  const status = await callAiWorker(env, '/internal/ai/credits/status', AI_ACTIONS.CREDITS_STATUS, {
    brand: record.brand_unique_code,
    client_id: record.client_id,
    brand_id: record.brand_id,
  });
  if (!status.ok) {
    return { ok: false, response: jsonError(503, 'ai_worker_unavailable', 'The AI service is unavailable.'), record };
  }
  if (status.data?.service_on === false) {
    return { ok: false, response: jsonError(403, 'service_disabled', 'The AI agent is switched off for this brand.'), record };
  }
  const credits = Number(status.data?.credits?.credits);
  if (Number.isFinite(credits) && credits <= 0) {
    return { ok: false, response: jsonError(402, 'insufficient_credits', 'This brand has no AI reply credits left.'), record };
  }
  return { ok: true, record, origin_host: origin.host, credits: status.data?.credits || null };
}

// POST /api/web-agent/message
async function handleMessage(request, env) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonError(parsed.error === 'payload_too_large' ? 413 : 400, parsed.error, 'Send a valid JSON body.');
  const body = parsed.value;
  const text = String(body.text || '').trim().slice(0, MAX_MESSAGE_CHARS);
  if (!text) return jsonError(400, 'missing_text', 'text is required.');

  const checked = await gate(env, request, { key: body.key });
  if (!checked.ok) return withCors(checked.response, checked.record || null, request);

  const result = await callAiWorker(env, '/internal/ai/web/message', AI_ACTIONS.WEB_MESSAGE, {
    brand: checked.record.brand_unique_code,
    client_id: checked.record.client_id,
    brand_id: checked.record.brand_id,
    text,
    channel: 'web',
    history: Array.isArray(body.history) ? body.history.slice(-8) : [],
  });
  if (!result.ok) {
    const status = result.status === 503 ? 503 : (result.status >= 400 ? result.status : 502);
    return withCors(jsonError(status, result.error || 'ai_error', 'The AI reply could not be generated.'), checked.record, request);
  }
  return withCors(jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: checked.record.brand_unique_code,
    reply: result.data.reply || '',
    products: Array.isArray(result.data.products) ? result.data.products : [],
    language: result.data.language || '',
    credits: result.data.credits || null,
  }), checked.record, request);
}

// POST /api/web-agent/voice
async function handleVoice(request, env) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonError(parsed.error === 'payload_too_large' ? 413 : 400, parsed.error, 'Send a valid JSON body.');
  const body = parsed.value;
  const audio = String(body.audio_base64 || '').trim();
  if (!audio) return jsonError(400, 'missing_audio', 'audio_base64 is required.');
  // Base64 expands binary data by about 4/3; validate both encoded size and decoded bytes.
  const padding = (audio.match(/=+$/) || [''])[0].length;
  const decodedBytes = Math.floor(audio.length * 3 / 4) - padding;
  if (audio.length > MAX_AUDIO_CHARS || decodedBytes > MAX_AUDIO_BYTES) {
    return jsonError(413, 'payload_too_large', 'Voice notes must be 2 MB or smaller. Please send a shorter voice note or text.');
  }

  const checked = await gate(env, request, { key: body.key });
  if (!checked.ok) return withCors(checked.response, checked.record || null, request);

  const result = await callAiWorker(env, '/internal/ai/web/voice', AI_ACTIONS.WEB_VOICE, {
    brand: checked.record.brand_unique_code,
    client_id: checked.record.client_id,
    brand_id: checked.record.brand_id,
    audio_base64: audio,
    mime_type: String(body.mime_type || '').slice(0, 80),
    channel: 'web',
  });
  if (!result.ok) {
    const status = result.status === 503 ? 503 : (result.status >= 400 ? result.status : 502);
    return withCors(jsonError(status, result.error || 'ai_error', 'The voice reply could not be generated.'), checked.record, request);
  }
  return withCors(jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: checked.record.brand_unique_code,
    transcript: result.data.transcript || '',
    reply: result.data.reply || '',
    products: Array.isArray(result.data.products) ? result.data.products : [],
    credits: result.data.credits || null,
  }), checked.record, request);
}

async function handleHealth(env) {
  const hmac = String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    neon: false,
    storage: 'kv+service-binding',
    ai_worker: Boolean(env?.AI_WORKER),
    // Boolean only (never the value). `false` means this Worker has neither the platform
    // HMAC_SECRET nor the brand proxy secret yet -> /message and /voice answer 503.
    hmac_secret: hmac.length >= 32,
    brand_proxy_secret: 'kv webagent:proxy:{brand}',
    time: new Date().toISOString(),
  });
}

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  }
  if (method === 'GET' && (path === '/health' || path === '/api/web-agent/health')) {
    return handleHealth(env);
  }
  if (method === 'GET' && (path === '/api/web-agent/widget.js' || path === '/widget.js')) {
    return handleWidget(request, env);
  }
  if (method === 'POST' && path === '/api/web-agent/message') {
    return handleMessage(request, env);
  }
  if (method === 'POST' && path === '/api/web-agent/voice') {
    return handleVoice(request, env);
  }
  if (['/health', '/api/web-agent/health', '/api/web-agent/widget.js', '/api/web-agent/message', '/api/web-agent/voice'].includes(path)) {
    return jsonError(405, 'method_not_allowed', 'Use the documented HTTP method for this endpoint.');
  }
  return jsonError(404, 'not_found', 'This web-agent endpoint does not exist.');
}

export default {
  fetch: handleRequest,
};
