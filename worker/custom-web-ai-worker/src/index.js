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
import { signedAiHeaders, verifyAiRequest, readAiSignatureHeaders, AI_ACTIONS } from '../../shared/aiSignature.js';
import { jsonError, jsonResponse, readJsonBody, readKvJson, MAX_VOICE_BODY_BYTES } from '../../shared/sectionRuntime.js';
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
import { appendGuestChatTurn, guestChatStub, listGuestChatSessions, readGuestChatHistory } from '../../shared/guestWebChat.js';


export const SERVICE_NAME = 'custom-web-ai-worker';
export const MAX_MESSAGE_CHARS = 1500;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIO_CHARS = 4 * Math.ceil(MAX_AUDIO_BYTES / 3);

// Guest session id: client-supplied opaque id (validated), never trusted beyond
// shard routing + (brand, session) scoping inside the DO.
export function guestSessionIdFrom(body) {
  const raw = String(body?.guest_session_id || body?.guestSessionId || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,119}$/.test(raw) ? raw : '';
}

// Direct DO read for this Worker's own internal history endpoints. The shared
// helpers fall back to CUSTOM_WEB_AI_WORKER service-binding calls when no direct
// GUEST_WEB_CHAT_STORE binding exists (dashboard workers); here we must never
// recurse into ourselves, so read the DO stub directly.
async function readGuestHistoryDirect(env, { brandCode = '', guestSessionId = '', limit = 30 } = {}) {
  const stub = guestChatStub(env, brandCode, guestSessionId);
  if (!stub || typeof stub.history !== 'function') return { ok: false, messages: [] };
  try {
    const result = await stub.history({ brand_code: brandCode, guest_session_id: guestSessionId, limit });
    return { ok: result?.ok !== false, messages: Array.isArray(result?.messages) ? result.messages : [] };
  } catch {
    return { ok: false, messages: [] };
  }
}

async function listGuestSessionsDirect(env, { brandCode = '', limit = 100 } = {}) {
  // Inside this Worker env.GUEST_WEB_CHAT_STORE exists, so the shared helper
  // reads all 8 shards directly (no service-binding hop, no recursion).
  return listGuestChatSessions(env, { brandCode, limit });
}

// Fire-and-forget guest history write: never delays or fails the AI reply.
function rememberGuestTurn(env, brandCode, guestSessionId, turn) {
  if (!guestSessionId || !guestChatStub(env, brandCode, guestSessionId)) return;
  appendGuestChatTurn(env, { brandCode, guestSessionId, ...turn }).catch(() => null);
}

// Internal-only guest-history write used by socialagent-ai-worker for No-Code guest
// turns (handleAgentProxy sends `store_guest_history: true`). The Custom widget never
// sends that flag, so its turns are written once by rememberGuestTurn above and this
// endpoint is never called for them — no double-writes.
//   POST /internal/web-chat-history   (HMAC-signed, no Origin/Referer)
// Body: { brand_code, guest_session_id, user_text, transcript, assistant_text }
// ONLY text/transcript + assistant reply are stored (appendGuestChatTurn) — raw audio
// is never accepted or persisted here.
export const GUEST_HISTORY_ACTION = 'guest_history';

async function handleInternalGuestHistoryWrite(request, env) {
  if (request.headers.get('origin') || request.headers.get('referer')) {
    return jsonError(403, 'internal_only', 'This endpoint is internal.');
  }
  const raw = await request.text().catch(() => '');
  if (raw.length > 64 * 1024) {
    return jsonError(413, 'payload_too_large', 'The body is too large.');
  }
  const headers = readAiSignatureHeaders(request);
  const secret = String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
  if (!headers.signature || headers.action !== GUEST_HISTORY_ACTION) {
    return jsonError(401, 'invalid_signature', 'A valid HMAC signature is required.');
  }
  const verified = await verifyAiRequest(secret, { ...headers, body: raw });
  if (!verified.ok) {
    return jsonError(401, verified.error || 'invalid_signature', 'A valid HMAC signature is required.');
  }
  let body = {};
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return jsonError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonError(400, 'invalid_json', 'The request body must be a JSON object.');
  }
  const brandCode = String(body.brand_code || body.brand || headers.brand || '').trim();
  if (!brandCode) return jsonError(400, 'missing_brand', 'brand_code is required.');
  const guestSessionId = guestSessionIdFrom(body);
  if (!guestSessionId) return jsonError(400, 'missing_guest_session_id', 'guest_session_id is required.');
  const userText = String(body.user_text || '').trim().slice(0, 2000);
  const transcript = String(body.transcript || '').trim().slice(0, 2000);
  const assistantText = String(body.assistant_text || '').trim().slice(0, 2000);
  if (!userText && !transcript && !assistantText) {
    return jsonError(400, 'empty_turn', 'A guest history turn needs user text or transcript plus an assistant reply.');
  }
  const result = await appendGuestChatTurn(env, { brandCode, guestSessionId, userText, transcript, assistantText });
  if (!result.ok) {
    return jsonError(503, result.error || 'guest_chat_store_unavailable', 'Guest history could not be stored.');
  }
  return jsonResponse({ ok: true, brand_unique_code: brandCode, guest_session_id: guestSessionId, written: result.written || 0 });
}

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
  if (isHostRegistered(host, hosts)) return { ok: true, host, hosts, error: '' };
  return { ok: false, host, hosts, error: DOMAIN_ERROR };
}

function corsFor(record, request, allowedHosts = null) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  let host = '';
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return {};
  }
  const hosts = Array.isArray(allowedHosts) ? allowedHosts : (record?.registered_hostnames || []);
  if (!isHostRegistered(host, hosts)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function preflightCorsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return { 'cache-control': 'no-store' };
  try {
    const parsed = new URL(origin);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return { 'cache-control': 'no-store' };
    }
  } catch {
    return { 'cache-control': 'no-store' };
  }
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
    'cache-control': 'no-store',
  };
}

function withCors(response, record, request, allowedHosts = null) {
  const headers = corsFor(record, request, allowedHosts);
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
    apiBase: `${url.origin}/api/web-agent`,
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
      allowed_hosts: origin.hosts,
    };
  }
  const ip = String(request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const limited = rateLimit(`${record.public_id}:${ip || 'unknown'}`, { limit: rateLimitValue(env) });
  if (!limited.ok) {
    return { ok: false, response: jsonError(429, 'rate_limited', 'Too many requests. Please slow down.'), record, allowed_hosts: origin.hosts };
  }
  const status = await callAiWorker(env, '/internal/ai/credits/status', AI_ACTIONS.CREDITS_STATUS, {
    brand: record.brand_unique_code,
    client_id: record.client_id,
    brand_id: record.brand_id,
  });
  if (!status.ok) {
    return { ok: false, response: jsonError(503, 'ai_worker_unavailable', 'The AI service is unavailable.'), record, allowed_hosts: origin.hosts };
  }
  if (status.data?.service_on === false) {
    return { ok: false, response: jsonError(403, 'service_disabled', 'The AI agent is switched off for this brand.'), record, allowed_hosts: origin.hosts };
  }
  const credits = Number(status.data?.credits?.credits);
  if (Number.isFinite(credits) && credits <= 0) {
    return { ok: false, response: jsonError(402, 'insufficient_credits', 'This brand has no AI reply credits left.'), record, allowed_hosts: origin.hosts };
  }
  return { ok: true, record, origin_host: origin.host, allowed_hosts: origin.hosts, credits: status.data?.credits || null };
}

// POST /api/web-agent/message
async function handleMessage(request, env) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonError(parsed.error === 'payload_too_large' ? 413 : 400, parsed.error, 'Send a valid JSON body.');
  const body = parsed.value;
  const text = String(body.text || '').trim().slice(0, MAX_MESSAGE_CHARS);
  if (!text) return jsonError(400, 'missing_text', 'text is required.');

  const checked = await gate(env, request, { key: body.key });
  if (!checked.ok) return withCors(checked.response, checked.record || null, request, checked.allowed_hosts);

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
    return withCors(jsonError(status, result.error || 'ai_error', 'The AI reply could not be generated.'), checked.record, request, checked.allowed_hosts);
  }
  rememberGuestTurn(env, checked.record.brand_unique_code, guestSessionIdFrom(body), {
    userText: text,
    assistantText: result.data.reply || '',
  });
  return withCors(jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: checked.record.brand_unique_code,
    reply: result.data.reply || '',
    products: Array.isArray(result.data.products) ? result.data.products : [],
    language: result.data.language || '',
    credits: result.data.credits || null,
  }), checked.record, request, checked.allowed_hosts);
}

// POST /api/web-agent/voice
async function handleVoice(request, env) {
  // Voice route ONLY: allow a <= 2 MiB audio payload (base64 inflates it past the
  // normal 256 KiB JSON cap). Normal routes (/message) keep the tight cap.
  const parsed = await readJsonBody(request, { maxBytes: MAX_VOICE_BODY_BYTES });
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
  if (!checked.ok) return withCors(checked.response, checked.record || null, request, checked.allowed_hosts);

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
    return withCors(jsonError(status, result.error || 'ai_error', 'The voice reply could not be generated.'), checked.record, request, checked.allowed_hosts);
  }
  rememberGuestTurn(env, checked.record.brand_unique_code, guestSessionIdFrom(body), {
    transcript: result.data.transcript || '',
    assistantText: result.data.reply || '',
  });
  return withCors(jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: checked.record.brand_unique_code,
    transcript: result.data.transcript || '',
    reply: result.data.reply || '',
    products: Array.isArray(result.data.products) ? result.data.products : [],
    credits: result.data.credits || null,
  }), checked.record, request, checked.allowed_hosts);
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

// Internal read for the dashboard (site-read-worker calls this over the
// CUSTOM_WEB_AI_WORKER service binding AFTER its own brand-ownership check).
// Service-binding calls carry no public Origin, so a browser can never reach
// these paths directly — the public router below only exposes them to
// same-account bindings (cf-connecting-ip absent + no Origin).
async function handleInternalGuestHistory(request, env, url) {
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  if (!brandCode) return jsonError(400, 'missing_brand', 'brand is required.');
  if (url.pathname.endsWith('/sessions')) {
    const result = await listGuestSessionsDirect(env, { brandCode, limit: url.searchParams.get('limit') || 100 });
    return jsonResponse({ ok: true, brand_unique_code: brandCode, sessions: result.sessions || [] });
  }
  const guestSessionId = String(url.searchParams.get('guest_session_id') || '').trim();
  if (!guestSessionId) return jsonError(400, 'missing_guest_session_id', 'guest_session_id is required.');
  const result = await readGuestHistoryDirect(env, { brandCode, guestSessionId, limit: url.searchParams.get('limit') || 30 });
  return jsonResponse({ ok: true, brand_unique_code: brandCode, guest_session_id: guestSessionId, messages: result.messages || [] });
}

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: preflightCorsHeaders(request) });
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
  // Dashboard history reads arrive over a service binding (no Origin header).
  // A public browser request always carries an Origin/Referer for these paths,
  // so it is rejected instead of leaking another brand's guest history.
  if (method === 'GET' && (path === '/internal/web-chat-history' || path === '/internal/web-chat-history/sessions')) {
    if (request.headers.get('origin') || request.headers.get('referer')) {
      return jsonError(403, 'internal_only', 'This endpoint is internal.');
    }
    return handleInternalGuestHistory(request, env, url);
  }
  // No-Code guest turns arrive from socialagent-ai-worker over a service binding,
  // HMAC-signed, with no public Origin/Referer (checked again inside the handler).
  if (method === 'POST' && path === '/internal/web-chat-history') {
    return handleInternalGuestHistoryWrite(request, env);
  }
  if (['/health', '/api/web-agent/health', '/api/web-agent/widget.js', '/api/web-agent/message', '/api/web-agent/voice'].includes(path)) {
    return jsonError(405, 'method_not_allowed', 'Use the documented HTTP method for this endpoint.');
  }
  return jsonError(404, 'not_found', 'This web-agent endpoint does not exist.');
}

export default {
  fetch: handleRequest,
};
