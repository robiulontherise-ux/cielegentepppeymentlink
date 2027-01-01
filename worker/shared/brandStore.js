// Shared brand store reader for apiworker + checkoutworker.
//
// Sources (read only, never written here):
//   1. BRAND_KV `brand:{brand_unique_code}`        -> canonical checkout record
//      { brand_unique_code, badge_enabled, gateways, currency, webhook_secret, ... }
//   2. BRAND_KV `brand:{client_id}:{brand_id}`     -> authworker brand record
//      (holds api_key / webhook_secret). Found through a 60s cached index scan.
//   3. SOCIAL_AGENT_WEBSITE_SERVICE_KV `brand:{brand_unique_code}` or a hostname key
//      { hostname, brand_unique_code, status: "on" | "off" }.
//
// Nothing secret is ever written or returned to a browser: `apiKey` and
// `webhookSecret` stay inside the Worker.

export const BRAND_KEY_PREFIX = 'brand:';
import { configuredInternationalGatewayIds, configuredLocalGatewayIds } from './localGateways.js';
import { normalizeSuccessPage } from './successPage.js';
export const BRAND_INDEX_TTL_MS = 60 * 1000;
export const BRAND_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;

const MAX_INDEX_KEYS = 1000;
const GET_BATCH_SIZE = 25;
const BLOCKED_STATUS = new Set(['off', 'disabled', 'inactive', 'suspended', 'blocked']);
const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const indexCache = new WeakMap();

export function resetBrandIndexCache(kv) {
  if (kv) indexCache.delete(kv);
  else indexCache.clear();
}

export function normalizeBrandCode(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  return BRAND_CODE_RE.test(code) ? code : '';
}

export function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  let host = value.trim().toLowerCase();
  if (!host) return '';
  host = host.replace(/^https?:\/\//i, '').split('/')[0].split('?')[0].replace(/:\d+$/, '').replace(/\.$/, '');
  return HOSTNAME_RE.test(host) ? host : '';
}

export function normalizeStatus(value) {
  return BLOCKED_STATUS.has(String(value ?? '').trim().toLowerCase()) ? 'off' : 'on';
}

export const MFS_PROVIDERS = Object.freeze({
  bkash: { name: 'bKash', logo: '/assets/mfs/bkash.png' },
  nagad: { name: 'Nagad', logo: '/assets/mfs/nagad.png' },
  upay: { name: 'Upay', logo: '/assets/mfs/upay.png' },
  rocket: { name: 'Rocket', logo: '/assets/mfs/rocket.png' },
  tap: { name: 'TAP', logo: '/assets/mfs/tap.png' },
  mcash: { name: 'mCash', logo: '/assets/mfs/mcash.png' },
  cellfin: { name: 'CellFin', logo: '/assets/mfs/cellfin.png' },
  pathao_pay: { name: 'Pathao Pay', logo: '/assets/mfs/pathao-pay.png' },
  ok_wallet: { name: 'OK Wallet', logo: '/assets/mfs/ok-wallet.png' },
  islamic_wallet: { name: 'Islamic Wallet', logo: '/assets/mfs/islamic-wallet.webp' },
});

export const MERCHANT_PROVIDERS = Object.freeze({
  bkash_merchant: { name: 'bKash Merchant', logo: '/assets/mfs/bkash.png' },
  nagad_merchant: { name: 'Nagad Merchant', logo: '/assets/mfs/nagad.png' },
  sslcommerz: { name: 'SSLCommerz', logo: '' },
  shurjopay: { name: 'ShurjoPay', logo: '' },
  aamarpay: { name: 'AamarPay', logo: '' },
});

export const INTERNATIONAL_PROVIDERS = Object.freeze({
  stripe: { name: 'Stripe', logo: '/assets/international/stripe.png' },
  paypal: { name: 'PayPal', logo: '/assets/international/paypal.png' },
  payoneer: { name: 'Payoneer', logo: '/assets/international/payoneer.png' },
  cryptomus: { name: 'Cryptomus', logo: '/assets/international/cryptomus.png' },
});

export const GATEWAY_CATEGORIES = Object.freeze(['personal_mfs', 'local_merchant', 'international']);
export const GATEWAY_CATEGORY_LABELS = Object.freeze({
  personal_mfs: 'Personal MFS',
  local_merchant: 'Local Merchant',
  international: 'International',
});

function registryFor(category) {
  if (category === 'personal_mfs') return MFS_PROVIDERS;
  if (category === 'local_merchant') return MERCHANT_PROVIDERS;
  return INTERNATIONAL_PROVIDERS;
}

function inferCategory(id) {
  if (MERCHANT_PROVIDERS[id]) return 'local_merchant';
  if (INTERNATIONAL_PROVIDERS[id]) return 'international';
  if (MFS_PROVIDERS[id]) return 'personal_mfs';
  return '';
}

function truthy(value) {
  return value === true || value === 'true' || value === 1 || value === '1' || value === 'on';
}

function addGateway(out, category, rawId) {
  const id = String(rawId ?? '').trim().toLowerCase();
  if (!id) return;
  const provider = registryFor(category)[id];
  if (!provider) return;
  if (out.some((item) => item.category === category && item.id === id)) return;
  out.push({ id, category, name: provider.name, logo: provider.logo });
}


// Accepts every historical shape:
//   [{ id: "bkash", category: "personal_mfs" }, "stripe", ...]
//   { personal_mfs: true | ["bkash"], local_merchant: false, international: true }
//   personal_api / merchant_api / international_api booleans
export function normalizeGateways(record = {}) {
  const out = [];
  const raw = record.active_gateways ?? record.activeGateways ?? record.gateways ?? null;

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const category = inferCategory(item.trim().toLowerCase());
        if (category) addGateway(out, category, item);
        continue;
      }
      if (item && typeof item === 'object') {
        const category = GATEWAY_CATEGORIES.includes(item.category) ? item.category : inferCategory(String(item.id || ''));
        if (category) addGateway(out, category, item.id);
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const category of GATEWAY_CATEGORIES) {
      const value = raw[category];
      if (Array.isArray(value)) {
        for (const id of value) addGateway(out, category, id);
      } else if (truthy(value)) {
        const defaults = category === 'personal_mfs'
          ? ['bkash', 'nagad']
          : Object.keys(registryFor(category)).slice(0, 1);
        for (const id of defaults) addGateway(out, category, id);
      }
    }
  }

  const explicitMerchant = record.merchant_api === true || record.merchant_api_active === true;
  const explicitPersonal = record.personal_api === true || record.personal_api_active === true;
  const merchantExcludesPersonal = explicitMerchant && record.personal_api === false;
  const personalExcludesMerchant = explicitPersonal && record.merchant_api === false;

  const mfsProviders = Array.isArray(record?.mfs?.providers) ? record.mfs.providers : [];
  if (!merchantExcludesPersonal && (explicitPersonal || mfsProviders.length > 0)) {
    for (const id of (mfsProviders.length ? mfsProviders : ['bkash', 'nagad'])) addGateway(out, 'personal_mfs', id);
  }
  if (!personalExcludesMerchant && explicitMerchant) {
    const rawMerchant = String(record.merchant_provider || '').trim().toLowerCase();
    if (['sslcommerz', 'shurjopay', 'aamarpay'].includes(rawMerchant)) {
      if (configuredLocalGatewayIds(record.merchant_config).includes(rawMerchant)) {
        addGateway(out, 'local_merchant', rawMerchant);
      }
    } else {
      const merchantGatewayId = rawMerchant === 'nagad' || rawMerchant === 'nagad_merchant'
        ? 'nagad_merchant'
        : 'bkash_merchant';
      addGateway(out, 'local_merchant', merchantGatewayId);
    }
  }
  if (!personalExcludesMerchant) {
    for (const pgwId of configuredLocalGatewayIds(record.merchant_config)) {
      addGateway(out, 'local_merchant', pgwId);
    }
  }
  for (const intlId of configuredInternationalGatewayIds(record.merchant_config)) {
    addGateway(out, 'international', intlId);
  }
  if (truthy(record.international_api) && !configuredInternationalGatewayIds(record.merchant_config).length) {
    for (const id of ['stripe', 'paypal']) addGateway(out, 'international', id);
  }

  return merchantExcludesPersonal
    ? out.filter((item) => item.category !== 'personal_mfs')
    : personalExcludesMerchant
      ? out.filter((item) => item.category !== 'local_merchant')
      : out;
}

function readHostFrom(record) {
  const direct = normalizeHostname(record?.hostname || record?.site_hostname || '');
  if (direct) return direct;
  try {
    return normalizeHostname(new URL(String(record?.site_url || '')).hostname);
  } catch {
    return '';
  }
}

export function normalizeBrandRecord(record, expectedCode = '') {
  const raw = record && typeof record === 'object' ? record : {};
  const code = String(raw.brand_unique_code || raw.brandUniqueCode || raw.brand_code || expectedCode || '').trim();
  return {
    registered: Boolean(code),
    brandUniqueCode: code,
    status: normalizeStatus(raw.status),
    hostname: readHostFrom(raw),
    badgeEnabled: truthy(raw.badge_enabled) || truthy(raw.badgeEnabled),
    gateways: normalizeGateways(raw),
    apiKey: String(raw.api_key || raw.apiKey || '').trim(),
    webhookSecret: String(raw.webhook_secret || raw.webhookSecret || '').trim(),
    name: String(raw.name || raw.brand_name || raw.site_name || '').trim(),
    logoUrl: String(raw.logo_url || '').trim(),
    currency: String(raw.currency || raw.default_currency || '').trim().toUpperCase(),
    // Mother-client owner id (Neon profiles.id). Used as the ClientMfsObject key.
    clientId: String(raw.client_id || raw.clientId || raw.profile_id || '').trim(),
    // Personal MFS verification modes. Either flag can also live under `mfs`.
    verifyPhone: truthy(raw.verify_phone) || truthy(raw.verifyPhone) || truthy(raw?.mfs?.verify_phone),
    verifyTrxId: truthy(raw.verify_trx_id) || truthy(raw.verifyTrxId) || truthy(raw?.mfs?.verify_trx_id),
    mfs: raw.mfs && typeof raw.mfs === 'object' ? raw.mfs : {},
    successPage: raw.success_page && typeof raw.success_page === 'object' ? normalizeSuccessPage(raw.success_page) : null,
    raw,
  };
}

function emptyBrand(code) {
  return {
    registered: false,
    brandUniqueCode: code,
    status: 'unknown',
    hostname: '',
    badgeEnabled: false,
    gateways: [],
    apiKey: '',
    webhookSecret: '',
    name: '',
    logoUrl: '',
    currency: '',
    clientId: '',
    verifyPhone: false,
    verifyTrxId: false,
    mfs: {},
    successPage: null,
    raw: {},
  };
}

async function readJsonKey(kv, key) {
  if (!kv || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// Cached (60s per isolate) index scan so a lookup by brand_unique_code never lists KV
// on every request. `keyPrefixes` keeps the scan small (brand keys only, or every key
// for the hostname registry).
async function scanIndex(kv, code, keyPrefixes) {
  if (!kv) return null;
  const now = Date.now();
  const cached = indexCache.get(kv);
  if (cached && cached.map.size > 0 && now - cached.at < BRAND_INDEX_TTL_MS) {
    return cached.map.get(code) || null;
  }

  const map = new Map();
  try {
    const listed = await kv.list({ limit: MAX_INDEX_KEYS });
    const names = (listed?.keys || [])
      .map((entry) => entry.name)
      .filter((name) => typeof name === 'string' && name && keyPrefixes.some((prefix) => name.startsWith(prefix)));

    for (let index = 0; index < names.length; index += GET_BATCH_SIZE) {
      const batch = names.slice(index, index + GET_BATCH_SIZE);
      const values = await Promise.all(batch.map((name) => kv.get(name).catch(() => null)));
      for (const raw of values) {
        if (typeof raw !== 'string' || !raw) continue;
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (!parsed || typeof parsed !== 'object') continue;
        const recordCode = String(parsed.brand_unique_code || parsed.brand_code || '').trim();
        if (recordCode && !map.has(recordCode)) map.set(recordCode, parsed);
      }
    }
  } catch {
    return null;
  }

  indexCache.set(kv, { at: now, map });
  return map.get(code) || null;
}

// Merge order: index scan < service KV direct < BRAND_KV canonical record.
// The canonical record wins for display flags (badge_enabled / gateways) while the
// authworker record supplies api_key / webhook_secret when the canonical one lacks them.
export async function readBrandRecord(env, brandCode) {
  const code = normalizeBrandCode(brandCode);
  if (!code) return emptyBrand('');
  const brandKv = env?.BRAND_KV;
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;

  const [canonical, serviceDirect] = await Promise.all([
    readJsonKey(brandKv, `${BRAND_KEY_PREFIX}${code}`),
    readJsonKey(serviceKv, `${BRAND_KEY_PREFIX}${code}`),
  ]);

  let scanned = null;
  if (!canonical) scanned = await scanIndex(brandKv, code, [BRAND_KEY_PREFIX, 'brandreq:']);
  if (!scanned && !serviceDirect) scanned = await scanIndex(serviceKv, code, [BRAND_KEY_PREFIX]);
  // Hostname-keyed service records (`shop.example.com -> {...}`) need the full listing.
  if (!scanned && !serviceDirect) scanned = await scanIndex(serviceKv, code, ['']);

  const hasAny = Boolean(canonical || serviceDirect || scanned);
  if (!hasAny) return emptyBrand(code);

  const merged = { ...(scanned || {}), ...(serviceDirect || {}), ...(canonical || {}) };
  if (!merged.brand_unique_code) merged.brand_unique_code = code;
  return normalizeBrandRecord(merged, code);
}

// Public, secret-free projection for embedding into HTML/JSON.
export function publicBrand(brand, { assetsBaseUrl = '' } = {}) {
  const base = String(assetsBaseUrl || '').replace(/\/+$/, '');
  const gateways = (brand?.gateways || []).map((item) => ({
    id: item.id,
    category: item.category,
    name: item.name,
    logo: item.logo,
    logo_url: base && item.logo ? `${base}${item.logo}` : item.logo,
  }));
  return {
    brand_unique_code: brand?.brandUniqueCode || '',
    name: brand?.name || '',
    logo_url: brand?.logoUrl || '',
    status: brand?.status || 'unknown',
    badge_enabled: brand?.badgeEnabled === true,
    currency: brand?.currency || '',
    hostname: brand?.hostname || '',
    active_gateways: gateways,
    ...(brand?.successPage ? { success_page: brand.successPage } : {}),
  };
}

