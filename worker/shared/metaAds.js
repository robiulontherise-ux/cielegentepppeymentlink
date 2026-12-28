// Meta Ads Control — Meta ONLY (no TikTok Ads, no Google Ads).
//
// Storage is the existing `BRAND_KV` (no new KV namespace, no new table):
//   meta_ads:config:{brand_code}      -> ad_account_id, encrypted access_token, flags, rules
//   meta_ads:cache:{brand_code}       -> short-TTL insights snapshot (spend/CPA/ROAS/...)
//   meta_ads:log:{brand_code}         -> bounded action log (max 50 entries)
//   meta_ads:enabled_brands           -> compact index so the cron never scans the namespace
//
// Auto rules default OFF. The cron evaluates ONLY the brands listed in the index, enforces
// a >= 60 minute cooldown and never flips an already-paused/active object again.

import { readKvJson, writeKvJson, deleteKvKey } from './sectionRuntime.js';
import { decryptSecret, encryptSecret, isMaskedOrBlank } from './socialAgent.js';
import { resolveAlertTarget, sendTelegramAlert } from './alertTarget.js';

export const META_GRAPH_VERSION = 'v21.0';
export const META_GRAPH_BASE = 'https://graph.facebook.com';
export const AD_ACCOUNT_RE = /^act_[0-9]{4,32}$/;

export const META_ADS_CONFIG_PREFIX = 'meta_ads:config:';
export const META_ADS_CACHE_PREFIX = 'meta_ads:cache:';
export const META_ADS_LOG_PREFIX = 'meta_ads:log:';
export const META_ADS_ENABLED_INDEX = 'meta_ads:enabled_brands';

export const MAX_LOG_ENTRIES = 50;
export const CACHE_TTL_SECONDS = 900;
export const MIN_COOLDOWN_MINUTES = 60;
export const DATE_PRESETS = Object.freeze(['today', 'last_7d', 'last_30d']);

export function metaAdsConfigKey(brandCode) {
  return `${META_ADS_CONFIG_PREFIX}${brandCode}`;
}

export function metaAdsCacheKey(brandCode) {
  return `${META_ADS_CACHE_PREFIX}${brandCode}`;
}

export function metaAdsLogKey(brandCode) {
  return `${META_ADS_LOG_PREFIX}${brandCode}`;
}

export function normalizeAdAccountId(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  return AD_ACCOUNT_RE.test(text) ? text : '';
}

export function normalizeDatePreset(value) {
  const text = String(value || '').trim().toLowerCase();
  return DATE_PRESETS.includes(text) ? text : 'today';
}

function positiveNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

export function emptyMetaAdsConfig(brandCode = '') {
  return {
    brand_code: String(brandCode || '').trim(),
    client_id: '',
    brand_id: '',
    ad_account_id: '',
    access_token: '',
    access_token_last4: '',
    enabled: false,
    auto_rules: false,
    cooldown_minutes: MIN_COOLDOWN_MINUTES,
    telegram_alert_enabled: false,
    max_spend_without_order: 0,
    max_cpa: 0,
    daily_spend_cap: 0,
    auto_resume_next_day: false,
    last_action_at: '',
    last_pause_at: '',
    updated_at: '',
  };
}

export function normalizeMetaAdsConfig(record, brandCode = '') {
  const raw = record && typeof record === 'object' ? record : {};
  const base = emptyMetaAdsConfig(brandCode || raw.brand_code || '');
  return {
    ...base,
    client_id: String(raw.client_id || '').trim(),
    brand_id: String(raw.brand_id || '').trim(),
    ad_account_id: normalizeAdAccountId(raw.ad_account_id),
    access_token: typeof raw.access_token === 'string' && raw.access_token.startsWith('enc:v1:') ? raw.access_token : '',
    access_token_last4: String(raw.access_token_last4 || '').trim().slice(0, 8),
    enabled: raw.enabled === true,
    auto_rules: raw.auto_rules === true,
    cooldown_minutes: Math.max(MIN_COOLDOWN_MINUTES, Math.trunc(positiveNumber(raw.cooldown_minutes, MIN_COOLDOWN_MINUTES))),
    telegram_alert_enabled: raw.telegram_alert_enabled === true,
    max_spend_without_order: positiveNumber(raw.max_spend_without_order, 0),
    max_cpa: positiveNumber(raw.max_cpa, 0),
    daily_spend_cap: positiveNumber(raw.daily_spend_cap, 0),
    auto_resume_next_day: raw.auto_resume_next_day === true,
    last_action_at: String(raw.last_action_at || '').trim(),
    last_pause_at: String(raw.last_pause_at || '').trim(),
    updated_at: String(raw.updated_at || '').trim(),
  };
}

// Never returns the raw access token.
export function publicMetaAdsView(config) {
  const record = normalizeMetaAdsConfig(config, config?.brand_code || '');
  return {
    brand_code: record.brand_code,
    ad_account_id: record.ad_account_id,
    has_access_token: Boolean(record.access_token),
    access_token_last4: record.access_token_last4,
    enabled: record.enabled,
    auto_rules: record.auto_rules,
    cooldown_minutes: record.cooldown_minutes,
    telegram_alert_enabled: record.telegram_alert_enabled,
    max_spend_without_order: record.max_spend_without_order,
    max_cpa: record.max_cpa,
    daily_spend_cap: record.daily_spend_cap,
    auto_resume_next_day: record.auto_resume_next_day,
    last_action_at: record.last_action_at,
    last_pause_at: record.last_pause_at,
    updated_at: record.updated_at,
  };
}

export async function readMetaAdsConfig(env, brandCode) {
  const stored = await readKvJson(env?.BRAND_KV, metaAdsConfigKey(brandCode), null);
  return normalizeMetaAdsConfig(stored, brandCode);
}

export async function saveMetaAdsConfig(env, config) {
  const record = normalizeMetaAdsConfig(config, config?.brand_code || '');
  record.updated_at = new Date().toISOString();
  const ok = await writeKvJson(env?.BRAND_KV, metaAdsConfigKey(record.brand_code), record);
  return ok ? record : null;
}

export async function readMetaAdsCache(env, brandCode) {
  return readKvJson(env?.BRAND_KV, metaAdsCacheKey(brandCode), null);
}

export async function writeMetaAdsCache(env, brandCode, snapshot) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.put !== 'function') return false;
  try {
    await kv.put(metaAdsCacheKey(brandCode), JSON.stringify(snapshot), { expirationTtl: CACHE_TTL_SECONDS });
    return true;
  } catch {
    return false;
  }
}

export async function invalidateMetaAdsCache(env, brandCode) {
  return deleteKvKey(env?.BRAND_KV, metaAdsCacheKey(brandCode));
}

export async function readMetaAdsLog(env, brandCode) {
  const stored = await readKvJson(env?.BRAND_KV, metaAdsLogKey(brandCode), null);
  return Array.isArray(stored?.entries) ? stored.entries.slice(0, MAX_LOG_ENTRIES) : [];
}

export async function appendMetaAdsLog(env, brandCode, entry) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.put !== 'function') return false;
  const entries = await readMetaAdsLog(env, brandCode);
  const next = [{ ...entry, at: entry?.at || new Date().toISOString() }, ...entries].slice(0, MAX_LOG_ENTRIES);
  try {
    await kv.put(metaAdsLogKey(brandCode), JSON.stringify({ brand_code: brandCode, entries: next }));
    return true;
  } catch {
    return false;
  }
}

// `meta_ads:enabled_brands` keeps the cron to ONE KV read instead of a namespace scan.
export async function readEnabledBrandIndex(env) {
  const stored = await readKvJson(env?.BRAND_KV, META_ADS_ENABLED_INDEX, null);
  return Array.isArray(stored?.brands) ? stored.brands.map((item) => String(item || '').trim()).filter(Boolean) : [];
}

export async function setEnabledBrand(env, brandCode, enabled) {
  const brand = String(brandCode || '').trim();
  if (!brand) return false;
  const current = await readEnabledBrandIndex(env);
  const next = enabled
    ? [...new Set([...current, brand])]
    : current.filter((item) => item !== brand);
  return writeKvJson(env?.BRAND_KV, META_ADS_ENABLED_INDEX, { brands: next, updated_at: new Date().toISOString() });
}

export function computeCpa(spend, orders) {
  const totalSpend = positiveNumber(spend, 0);
  const orderCount = positiveNumber(orders, 0);
  if (orderCount <= 0) return null;
  return round2(totalSpend / orderCount);
}

export function computeRoas(revenue, spend) {
  const totalRevenue = positiveNumber(revenue, 0);
  const totalSpend = positiveNumber(spend, 0);
  if (totalSpend <= 0) return null;
  return round2(totalRevenue / totalSpend);
}

// Local (read-only) order count + revenue for the period. Uses the existing
// `invoice:{brand_code}:{invoice_no}` keys (30-day TTL) — no new table, no new query API.
export async function readLocalOrderStats(env, brandCode, { sinceMs = 0 } = {}) {
  const kv = env?.BRAND_KV;
  const prefix = `invoice:${brandCode}:`;
  if (!kv || typeof kv.list !== 'function') return { orders: 0, revenue: 0, scanned: 0 };
  let keys = [];
  try {
    const listed = await kv.list({ prefix, limit: 200 });
    keys = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
  } catch {
    return { orders: 0, revenue: 0, scanned: 0 };
  }
  const values = await Promise.all(keys.map((name) => readKvJson(kv, name, null)));
  let orders = 0;
  let revenue = 0;
  for (const invoice of values) {
    if (!invoice || typeof invoice !== 'object') continue;
    const status = String(invoice.status || '').toLowerCase();
    if (['cancelled', 'canceled', 'refunded', 'failed', 'expired'].includes(status)) continue;
    const created = Date.parse(String(invoice.created_at || invoice.updated_at || ''));
    if (sinceMs && Number.isFinite(created) && created < sinceMs) continue;
    orders += 1;
    const amount = Number(invoice.payable_amount ?? invoice.total_amount ?? 0);
    if (Number.isFinite(amount) && amount > 0) revenue += amount;
  }
  return { orders, revenue: round2(revenue), scanned: values.length };
}

export function periodStartMs(datePreset, now = Date.now()) {
  const preset = normalizeDatePreset(datePreset);
  if (preset === 'last_7d') return now - 7 * 24 * 60 * 60 * 1000;
  if (preset === 'last_30d') return now - 30 * 24 * 60 * 60 * 1000;
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}


// ---------------------------------------------------------------------------
// Meta Graph API (v21.0)
// ---------------------------------------------------------------------------

function graphUrl(path, params = {}) {
  const clean = String(path || '').replace(/^\/+/, '');
  const url = new URL(`${META_GRAPH_BASE}/${META_GRAPH_VERSION}/${clean}`);
  for (const [key, value] of Object.entries(params || {})) {
    if (value === null || value === undefined || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export async function graphGet(path, { token, params = {} } = {}) {
  const accessToken = String(token || '').trim();
  if (!accessToken) return { ok: false, status: 0, error: 'access_token_missing', data: null };
  try {
    const response = await fetch(graphUrl(path, params), {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.error) {
      return { ok: false, status: response.status, error: String(data?.error?.message || 'graph_request_failed').slice(0, 200), data: null };
    }
    return { ok: true, status: response.status, data: data || {} };
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message || error).slice(0, 160), data: null };
  }
}

export async function graphPost(path, { token, body = {} } = {}) {
  const accessToken = String(token || '').trim();
  if (!accessToken) return { ok: false, status: 0, error: 'access_token_missing' };
  try {
    const response = await fetch(graphUrl(path), {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.error) {
      return { ok: false, status: response.status, error: String(data?.error?.message || 'graph_request_failed').slice(0, 200) };
    }
    return { ok: true, status: response.status, data: data || {} };
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message || error).slice(0, 160) };
  }
}

function numberFrom(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? round2(numeric) : 0;
}

function normalizeObjectList(rows = []) {
  return (Array.isArray(rows) ? rows : []).slice(0, 100).map((row) => ({
    id: String(row?.id || ''),
    name: String(row?.name || '').slice(0, 120),
    status: String(row?.effective_status || row?.status || '').toUpperCase(),
    spend: numberFrom(row?.spend),
    impressions: numberFrom(row?.impressions),
    clicks: numberFrom(row?.clicks),
  })).filter((row) => row.id);
}

// Fetches account insights + campaign/adset lists and merges the LOCAL order count and
// revenue to compute CPA / ROAS (null when there are 0 orders / 0 spend).
export async function syncMetaAdsInsights(env, { brandCode, config, datePreset = 'today', now = Date.now() } = {}) {
  const record = normalizeMetaAdsConfig(config, brandCode);
  const adAccount = record.ad_account_id;
  if (!adAccount) return { ok: false, error: 'ad_account_id_missing' };
  const token = await decryptSecret(env, record.access_token);
  if (!token) return { ok: false, error: 'access_token_missing' };
  const preset = normalizeDatePreset(datePreset);

  const [insights, campaigns, adsets] = await Promise.all([
    graphGet(`${adAccount}/insights`, {
      token,
      params: { fields: 'spend,impressions,clicks,ctr,cpc,cpm', date_preset: preset, level: 'account' },
    }),
    graphGet(`${adAccount}/campaigns`, {
      token,
      params: { fields: 'id,name,status,effective_status', limit: 100 },
    }),
    graphGet(`${adAccount}/adsets`, {
      token,
      params: { fields: 'id,name,status,effective_status', limit: 100 },
    }),
  ]);
  if (!insights.ok) return { ok: false, error: insights.error || 'graph_insights_failed' };

  const totals = Array.isArray(insights.data?.data) ? insights.data.data[0] || {} : {};
  const spend = numberFrom(totals.spend);
  const impressions = numberFrom(totals.impressions);
  const clicks = numberFrom(totals.clicks);
  const local = await readLocalOrderStats(env, brandCode, { sinceMs: periodStartMs(preset, now) });

  const snapshot = {
    brand_code: record.brand_code,
    ad_account_id: adAccount,
    date_preset: preset,
    spend,
    impressions,
    clicks,
    ctr: numberFrom(totals.ctr),
    cpc: numberFrom(totals.cpc),
    cpm: numberFrom(totals.cpm),
    campaigns: normalizeObjectList(campaigns.ok ? campaigns.data?.data : []),
    adsets: normalizeObjectList(adsets.ok ? adsets.data?.data : []),
    orders: local.orders,
    revenue: local.revenue,
    cpa: computeCpa(spend, local.orders),
    roas: computeRoas(local.revenue, spend),
    currency: String(totals.currency || ''),
    graph_errors: [campaigns.ok ? '' : 'campaigns_unavailable', adsets.ok ? '' : 'adsets_unavailable'].filter(Boolean),
    fetched_at: new Date(now).toISOString(),
  };
  await writeMetaAdsCache(env, record.brand_code, snapshot);
  return { ok: true, snapshot };
}


// Manual (or auto) pause / resume of ONE campaign or adset. Invalidates the cache and
// appends to the bounded log. Returns `{ ok, action, object_id, error }`.
export async function applyMetaAdsAction(env, {
  brandCode,
  config,
  objectId,
  objectType = 'campaign',
  action = 'pause',
  reason = 'manual',
  source = 'manual',
  name = '',
  now = Date.now(),
} = {}) {
  const record = normalizeMetaAdsConfig(config, brandCode);
  const id = String(objectId || '').trim();
  const kind = String(objectType || 'campaign').toLowerCase() === 'adset' ? 'adset' : 'campaign';
  const verb = String(action || '').toLowerCase() === 'resume' ? 'resume' : 'pause';
  if (!id) return { ok: false, error: 'object_id_missing' };
  const token = await decryptSecret(env, record.access_token);
  if (!token) return { ok: false, error: 'access_token_missing' };

  const status = verb === 'pause' ? 'PAUSED' : 'ACTIVE';
  const response = await graphPost(id, { token, body: { status } });
  await invalidateMetaAdsCache(env, record.brand_code);
  await appendMetaAdsLog(env, record.brand_code, {
    action: verb,
    object_id: id,
    object_type: kind,
    name: String(name || '').slice(0, 120),
    reason: String(reason || source || '').slice(0, 160),
    source,
    result: response.ok ? 'ok' : 'failed',
    error: response.ok ? '' : response.error,
    at: new Date(now).toISOString(),
  });
  return { ok: response.ok, action: verb, object_id: id, object_type: kind, status, error: response.ok ? '' : response.error };
}

// Dry run: which objects WOULD be toggled right now (no Graph write at all).
export function evaluateAutoRules({ config, snapshot, now = Date.now() } = {}) {
  const record = normalizeMetaAdsConfig(config, config?.brand_code || '');
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const actions = [];
  const skipped = [];
  if (!record.auto_rules) {
    return { actions, skipped: [{ reason: 'auto_rules_off' }], cooldown: false, enabled: record.enabled };
  }
  const cooldownMs = Math.max(MIN_COOLDOWN_MINUTES, record.cooldown_minutes) * 60 * 1000;
  const lastAction = Date.parse(record.last_action_at || '') || 0;
  if (lastAction && now - lastAction < cooldownMs) {
    return { actions, skipped: [{ reason: 'cooldown' }], cooldown: true, enabled: record.enabled };
  }

  const spend = positiveNumber(data.spend, 0);
  const orders = positiveNumber(data.orders, 0);
  const cpa = data.cpa === null || data.cpa === undefined ? computeCpa(spend, orders) : positiveNumber(data.cpa, 0);
  const campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
  const adsets = Array.isArray(data.adsets) ? data.adsets : [];
  const activeCampaigns = campaigns.filter((item) => item.status === 'ACTIVE');
  const pausedCampaigns = campaigns.filter((item) => item.status === 'PAUSED');
  const activeAdsets = adsets.filter((item) => item.status === 'ACTIVE');

  let pauseReason = '';
  if (record.daily_spend_cap > 0 && spend >= record.daily_spend_cap) {
    pauseReason = `daily_spend_cap:${record.daily_spend_cap}`;
  } else if (record.max_spend_without_order > 0 && orders === 0 && spend >= record.max_spend_without_order) {
    pauseReason = `spend_without_order:${record.max_spend_without_order}`;
  } else if (record.max_cpa > 0 && cpa !== null && cpa > record.max_cpa) {
    pauseReason = `max_cpa:${record.max_cpa}`;
  }

  if (pauseReason) {
    for (const campaign of activeCampaigns) {
      actions.push({ object_id: campaign.id, object_type: 'campaign', name: campaign.name, action: 'pause', reason: pauseReason });
    }
    for (const adset of activeAdsets) {
      actions.push({ object_id: adset.id, object_type: 'adset', name: adset.name, action: 'pause', reason: pauseReason });
    }
    return { actions, skipped, cooldown: false, enabled: record.enabled, pause_reason: pauseReason };
  }

  // Auto resume only the next UTC day after a pause, and only when the rule is ON.
  if (record.auto_resume_next_day && pausedCampaigns.length) {
    const lastPause = Date.parse(record.last_pause_at || '') || 0;
    const today = new Date(now).toISOString().slice(0, 10);
    const pauseDay = lastPause ? new Date(lastPause).toISOString().slice(0, 10) : '';
    if (pauseDay && pauseDay < today) {
      for (const campaign of pausedCampaigns) {
        actions.push({ object_id: campaign.id, object_type: 'campaign', name: campaign.name, action: 'resume', reason: 'auto_resume_next_day' });
      }
      return { actions, skipped, cooldown: false, enabled: record.enabled };
    }
    skipped.push({ reason: 'auto_resume_waiting_next_day' });
  }

  return { actions, skipped, cooldown: false, enabled: record.enabled };
}

function alertTextFor({ brandCode, actions }) {
  const lines = actions.slice(0, 10).map((item) => `• ${item.action.toUpperCase()} ${item.object_type} ${item.name || item.object_id} (${item.reason})`);
  return [`Meta Ads auto rule — ${brandCode}`, ...lines].join('\n').slice(0, 3800);
}


// Applies the dashboard form to a stored config: masked/blank token keeps the existing
// ciphertext, `act_...` is strictly validated, auto rules stay OFF unless explicitly on.
export async function applyMetaAdsConfigInput(env, config, input = {}) {
  const next = normalizeMetaAdsConfig(config, config?.brand_code || '');
  const source = input && typeof input === 'object' ? input : {};
  if ('ad_account_id' in source) {
    const raw = String(source.ad_account_id || '').trim();
    if (raw && !normalizeAdAccountId(raw)) return { ok: false, error: 'invalid_ad_account_id' };
    next.ad_account_id = normalizeAdAccountId(raw);
  }
  if ('access_token' in source && !isMaskedOrBlank(source.access_token)) {
    const token = String(source.access_token || '').trim();
    if (!token) return { ok: false, error: 'access_token_missing' };
    next.access_token = await encryptSecret(env, token);
    next.access_token_last4 = token.slice(-4);
  }
  if ('enabled' in source) next.enabled = source.enabled === true;
  if ('auto_rules' in source) next.auto_rules = source.auto_rules === true;
  if ('telegram_alert_enabled' in source) next.telegram_alert_enabled = source.telegram_alert_enabled === true;
  if ('auto_resume_next_day' in source) next.auto_resume_next_day = source.auto_resume_next_day === true;
  if ('cooldown_minutes' in source) {
    next.cooldown_minutes = Math.max(MIN_COOLDOWN_MINUTES, Math.trunc(positiveNumber(source.cooldown_minutes, MIN_COOLDOWN_MINUTES)));
  }
  for (const key of ['max_spend_without_order', 'max_cpa', 'daily_spend_cap']) {
    if (key in source) next[key] = positiveNumber(source[key], next[key]);
  }
  return { ok: true, config: next };
}

// Cron entry: evaluate ONLY the brands in `meta_ads:enabled_brands`.
export async function runMetaAdsAutoRules(env, { now = Date.now(), brandCodes = null } = {}) {
  const index = Array.isArray(brandCodes) ? brandCodes : await readEnabledBrandIndex(env);
  const results = [];
  for (const brandCode of index.slice(0, 100)) {
    // Per-brand isolation: one brand's KV/Graph error is recorded and the loop moves on,
    // so a single broken token can never stop every other brand from being evaluated.
    try {
      results.push(await evaluateBrandAutoRules(env, brandCode, { now }));
    } catch (error) {
      results.push({ brand: brandCode, error: String(error?.message || error).slice(0, 160) });
    }
  }
  return { ok: true, evaluated: results.length, results };
}

async function evaluateBrandAutoRules(env, brandCode, { now = Date.now() } = {}) {
  const config = await readMetaAdsConfig(env, brandCode);
  if (!config.enabled || !config.auto_rules || !config.ad_account_id || !config.access_token) {
    return { brand: brandCode, skipped: 'not_enabled' };
  }
  let snapshot = await readMetaAdsCache(env, brandCode);
  const fetchedAt = Date.parse(String(snapshot?.fetched_at || '')) || 0;
  if (!snapshot || !fetchedAt || now - fetchedAt > CACHE_TTL_SECONDS * 1000) {
    const synced = await syncMetaAdsInsights(env, { brandCode, config, datePreset: 'today', now });
    if (!synced.ok) return { brand: brandCode, error: synced.error };
    snapshot = synced.snapshot;
  }

  const plan = evaluateAutoRules({ config, snapshot, now });
  if (!plan.actions.length) {
    return { brand: brandCode, actions: 0, skipped: plan.skipped };
  }

  const applied = [];
  for (const action of plan.actions.slice(0, 25)) {
    const result = await applyMetaAdsAction(env, {
      brandCode,
      config,
      objectId: action.object_id,
      objectType: action.object_type,
      action: action.action,
      reason: action.reason,
      source: 'auto',
      name: action.name,
      now,
    });
    applied.push({ ...action, ok: result.ok, error: result.error || '' });
  }
  const paused = applied.some((item) => item.action === 'pause' && item.ok);
  const next = {
    ...config,
    last_action_at: new Date(now).toISOString(),
    last_pause_at: paused ? new Date(now).toISOString() : config.last_pause_at,
  };
  await saveMetaAdsConfig(env, next);

  if (config.telegram_alert_enabled) {
    const contact = await readKvJson(env?.BRAND_KV, `client:${config.client_id}:contact`, {});
    const target = resolveAlertTarget(contact || {}, env);
    if (target.channel === 'telegram' && target.chat_id) {
      await sendTelegramAlert(env, { chatId: target.chat_id, text: alertTextFor({ brandCode, actions: applied }) });
    }
  }
  return { brand: brandCode, actions: applied.length, applied };
}

export default {
  META_GRAPH_VERSION,
  META_GRAPH_BASE,
  AD_ACCOUNT_RE,
  META_ADS_CONFIG_PREFIX,
  META_ADS_CACHE_PREFIX,
  META_ADS_LOG_PREFIX,
  META_ADS_ENABLED_INDEX,
  MAX_LOG_ENTRIES,
  CACHE_TTL_SECONDS,
  MIN_COOLDOWN_MINUTES,
  DATE_PRESETS,
  metaAdsConfigKey,
  metaAdsCacheKey,
  metaAdsLogKey,
  normalizeAdAccountId,
  normalizeDatePreset,
  emptyMetaAdsConfig,
  normalizeMetaAdsConfig,
  publicMetaAdsView,
  readMetaAdsConfig,
  saveMetaAdsConfig,
  readMetaAdsCache,
  writeMetaAdsCache,
  invalidateMetaAdsCache,
  readMetaAdsLog,
  appendMetaAdsLog,
  readEnabledBrandIndex,
  setEnabledBrand,
  computeCpa,
  computeRoas,
  readLocalOrderStats,
  periodStartMs,
  graphGet,
  graphPost,
  syncMetaAdsInsights,
  applyMetaAdsAction,
  applyMetaAdsConfigInput,
  evaluateAutoRules,
  runMetaAdsAutoRules,
};

