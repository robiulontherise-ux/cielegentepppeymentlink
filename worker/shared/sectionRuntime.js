// Shared runtime for the eight Mother-Dashboard / Customer-Portal section Workers.
//
//   my-read-worker      socialagent.site/api/my/read/*
//   my-write-worker     socialagent.site/api/my/write/*
//   pay-read-worker     socialagent.site/api/pay/read/*
//   pay-write-worker    socialagent.site/api/pay/write/*
//   site-read-worker    socialagent.site/api/site/read/*
//   site-write-worker   socialagent.site/api/site/write/*
//   customer-read-worker   socialagent.site/api/customer/read/*
//   customer-write-worker  socialagent.site/api/customer/write/*
//
// Everything shared lives here: auth (JWT + `/api/auth/me` delegation), CORS, CSRF,
// tenant isolation, JSON helpers, the KV document store and the checkoutworker bridge.
//
// STRICT NEON BOUNDARY: nothing in this module (and nothing in the section Workers)
// imports `pg`, Hyperdrive or Neon. Dashboard reads/writes are KV + Durable Objects only.
// The only Neon calls in the platform stay in authworker (first login/signup),
// brand-consumer (brand creation) and the Android SMS app routes.
//
// Pure module (no `cloudflare:workers` import) so `node --test` can drive the whole
// router with fake KV / fake service bindings.

export const SECTION_JWT_ISSUER = 'social-agent';
export const SECTION_REQUEST_HEADER = 'x-requested-with';
export const SECTION_REQUEST_VALUE = 'sa-section';
export const SECTION_CACHE_HEADERS = { 'cache-control': 'no-store' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,119}$/;
const BRAND_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,119}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const MAX_BODY_BYTES = 256 * 1024;
// Voice notes are the ONE route allowed a larger JSON body: a <= 2 MiB audio file
// becomes ~2.8 MB of base64 text. Callers opt in explicitly per-route; every normal
// JSON route keeps the tight 256 KiB cap above.
export const MAX_VOICE_BODY_BYTES = 3 * 1024 * 1024;

// ---------------------------------------------------------------------------
// JSON responses
// ---------------------------------------------------------------------------

export function jsonResponse(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECTION_CACHE_HEADERS,
      ...extra,
    },
  });
}

export function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

export async function readJsonBody(request, { maxBytes = MAX_BODY_BYTES } = {}) {
  const raw = await request.text().catch(() => '');
  if (!raw) return { ok: true, value: {} };
  if (raw.length > maxBytes) return { ok: false, error: 'payload_too_large' };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'invalid_json' };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

// ---------------------------------------------------------------------------
// CORS + CSRF
// ---------------------------------------------------------------------------

export function allowedOrigins(env) {
  return String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function originAllowed(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return true; // same-origin navigation / server-to-server hop
  return allowedOrigins(env).includes(origin);
}

export function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with,x-csrf-token,x-brand-code,x-site-host',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    vary: 'Origin',
  };
}

export function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

// A state-changing request must come from an allowed Origin AND carry the custom
// `x-requested-with` / `x-csrf-token` header. A cross-site form can do neither, so a
// cookie-authenticated write can never be forged by a third-party page.
export function checkCsrf(request, env) {
  if (!originAllowed(request, env)) {
    return jsonError(403, 'csrf_origin_rejected', 'This origin is not allowed to change dashboard data.');
  }
  const custom = (request.headers.get(SECTION_REQUEST_HEADER) || request.headers.get('x-csrf-token') || '').trim();
  if (!custom) {
    return jsonError(403, 'csrf_header_missing', 'A state-changing request needs the x-requested-with header.');
  }
  return null;
}

// ---------------------------------------------------------------------------
// JWT (HS256) — byte-for-byte compatible with authworker / billingworker
// ---------------------------------------------------------------------------

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b) return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return diff === 0;
}

export async function verifyJwt(token, secret) {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 32) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, sigSegment] = parts;
  const headerBytes = base64UrlDecodeToBytes(headerSegment);
  const payloadBytes = base64UrlDecodeToBytes(payloadSegment);
  const sigBytes = base64UrlDecodeToBytes(sigSegment);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes));
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

  let key;
  try {
    key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
  } catch {
    return null;
  }
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  if (!timingSafeEqualBytes(sigBytes, new Uint8Array(expectedSig))) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload?.iss !== SECTION_JWT_ISSUER ||
    typeof payload?.sub !== 'string' ||
    !EMAIL_RE.test(payload.sub) ||
    typeof payload?.jti !== 'string' ||
    typeof payload?.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    return null;
  }
  return payload;
}

export function extractToken(request) {
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    for (const name of ['nc_session=', 'session=', 'sa_nc_session=']) {
      if (trimmed.startsWith(name)) {
        const value = trimmed.slice(name.length).trim();
        if (value) return decodeURIComponent(value);
      }
    }
  }
  return '';
}

export function clientIdFromPayload(payload) {
  if (!payload) return '';
  const id = String(payload.client_id || payload.profile_id || payload.sub || '').trim().toLowerCase();
  return CLIENT_ID_RE.test(id) ? id : '';
}

// The section Workers verify the HttpOnly session themselves when `JWT_Secret` is
// configured. A freshly created Worker has no secret yet, so it falls back to the
// authworker `/api/auth/me` endpoint (same cookie, same Durable Object session check).
export function hasLocalJwt(env) {
  const secret = env?.JWT_Secret;
  return typeof secret === 'string' && secret.length >= 32;
}

export async function delegateSession(request, env) {
  const target = env?.AUTH_WORKER;
  if (!target || typeof target.fetch !== 'function') return null;
  const headers = new Headers({ accept: 'application/json' });
  const cookie = request.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('authorization', authorization);
  try {
    const response = await target.fetch(new Request('https://authworker/api/auth/me', { headers }));
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    const clientId = String(data?.user?.client_id || '').trim().toLowerCase();
    const email = String(data?.user?.email || '').trim().toLowerCase();
    if (data?.ok !== true || !clientId || !EMAIL_RE.test(email)) return null;
    return {
      client_id: clientId,
      email,
      payload: { sub: email, email, client_id: clientId, source: 'authworker' },
    };
  } catch {
    return null;
  }
}

// No-Code CUSTOMER session: the customer's own Bearer JWT (no mother `client_id`).
// Verified by authworker `GET /api/auth/nc/me` so the customer Workers also work before
// their `JWT_Secret` is provisioned.
export async function delegateCustomerSession(request, env) {
  const target = env?.AUTH_WORKER;
  if (!target || typeof target.fetch !== 'function') return null;
  const headers = new Headers({ accept: 'application/json' });
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('authorization', authorization);
  const cookie = request.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  try {
    const response = await target.fetch(new Request('https://authworker/api/auth/nc/me', { headers }));
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    const email = String(data?.email || '').trim().toLowerCase();
    if (data?.ok !== true || !EMAIL_RE.test(email)) return null;
    return {
      client_id: '',
      email,
      payload: {
        sub: email,
        email,
        brand_unique_code: String(data.brand_unique_code || ''),
        telegram_chat_id: String(data.telegram_chat_id || ''),
        source: 'authworker-nc',
      },
    };
  } catch {
    return null;
  }
}

// Returns `{ ok: true, clientId, email, payload, token }` or `{ ok: false, response }`.
//
// `clientScoped: false` is used by the customer portal Workers: a No-Code customer
// session has an email (and maybe a telegram_chat_id) but no mother `client_id`.
export async function requireSectionAuth(request, env, { write = false, clientScoped = true } = {}) {
  const localJwt = hasLocalJwt(env);
  const token = extractToken(request);
  const payload = token && localJwt ? await verifyJwt(token, env.JWT_Secret) : null;
  let identity = payload
    ? { client_id: clientIdFromPayload(payload), email: String(payload.sub || '').toLowerCase(), payload }
    : null;
  // With `JWT_Secret` configured the Worker never calls authworker: an invalid or missing
  // token is a plain 401, so no dashboard request can leave this Worker for auth.
  if (!identity && !localJwt && clientScoped) identity = await delegateSession(request, env);
  if (!identity && !localJwt && !clientScoped) identity = await delegateCustomerSession(request, env);
  if (!identity) {
    return { ok: false, response: jsonError(401, 'unauthorized', 'Sign in first.') };
  }
  if (clientScoped && !identity.client_id) {
    return { ok: false, response: jsonError(400, 'missing_client_id', 'This session has no client id.') };
  }
  if (write) {
    const csrf = checkCsrf(request, env);
    if (csrf) return { ok: false, response: csrf };
  }
  return { ok: true, clientId: identity.client_id, email: identity.email, payload: identity.payload, token };
}


// ---------------------------------------------------------------------------
// Tenant isolation
// ---------------------------------------------------------------------------

export function normalizeId(value) {
  const id = String(value === null || value === undefined ? '' : value).trim();
  return ID_RE.test(id) ? id : '';
}

export function normalizeBrandId(value) {
  const id = String(value === null || value === undefined ? '' : value).trim();
  return BRAND_ID_RE.test(id) ? id : '';
}

export function normalizeClientId(value) {
  const id = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return CLIENT_ID_RE.test(id) ? id : '';
}

// Any client_id / brand_id a caller names must belong to the authenticated client.
// A different client's id is always a 403 — never a silent empty list.
export function assertTenant(auth, { clientId = '', brandId = '' } = {}) {
  if (clientId) {
    const wanted = normalizeClientId(clientId);
    if (!wanted) return jsonError(400, 'invalid_client_id', 'The client id in this request is not valid.');
    if (wanted !== auth.clientId) {
      return jsonError(403, 'cross_tenant_denied', 'This record belongs to another client.');
    }
  }
  if (brandId && !normalizeBrandId(brandId)) {
    return jsonError(400, 'invalid_brand_id', 'The brand id in this request is not valid.');
  }
  return null;
}

// Reads `brand:{client_id}:{brand_id}` from BRAND_KV. A brand that exists under another
// client is a 403; an unknown brand is a 404 so the caller learns it must create it first.
export async function assertBrandOwned(env, auth, brandId) {
  const brand = normalizeBrandId(brandId);
  if (!brand) return { ok: false, response: jsonError(400, 'invalid_brand_id', 'The brand id is not valid.') };
  const record = await readKvJson(env?.BRAND_KV, `brand:${auth.clientId}:${brand}`, null);
  if (record && String(record.client_id || auth.clientId) !== auth.clientId) {
    return { ok: false, response: jsonError(403, 'cross_tenant_denied', 'This brand belongs to another client.') };
  }
  if (!record) {
    return { ok: false, response: jsonError(404, 'brand_not_found', 'This brand does not exist for this client.') };
  }
  return { ok: true, brand: record };
}

// ---------------------------------------------------------------------------
// KV document store
// ---------------------------------------------------------------------------

export async function readKvJson(kv, key, fallback = null) {
  if (!kv || typeof kv.get !== 'function' || !key) return fallback;
  try {
    const raw = await kv.get(key);
    if (raw === null || raw === undefined || raw === '') return fallback;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export async function writeKvJson(kv, key, value, options = {}) {
  if (!kv || typeof kv.put !== 'function' || !key) return false;
  try {
    await kv.put(key, JSON.stringify(value), options);
    return true;
  } catch {
    return false;
  }
}

export async function deleteKvKey(kv, key) {
  if (!kv || typeof kv.delete !== 'function' || !key) return false;
  try {
    await kv.delete(key);
    return true;
  } catch {
    return false;
  }
}

export async function listKvJson(kv, prefix, { limit = 200 } = {}) {
  if (!kv || typeof kv.list !== 'function' || !prefix) return [];
  try {
    const listed = await kv.list({ prefix, limit });
    const names = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
    const values = await Promise.all(names.map((name) => readKvJson(kv, name, null)));
    return values.filter(Boolean);
  } catch {
    return [];
  }
}

// `client:{client_id}:contact` — the alert/contact record written by authworker.
export function clientContactKey(clientId) {
  return `client:${normalizeClientId(clientId)}:contact`;
}

export async function readClientContact(kv, clientId) {
  return (await readKvJson(kv, clientContactKey(clientId), {})) || {};
}

export async function updateClientContact(kv, clientId, patch = {}, now = Date.now()) {
  const id = normalizeClientId(clientId);
  if (!id) return false;
  const existing = await readClientContact(kv, id);
  const next = {
    ...existing,
    ...(patch && typeof patch === 'object' ? patch : {}),
    client_id: id,
    updated_at: new Date(now).toISOString(),
  };
  return writeKvJson(kv, clientContactKey(id), next);
}


// ---------------------------------------------------------------------------
// checkoutworker bridge (existing Durable Objects, never a duplicate store)
// ---------------------------------------------------------------------------

// Calls `checkoutworker` through the CHECKOUT_WORKER service binding. The caller's own
// HttpOnly session is forwarded, so checkoutworker verifies the SAME owner JWT with its
// own JWT_Secret and scopes every Durable Object by that client. No new shared secret.
export async function callCheckout(env, path, { method = 'POST', body = null, request = null, timeoutMs = 8000 } = {}) {
  const target = env?.CHECKOUT_WORKER;
  if (!target || typeof target.fetch !== 'function') {
    return { ok: false, status: 503, error: 'checkout_worker_unavailable', data: {} };
  }
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
  headers.set('x-section-bridge', '1');
  if (request) {
    const cookie = request.headers.get('cookie');
    if (cookie) headers.set('cookie', cookie);
    const authorization = request.headers.get('authorization');
    if (authorization) headers.set('authorization', authorization);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await target.fetch(new Request(`https://checkoutworker${path}`, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
      signal: controller.signal,
    }));
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data?.ok !== false, status: response.status, error: data?.error || '', data: data || {} };
  } catch (error) {
    return { ok: false, status: 502, error: String(error?.message || error).slice(0, 160), data: {} };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Worker factory
// ---------------------------------------------------------------------------

export function healthBody(name, extra = {}) {
  // `env` is read for the boolean only and never echoed back into the JSON body.
  const { env: _env, ...rest } = extra && typeof extra === 'object' ? extra : {};
  return {
    ok: true,
    worker: name,
    status: 'healthy',
    storage: 'kv+durable-objects',
    neon: false,
    // Boolean only — never the secret itself. `true` means this Worker verified the
    // session locally (no authworker hop); `false` means it delegates to authworker.
    local_jwt: hasLocalJwt(_env),
    at: new Date().toISOString(),
    ...rest,
  };
}

function matchRoute(routes, method, pathname) {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (route.path === pathname) return { route, params: {} };
    if (route.match) {
      const params = route.match(pathname);
      if (params) return { route, params };
    }
  }
  return null;
}


/**
 * Builds a section Worker entry.
 *
 * @param {object} options
 * @param {string} options.name        Worker name (`pay-read-worker`)
 * @param {string} options.section     `my` | `pay` | `site` | `customer`
 * @param {'read'|'write'} options.mode
 * @param {string} options.mount       e.g. `/api/pay/read`
 * @param {Array<{method:string,path:string,handler:Function}>} options.routes
 */
export function createSectionWorker({ name, section, mode, mount, routes = [], clientScoped = true }) {
  const mountPath = `/${String(mount || '').replace(/^\/+|\/+$/g, '')}`;
  const normalized = routes.map((route) => ({
    ...route,
    // A `public: true` route is served without a session (public site bootstrap content).
    public: route.public === true,
    method: String(route.method || 'GET').toUpperCase(),
    path: String(route.path || '/').startsWith('/') ? route.path : `/${route.path}`,
  }));
  const write = mode === 'write';

  return {
    async fetch(request, env) {
      const url = new URL(request.url);

      if (request.method === 'OPTIONS') {
        return withCors(new Response(null, { status: 204, headers: SECTION_CACHE_HEADERS }), request, env);
      }

      if (url.pathname === '/health' || url.pathname === `${mountPath}/health`) {
        return withCors(jsonResponse(healthBody(name, { env, section, mode })), request, env);
      }

      let suffix = url.pathname;
      if (suffix.startsWith(mountPath)) suffix = suffix.slice(mountPath.length) || '/';
      if (!suffix.startsWith('/')) suffix = `/${suffix}`;
      suffix = suffix.replace(/\/+$/, '') || '/';

      const matched = matchRoute(normalized, request.method.toUpperCase(), suffix);
      if (!matched) {
        // Unknown path: still require a session so the Worker never reveals which
        // routes exist to an anonymous caller.
        const auth = await requireSectionAuth(request, env, { write, clientScoped });
        if (!auth.ok) return withCors(auth.response, request, env);
        return withCors(jsonError(404, 'not_found', `No ${section} ${mode} route matches this path.`), request, env);
      }

      let auth = { ok: true, clientId: '', email: '', payload: null, token: '' };
      if (!matched.route.public) {
        auth = await requireSectionAuth(request, env, { write, clientScoped });
        if (!auth.ok) return withCors(auth.response, request, env);
      }

      let body = {};
      if (request.method !== 'GET' && request.method !== 'HEAD' && !matched.route.rawBody) {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          return withCors(jsonError(400, parsed.error, 'The request body is not valid JSON.'), request, env);
        }
        body = parsed.value;
      }

      const query = Object.fromEntries(url.searchParams.entries());
      const context = {
        request,
        env,
        url,
        body,
        query,
        params: matched.params || {},
        auth,
        clientId: auth.clientId,
        email: auth.email,
        section,
        mode,
        worker: name,
        public: matched.route.public === true,
      };

      try {
        const result = await matched.route.handler(context);
        if (result instanceof Response) return withCors(result, request, env);
        const status = Number(result?.status) || 200;
        const payload = result?.body === undefined ? { ok: status < 400, ...(result || {}) } : result.body;
        return withCors(jsonResponse(payload, status), request, env);
      } catch (error) {
        return withCors(
          jsonError(500, 'internal_error', String(error?.message || error).slice(0, 180)),
          request,
          env,
        );
      }
    },
  };
}


export default {
  SECTION_JWT_ISSUER,
  SECTION_REQUEST_HEADER,
  SECTION_REQUEST_VALUE,
  MAX_VOICE_BODY_BYTES,
  jsonResponse,
  jsonError,
  readJsonBody,
  allowedOrigins,
  originAllowed,
  corsHeaders,
  withCors,
  checkCsrf,
  verifyJwt,
  extractToken,
  clientIdFromPayload,
  delegateSession,
  delegateCustomerSession,
  hasLocalJwt,
  requireSectionAuth,
  normalizeId,
  normalizeBrandId,
  normalizeClientId,
  assertTenant,
  assertBrandOwned,
  readKvJson,
  writeKvJson,
  deleteKvKey,
  listKvJson,
  clientContactKey,
  readClientContact,
  updateClientContact,
  callCheckout,
  healthBody,
  createSectionWorker,
};
