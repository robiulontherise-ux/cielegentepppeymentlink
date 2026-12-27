// Hostname allowlist for browser-facing payment / web-agent endpoints (pure helpers +
// one KV reader). A browser checkout may only return to a domain registered for THAT
// brand (or a `*.socialagent.site` platform page). Anything else is `domain_not_allowed`.
//
// Server-to-server callers (WordPress / PHP / Node) send no `Origin` at all, so they keep
// the existing API-key + HMAC verification path untouched.

export const PLATFORM_ROOT_DOMAIN = 'socialagent.site';
export const RETURN_URL_PARAMS = Object.freeze(['return_url', 'success_url', 'cancel_url', 'redirect_url']);
export const DOMAIN_ERROR = 'domain_not_allowed';

const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomainHost(value) {
  const raw = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split('?')[0]
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
  return HOSTNAME_RE.test(raw) ? raw : '';
}

export function hostFromUrl(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return normalizeDomainHost(url.hostname);
  } catch {
    return '';
  }
}

// The browser host: `Origin` wins, then `Referer`. An empty result means a
// server-to-server call (no browser context).
export function hostFromRequest(request) {
  if (!request || typeof request.headers?.get !== 'function') return '';
  const origin = hostFromUrl(request.headers.get('origin') || '');
  if (origin) return origin;
  return hostFromUrl(request.headers.get('referer') || '');
}

export function isPlatformHost(host) {
  const clean = normalizeDomainHost(host);
  if (!clean) return false;
  return clean === PLATFORM_ROOT_DOMAIN || clean.endsWith(`.${PLATFORM_ROOT_DOMAIN}`);
}

// Accepts every stored shape: a hostname string, `{ hostname }`, `{ domain }`,
// `{ website_url }`, `{ site_url }`, `{ custom_domain }`, `{ subdomain }`.
export function collectRegisteredHosts(...records) {
  const out = new Set();
  const add = (value) => {
    const host = normalizeDomainHost(value) || hostFromUrl(value);
    if (host && !isPlatformHost(host)) out.add(host);
  };
  const walk = (record) => {
    if (!record) return;
    if (typeof record === 'string') {
      add(record);
      return;
    }
    if (Array.isArray(record)) {
      for (const entry of record) walk(entry);
      return;
    }
    if (typeof record !== 'object') return;
    add(record.hostname);
    add(record.custom_domain);
    add(record.domain);
    add(record.subdomain);
    add(record.site_url);
    add(record.website_url);
    if (Array.isArray(record.hostnames)) walk(record.hostnames);
    if (Array.isArray(record.registered_hostnames)) walk(record.registered_hostnames);
  };
  for (const record of records) walk(record);
  return [...out];
}

export function isHostRegistered(host, registeredHosts = []) {
  const clean = normalizeDomainHost(host);
  if (!clean) return false;
  const list = Array.isArray(registeredHosts) ? registeredHosts : [];
  return list.some((entry) => normalizeDomainHost(entry) === clean);
}

// `{ ok, host, error }` for one return/success/cancel URL.
export function checkReturnUrl(value, { registeredHosts = [], allowPlatform = true } = {}) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return { ok: true, host: '', error: '' };
  const host = hostFromUrl(raw);
  if (!host) return { ok: false, host: '', error: DOMAIN_ERROR };
  if (allowPlatform && isPlatformHost(host)) return { ok: true, host, error: '' };
  if (isHostRegistered(host, registeredHosts)) return { ok: true, host, error: '' };
  return { ok: false, host, error: DOMAIN_ERROR };
}

// Checks every return/success/cancel/redirect URL on a request (query or body).
export function checkReturnUrls(source = {}, { registeredHosts = [], allowPlatform = true } = {}) {
  const container = source && typeof source === 'object' ? source : {};
  for (const name of RETURN_URL_PARAMS) {
    const value = container[name];
    const first = Array.isArray(value) ? value[0] : value;
    const result = checkReturnUrl(first, { registeredHosts, allowPlatform });
    if (!result.ok) return { ok: false, param: name, host: result.host, error: DOMAIN_ERROR };
  }
  return { ok: true, param: '', host: '', error: '' };
}

// Reads the brand's registered domains from BRAND_KV + the website-service KV. The
// canonical brand record wins, but every source contributes hostnames.
//
// `preloaded` is the brand record the caller ALREADY read (checkoutworker's
// readBrandRecord). When it carries hostnames the two duplicate `brand:{code}` reads are
// skipped, so the Step-2 checkout page stays at 3 KV reads instead of 5.
export async function readRegisteredHosts(env, { brandCode = '', clientId = '', brandId = '', preloaded = [] } = {}) {
  const readJson = async (kv, key) => {
    if (!kv || typeof kv.get !== 'function' || !key) return null;
    try {
      const raw = await kv.get(key);
      if (!raw) return null;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };
  const brandKv = env?.BRAND_KV;
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const code = String(brandCode || '').trim();
  const owner = String(clientId || '').trim();
  const brand = String(brandId || '').trim();
  const seeds = Array.isArray(preloaded) ? preloaded : [preloaded];
  const seededHosts = collectRegisteredHosts(...seeds);
  const pending = [];
  if (code && !seededHosts.length) {
    pending.push(readJson(brandKv, `brand:${code}`));
    pending.push(readJson(serviceKv, `brand:${code}`));
  }
  if (owner && brand) {
    pending.push(readJson(brandKv, `brand:${owner}:${brand}`));
    pending.push(readJson(serviceKv, `section:site:${owner.toLowerCase()}:${brand}:settings`));
    pending.push(readJson(serviceKv, `section:site:${owner.toLowerCase()}:${brand}:domain`));
  }
  const records = await Promise.all(pending);
  return [...new Set([...seededHosts, ...collectRegisteredHosts(...records)])];
}

export default {
  PLATFORM_ROOT_DOMAIN,
  RETURN_URL_PARAMS,
  DOMAIN_ERROR,
  normalizeDomainHost,
  hostFromUrl,
  hostFromRequest,
  isPlatformHost,
  collectRegisteredHosts,
  isHostRegistered,
  checkReturnUrl,
  checkReturnUrls,
  readRegisteredHosts,
};
