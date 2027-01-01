// gatewayworker — single entry point for socialagent.site and every Custom Website host.
//
// Mother site (`socialagent.site`, `www.socialagent.site`):
//   /api/auth, /api/auth/*  -> AUTH_WORKER (service binding)  — nothing else ever goes there
//   /api/internal/sync-cache -> local handler, JWT verified with authworker's `JWT_Secret`
//   bot user agents         -> SEO_WORKER (service binding)
//   everyone else           -> https://mainbdsed.pages.dev (production Pages project)
//
// Custom Website (`custom` / `wordpress`, reached through the Cloudflare for SaaS fallback
// origin `cname.socialagent.site`, so the URL hostname is the customer hostname):
//   * AUTH_WORKER and SEO_WORKER are NEVER called.
//   * hostname must exist in SOCIAL_AGENT_WEBSITE_SERVICE_KV with status !== "off"
//     (unregistered -> 503, "off" -> 403 Service Suspended).
//   * bots                 -> raw origin server (Yoast / SEO plugin output untouched)
//   * normal visitors      -> reverse proxy + cache + TimeTrackerInjector
//                             + /api/capi/ping fan-out (6 CAPI channels in ctx.waitUntil)
//
// The old No-Code `pages.dev/src/mysite/index.html` proxy and the `isNoCodeSite`
// auth/SEO branches are intentionally gone: No-Code sites are served by their own
// Client Worker, not by this gateway.

import { isBotRequest } from './bot.js';
import { errorPage, json, serviceSuspendedPage, unavailablePage } from './http.js';
import {
  hostLookupCandidates,
  isPrivateOrReservedHost,
  normalizeHostname,
  pickOriginUrl,
  readServiceHost,
} from './registry.js';
import {
  CAPI_CHANNELS,
  consumeCapiQuota,
  dispatchCapi,
  normalizePingPayload,
  readCapiConfig,
  readCapiQuotaStatus,
} from '../../shared/capi.js';
import { handleSyncCache, SYNC_CACHE_PATH } from './sync-cache.js';
import {
  injectTimeTracker,
  TRACKER_PATH,
  TRACKER_SCRIPT_PATH,
  trackerScriptResponse,
} from './tracker.js';

const DEFAULT_MOTHER_HOSTS = ['socialagent.site', 'www.socialagent.site'];
const DEFAULT_PAGES_ORIGIN = 'https://mainbdsed.pages.dev';
const DEFAULT_HTML_CACHE_TTL = 30;
const MAX_PING_BYTES = 8 * 1024;
const ORIGIN_TIMEOUT_MS = 10_000;

const STRIPPED_REQUEST_HEADERS = [
  'host',
  'cf-connecting-ip',
  'cf-connecting-ipv6',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'cdn-loop',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
];

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const RESERVED_PLATFORM_SUBDOMAINS = new Set([
  'api',
  'checkout',
  'billing',
  'nc-middle',
  'brand-assets',
  'site-assets',
  'email',
  'mail',
  'support',
  'baileys',
  'rizon',
  'sandbox',
  'access',
  'seo',
  'ai',
  'web-ai',
]);
const PASSTHROUGH_LOOP_HEADER = 'x-social-agent-gw-passthrough';
const GATEWAY_HOP_HEADER = 'x-sa-gw-hop';

export function motherHosts(env = {}) {
  const hosts = new Set(DEFAULT_MOTHER_HOSTS);
  for (const key of ['MOTHER_HOST', 'MOTHER_WWW_HOST']) {
    const value = normalizeHostname(env?.[key]);
    if (value) hosts.add(value);
  }
  return hosts;
}

export function isReservedPlatformHost(hostname, env = {}) {
  const host = normalizeHostname(hostname);
  if (!host) return false;
  const motherApex = normalizeHostname(env?.MOTHER_HOST || 'socialagent.site') || 'socialagent.site';
  const suffix = `.${motherApex}`;
  if (!host.endsWith(suffix)) return false;
  const prefix = host.slice(0, -suffix.length);
  if (!prefix) return false;
  const firstLabel = prefix.split('.')[0];
  return RESERVED_PLATFORM_SUBDOMAINS.has(prefix) || RESERVED_PLATFORM_SUBDOMAINS.has(firstLabel);
}

export function classifyHost(hostname, env = {}) {
  const host = normalizeHostname(hostname);
  if (!host) return 'custom';
  return motherHosts(env).has(host) ? 'mother' : 'custom';
}

export function pagesOriginFor(env = {}) {
  try {
    const parsed = new URL(String(env.MOTHER_SITE_ORIGIN || DEFAULT_PAGES_ORIGIN).trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // fall through to the production Pages project
  }
  return DEFAULT_PAGES_ORIGIN;
}

export function isAuthPath(pathname) {
  return pathname === '/api/auth' || pathname.startsWith('/api/auth/');
}

export function isAdminTelegramPath(pathname) {
  return pathname === '/api/admin/telegram' || pathname.startsWith('/api/admin/telegram/');
}

function htmlCacheTtl(env) {
  const parsed = Number(env?.GATEWAY_HTML_CACHE_TTL);
  if (Number.isFinite(parsed) && parsed >= 0) return Math.min(Math.floor(parsed), 300);
  return DEFAULT_HTML_CACHE_TTL;
}

function defaultCache() {
  try {
    return typeof caches !== 'undefined' && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

function buildUpstreamRequest(request, targetUrl, { forwardedHost } = {}) {
  const headers = new Headers(request.headers);
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name);
  if (forwardedHost) headers.set('x-forwarded-host', forwardedHost);
  try {
    headers.set('x-forwarded-proto', new URL(request.url).protocol.replace(':', ''));
  } catch {
    // ignore
  }
  headers.set('x-social-agent-gateway', '1');

  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
    init.body = request.body;
    // Required by the Fetch spec (and Node's undici) for streaming request bodies.
    // Cloudflare's runtime ignores the extra hint.
    init.duplex = 'half';
  }
  return new Request(targetUrl, init);
}

function copyResponse(response, { drop = [], set = {} } = {}) {
  const headers = new Headers(response.headers);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  for (const name of drop) headers.delete(name);
  for (const [name, value] of Object.entries(set)) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function rewriteLocation(location, fromOrigin, toOrigin) {
  if (!location) return location;
  try {
    const target = new URL(location, fromOrigin);
    if (target.origin !== new URL(fromOrigin).origin) return location;
    return `${toOrigin}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return location;
  }
}

function rewriteRedirect(response, fromOrigin, toOrigin) {
  const location = response.headers.get('location');
  if (!location) return response;
  const next = rewriteLocation(location, fromOrigin, toOrigin);
  if (next === location) return response;
  return copyResponse(response, { set: { location: next } });
}

export function isNoStorePath(pathname) {
  const path = String(pathname || '/').toLowerCase();
  if (
    path === '/api/auth' || path.startsWith('/api/auth/')
    || path === '/auth' || path.startsWith('/auth/')
    || path === '/login' || path.startsWith('/login/')
    || path === '/logout' || path.startsWith('/logout/')
    || path === '/signup' || path.startsWith('/signup/')
    || path === '/register' || path.startsWith('/register/')
    || path === '/checkout' || path.startsWith('/checkout/')
    || path === '/cart' || path.startsWith('/cart/')
    || path === '/pay' || path.startsWith('/pay/')
    || path === '/account' || path.startsWith('/account/')
    || path === '/nc-admin' || path.startsWith('/nc-admin/')
    || path === '/admin' || path.startsWith('/admin/')
    || path === '/live' || path.startsWith('/live/')
    || path === '/webhook' || path.startsWith('/webhook/')
    || path === '/webhooks' || path.startsWith('/webhooks/')
    || path.startsWith('/api/webhook/')
    || path.startsWith('/api/webhooks/')
    || path.startsWith('/api/capi/')
    || path.startsWith('/api/nc/v1/live/')
    || /^\/api\/nc\/v1\/account\/course\/[^/]+\/live-/.test(path)
  ) {
    return true;
  }
  return false;
}

function withNoStore(response) {
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-gateway-cache', 'BYPASS');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isUpstreamUnavailableStatus(status) {
  return status >= 500 && status <= 599;
}

async function fetchWithTimeout(requestOrUrl, timeoutMs = ORIGIN_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('origin_timeout')), timeoutMs);
  try {
    const req = requestOrUrl instanceof Request
      ? new Request(requestOrUrl, { signal: controller.signal })
      : requestOrUrl;
    return await fetch(req, requestOrUrl instanceof Request ? undefined : { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function buildCacheKeyUrl(url, cacheVersion = 0) {
  const cv = Math.max(0, Number(cacheVersion) || 0);
  if (cv <= 0) return `${url.origin}${url.pathname}${url.search}`;
  const sep = url.search ? '&' : '?';
  return `${url.origin}${url.pathname}${url.search}${sep}__sa_cv=${cv}`;
}

function isCacheableRequest(request, pathname = '') {
  if (request.method !== 'GET') return false;
  if (pathname && isNoStorePath(pathname)) return false;
  for (const name of ['authorization', 'cookie', 'range']) {
    if (request.headers.get(name)) return false;
  }
  return true;
}

function isCacheableResponse(response) {
  if (response.status !== 200) return false;
  if (response.headers.get('set-cookie')) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (type.includes('text/event-stream')) return false;
  const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();
  if (cacheControl.includes('no-store') || cacheControl.includes('private') || cacheControl.includes('no-cache')) {
    return false;
  }
  return true;
}

function isHtmlResponse(response) {
  return (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
}

// Mother site pages are served from the Pages production project. Only a LEGACY
// `noindex` robots meta is stripped: the current build ships `index, follow`, which must
// stay in the HTML for crawlers. Preview (`.pages.dev`) safety is handled by the origin.
const REMOVE_NOINDEX = {
  element(element) {
    const content = (element.getAttribute('content') || '').toLowerCase();
    if (content.includes('noindex')) element.remove();
  },
};

async function serveMotherSite(request, env, url) {
  const pagesOrigin = pagesOriginFor(env);
  const target = new URL(pagesOrigin);
  target.pathname = url.pathname;
  target.search = url.search;

  let response;
  try {
    response = await fetch(buildUpstreamRequest(request, target.toString(), { forwardedHost: url.hostname }));
  } catch {
    return errorPage(502, 'Bad Gateway', 'The main site is temporarily unavailable. Please try again.');
  }

  const prepared = rewriteRedirect(response, pagesOrigin, url.origin);
  const headers = new Headers(prepared.headers);
  headers.delete('x-robots-tag');
  const base = new Response(prepared.body, {
    status: prepared.status,
    statusText: prepared.statusText,
    headers,
  });

  if (!isHtmlResponse(base) || typeof HTMLRewriter === 'undefined') return base;
  return new HTMLRewriter()
    .on('meta[name="robots"]', REMOVE_NOINDEX)
    .on('meta[name="googlebot"]', REMOVE_NOINDEX)
    .transform(base);
}

function prepareCustomResponse(response, env, url) {
  const headers = new Headers(response.headers);
  headers.set('x-gateway-cache', 'MISS');
  const base = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  if (!isHtmlResponse(base)) return base;
  return injectTimeTracker(base, url.hostname);
}

// Normal visitor on a Custom Website: reverse proxy + cache + TimeTrackerInjector.
async function serveCustomSite(request, env, ctx, record, url) {
  const originUrl = pickOriginUrl(record, url.hostname);
  if (!originUrl) {
    return errorPage(
      502,
      'Origin Not Configured',
      'This website has no origin server configured yet. If you own this domain, please contact Social Agent support.',
    );
  }

  const target = new URL(originUrl);
  target.pathname = url.pathname;
  target.search = url.search;

  const noStore = isNoStorePath(url.pathname);
  const cache = !noStore ? defaultCache() : null;
  const cacheKey = cache && isCacheableRequest(request, url.pathname)
    ? new Request(buildCacheKeyUrl(url, record?.cacheVersion), { method: 'GET' })
    : null;

  if (cacheKey) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) return copyResponse(hit, { set: { 'x-gateway-cache': 'HIT' } });
  }

  let response;
  try {
    response = await fetchWithTimeout(
      buildUpstreamRequest(request, target.toString(), { forwardedHost: url.hostname }),
    );
  } catch {
    return unavailablePage(502);
  }

  if (isUpstreamUnavailableStatus(response.status)) {
    return unavailablePage(502);
  }

  const prepared = prepareCustomResponse(rewriteRedirect(response, originUrl, url.origin), env, url);

  if (noStore) {
    return withNoStore(prepared);
  }

  if (cacheKey && isCacheableResponse(prepared)) {
    const ttl = isHtmlResponse(prepared) ? htmlCacheTtl(env) : 300;
    // clone() tees the body stream, so the client response and the cache entry do not
    // compete for the same ReadableStream.
    const toCache = prepared.clone();
    toCache.headers.set('cache-control', `public, max-age=${ttl}`);
    toCache.headers.set('x-gateway-cache', 'MISS');
    if (typeof ctx?.waitUntil === 'function') {
      ctx.waitUntil(cache.put(cacheKey, toCache).catch(() => {}));
    }
  }

  return prepared;
}

// Bot on a Custom Website: straight to the origin server, byte-for-byte.
// Nothing is injected or rewritten, so Yoast / rank-math / any SEO plugin output stays intact.
async function proxyOriginOnly(request, record, url) {
  const originUrl = pickOriginUrl(record, url.hostname);
  if (!originUrl) {
    return errorPage(
      502,
      'Origin Not Configured',
      'This website has no origin server configured yet. If you own this domain, please contact Social Agent support.',
    );
  }

  const target = new URL(originUrl);
  target.pathname = url.pathname;
  target.search = url.search;

  const noStore = isNoStorePath(url.pathname);
  try {
    const response = await fetchWithTimeout(
      buildUpstreamRequest(request, target.toString(), { forwardedHost: url.hostname }),
    );
    if (isUpstreamUnavailableStatus(response.status)) {
      return unavailablePage(502);
    }
    const rewritten = rewriteRedirect(response, originUrl, url.origin);
    return noStore ? withNoStore(rewritten) : rewritten;
  } catch {
    return unavailablePage(502);
  }
}

// mode: "nocode" — forward to the client's own No-Code site runtime.
// The runtime renders the storefront and owns its own tracking; the gateway
// forwards Host + brand code cleanly without DB queries.
async function serveNoCodeSite(request, env, ctx, record, url) {
  const motherApex = normalizeHostname(env?.MOTHER_HOST || 'socialagent.site') || 'socialagent.site';
  const mothers = motherHosts(env);
  const currentHostVariants = new Set(hostLookupCandidates(url.hostname));
  const rawTarget = String(record.clientWorkerUrl || '').trim();
  const rawSubdomain = normalizeHostname(record.subdomain || '');

  let targetUrl = null;
  let usingSubdomainFallback = false;

  if (rawTarget) {
    let parsedTarget;
    try {
      parsedTarget = new URL(rawTarget);
    } catch {
      return unavailablePage(502, 'No-Code Site Not Configured', 'This website is still being set up. Please contact Social Agent support.');
    }
    if (parsedTarget.protocol !== 'https:' && parsedTarget.protocol !== 'http:') {
      return unavailablePage(502, 'No-Code Site Not Configured', 'This website is still being set up. Please contact Social Agent support.');
    }
    if (parsedTarget.username || parsedTarget.password || isPrivateOrReservedHost(parsedTarget.hostname)) {
      return unavailablePage(502);
    }
    const targetHost = normalizeHostname(parsedTarget.hostname);
    const blockedHosts = new Set([
      ...currentHostVariants,
      ...hostLookupCandidates(rawSubdomain),
      ...mothers,
      `cname.${motherApex}`,
      'cname.socialagent.site',
    ]);
    if (!targetHost || blockedHosts.has(targetHost)) {
      return unavailablePage(
        502,
        'Website Temporarily Unavailable',
        'This website is temporarily unavailable due to a routing configuration issue. Please contact Social Agent support.',
      );
    }
    targetUrl = parsedTarget;
  } else if (
    rawSubdomain
    && request.headers.get(GATEWAY_HOP_HEADER) !== '1'
    && !currentHostVariants.has(rawSubdomain)
    && !mothers.has(rawSubdomain)
    && !isReservedPlatformHost(rawSubdomain, env)
    && !isPrivateOrReservedHost(rawSubdomain)
    && rawSubdomain !== `cname.${motherApex}`
    && rawSubdomain !== 'cname.socialagent.site'
  ) {
    // Fallback: tenant No-Code subdomains carry their own direct zone route to the
    // brand's Client Worker (so they do not hit gatewayworker). Loop guard x-sa-gw-hop
    // guarantees zero recursion if a route is ever misconfigured.
    try {
      targetUrl = new URL(`https://${rawSubdomain}`);
      usingSubdomainFallback = true;
    } catch {
      targetUrl = null;
    }
  }

  if (!targetUrl) {
    if (request.headers.get(GATEWAY_HOP_HEADER) === '1') {
      return unavailablePage(502);
    }
    return errorPage(
      502,
      'No-Code Site Not Configured',
      'This website is still being set up. Please try again shortly or contact Social Agent support.',
    );
  }

  targetUrl.pathname = url.pathname;
  targetUrl.search = url.search;

  const headers = new Headers(request.headers);
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name);
  headers.set('x-forwarded-host', url.hostname);
  try {
    headers.set('x-forwarded-proto', url.protocol.replace(':', ''));
  } catch {
    headers.set('x-forwarded-proto', 'https');
  }
  headers.set('x-social-agent-gateway', '1');
  if (usingSubdomainFallback) {
    headers.set(GATEWAY_HOP_HEADER, '1');
  }
  if (record.brandUniqueCode) headers.set('x-brand-code', record.brandUniqueCode);

  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
    init.body = request.body;
    init.duplex = 'half';
  }
  const noStore = isNoStorePath(url.pathname);
  try {
    const response = await fetchWithTimeout(new Request(targetUrl.toString(), init));
    if (isUpstreamUnavailableStatus(response.status)) {
      return unavailablePage(502);
    }
    const rewritten = rewriteRedirect(response, targetUrl.origin, url.origin);
    return noStore ? withNoStore(rewritten) : rewritten;
  } catch {
    return unavailablePage(502);
  }
}

function isSameOriginPing(request, url) {
  for (const header of ['origin', 'referer']) {
    const value = request.headers.get(header);
    if (!value) continue;
    try {
      return new URL(value).hostname.toLowerCase() === url.hostname.toLowerCase();
    } catch {
      return false;
    }
  }
  return true;
}

// /api/capi/ping — accepted, answered with 204 immediately, then fanned out to the
// six CAPI channels inside ctx.waitUntil().
async function handleCapiPing(request, env, record, ctx, url) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  }
  if (!isSameOriginPing(request, url)) {
    return json({ ok: false, error: 'forbidden_origin' }, 403);
  }
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return json({ ok: false, error: 'unsupported_media_type' }, 415);
  }

  let text = '';
  try {
    text = await request.text();
  } catch {
    text = '';
  }
  if (text.length > MAX_PING_BYTES) {
    return json({ ok: false, error: 'payload_too_large' }, 413);
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }

  const payload = normalizePingPayload(body, { hostname: url.hostname });
  const meta = {
    ip: request.headers.get('cf-connecting-ip') || '',
    userAgent: request.headers.get('user-agent') || '',
    hostname: url.hostname,
  };

  const brandKey = String(record?.brandUniqueCode || record?.record?.brand_unique_code || record?.record?.brand_id || record?.brand_unique_code || record?.brand_id || url.hostname || '').trim();
  const clientId = String(record?.record?.client_id || record?.client_id || '').trim();
  const quotaBefore = await readCapiQuotaStatus(env, brandKey, { clientId }).catch(() => null);
  if (quotaBefore && quotaBefore.service_expired) {
    return json({
      ok: false,
      error: 'capi_subscription_expired',
      message: 'Your CAPI subscription has expired. Renew in Service & Billing to continue.',
    }, 402, {
      'cache-control': 'no-store',
      'x-gateway-capi-status': 'expired',
    });
  }
  if (quotaBefore && quotaBefore.exceeded) {
    return json({
      ok: false,
      error: 'capi_quota_exceeded',
      message: 'Monthly CAPI event quota exceeded. Purchase Extra CAPI Events (+100K) in Service & Billing to continue.',
      used: quotaBefore.used,
      limit: quotaBefore.limit,
      month: quotaBefore.month,
    }, 429, {
      'cache-control': 'no-store',
      'x-gateway-capi-quota': 'exceeded',
    });
  }

  const work = (async () => {
    const results = await dispatchCapi(env, readCapiConfig(record), payload, meta).catch(() => []);
    if (results.length > 0) {
      await consumeCapiQuota(env, brandKey, results.length, { clientId }).catch(() => null);
    }
    return results;
  })();
  if (typeof ctx?.waitUntil === 'function') {
    ctx.waitUntil(work);
  } else {
    await work;
  }

  return new Response(null, {
    status: 204,
    headers: {
      'cache-control': 'no-store',
      'x-gateway-capi': String(CAPI_CHANNELS.length),
      ...(quotaBefore ? { 'x-gateway-capi-quota': `${quotaBefore.used}/${quotaBefore.limit}` } : {}),
    },
  });
}

async function proxyToService(binding, request, name) {
  if (!binding || typeof binding.fetch !== 'function') {
    return errorPage(503, 'Service Unavailable', `The ${name} service binding is not configured.`);
  }
  try {
    return await binding.fetch(request);
  } catch {
    return errorPage(502, 'Bad Gateway', `The ${name} service did not respond.`);
  }
}

export async function handleMotherRequest(request, env = {}, url = new URL(request.url)) {
  // 1. Auth API and SuperAdmin Telegram webhook health routes go to authworker.
  if (isAuthPath(url.pathname) || isAdminTelegramPath(url.pathname)) {
    return proxyToService(env?.AUTH_WORKER, request, 'AUTH_WORKER');
  }

  // 2. Cache sync is handled locally with authworker's JWT_Secret.
  if (url.pathname === SYNC_CACHE_PATH) {
    return handleSyncCache(request, env);
  }

  // 3. Bots get the SEO-rendered mother site. Without the binding, fall back to the
  //    plain Pages response instead of failing the request.
  if (isBotRequest(request) && env?.SEO_WORKER && typeof env.SEO_WORKER.fetch === 'function') {
    return proxyToService(env.SEO_WORKER, request, 'SEO_WORKER');
  }

  // 4. Every other visitor (logged in or not) sees the production Pages project.
  return serveMotherSite(request, env, url);
}

export async function handleCustomRequest(request, env = {}, ctx = {}, url = new URL(request.url)) {
  if (request.headers.get(GATEWAY_HOP_HEADER) === '1') {
    return unavailablePage(502);
  }
  const record = await readServiceHost(env, url.hostname);
  if (!record) return serviceSuspendedPage(503);
  if (record.status === 'off') return serviceSuspendedPage(403);

  // mode: "nocode" -> the client's own No-Code Client Worker.
  if (record.mode === 'nocode') return serveNoCodeSite(request, env, ctx, record, url);

  if (url.pathname === TRACKER_SCRIPT_PATH) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
    }
    return trackerScriptResponse();
  }
  if (url.pathname === TRACKER_PATH) return handleCapiPing(request, env, record, ctx, url);

  // Bots always see the untouched origin response (SEO plugin output preserved).
  if (isBotRequest(request)) return proxyOriginOnly(request, record, url);

  return serveCustomSite(request, env, ctx, record, url);
}

async function passThroughReservedHost(request) {
  if (request.headers.get(PASSTHROUGH_LOOP_HEADER) === '1') {
    return unavailablePage(502);
  }
  const headers = new Headers(request.headers);
  headers.set(PASSTHROUGH_LOOP_HEADER, '1');
  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
    init.body = request.body;
    init.duplex = 'half';
  }
  try {
    const response = await fetchWithTimeout(new Request(request.url, init));
    if (isUpstreamUnavailableStatus(response.status)) {
      return unavailablePage(502);
    }
    return response;
  } catch {
    return unavailablePage(502);
  }
}

export async function handleRequest(request, env = {}, ctx = {}) {
  const url = new URL(request.url);
  if (classifyHost(url.hostname, env) === 'mother') {
    return handleMotherRequest(request, env, url);
  }
  if (isReservedPlatformHost(url.hostname, env)) {
    return passThroughReservedHost(request);
  }
  return handleCustomRequest(request, env, ctx, url);
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
