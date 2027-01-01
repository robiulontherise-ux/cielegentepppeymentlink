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

const WORKER_URL_KEYS = [
  'client_worker_url',
  'clientWorkerUrl',
  'worker_url',
  'workerUrl',
  'target_url',
  'targetUrl',
  'service_url',
  'serviceUrl',
  'runtime_url',
  'runtimeUrl',
  'subdomain_url',
  'subdomainUrl',
];

function deriveWorkersDevUrl(workerName, env) {
  const cleanWorker = String(workerName || '').trim().toLowerCase();
  if (!cleanWorker || !/^[a-z0-9-]+$/.test(cleanWorker)) return '';
  let devSub = String(env?.CF_WORKERS_DEV_SUBDOMAIN || '').trim().toLowerCase();
  if (!devSub) return '';
  devSub = devSub.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (devSub.endsWith('.workers.dev')) devSub = devSub.slice(0, -'.workers.dev'.length);
  devSub = devSub.replace(/\.+$/, '');
  if (!devSub || !/^[a-z0-9-]+$/.test(devSub)) return '';
  return `https://${cleanWorker}.${devSub}.workers.dev`;
}

function readClientWorkerUrl(record) {
  if (!record || typeof record !== 'object') return '';
  for (const key of WORKER_URL_KEYS) {
    const candidate = normalizeOriginUrl(record[key]);
    if (candidate) return candidate;
  }
  // NEVER synthesize https://{subdomain} (causes 100:: self-loop / HTTP 522).
  return '';
}

function classifyClientWorkerUrl(record, hostVariants = [], subCandidates = []) {
  if (!record || typeof record !== 'object') return { url: '', reason: 'empty' };
  let sawNonEmpty = false;
  let sawInvalid = false;
  let lastRejectReason = 'empty';
  const hostSet = new Set(hostVariants.flatMap((h) => hostLookupCandidates(h)));
  const subSet = new Set(subCandidates.flatMap((s) => hostLookupCandidates(s)));

  for (const key of WORKER_URL_KEYS) {
    const raw = record[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    sawNonEmpty = true;
    const candidate = normalizeOriginUrl(raw);
    if (!candidate) {
      sawInvalid = true;
      continue;
    }
    let targetHost = '';
    try {
      targetHost = normalizeHostname(new URL(candidate).hostname);
    } catch {
      sawInvalid = true;
      continue;
    }
    if (!targetHost || isPrivateOrReservedHost(targetHost)) {
      lastRejectReason = 'private_or_reserved';
      continue;
    }
    if (targetHost === 'cname.socialagent.site') {
      lastRejectReason = 'blocked_fallback_host';
      continue;
    }
    if (hostSet.has(targetHost)) {
      lastRejectReason = 'same_as_host';
      continue;
    }
    if (subSet.has(targetHost)) {
      lastRejectReason = 'same_as_subdomain';
      continue;
    }
    return { url: candidate, reason: 'valid' };
  }
  if (!sawNonEmpty) return { url: '', reason: 'empty' };
  if (sawInvalid && lastRejectReason === 'empty') return { url: '', reason: 'invalid_url' };
  return { url: '', reason: lastRejectReason === 'empty' ? 'invalid_url' : lastRejectReason };
}

function readBrandCode(record) {
  if (!record || typeof record !== 'object') return '';
  for (const key of ['brand_unique_code', 'brand_code', 'brandCode']) {
    const code = normalizeBrandCode(record[key]);
    if (code) return code;
  }
  return '';
}

function expandSubdomainCandidates(rawValue, env) {
  const clean = normalizeHostname(rawValue || '');
  if (!clean) return [];
  const motherApex = stripWww(env?.MOTHER_HOST || 'socialagent.site') || 'socialagent.site';
  const out = [];
  if (!clean.includes('.')) {
    out.push(`${clean}.${motherApex}`);
  }
  for (const variant of hostLookupCandidates(clean)) {
    out.push(variant);
  }
  return [...new Set(out.filter(Boolean))];
}

function readSafeUrlHost(value) {
  const origin = normalizeOriginUrl(value);
  if (!origin) return '';
  try {
    return normalizeHostname(new URL(origin).hostname);
  } catch {
    return '';
  }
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
  const bareSubCandidates = expandSubdomainCandidates(parsed?.subdomain || '', env);
  const bareSubdomain = bareSubCandidates[0] || '';
  const bareHostsToAvoid = [...hostVariants, ...bareSubCandidates].filter(Boolean);
  const bareWorkerUrl = readClientWorkerUrl(parsed);
  const hasDistinctBareWorkerUrl = Boolean(bareWorkerUrl && isDistinctWorkerUrl(bareWorkerUrl, bareHostsToAvoid));

  let fallback = null;
  let fallbackWorkerUrl = '';
  const discoveredSubdomains = new Set(bareSubCandidates);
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
    for (const subCandidate of bareSubCandidates) {
      if (hostVariants.includes(subCandidate)) continue;
      candidates.push(`section:site:subdomain:${subCandidate}`, `host:${subCandidate}`, subCandidate);
    }
    for (const key of [...new Set(candidates)]) {
      const hit = await readJsonKey(kv, key);
      if (!hit) continue;
      if (!fallback) fallback = hit;
      const hitSubCandidates = expandSubdomainCandidates(hit.subdomain || bareSubdomain || '', env);
      for (const s of hitSubCandidates) discoveredSubdomains.add(s);
      const hitWorker = readClientWorkerUrl(hit);
      if (hitWorker && isDistinctWorkerUrl(hitWorker, [...hostVariants, ...hitSubCandidates].filter(Boolean))) {
        fallback = hit;
        fallbackWorkerUrl = hitWorker;
        break;
      }
      if (!explicitMode && detectExplicitMode(hit) === 'nocode') {
        fallback = hit;
      }
    }
  }

  // If a fallback record revealed a subdomain that wasn't on the bare custom-domain key,
  // follow it directly in SERVICE_KV before giving up (handles stale records with empty client_worker_url).
  if (!hasDistinctBareWorkerUrl && !fallbackWorkerUrl && discoveredSubdomains.size > 0) {
    for (const subCandidate of discoveredSubdomains) {
      if (hostVariants.includes(subCandidate)) continue;
      for (const subKey of [subCandidate, `section:site:subdomain:${subCandidate}`, `host:${subCandidate}`]) {
        const subHit = await readJsonKey(kv, subKey);
        if (!subHit) continue;
        const subWorker = readClientWorkerUrl(subHit);
        if (subWorker && isDistinctWorkerUrl(subWorker, [...hostVariants, ...discoveredSubdomains].filter(Boolean))) {
          fallback = { ...(fallback || {}), ...subHit };
          fallbackWorkerUrl = subWorker;
          break;
        }
      }
      if (fallbackWorkerUrl) break;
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
        for (const s of expandSubdomainCandidates(hit.subdomain || '', env)) discoveredSubdomains.add(s);
        break;
      }
    }
  }

  // Brand-code fallback: if a custom domain record exists (e.g., rsgedu.online) without
  // client_worker_url, resolve the brand's canonical No-Code record from SERVICE_KV,
  // BRAND_KV, or NC_POOL_STATE_KV (and follow its subdomain if needed).
  const knownBrandCode = readBrandCode(parsed) || readBrandCode(fallback) || '';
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
      const hitSubCandidates = expandSubdomainCandidates(hit.subdomain || fallback?.subdomain || bareSubdomain || '', env);
      for (const s of hitSubCandidates) discoveredSubdomains.add(s);
      const hitWorker = readClientWorkerUrl(hit);
      if (hitWorker && isDistinctWorkerUrl(hitWorker, [...hostVariants, ...discoveredSubdomains].filter(Boolean))) {
        fallback = { ...fallback, ...hit };
        fallbackWorkerUrl = hitWorker;
        break;
      }
      for (const subCandidate of discoveredSubdomains) {
        if (hostVariants.includes(subCandidate)) continue;
        for (const subKey of [subCandidate, `section:site:subdomain:${subCandidate}`, `host:${subCandidate}`]) {
          const subHit = await readJsonKey(kv, subKey);
          if (!subHit) continue;
          const subWorker = readClientWorkerUrl(subHit);
          if (subWorker && isDistinctWorkerUrl(subWorker, [...hostVariants, ...discoveredSubdomains].filter(Boolean))) {
            fallback = { ...fallback, ...hit, ...subHit };
            fallbackWorkerUrl = subWorker;
            break;
          }
        }
        if (fallbackWorkerUrl) break;
      }
      if (fallbackWorkerUrl) break;
    }
  }

  if (parsed || fallback) {
    const merged = fallback ? { ...fallback, ...(parsed || {}) } : parsed;
    const subdomain = expandSubdomainCandidates(merged.subdomain || fallback?.subdomain || '', env)[0] || '';
    const customDomain = normalizeHostname(merged.custom_domain || fallback?.custom_domain || '');
    const finalBlocked = [...hostVariants, subdomain, customDomain].filter(Boolean);
    const derivedWorkerUrl = deriveWorkersDevUrl(merged.worker_name || fallback?.worker_name || '', env);
    const chosenWorkerUrl = hasDistinctBareWorkerUrl
      ? bareWorkerUrl
      : (fallbackWorkerUrl
        || (isDistinctWorkerUrl(readClientWorkerUrl(merged), finalBlocked) ? readClientWorkerUrl(merged) : '')
        || (derivedWorkerUrl && isDistinctWorkerUrl(derivedWorkerUrl, finalBlocked) ? derivedWorkerUrl : '')
        || bareWorkerUrl);
    const originUrl = readOriginField(merged);
    const hasDistinctWorker = Boolean(chosenWorkerUrl && isDistinctWorkerUrl(chosenWorkerUrl, finalBlocked));
    const mode = explicitMode
      || detectExplicitMode(fallback)
      || (hasDistinctWorker && !originUrl ? 'nocode' : 'external_site');
    const resolvedMerged = (mode === 'nocode' && chosenWorkerUrl)
      ? { ...merged, client_worker_url: chosenWorkerUrl }
      : merged;
    const result = {
      hostname: matchedHost,
      brandUniqueCode: readBrandCode(resolvedMerged),
      status: normalizeStatus(resolvedMerged.status),
      mode,
      originUrl,
      clientWorkerUrl: mode === 'nocode' ? chosenWorkerUrl : readClientWorkerUrl(resolvedMerged),
      subdomain,
      customDomain,
      cacheVersion: Math.max(0, Number(resolvedMerged.cache_version) || 0),
      record: resolvedMerged,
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

// Strictly read-only, secret-free diagnostic for SuperAdmin troubleshooting.
// Never returns tokens, secrets, cookies, or full KV payloads.
export async function diagnoseServiceHost(env, hostname, options = {}) {
  const host = normalizeHostname(hostname);
  const serviceKv = env?.[SERVICE_KV_BINDING] || null;
  const brandKv = env?.[BRAND_KV_BINDING] || null;
  const poolKv = env?.NC_POOL_STATE_KV || null;
  const shouldProbe = options?.probe === true;
  if (!host) {
    return {
      host: '',
      hostname: '',
      found_keys: [],
      matched_brand_code: '',
      matched_subdomain: '',
      has_client_worker_url: false,
      client_worker_url_skip_reason: 'empty',
      has_fallback_subdomain: false,
      target_ready: false,
      resolved_via: 'invalid_hostname',
      record_field_names: [],
      mode: '',
      status: '',
      subdomain: '',
      custom_domain: '',
      client_worker_url_host: '',
      has_service_kv_binding: Boolean(serviceKv),
      has_brand_kv_binding: Boolean(brandKv),
      has_pool_kv_binding: Boolean(poolKv),
    };
  }

  const foundKeys = new Set();
  const hostVariants = hostLookupCandidates(host);
  const inspectedRecords = [];

  let matchedBrandCode = '';
  let resolvedVia = 'none';
  let resolvedWorkerUrl = '';
  let primarySub = '';
  let primaryCustom = '';
  let mode = '';
  let status = '';
  let matchedWorkerName = '';
  let skipReason = 'empty';

  const recordSkipReason = (rec, extraSubs = []) => {
    const check = classifyClientWorkerUrl(rec, hostVariants, [...expandSubdomainCandidates(primarySub, env), ...extraSubs]);
    if (check.reason === 'valid') return;
    if (skipReason === 'empty' || check.reason !== 'empty') {
      skipReason = check.reason;
    }
  };

  const inspectKey = async (storeLabel, store, key) => {
    if (!store || !key) return null;
    const rec = await readJsonKey(store, key);
    if (!rec) return null;
    foundKeys.add(`${storeLabel}:${key}`);
    inspectedRecords.push({ storeLabel, key, rec });
    if (!matchedBrandCode) matchedBrandCode = readBrandCode(rec);
    if (!mode) mode = detectExplicitMode(rec);
    if (!status && rec.status) status = normalizeStatus(rec.status);
    if (!primarySub && rec.subdomain) primarySub = expandSubdomainCandidates(rec.subdomain, env)[0] || '';
    if (!primaryCustom && rec.custom_domain) primaryCustom = normalizeHostname(rec.custom_domain);
    if (!matchedWorkerName && typeof rec.worker_name === 'string' && rec.worker_name.trim()) {
      matchedWorkerName = rec.worker_name.trim();
    }
    return rec;
  };

  for (const variant of hostVariants) {
    const bare = await inspectKey('SERVICE_KV', serviceKv, variant);
    if (bare) {
      const bareSub = expandSubdomainCandidates(bare.subdomain || '', env);
      recordSkipReason(bare, bareSub);
      const url = readClientWorkerUrl(bare);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, ...bareSub].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `direct:${variant}`;
      }
    }
    const prefixed = await inspectKey('SERVICE_KV', serviceKv, `host:${variant}`);
    if (prefixed) {
      const pSub = expandSubdomainCandidates(prefixed.subdomain || '', env);
      recordSkipReason(prefixed, pSub);
      const url = readClientWorkerUrl(prefixed);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, ...pSub].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `fallback:host:${variant}`;
      }
    }
    const internalHost = await inspectKey('SERVICE_KV', serviceKv, `section:site:hostname:${variant}`);
    if (internalHost) {
      const iSub = expandSubdomainCandidates(internalHost.subdomain || '', env);
      recordSkipReason(internalHost, iSub);
      const url = readClientWorkerUrl(internalHost);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, ...iSub].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `fallback:section:site:hostname:${variant}`;
      }
    }
    const internalSub = await inspectKey('SERVICE_KV', serviceKv, `section:site:subdomain:${variant}`);
    if (internalSub) {
      const sSub = expandSubdomainCandidates(internalSub.subdomain || '', env);
      recordSkipReason(internalSub, sSub);
      const url = readClientWorkerUrl(internalSub);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, ...sSub].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `fallback:section:site:subdomain:${variant}`;
      }
    }
    if (brandKv) {
      await inspectKey('BRAND_KV', brandKv, `site:${variant}`);
      await inspectKey('BRAND_KV', brandKv, `domain:${variant}`);
    }
  }

  const subQueue = new Set(expandSubdomainCandidates(primarySub, env));
  if (matchedBrandCode) {
    const brandChecks = [
      ['POOL_KV', poolKv, `nc:pool:site:${matchedBrandCode}`],
      ['SERVICE_KV', serviceKv, `section:site:brand:${matchedBrandCode}`],
      ['BRAND_KV', brandKv, `brand:${matchedBrandCode}`],
      ['BRAND_KV', brandKv, `site:${matchedBrandCode}`],
    ];
    for (const [label, store, key] of brandChecks) {
      const rec = await inspectKey(label, store, key);
      if (!rec) continue;
      const recSubs = expandSubdomainCandidates(rec.subdomain || '', env);
      for (const s of recSubs) subQueue.add(s);
      recordSkipReason(rec, recSubs);
      const url = readClientWorkerUrl(rec);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, ...recSubs].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `brand:${label}:${key}`;
      }
    }
  }

  for (const subHost of subQueue) {
    if (hostVariants.includes(subHost)) continue;
    for (const subKey of [subHost, `host:${subHost}`, `section:site:subdomain:${subHost}`]) {
      const rec = await inspectKey('SERVICE_KV', serviceKv, subKey);
      if (!rec) continue;
      recordSkipReason(rec, [subHost]);
      const url = readClientWorkerUrl(rec);
      if (url && isDistinctWorkerUrl(url, [...hostVariants, subHost].filter(Boolean)) && !resolvedWorkerUrl) {
        resolvedWorkerUrl = url;
        resolvedVia = `subdomain:${subKey}`;
      }
    }
  }

  let usedDerivedWorkersDev = false;
  if (!resolvedWorkerUrl && matchedWorkerName) {
    const derived = deriveWorkersDevUrl(matchedWorkerName, env);
    if (derived && isDistinctWorkerUrl(derived, [...hostVariants, primarySub].filter(Boolean))) {
      resolvedWorkerUrl = derived;
      resolvedVia = `workers_dev_derived:${matchedWorkerName}`;
      usedDerivedWorkersDev = true;
    }
  }

  const SENSITIVE_FIELD_RE = /(secret|token|password|api_?key|worker_key|credential|cookie|private)/i;
  const recordFieldNames = new Set();
  for (const item of inspectedRecords) {
    for (const k of Object.keys(item.rec || {})) {
      if (k && k.length <= 64 && !SENSITIVE_FIELD_RE.test(k)) {
        recordFieldNames.add(k);
      }
    }
  }

  const finalMode = mode || (resolvedWorkerUrl ? 'nocode' : '');
  const hasFallbackSubdomain = Boolean(
    finalMode === 'nocode'
    && primarySub
    && !hostVariants.includes(primarySub)
    && primarySub !== 'cname.socialagent.site'
    && !isPrivateOrReservedHost(primarySub),
  );
  const finalResolvedVia = resolvedWorkerUrl
    ? resolvedVia
    : (hasFallbackSubdomain ? `subdomain_route_fallback:${primarySub}` : 'none');
  const finalSkipReason = resolvedWorkerUrl ? (usedDerivedWorkersDev ? skipReason : 'valid') : skipReason;

  const result = {
    host,
    hostname: host,
    found_keys: [...foundKeys].sort(),
    matched_brand_code: matchedBrandCode,
    matched_subdomain: primarySub,
    has_client_worker_url: Boolean(resolvedWorkerUrl),
    client_worker_url_skip_reason: finalSkipReason,
    has_fallback_subdomain: hasFallbackSubdomain,
    target_ready: Boolean(resolvedWorkerUrl || hasFallbackSubdomain),
    resolved_via: finalResolvedVia,
    record_field_names: [...recordFieldNames].sort(),
    mode: finalMode,
    status: status || (foundKeys.size ? 'on' : ''),
    subdomain: primarySub,
    custom_domain: primaryCustom,
    client_worker_url_host: readSafeUrlHost(resolvedWorkerUrl),
    has_service_kv_binding: Boolean(serviceKv),
    has_brand_kv_binding: Boolean(brandKv),
    has_pool_kv_binding: Boolean(poolKv),
  };

  if (shouldProbe) {
    const probeTarget = resolvedWorkerUrl || (hasFallbackSubdomain ? `https://${primarySub}` : '');
    const probeKind = resolvedWorkerUrl
      ? (usedDerivedWorkersDev ? 'workers_dev_derived' : 'client_worker_url')
      : (hasFallbackSubdomain ? 'subdomain_fallback' : 'none');
    result.upstream_target_kind = probeKind;
    if (!probeTarget) {
      result.upstream_status = null;
      result.upstream_error_code = 'no_target';
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const probeRes = await fetch(probeTarget, {
          method: 'HEAD',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'x-forwarded-host': host,
            'x-forwarded-proto': 'https',
            'x-social-agent-gateway': '1',
            'x-sa-gw-hop': '1',
            ...(matchedBrandCode ? { 'x-brand-code': matchedBrandCode } : {}),
          },
        });
        result.upstream_status = probeRes.status;
        if (probeRes.status >= 200 && probeRes.status < 400) {
          result.upstream_error_code = 'ok';
        } else if (probeRes.status === 502 && probeKind === 'subdomain_fallback') {
          result.upstream_error_code = 'loop_guard';
        } else {
          result.upstream_error_code = String(probeRes.status);
        }
      } catch (err) {
        result.upstream_status = null;
        const msg = String(err?.message || '');
        if (err?.name === 'AbortError' || /abort|timeout/i.test(msg)) {
          result.upstream_error_code = 'timeout';
        } else if (/1042|same zone|worker.*fetch/i.test(msg)) {
          result.upstream_error_code = '1042';
        } else {
          result.upstream_error_code = 'network_error';
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return result;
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
