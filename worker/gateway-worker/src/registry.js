// SOCIAL_AGENT_WEBSITE_SERVICE_KV (hostname registry).
// Same namespace + record shape as authworker / middle-worker:
//   key   = hostname (e.g. "shop.example.com")
//   value = JSON { hostname, brand_unique_code, status: "on"|"off", origin_url, site_url, capi }
// Existing unknown fields are preserved on update.

export const SERVICE_KV_BINDING = 'SOCIAL_AGENT_WEBSITE_SERVICE_KV';
export const BRAND_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;

export function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  let host = value.trim().toLowerCase();
  if (!host) return '';
  host = host.replace(/^https?:\/\//i, '').split('/')[0].split('?')[0];
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) ? host : '';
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

function isDistinctWorkerUrl(candidateUrl, hostsToAvoid = []) {
  const origin = normalizeOriginUrl(candidateUrl);
  if (!origin) return false;
  let targetHost = '';
  try {
    targetHost = normalizeHostname(new URL(origin).hostname);
  } catch {
    return false;
  }
  if (!targetHost) return false;
  const blocked = new Set(
    (Array.isArray(hostsToAvoid) ? hostsToAvoid : [hostsToAvoid])
      .map((item) => normalizeHostname(item))
      .filter(Boolean),
  );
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
    const candidate = normalizeOriginUrl(record[key]);
    if (candidate) return candidate;
  }
  return '';
}

function detectExplicitMode(record) {
  if (!record || typeof record !== 'object') return '';
  const direct = normalizeMode(record.mode || record.site_mode || record.routing_mode);
  if (direct) return direct;
  if (String(record.site_type ?? '').trim().toLowerCase() === 'nocode') return 'nocode';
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

  let raw = null;
  try {
    raw = await kv.get(host);
  } catch {
    return null;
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
  const bareHostsToAvoid = [host, bareSubdomain].filter(Boolean);
  const bareWorkerUrl = readClientWorkerUrl(parsed);
  const hasDistinctBareWorkerUrl = Boolean(bareWorkerUrl && isDistinctWorkerUrl(bareWorkerUrl, bareHostsToAvoid));

  let fallback = null;
  let fallbackWorkerUrl = '';
  const needsFallback = !parsed || !explicitMode || (explicitMode === 'nocode' && !hasDistinctBareWorkerUrl);
  if (needsFallback) {
    const candidates = [
      `section:site:subdomain:${host}`,
      `section:site:hostname:${host}`,
    ];
    if (bareSubdomain && bareSubdomain !== host) {
      candidates.push(`section:site:subdomain:${bareSubdomain}`, bareSubdomain);
    }
    for (const key of candidates) {
      const hit = await readJsonKey(kv, key);
      if (!hit) continue;
      if (!fallback) fallback = hit;
      const hitSub = normalizeHostname(hit.subdomain || bareSubdomain || '');
      const hitWorker = readClientWorkerUrl(hit);
      if (hitWorker && isDistinctWorkerUrl(hitWorker, [host, hitSub].filter(Boolean))) {
        fallback = hit;
        fallbackWorkerUrl = hitWorker;
        break;
      }
      if (!explicitMode && detectExplicitMode(hit) === 'nocode') {
        fallback = hit;
      }
    }
  }

  if (parsed || fallback) {
    const merged = fallback ? { ...fallback, ...(parsed || {}) } : parsed;
    const mode = explicitMode || detectExplicitMode(fallback) || 'external_site';
    const subdomain = normalizeHostname(merged.subdomain || fallback?.subdomain || '');
    const customDomain = normalizeHostname(merged.custom_domain || fallback?.custom_domain || '');
    const finalBlocked = [host, subdomain, customDomain].filter(Boolean);
    const chosenWorkerUrl = hasDistinctBareWorkerUrl
      ? bareWorkerUrl
      : (fallbackWorkerUrl || (isDistinctWorkerUrl(readClientWorkerUrl(merged), finalBlocked) ? readClientWorkerUrl(merged) : bareWorkerUrl));
    return {
      hostname: host,
      brandUniqueCode: normalizeBrandCode(merged.brand_unique_code),
      status: normalizeStatus(merged.status),
      mode,
      originUrl: readOriginField(merged),
      clientWorkerUrl: mode === 'nocode' ? chosenWorkerUrl : readClientWorkerUrl(merged),
      subdomain,
      customDomain,
      record: merged,
    };
  }

  if (!raw) return null;

  // Legacy bare brand-code value: `hostname -> "12-000012"`.
  return {
    hostname: host,
    brandUniqueCode: normalizeBrandCode(raw),
    status: 'on',
    mode: 'external_site',
    originUrl: '',
    clientWorkerUrl: '',
    subdomain: '',
    customDomain: '',
    record: {},
  };
}

// The origin server must be a different host than the public hostname, otherwise the
// reverse proxy would loop back into itself through the fallback origin.
export function pickOriginUrl(record, hostname) {
  const origin = normalizeOriginUrl(record?.originUrl);
  if (!origin) return '';
  const host = normalizeHostname(hostname);
  if (!host) return '';
  try {
    if (new URL(origin).hostname.toLowerCase() === host) return '';
  } catch {
    return '';
  }
  return origin;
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

  const origin = normalizeOriginUrl(entry.origin_url || entry.originUrl || entry.origin) || readOriginField(existing);
  const siteUrl = normalizeOriginUrl(entry.site_url || entry.siteUrl) || normalizeOriginUrl(existing.site_url);

  const record = {
    ...existing,
    hostname: host,
    brand_unique_code: brand,
    status: normalizeStatus(entry.status ?? existing.status),
    site_url: siteUrl,
    updated_at: new Date().toISOString(),
  };
  if (origin) record.origin_url = origin;

  const capi = entry.capi || entry.tracking || entry.server_side_tracking;
  if (capi && typeof capi === 'object') record.capi = capi;

  await kv.put(host, JSON.stringify(record));
  return true;
}

export async function deleteServiceHost(env, hostname) {
  const kv = env?.[SERVICE_KV_BINDING];
  const host = normalizeHostname(hostname);
  if (!kv || !host) return false;
  await kv.delete(host);
  return true;
}
