// Cloudflare for SaaS Custom Hostnames helpers (pure, unit-testable).
//
// The dashboard no longer calls a Supabase edge function: the No-Code Middle Worker
// calls the Cloudflare API with its own account token and writes the result to
// SOCIAL_AGENT_WEBSITE_SERVICE_KV:
//   hostname -> { hostname, brand_unique_code, status: "on", custom_hostname_id,
//                 ssl_status, origin: "cname.socialagent.site", updated_at }
//
// The Fallback Origin `cname.socialagent.site` is configured once in the Cloudflare
// dashboard; this Worker only manages the per-customer hostname + SSL status.

export const CUSTOM_HOSTNAME_ORIGIN = 'cname.socialagent.site';
export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function normalizeHostname(value) {
  const raw = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
  return HOSTNAME_RE.test(raw) ? raw : '';
}

export function customHostnameOrigin(env = {}) {
  return normalizeHostname(env.CUSTOM_HOSTNAME_ORIGIN || '') || CUSTOM_HOSTNAME_ORIGIN;
}

function authHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

export function buildCreateCustomHostnameRequest({ zoneId, token, hostname, origin } = {}) {
  if (!zoneId || !token) return { ok: false, error: 'custom_hostname_not_configured' };
  const host = normalizeHostname(hostname);
  if (!host) return { ok: false, error: 'invalid_hostname' };
  return {
    ok: true,
    url: `${CF_API_BASE}/zones/${encodeURIComponent(zoneId)}/custom_hostnames`,
    init: {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        hostname: host,
        custom_origin_server: normalizeHostname(origin) || CUSTOM_HOSTNAME_ORIGIN,
        ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
      }),
    },
  };
}

export function buildLookupCustomHostnameRequest({ zoneId, token, hostname, hostnameId } = {}) {
  if (!zoneId || !token) return { ok: false, error: 'custom_hostname_not_configured' };
  if (hostnameId) {
    return {
      ok: true,
      url: `${CF_API_BASE}/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(hostnameId)}`,
      init: { method: 'GET', headers: authHeaders(token) },
    };
  }
  const host = normalizeHostname(hostname);
  if (!host) return { ok: false, error: 'invalid_hostname' };
  return {
    ok: true,
    url: `${CF_API_BASE}/zones/${encodeURIComponent(zoneId)}/custom_hostnames?hostname=${encodeURIComponent(host)}`,
    init: { method: 'GET', headers: authHeaders(token) },
  };
}

export function buildPatchCustomHostnameRequest({ zoneId, token, hostnameId } = {}) {
  if (!zoneId || !token || !hostnameId) return { ok: false, error: 'custom_hostname_not_configured' };
  return {
    ok: true,
    url: `${CF_API_BASE}/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(hostnameId)}`,
    init: {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } } }),
    },
  };
}

export function buildDeleteCustomHostnameRequest({ zoneId, token, hostnameId } = {}) {
  if (!zoneId || !token) return { ok: false, error: 'custom_hostname_not_configured' };
  const id = String(hostnameId || '').trim();
  if (!id) return { ok: false, error: 'missing_hostname_id' };
  return {
    ok: true,
    url: `${CF_API_BASE}/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(id)}`,
    init: { method: 'DELETE', headers: authHeaders(token) },
  };
}

function safeOwnershipVerification(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim();
  const name = String(raw.name || '').trim();
  const value = String(raw.value || '').trim();
  if (!name || !value) return null;
  return { type: type || 'txt', name, value };
}

function safeSslValidationRecords(rawList) {
  if (!Array.isArray(rawList)) return [];
  const records = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const entry = {};
    for (const field of ['txt_name', 'txt_value', 'cname', 'cname_target', 'http_url', 'http_body', 'status']) {
      const value = typeof item[field] === 'string' ? item[field].trim() : '';
      if (value) entry[field] = value;
    }
    if (entry.txt_name || entry.cname || entry.http_url) {
      records.push(entry);
    }
  }
  return records;
}

// Cloudflare returns `{ success, result }`; the list endpoint wraps results in an array.
export function summarizeCustomHostname(payload) {
  const result = Array.isArray(payload?.result) ? payload.result[0] : payload?.result;
  if (!result || typeof result !== 'object') {
    return {
      hostname_id: '',
      hostname: '',
      status: 'unknown',
      ssl_status: 'unknown',
      is_active: false,
      ownership_verification: null,
      ssl_validation_records: [],
    };
  }
  const status = String(result.status || 'pending').toLowerCase();
  const sslStatus = String(result.ssl?.status || 'pending').toLowerCase();
  return {
    hostname_id: String(result.id || ''),
    hostname: String(result.hostname || '').toLowerCase(),
    status,
    ssl_status: sslStatus,
    is_active: status === 'active' && sslStatus === 'active',
    ownership_verification: safeOwnershipVerification(result.ownership_verification),
    ssl_validation_records: safeSslValidationRecords(result.ssl?.validation_records),
  };
}

export function customHostnameServiceRecord({
  hostname,
  brandCode,
  hostnameId = '',
  status = 'pending',
  sslStatus = 'pending',
  origin = CUSTOM_HOSTNAME_ORIGIN,
  now = Date.now(),
} = {}) {
  const host = normalizeHostname(hostname);
  if (!host || !brandCode) return null;
  return {
    hostname: host,
    brand_unique_code: String(brandCode).trim(),
    status: 'on',
    custom_hostname_id: String(hostnameId || ''),
    hostname_status: String(status || 'pending'),
    ssl_status: String(sslStatus || 'pending'),
    origin: normalizeHostname(origin) || CUSTOM_HOSTNAME_ORIGIN,
    updated_at: new Date(now).toISOString(),
  };
}
