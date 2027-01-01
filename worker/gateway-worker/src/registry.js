// SOCIAL_AGENT_WEBSITE_SERVICE_KV (hostname registry).
// Same namespace + record shape as authworker / middle-worker:
//   key   = hostname (e.g. "shop.example.com")
//   value = JSON { hostname, brand_unique_code, status: "on"|"off", origin_url, site_url, capi }
// Existing unknown fields are preserved on update.

export const SERVICE_KV_BINDING = 'SOCIAL_AGENT_WEBSITE_SERVICE_KV';
export const BRAND_KV_BINDING = 'BRAND_KV';
export const BRAND_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
export const HOST_CACHE_TTL_MS = 45_000;
const HOST_MISS_TTL_MS = 10_000;
const MAX_HOST_CACHE_ENTRIES = 500;

const hostCache = new Map();

export function resetHostCache() {
  hostCache.clear();
}

function getCachedHost(kv, host) {
  const entry = hostCache.get(host);
  if (!entry) return { hit: false, value: null };
  if (entry.kv !== kv || entry.expiresAt <= Date.now()) {
    hostCache.delete(host);
    return { hit: false, value: null };
  }
  return { hit: true, value: entry.value };
}

function setCachedHost(kv, host, value, ttlMs = HOST_CACHE_TTL_MS) {
  if (hostCache.size >= MAX_HOST_CACHE_ENTRIES) {
    const firstKey = hostCache.keys().next().value;
    if (firstKey !== undefined) hostCache.delete(firstKey);
  }
  hostCache.set(host, { kv, value, expiresAt: Date.now() + ttlMs });
}

function invalidateCachedHost(hostname) {
  for (const candidate of hostLookupCandidates(hostname)) {
    hostCache.delete(candidate);
  }
}

export function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  let host = value.trim().toLowerCase();
  if (!host) return '';
  host = host.replace(/^https?:\/\//i, '').split('/')[0].split('?')[0];
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) ? host : '';
}

export function stripWww(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return '';
  if (host.startsWith('www.')) {
    const apex = host.slice(4);
    if (apex.includes('.')) return apex;
  }
  return host;
}

export function hostLookupCandidates(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return [];
  const apex = stripWww(host);
  const out = [host];
  if (apex && apex !== host) out.push(apex);
  const www = apex && apex.includes('.') ? `www.${apex}` : '';
  if (www && www !== host) out.push(www);
  return [...new Set(out)];
}

export function normalizeBrandCode(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  return BRAND_CODE_RE.test(code) ? code : '';
}

export function normalizeStatus(value) {
  return String(value ?? '').trim().toLowerCase() === 'off' ? 'off' : 'on';
}

// `mode: "nocode"` -> the client's own No-Code Client Worker
// `mode: "external_site"` -> the customer's external origin (Edge Cache + CAPI)
// Empty/unknown keeps the historical external-site behaviour.
export function normalizeMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (mode === 'nocode' || mode === 'no-code' || mode === 'client_worker') return 'nocode';
  if (mode === 'external_site' || mode === 'external' || mode === 'wordpress' || mode === 'custom') return 'external_site';
  return '';
}

function isPrivateOrReservedIpv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map((n) => Number(n));
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedHost(hostname) {
  const raw = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (
    raw === 'localhost'
    || raw.endsWith('.localhost')
    || raw.endsWith('.local')
    || raw.endsWith('.internal')
  ) {
    return true;
  }
  if (isPrivateOrReservedIpv4(raw)) return true;
  if (raw.includes(':')) {
    if (raw === '::' || raw === '::1' || raw === '0:0:0:0:0:0:0:1') return true;
    if (raw.startsWith('fe8') || raw.startsWith('fe9') || raw.startsWith('fea') || raw.startsWith('feb')) return true;
    if (raw.startsWith('fc') || raw.startsWith('fd') || raw.startsWith('ff')) return true;
    const v4Mapped = raw.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (v4Mapped && isPrivateOrReservedIpv4(v4Mapped[1])) return true;
  }
  return false;
}

export function isSafeOriginUrl(value, requestHostname = '') {
  if (typeof value !== 'string' || !value.trim()) return false;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  if (isPrivateOrReservedHost(parsed.hostname)) return false;
  const targetHost = normalizeHostname(parsed.hostname);
  if (!targetHost) return false;
  if (targetHost === 'cname.socialagent.site') return false;
  if (requestHostname) {
    const blocked = new Set(hostLookupCandidates(requestHostname));
    if (blocked.has(targetHost)) return false;
  }
  return true;
}

function isDistinctWorkerUrl(candidateUrl, hostsToAvoid = []) {
  const origin = normalizeOriginUrl(candidateUrl);
  if (!origin) return false;
  let targetHost = '';
  try {
    targetHost = normalizeHostname(new URL(origin).hostname);
  } catch {
    return false;
  }
  if (!targetHost || isPrivateOrReservedHost(targetHost)) return false;
  if (targetHost === 'cname.socialagent.site') return false;
  const blocked = new Set();
  for (const item of Array.isArray(hostsToAvoid) ? hostsToAvoid : [hostsToAvoid]) {
    for (const variant of hostLookupCandidates(item)) blocked.add(variant);
  }
  return !blocked.has(targetHost);
}

function readClientWorkerUrl(record) {
  if (!record || typeof record !== 'object') return '';
  for (const key of ['client_worker_url', 'clientWorkerUrl', 'worker_url', 'workerUrl']) {
    const candidate = normalizeOriginUrl(record[key]);
    if (candidate) return candidate;
  }
  // NEVER synthesize https://{subdomain} (causes 100:: self-loop / HTTP 522).
  return '';
}

export function normalizeOriginUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function readOriginField(record) {
  if (!record || typeof record !== 'object') return '';
  for (const key of ['origin_url', 'originUrl', 'origin', 'target_url', 'target']) {
    const raw = record[key];
    if (typeof raw === 'string' && raw.trim()) {
      if (!isSafeOriginUrl(raw)) continue;
      const candidate = normalizeOriginUrl(raw);
      if (candidate) return candidate;
    }
  }
  return '';
}

function detectExplicitMode(record) {
  if (!record || typeof record !== 'object') return '';
  const direct = normalizeMode(record.mode || record.site_mode || record.routing_mode);
  if (direct) return direct;
  const siteType = String(record.site_type ?? '').trim().toLowerCase();
  if (siteType === 'nocode' || siteType === 'no_code') return 'nocode';
  return '';
}

async function readJsonKey(kv, key) {
  if (!kv || !key) return null;
  let raw = null;
  try {
    raw = await kv.get(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function readServiceHost(env, hostname) {
  const kv = env?.[SERVICE_KV_BINDING];
  const host = normalizeHostname(hostname);
  if (!kv || !host) return null;

  const cached = getCachedHost(kv, host);
  if (cached.hit) return cached.value;

  const hostVariants = hostLookupCandidates(host);
  let raw = null;
  let matchedHost = host;
  for (const candidate of hostVariants) {
    try {
      const hit = (await kv.get(candidate)) || (await kv.get(`host:${candidate}`));
      if (hit) {
        raw = hit;
        matchedHost = candidate;
        break;
      }
    } catch {
      return null;
    }
  }

  let parsed = null;
  if (raw) {
    try {
      const candidate = JSON.parse(raw);
      if (candidate && typeof candidate === 'object') parsed = candidate;
    } catch {
      parsed = null;
    }
  }

  const explicitMode = detectExplicitMode(parsed);
  const bareSubdomain = normalizeHostname(parsed?.subdomain || '');
  const bareHostsToAvoid = [...hostVariants, bareSubdomain].filter(Boolean);
  const bareWorkerUrl = readClientWorkerUrl(parsed);
  const hasDistinctBareWorkerUrl = Boolean(bareWorkerUrl && isDistinctWorkerUrl(bareWorkerUrl, bareHostsToAvoid));

  let fallback = null;
  let fallbackWorkerUrl = '';
  const needsFallback = !parsed || !explicitMode || (explicitMode === 'nocode' && !hasDistinctBareWorkerUrl);
  if (needsFallback) {
    const candidates = [];
    for (const variant of hostVariants) {
      candidates.push(
        `host:${variant}`,
        `section:site:subdomain:${variant}`,
        `section:site:hostname:${variant}`,
      );
    }
    if (bareSubdomain && !hostVariants.includes(bareSubdomain)) {
      candidates.push(`section:site:subdomain:${bareSubdomain}`, `host:${bareSubdomain}`, bareSubdomain);
    }
    for (const key of candidates) {
      const hit = await readJsonKey(kv, key);
      if (!hit) continue;
      if (!fallback) fallback = hit;
      const hitSub = normalizeHostname(hit.subdomain || bareSubdomain || '');
      const hitWorker = readClientWorkerUrl(hit);
      if (hitWorker && isDistinctWorkerUrl(hitWorker, [...hostVariants, hitSub].filter(Boolean))) {
        fallback = hit;
        fallbackWorkerUrl = hitWorker;
        break;
      }
      if (!explicitMode && detectExplicitMode(hit) === 'nocode') {
        fallback = hit;
      }
    }
  }

  // Optional direct-key read fallback from BRAND_KV (never list() on hot traffic).
  const brandKv = env?.[BRAND_KV_BINDING];
  if (!parsed && !fallback && brandKv) {
    for (const variant of hostVariants) {
      const hit = (await readJsonKey(brandKv, `site:${variant}`))
        || (await readJsonKey(brandKv, `domain:${variant}`));
      if (hit) {
        fallback = hit;
        break;
      }
    }
  }

  // Brand-code fallback: if a custom domain record exists (e.g., rsgedu.online) without
  // client_worker_url, resolve the brand's canonical No-Code record from SERVICE_KV,
  // BRAND_KV, or NC_POOL_STATE_KV (and follow its subdomain if needed).
  const knownBrandCode = normalizeBrandCode(parsed?.brand_unique_code || fallback?.brand_unique_code || '');
  const currentKnownMode = explicitMode || detectExplicitMode(fallback) || '';
  const hasOriginSoFar = Boolean(readOriginField(fallback ? { ...fallback, ...(parsed || {}) } : parsed));
  if (knownBrandCode && !hasDistinctBareWorkerUrl && !fallbackWorkerUrl && (currentKnownMode !== 'external_site' || !hasOriginSoFar)) {
    const brandCandidates = [];
    const poolKv = env?.NC_POOL_STATE_KV;
    if (poolKv) brandCandidates.push({ store: poolKv, key: `nc:pool:site:${knownBrandCode}` });
    brandCandidates.push({ store: kv, key: `section:site:brand:${knownBrandCode}` });
    if (brandKv) {
      brandCandidates.push(
        { store: brandKv, key: `brand:${knownBrandCode}` },
        { store: brandKv, key: `site:${knownBrandCode}` },
      );
    }
    for (const { store, key } of brandCandidates) {
      const hit = await readJsonKey(store, key);
      if (!hit) continue;
      if (!fallback) fallback = hit;
      const hitSub = normalizeHostname(hit.subdomain || bareSubdomain || '');
      const hitWorker = readClientWorkerUrl(hit);
      if (hitWorker && isDistinctWorkerUrl(hitWorker, [...hostVariants, hitSub].filter(Boolean))) {
        fallback = { ...fallback, ...hit };
        fallbackWorkerUrl = hitWorker;
        break;
      }
      if (hitSub && !hostVariants.includes(hitSub)) {
        for (const subKey of [hitSub, `section:site:subdomain:${hitSub}`, `host:${hitSub}`]) {
          const subHit = await readJsonKey(kv, subKey);
          if (!subHit) continue;
          const subWorker = readClientWorkerUrl(subHit);
          if (subWorker && isDistinctWorkerUrl(subWorker, [...hostVariants, hitSub].filter(Boolean))) {
            fallback = { ...fallback, ...hit, ...subHit };
            fallbackWorkerUrl = subWorker;
            break;
          }
        }
        if (fallbackWorkerUrl) break;
      }
    }
  }

  if (parsed || fallback) {
    const merged = fallback ? { ...fallback, ...(parsed || {}) } : parsed;
    const subdomain = normalizeHostname(merged.subdomain || fallback?.subdomain || '');
    const customDomain = normalizeHostname(merged.custom_domain || fallback?.custom_domain || '');
    const finalBlocked = [...hostVariants, subdomain, customDomain].filter(Boolean);
    const chosenWorkerUrl = hasDistinctBareWorkerUrl
      ? bareWorkerUrl
      : (fallbackWorkerUrl || (isDistinctWorkerUrl(readClientWorkerUrl(merged), finalBlocked) ? readClientWorkerUrl(merged) : bareWorkerUrl));
    const originUrl = readOriginField(merged);
    const hasDistinctWorker = Boolean(chosenWorkerUrl && isDistinctWorkerUrl(chosenWorkerUrl, finalBlocked));
    const mode = explicitMode
      || detectExplicitMode(fallback)
      || (hasDistinctWorker && !originUrl ? 'nocode' : 'external_site');
    const result = {
      hostname: matchedHost,
      brandUniqueCode: normalizeBrandCode(merged.brand_unique_code),
      status: normalizeStatus(merged.status),
      mode,
      originUrl,
      clientWorkerUrl: mode === 'nocode' ? chosenWorkerUrl : readClientWorkerUrl(merged),
      subdomain,
      customDomain,
      cacheVersion: Math.max(0, Number(merged.cache_version) || 0),
      record: merged,
    };
    setCachedHost(kv, host, result, HOST_CACHE_TTL_MS);
    return result;
  }

  if (!raw) {
    setCachedHost(kv, host, null, HOST_MISS_TTL_MS);
    return null;
  }

  // Legacy bare brand-code value: `hostname -> "12-000012"`.
  const legacy = {
    hostname: matchedHost,
    brandUniqueCode: normalizeBrandCode(raw),
    status: 'on',
    mode: 'external_site',
    originUrl: '',
    clientWorkerUrl: '',
    subdomain: '',
    customDomain: '',
    cacheVersion: 0,
    record: {},
  };
  setCachedHost(kv, host, legacy, HOST_CACHE_TTL_MS);
  return legacy;
}

// The origin server must be a different public host than the public hostname (and its
// apex/www counterpart), otherwise the reverse proxy loops or enables SSRF.
export function pickOriginUrl(record, hostname) {
  const rawOrigin = typeof record?.originUrl === 'string' ? record.originUrl.trim() : '';
  if (!rawOrigin) return '';
  const host = normalizeHostname(hostname);
  if (!host) return '';
  if (!isSafeOriginUrl(rawOrigin, host)) return '';
  return normalizeOriginUrl(rawOrigin);
}

export async function upsertServiceHost(env, entry = {}) {
  const kv = env?.[SERVICE_KV_BINDING];
  const host = normalizeHostname(entry.hostname || entry.host);
  const brand = normalizeBrandCode(entry.brand_unique_code || entry.brandUniqueCode || entry.brand);
  if (!kv || !host || !brand) return false;

  let existing = {};
  try {
    const raw = await kv.get(host);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') existing = parsed;
    }
  } catch {
    existing = {};
  }

  const originInput = entry.origin_url !== undefined
    ? entry.origin_url
    : (entry.originUrl !== undefined ? entry.originUrl : entry.origin);
  const origin = originInput === ''
    ? ''
    : (normalizeOriginUrl(originInput) || readOriginField(existing));
  const siteUrl = normalizeOriginUrl(entry.site_url || entry.siteUrl) || normalizeOriginUrl(existing.site_url);

  const record = {
    ...existing,
    hostname: host,
    brand_unique_code: brand,
    status: normalizeStatus(entry.status ?? existing.status),
    site_url: siteUrl,
    updated_at: new Date().toISOString(),
  };
  if (originInput === '') delete record.origin_url;
  else if (origin) record.origin_url = origin;

  if (entry.cache_version !== undefined || entry.cacheVersion !== undefined) {
    record.cache_version = Math.max(0, Number(entry.cache_version ?? entry.cacheVersion) || 0);
  }

  const capi = entry.capi || entry.tracking || entry.server_side_tracking;
  if (capi && typeof capi === 'object') record.capi = capi;

  await kv.put(host, JSON.stringify(record));
  invalidateCachedHost(host);
  return true;
}

export async function deleteServiceHost(env, hostname) {
  const kv = env?.[SERVICE_KV_BINDING];
  const host = normalizeHostname(hostname);
  if (!kv || !host) return false;
  await kv.delete(host);
  invalidateCachedHost(host);
  return true;
}
