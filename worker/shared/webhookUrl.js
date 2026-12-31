// Shared webhook URL validation, KV storage keys, and write-only projection helpers.
//
// Pure module (no Cloudflare imports) so both section Workers and checkout-worker
// reuse the exact same SSRF-safe HTTPS-only rules and KV key layout.
//
//   Canonical (client + brand):  section:my:{client_id_lower}:webhook:{brand_id}
//   Lookup mirror (brand code):  webhook:brand:{brand_unique_code}

import { readKvJson } from './sectionRuntime.js';

export const BRAND_WEBHOOK_BY_CODE_PREFIX = 'webhook:brand:';
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_WEBHOOK_SECRET_LENGTH = 256;
export const MAX_WEBHOOK_URL_LENGTH = 500;

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export function brandWebhookKey(clientId, brandId) {
  const client = String(clientId || '').trim().toLowerCase();
  const brand = String(brandId || '').trim();
  if (!client || !brand) return '';
  return `section:my:${client}:webhook:${brand}`;
}

export function brandWebhookByCodeKey(brandCode) {
  const code = String(brandCode || '').trim();
  if (!code) return '';
  return `${BRAND_WEBHOOK_BY_CODE_PREFIX}${code}`;
}

function parseIpv4Octets(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets;
}

function isPrivateIpv4(octets) {
  const [a, b, c] = octets;
  if (a === 0) return true;                          // 0.0.0.0/8 ("this host")
  if (a === 10) return true;                         // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true;                        // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true;  // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true;  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true;  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true;   // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true;                         // multicast + reserved
  return false;
}

function isBlockedIpv6(rawHost) {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true; // ULA fc00::/7
  if (/^fe[89ab]/.test(host)) return true;                         // link-local fe80::/10
  if (host.startsWith('ff')) return true;                          // multicast ff00::/8
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    const octets = parseIpv4Octets(tail);
    if (octets) return isPrivateIpv4(octets);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return true;
  }
  return false;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host === 'ip6-localhost' || host === 'metadata.google.internal') return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.includes(':')) return isBlockedIpv6(host);
  // Reject integer / hex / octal single-label numeric hostnames (e.g. 2130706433, 0x7f000001)
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return true;
  const octets = parseIpv4Octets(host);
  if (octets) return isPrivateIpv4(octets);
  if (!host.includes('.')) return true;
  return false;
}

// Strict HTTPS-only, SSRF-safe webhook URL validator.
export function validateWebhookUrl(rawValue) {
  const raw = String(rawValue === null || rawValue === undefined ? '' : rawValue).trim();
  if (!raw) {
    return { ok: false, error: 'missing_webhook_url', message: 'A webhook URL is required.' };
  }
  if (raw.length > MAX_WEBHOOK_URL_LENGTH) {
    return { ok: false, error: 'invalid_webhook_url', message: `Webhook URL must be ${MAX_WEBHOOK_URL_LENGTH} characters or fewer.` };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'invalid_webhook_url', message: 'Enter a valid HTTPS webhook URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'https_required', message: 'Webhook URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'invalid_webhook_url', message: 'Webhook URL must not include embedded credentials.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: 'blocked_webhook_host', message: 'Webhook URL must point to a public domain (local/private addresses are blocked).' };
  }
  return { ok: true, url: parsed.toString(), hostname: parsed.hostname.toLowerCase() };
}

export function generateWebhookSecret(byteLength = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function secretHint(secret) {
  const raw = String(secret || '');
  if (!raw) return '';
  return raw.length <= 4 ? '••••' : `••••${raw.slice(-4)}`;
}

// Write-only projection: NEVER exposes the plaintext webhook signing secret.
export function publicBrandWebhook(record) {
  if (!record || typeof record !== 'object') return null;
  const secret = String(record.webhook_secret || '');
  const hasSecret = record.has_secret === true || Boolean(secret);
  return {
    id: String(record.id || record.brand_id || '').trim(),
    brand_id: String(record.brand_id || '').trim(),
    brand_unique_code: String(record.brand_unique_code || '').trim(),
    brand_name: String(record.brand_name || '').trim(),
    payload_url: String(record.payload_url || '').trim(),
    has_secret: hasSecret,
    secret_hint: hasSecret ? String(record.secret_hint || secretHint(secret)) : '',
    enabled: record.enabled !== false,
    created_at: String(record.created_at || ''),
    updated_at: String(record.updated_at || ''),
    last_test_at: String(record.last_test_at || ''),
    last_test_status: record.last_test_status === undefined || record.last_test_status === null
      ? null
      : Number(record.last_test_status),
    last_test_ok: typeof record.last_test_ok === 'boolean' ? record.last_test_ok : null,
  };
}

export async function readBrandWebhook(env, { clientId = '', brandId = '', brandCode = '' } = {}) {
  const kvs = [env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, env?.BRAND_KV].filter(Boolean);
  const keys = [
    brandWebhookByCodeKey(brandCode),
    brandWebhookKey(clientId, brandId),
  ].filter(Boolean);
  for (const kv of kvs) {
    for (const key of keys) {
      const doc = await readKvJson(kv, key, null);
      if (doc && typeof doc === 'object' && doc.payload_url) return doc;
    }
  }
  return null;
}
