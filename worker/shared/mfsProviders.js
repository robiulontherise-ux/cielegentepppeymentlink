// Platform-wide Bangladesh MFS provider registry (`platform:mfs-providers` KV).
//
// ONE source of truth for the 10 Bangladesh mobile wallets:
//   enabled              -> shown to clients (GatewaySettings / DashboardTab / checkout)
//   daily_amount_limit   -> BDT per Asia/Dhaka day      (0 = unlimited)
//   daily_count_limit    -> transactions per Dhaka day  (0 = unlimited)
//   monthly_amount_limit -> BDT per Asia/Dhaka month    (0 = unlimited)
//   monthly_count_limit  -> transactions per Dhaka month(0 = unlimited)
//
// First phase: SEVEN wallets are enabled — bkash, nagad, upay, rocket, cellfin, tap
// and mcash. The remaining three (pathao_pay, ok_wallet, islamic_wallet) stay visible
// in the Super Admin panel as `enabled: false` so they can be switched on later without
// a deploy. Numbers themselves live in ClientMfsObject (checkoutworker), never here.
//
// Every limit below is editable from Super Admin -> MFS Providers (`qr.manage`), which
// writes this same KV key, so a limit change (including the mCash amount) is live within
// 60 seconds without a deploy. 0 = unlimited.
//
// No secret is ever stored in this document: it is public configuration that the
// dashboard, the checkout page and the Durable Object all read.

export const MFS_PROVIDERS_KV_KEY = 'platform:mfs-providers';
export const MFS_PROVIDERS_VERSION = 1;

export const MFS_PROVIDER_IDS = Object.freeze([
  'bkash',
  'nagad',
  'upay',
  'rocket',
  'tap',
  'mcash',
  'cellfin',
  'pathao_pay',
  'ok_wallet',
  'islamic_wallet',
]);

// The only providers enabled in the first phase (all seven ON). Kept in the canonical
// `MFS_PROVIDER_IDS` order so `enabledMfsProviderIds()` and the Super Admin panel agree.
export const FIRST_PHASE_PROVIDER_IDS = Object.freeze([
  'bkash',
  'nagad',
  'upay',
  'rocket',
  'tap',
  'mcash',
  'cellfin',
]);

// Backwards-compatible alias: earlier builds referenced the "Big 4" list. The first
// phase is now seven wallets, so this keeps the old name pointing at the same seven.
export const BIG4_PROVIDER_IDS = FIRST_PHASE_PROVIDER_IDS;

export const MFS_PROVIDER_LABELS = Object.freeze({
  bkash: 'bKash',
  nagad: 'Nagad',
  upay: 'Upay',
  rocket: 'Rocket',
  tap: 'TAP',
  mcash: 'mCash',
  cellfin: 'CellFin',
  pathao_pay: 'Pathao Pay',
  ok_wallet: 'OK Wallet',
  islamic_wallet: 'Islamic Wallet',
});

// Official Bangladesh wallet limits (BDT / transaction counts) for the first phase.
// All seven are ON; every value is editable from Super Admin (mCash amount included).
export const DEFAULT_MFS_PROVIDER_CONFIG = Object.freeze({
  bkash: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 100, monthly_amount_limit: 300000, monthly_count_limit: 250 },
  nagad: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 250 },
  upay: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 1000 },
  rocket: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 50, monthly_amount_limit: 300000, monthly_count_limit: 100 },
  cellfin: { enabled: true, daily_amount_limit: 30000, daily_count_limit: 20, monthly_amount_limit: 100000, monthly_count_limit: 50 },
  tap: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 1000, monthly_amount_limit: 300000, monthly_count_limit: 6000 },
  mcash: { enabled: true, daily_amount_limit: 50000, daily_count_limit: 25, monthly_amount_limit: 200000, monthly_count_limit: 50 },
  // Disabled by default — editable from Super Admin Panel (MFS Providers tab).
  pathao_pay: { enabled: false, daily_amount_limit: 25000, daily_count_limit: 50, monthly_amount_limit: 200000, monthly_count_limit: 300 },
  ok_wallet: { enabled: false, daily_amount_limit: 30000, daily_count_limit: 50, monthly_amount_limit: 200000, monthly_count_limit: 300 },
  islamic_wallet: { enabled: false, daily_amount_limit: 25000, daily_count_limit: 20, monthly_amount_limit: 100000, monthly_count_limit: 100 },
});

export const MFS_LIMIT_FIELDS = Object.freeze([
  'daily_amount_limit',
  'daily_count_limit',
  'monthly_amount_limit',
  'monthly_count_limit',
]);

const MAX_AMOUNT_LIMIT = 10000000;
const MAX_COUNT_LIMIT = 1000000;

function amountLimit(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.trunc(numeric), MAX_AMOUNT_LIMIT);
}

function countLimit(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.trunc(numeric), MAX_COUNT_LIMIT);
}

export function normalizeProviderId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return MFS_PROVIDER_IDS.includes(id) ? id : '';
}

export function defaultProviderEntry(providerId) {
  const id = normalizeProviderId(providerId);
  const base = DEFAULT_MFS_PROVIDER_CONFIG[id] || DEFAULT_MFS_PROVIDER_CONFIG.bkash;
  return { provider: id || 'bkash', label: MFS_PROVIDER_LABELS[id] || '', ...base };
}

function normalizeEntry(raw, providerId) {
  const id = normalizeProviderId(providerId || raw?.provider || raw?.id);
  if (!id) return null;
  const base = DEFAULT_MFS_PROVIDER_CONFIG[id];
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    provider: id,
    label: MFS_PROVIDER_LABELS[id],
    enabled: source.enabled === undefined ? base.enabled : source.enabled !== false,
    daily_amount_limit: amountLimit(source.daily_amount_limit, base.daily_amount_limit),
    daily_count_limit: countLimit(source.daily_count_limit, base.daily_count_limit),
    monthly_amount_limit: amountLimit(source.monthly_amount_limit, base.monthly_amount_limit),
    monthly_count_limit: countLimit(source.monthly_count_limit, base.monthly_count_limit),
  };
}

// Always returns all 10 providers in the canonical order, so a corrupt or partial KV
// value can never hide a provider or break the checkout.
export function normalizeMfsProviders(raw, now = new Date()) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const input = source.providers && typeof source.providers === 'object' ? source.providers : source;
  const providers = {};
  for (const id of MFS_PROVIDER_IDS) {
    const entry = Array.isArray(input)
      ? input.find((row) => normalizeProviderId(row?.provider || row?.id) === id)
      : input?.[id];
    providers[id] = normalizeEntry(entry, id);
  }
  return {
    version: MFS_PROVIDERS_VERSION,
    providers,
    updated_at: typeof source.updated_at === 'string' ? source.updated_at.slice(0, 40) : '',
    updated_by: typeof source.updated_by === 'string' ? source.updated_by.slice(0, 200) : '',
    created_at: new Date(now).toISOString(),
  };
}

export function publicMfsProviders(raw) {
  const doc = normalizeMfsProviders(raw);
  return {
    version: doc.version,
    providers: MFS_PROVIDER_IDS.map((id) => doc.providers[id]),
    enabled_ids: MFS_PROVIDER_IDS.filter((id) => doc.providers[id].enabled),
    updated_at: doc.updated_at,
  };
}

export function providerConfigFor(raw, providerId) {
  const id = normalizeProviderId(providerId);
  if (!id) return null;
  return normalizeMfsProviders(raw).providers[id];
}

export function enabledMfsProviderIds(raw) {
  const doc = normalizeMfsProviders(raw);
  return MFS_PROVIDER_IDS.filter((id) => doc.providers[id].enabled);
}

export function isMfsProviderEnabled(raw, providerId) {
  const entry = providerConfigFor(raw, providerId);
  return entry ? entry.enabled === true : false;
}

// Merges an admin PUT body:
//   { providers: { bkash: { enabled, daily_amount_limit, ... }, ... } }   (bulk)
//   { provider: "bkash", enabled: true, daily_count_limit: 100 }          (one row)
// An invalid provider id never touches the stored document.
export function mergeMfsProviders(raw, patch, { now = new Date(), updatedBy = '' } = {}) {
  const current = normalizeMfsProviders(raw, now);
  const body = patch && typeof patch === 'object' ? patch : {};
  const providers = { ...current.providers };
  const rows = [];

  if (Array.isArray(body.providers)) {
    for (const row of body.providers) rows.push([row?.provider || row?.id, row]);
  } else if (body.providers && typeof body.providers === 'object') {
    for (const [key, value] of Object.entries(body.providers)) rows.push([key, value]);
  } else {
    rows.push([body.provider || body.provider_id || body.id, body]);
  }

  if (!rows.length) return { ok: false, error: 'invalid_provider', providers: current };

  for (const [key, value] of rows) {
    const id = normalizeProviderId(key);
    if (!id) return { ok: false, error: 'invalid_provider', providers: current };
    providers[id] = normalizeEntry({ ...providers[id], ...(value && typeof value === 'object' ? value : {}) }, id);
  }

  return {
    ok: true,
    error: '',
    providers: {
      version: MFS_PROVIDERS_VERSION,
      providers,
      updated_at: new Date(now).toISOString(),
      updated_by: typeof updatedBy === 'string' ? updatedBy.slice(0, 200) : '',
      created_at: current.created_at,
    },
  };
}

export async function readMfsProviders(env, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const stored = await kv?.get(MFS_PROVIDERS_KV_KEY);
    if (stored) raw = JSON.parse(stored);
  } catch {
    raw = null;
  }
  return { providers: normalizeMfsProviders(raw, now), raw, source: raw ? 'kv' : 'fallback' };
}

export async function saveMfsProviders(env, doc, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return { ok: false, error: 'kv_not_configured', providers: null };
  const normalized = normalizeMfsProviders(doc, now);
  const next = { ...normalized, updated_at: new Date(now).toISOString() };
  try {
    await kv.put(MFS_PROVIDERS_KV_KEY, JSON.stringify(next));
  } catch (error) {
    return { ok: false, error: String(error?.message || error), providers: null };
  }
  return { ok: true, error: '', providers: next };
}

export default {
  MFS_PROVIDERS_KV_KEY,
  MFS_PROVIDER_IDS,
  FIRST_PHASE_PROVIDER_IDS,
  BIG4_PROVIDER_IDS,
  MFS_PROVIDER_LABELS,
  DEFAULT_MFS_PROVIDER_CONFIG,
  MFS_LIMIT_FIELDS,
  normalizeProviderId,
  defaultProviderEntry,
  normalizeMfsProviders,
  publicMfsProviders,
  providerConfigFor,
  enabledMfsProviderIds,
  isMfsProviderEnabled,
  mergeMfsProviders,
  readMfsProviders,
  saveMfsProviders,
};
