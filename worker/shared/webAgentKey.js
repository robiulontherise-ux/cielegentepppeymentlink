// Custom Website AI Agent — per-brand API key helpers (pure, no Cloudflare imports).
//
// A brand generates ONE key pair from the dashboard (site-write-worker):
//
//   api_key    `sa_web_<40 hex>`  shown ONCE (generate / rotate). Never stored raw.
//   public_id  first 16 hex of SHA-256(api_key) — safe to put in the <script> tag.
//
// BRAND_KV records:
//   webagent:key:{public_id}  -> { public_id, brand_unique_code, client_id, brand_id,
//                                  key_hash, status, registered_hostnames, created_at }
//   webagent:hash:{key_hash}  -> the same record (server-to-server `api_key` lookup)
//   webagent:brand:{brand}    -> the current record for that brand
//   webagent:proxy:{brand}    -> the per-brand HMAC proxy secret used by the No-Code
//                                Client Worker to call socialagent-ai-worker
//
// The raw key is only ever returned by the generate/rotate response.

export const WEB_AGENT_KEY_PREFIX = 'sa_web_';
export const WEB_AGENT_PUBLIC_ID_LENGTH = 16;
export const WEB_AGENT_KEY_RECORD_PREFIX = 'webagent:key:';
export const WEB_AGENT_HASH_RECORD_PREFIX = 'webagent:hash:';
export const WEB_AGENT_BRAND_RECORD_PREFIX = 'webagent:brand:';
export const WEB_AGENT_PROXY_RECORD_PREFIX = 'webagent:proxy:';
export const WEB_AGENT_STATUSES = Object.freeze(['active', 'revoked']);

const KEY_RE = /^sa_web_[a-f0-9]{40}$/;
const HEX_RE = /^[a-f0-9]+$/;

function randomHex(bytes = 20) {
  const buffer = crypto.getRandomValues(new Uint8Array(bytes));
  let out = '';
  for (const byte of buffer) out += byte.toString(16).padStart(2, '0');
  return out;
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isWebAgentApiKey(value) {
  return KEY_RE.test(String(value ?? '').trim());
}

// `{ api_key, public_id, key_hash }` — the raw key must be shown once and never stored.
export async function generateWebAgentKey() {
  const apiKey = `${WEB_AGENT_KEY_PREFIX}${randomHex(20)}`;
  const keyHash = await sha256Hex(apiKey);
  return { api_key: apiKey, key_hash: keyHash, public_id: keyHash.slice(0, WEB_AGENT_PUBLIC_ID_LENGTH) };
}

// A per-brand proxy secret for the No-Code Client Worker -> socialagent-ai-worker hop.
export function generateWebAgentProxySecret() {
  return `whsec_${randomHex(32)}`;
}

export function webAgentKeyRecordKey(publicId) {
  const id = String(publicId ?? '').trim().toLowerCase();
  return HEX_RE.test(id) && id.length >= 8 ? `${WEB_AGENT_KEY_RECORD_PREFIX}${id}` : '';
}

export function webAgentHashRecordKey(keyHash) {
  const hash = String(keyHash ?? '').trim().toLowerCase();
  return HEX_RE.test(hash) && hash.length === 64 ? `${WEB_AGENT_HASH_RECORD_PREFIX}${hash}` : '';
}

export function webAgentBrandRecordKey(brandCode) {
  const code = String(brandCode ?? '').trim();
  return code ? `${WEB_AGENT_BRAND_RECORD_PREFIX}${code}` : '';
}

export function webAgentProxyRecordKey(brandCode) {
  const code = String(brandCode ?? '').trim();
  return code ? `${WEB_AGENT_PROXY_RECORD_PREFIX}${code}` : '';
}

export function maskWebAgentKey(apiKey) {
  const raw = String(apiKey ?? '').trim();
  if (!raw) return '';
  return `${WEB_AGENT_KEY_PREFIX}••••${raw.slice(-4)}`;
}

export function maskKeyHash(keyHash) {
  const hash = String(keyHash ?? '').trim().toLowerCase();
  if (!HEX_RE.test(hash) || hash.length < 8) return '';
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

export function normalizeWebAgentRecord(raw = {}) {
  const record = raw && typeof raw === 'object' ? raw : {};
  const publicId = String(record.public_id || '').trim().toLowerCase();
  const keyHash = String(record.key_hash || '').trim().toLowerCase();
  const status = WEB_AGENT_STATUSES.includes(String(record.status || '').toLowerCase())
    ? String(record.status).toLowerCase()
    : 'active';
  const hosts = Array.isArray(record.registered_hostnames)
    ? record.registered_hostnames.map((host) => String(host || '').trim().toLowerCase()).filter(Boolean).slice(0, 20)
    : [];
  return {
    public_id: HEX_RE.test(publicId) ? publicId : '',
    brand_unique_code: String(record.brand_unique_code || '').trim(),
    client_id: String(record.client_id || '').trim(),
    brand_id: String(record.brand_id || '').trim(),
    key_hash: HEX_RE.test(keyHash) && keyHash.length === 64 ? keyHash : '',
    status,
    registered_hostnames: hosts,
    created_at: String(record.created_at || '').slice(0, 40),
    rotated_at: String(record.rotated_at || '').slice(0, 40),
    last_used_at: String(record.last_used_at || '').slice(0, 40),
  };
}

// Secret-free dashboard view.
export function webAgentKeyView(raw = {}) {
  const record = normalizeWebAgentRecord(raw);
  return {
    exists: Boolean(record.public_id && record.key_hash),
    public_id: record.public_id,
    key_preview: record.key_hash ? maskKeyHash(record.key_hash) : '',
    status: record.status,
    brand_unique_code: record.brand_unique_code,
    registered_hostnames: record.registered_hostnames,
    created_at: record.created_at,
    rotated_at: record.rotated_at,
    last_used_at: record.last_used_at,
  };
}

export default {
  WEB_AGENT_KEY_PREFIX,
  WEB_AGENT_PUBLIC_ID_LENGTH,
  WEB_AGENT_KEY_RECORD_PREFIX,
  WEB_AGENT_HASH_RECORD_PREFIX,
  WEB_AGENT_BRAND_RECORD_PREFIX,
  WEB_AGENT_PROXY_RECORD_PREFIX,
  sha256Hex,
  isWebAgentApiKey,
  generateWebAgentKey,
  generateWebAgentProxySecret,
  webAgentKeyRecordKey,
  webAgentHashRecordKey,
  webAgentBrandRecordKey,
  webAgentProxyRecordKey,
  maskWebAgentKey,
  normalizeWebAgentRecord,
  webAgentKeyView,
};
