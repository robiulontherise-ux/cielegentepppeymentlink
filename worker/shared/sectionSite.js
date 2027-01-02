// Site Section routes — site mode (nocode vs external_site), custom domain/CNAME,
// CAPI/tracking, products/categories/pages, EdTech courses/classes/live classes and
// the Admin-controlled category feature flags.
//
// Zero Neon: KV only (`section:site:*` + `platform:category-features`).
//
// The Website Builder documents (site_settings / posts / nav categories / pages /
// Server-Side Tracking / Custom Agent configs) are stored in the SAME key schema:
//   section:site:{client_id}:{brand_id}:settings
//   section:site:{client_id}:{brand_id}:posts | categories | pages
//   section:site:{client_id}:{brand_id}:tracking_settings | agent_social | agent_web
// Every save also mirrors the routing record into SOCIAL_AGENT_WEBSITE_SERVICE_KV
// (key = hostname) so gatewayworker resolves the brand in a single KV read, and into
// BRAND_KV (`posts_index:{brand}:{category}` + `post:{brand}:{category}:{slug}`) so the
// No-Code Client Worker renders the same content immediately.

import { assertBrandOwned, deleteKvKey, jsonError, readKvJson, writeKvJson } from './sectionRuntime.js';
import { couponKey, normalizeCouponCode, normalizeCouponRecord } from './coupons.js';
import { readRegisteredHosts } from './domainAllowlist.js';
import {
  connectedCapiChannels,
  consumeCapiQuota,
  dispatchCapi,
  normalizePingPayload,
  readCapiConfig,
  readCapiQuotaStatus,
} from './capi.js';
import {
  applyMetaAdsAction,
  applyMetaAdsConfigInput,
  emptyMetaAdsConfig,
  evaluateAutoRules,
  metaAdsCacheKey,
  metaAdsLogKey,
  normalizeDatePreset,
  publicMetaAdsView,
  readMetaAdsCache,
  readMetaAdsConfig,
  readMetaAdsLog,
  saveMetaAdsConfig,
  setEnabledBrand,
  syncMetaAdsInsights,
} from './metaAds.js';
import {
  generateWebAgentKey,
  generateWebAgentProxySecret,
  normalizeWebAgentRecord,
  webAgentBrandRecordKey,
  webAgentKeyRecordKey,
  webAgentKeyView,
  webAgentProxyRecordKey,
} from './webAgentKey.js';
import { listGuestChatSessions, readGuestChatHistory } from './guestWebChat.js';
import {
  CATEGORY_FEATURE_LABELS,
  defaultCategoryFeatures,
  deleteDocumentRow,
  listDocumentRows,
  normalizeCategory,
  normalizeClass,
  normalizeCourse,
  normalizeDomainConfig,
  normalizeHostnameValue,
  normalizeLiveClass,
  normalizePage,
  normalizeProduct,
  normalizeSiteModeConfig,
  normalizeTrackingConfig,
  normalizeSiteSettings,
  publicSiteSettings,
  normalizePostRow,
  normalizeNavCategory,
  normalizeSitePage,
  normalizeTrackingSettings,
  normalizeAgentConfig,
  readCategoryFeatures,
  readDocument,
  readSettings,
  sectionKey,
  SITE_ROW_BUILDERS,
  sortRows,
  trackingGatewayView,
  upsertDocumentRow,
  writeCategoryFeatures,
  writeDocument,
} from './sectionStore.js';

const SITE_KV = (env) => env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
const BRAND_KV = (env) => env?.BRAND_KV;

function key(clientId, brandId, kind) {
  return sectionKey('site', clientId, kind, brandId);
}

async function requireBrand(env, auth, brandId) {
  const owned = await assertBrandOwned(env, auth, brandId);
  return owned.ok ? owned : { response: owned.response };
}

const ROW_BUILDERS = {
  product: normalizeProduct,
  category: normalizeCategory,
  page: normalizePage,
  course: normalizeCourse,
  class: normalizeClass,
  live_class: normalizeLiveClass,
};

// ---------------------------------------------------------------------------
// Client-owned (brand) coupons — BRAND_KV only, never Neon
// ---------------------------------------------------------------------------
//
//   BRAND_KV coupon:{brand_unique_code}:{CODE}  -> one coupon record
//   BRAND_KV coupons:{brand_unique_code}        -> the list the Admin Panel renders
//
// checkoutworker / apiworker / middle-worker already read `coupon:{brand}:{CODE}` and
// validate + redeem it server-side, so a coupon saved here is live on every storefront
// without a deploy. `used_count` is only ever incremented on the paid transition.

function brandCouponIndexKey(brandCode) {
  return `coupons:${brandCode}`;
}

async function brandCouponContext(env, auth, brandId) {
  const owned = await requireBrand(env, auth, brandId);
  if (owned.response) return owned;
  const brandCode = String(owned.brand?.brand_unique_code || '').trim();
  if (!brandCode) {
    return { response: jsonError(409, 'brand_code_missing', 'This brand has no unique code yet.') };
  }
  return { brandId, brandCode, brand: owned.brand };
}

async function readBrandCoupons(env, brandCode) {
  const kv = BRAND_KV(env);
  if (!kv || typeof kv.list !== 'function') return [];
  try {
    const listed = await kv.list({ prefix: `coupon:${brandCode}:`, limit: 200 });
    const keys = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
    const values = await Promise.all(keys.map((name) => readKvJson(kv, name, null)));
    return values
      .map((value) => normalizeCouponRecord(value))
      .filter(Boolean)
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  } catch {
    return [];
  }
}

async function syncBrandCouponIndex(env, brandCode, records) {
  return writeKvJson(BRAND_KV(env), brandCouponIndexKey(brandCode), {
    brand: brandCode,
    coupons: records,
    updated_at: new Date().toISOString(),
  });
}

function couponEnabledInput(body = {}) {
  const row = body?.row && typeof body.row === 'object' ? body.row : {};
  if (row.enabled !== undefined) return row.enabled;
  if (body.enabled !== undefined) return body.enabled;
  return undefined;
}

// ---------------------------------------------------------------------------
// Meta Ads Control (Meta ONLY) — BRAND_KV only, never returns the access token
// ---------------------------------------------------------------------------

async function metaAdsContext(env, auth, brandId) {
  const owned = await requireBrand(env, auth, brandId);
  if (owned.response) return owned;
  const brandCode = String(owned.brand?.brand_unique_code || '').trim();
  if (!brandCode) {
    return { response: jsonError(409, 'brand_code_missing', 'This brand has no unique code yet.') };
  }
  return { brandId, brandCode, brand: owned.brand };
}

async function metaAdsSnapshot(env, brandCode, config, datePreset) {
  const cached = await readMetaAdsCache(env, brandCode);
  const preset = normalizeDatePreset(datePreset);
  if (cached && String(cached.date_preset || '') === preset && cached.fetched_at) {
    const age = Date.now() - (Date.parse(String(cached.fetched_at)) || 0);
    if (age >= 0 && age < 5 * 60 * 1000) return { ok: true, snapshot: cached, cached: true };
  }
  return syncMetaAdsInsights(env, { brandCode, config, datePreset: preset });
}

export const SITE_READ_ROUTES = [
  {
    method: 'GET',
    path: '/mode',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const stored = await readSettings(SITE_KV(env), key(clientId, brandId, 'mode'), {});
      const record = owned.brand || {};
      const mode = normalizeSiteModeConfig({
        ...stored,
        brand_id: brandId,
        mode: stored.mode || (record.site_mode || (record.site_url ? 'external_site' : 'nocode')),
        site_type: stored.site_type || record.site_type || (record.courses_enabled ? 'digital' : 'ecommerce'),
        external_site_url: stored.external_site_url || record.site_url || '',
      });
      return { ok: true, mode };
    },
  },
  {
    method: 'GET',
    path: '/domain',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const stored = await readSettings(SITE_KV(env), key(clientId, brandId, 'domain'), {});
      const record = owned.brand || {};
      return {
        ok: true,
        domain: normalizeDomainConfig({
          ...stored,
          brand_id: brandId,
          hostname: stored.hostname || record.hostname || record.custom_domain || '',
          hostname_id: stored.hostname_id || record.hostname_id || '',
          status: stored.status || record.hostname_status || 'pending',
          ssl_status: stored.ssl_status || record.ssl_status || 'pending',
        }),
      };
    },
  },
  {
    method: 'GET',
    path: '/tracking',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const stored = await readSettings(SITE_KV(env), key(clientId, brandId, 'tracking'), {});
      return { ok: true, tracking: normalizeTrackingConfig({ ...stored, brand_id: brandId }) };
    },
  },
  {
    method: 'GET',
    path: '/catalog',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const document = await listDocumentRows(SITE_KV(env), key(clientId, brandId, 'catalog'));
      const rows = document.rows;
      return {
        ok: true,
        products: rows.filter((row) => row.row_type === 'product'),
        categories: rows.filter((row) => row.row_type === 'category'),
        pages: rows.filter((row) => row.row_type === 'page'),
        updated_at: document.updated_at,
      };
    },
  },
  {
    method: 'GET',
    path: '/courses',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const document = await listDocumentRows(SITE_KV(env), key(clientId, brandId, 'courses'));
      const rows = document.rows;
      return {
        ok: true,
        courses: rows.filter((row) => row.row_type === 'course'),
        classes: rows.filter((row) => row.row_type === 'class'),
        live_classes: rows.filter((row) => row.row_type === 'live_class'),
        updated_at: document.updated_at,
      };
    },
  },
  {
    method: 'GET',
    path: '/categories',
    handler: async ({ env }) => {
      const features = await readCategoryFeatures(SITE_KV(env));
      return { ok: true, features, labels: CATEGORY_FEATURE_LABELS, defaults: defaultCategoryFeatures() };
    },
  },
  {
    method: 'GET',
    path: '/coupons',
    handler: async ({ env, auth, query }) => {
      const ctx = await brandCouponContext(env, auth, String(query.brand_id || '').trim());
      if (ctx.response) return ctx.response;
      const coupons = await readBrandCoupons(env, ctx.brandCode);
      return { ok: true, brand: ctx.brandCode, kv_key: brandCouponIndexKey(ctx.brandCode), coupons };
    },
  },
];

async function saveSiteRow({ env, auth, clientId, body, kind }) {
  const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
  const owned = await requireBrand(env, auth, brandId);
  if (owned.response) return owned.response;
  const op = String(body?.op || 'upsert').toLowerCase();
  const documentKey = key(clientId, brandId, kind);
  if (op === 'delete') {
    const id = String(body?.id || '').trim();
    if (!id) return jsonError(400, 'missing_id', 'An id is required.');
    const result = await deleteDocumentRow(SITE_KV(env), documentKey, id);
    if (!result.removed) return jsonError(404, 'row_not_found', 'This record does not exist.');
    return { ok: true, deleted: id };
  }
  const rowType = String(body?.row_type || body?.row?.row_type || '').trim().toLowerCase();
  const build = ROW_BUILDERS[rowType];
  if (!build) return jsonError(400, 'invalid_row_type', `row_type must be one of ${Object.keys(ROW_BUILDERS).join(', ')}.`);
  const row = build({ ...(body?.row || body), brand_id: brandId, row_type: rowType });
  const saved = await upsertDocumentRow(SITE_KV(env), documentKey, row);
  return { ok: true, row: saved };
}

export const SITE_WRITE_ROUTES = [
  {
    method: 'POST',
    path: '/mode',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const mode = normalizeSiteModeConfig({ ...body, brand_id: brandId, updated_at: new Date().toISOString() });
      if (mode.mode === 'external_site' && !mode.external_site_url) {
        return jsonError(400, 'missing_external_url', 'An external site needs a valid https URL.');
      }
      const ok = await writeKvJson(SITE_KV(env), key(clientId, brandId, 'mode'), mode);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The site mode could not be saved.');
      // Mirror into the site_settings document + the gatewayworker routing record so the
      // live No-Code site / external site switches in one KV write.
      const brand = await readBrandRecord(env, clientId, brandId);
      const settings = normalizeSiteSettings({
        ...((await readSettingsDocument(env, clientId, brandId)) || {}),
        client_id: clientId,
        brand_id: brandId,
        brand_unique_code: brand?.brand_unique_code || '',
        site_mode: mode.mode,
        site_type: mode.site_type,
        origin_url: mode.external_site_url || '',
        updated_at: mode.updated_at,
      });
      await writeKvJson(SITE_KV(env), settingsKey(clientId, brandId), settings);
      await syncHostRegistries(env, { clientId, brandId, settings });
      await syncBrandRecord(env, { clientId, brandId, settings, brand });
      return { ok: true, mode };
    },
  },
  {
    method: 'POST',
    path: '/domain',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const domain = normalizeDomainConfig({ ...body, brand_id: brandId, updated_at: new Date().toISOString() });
      if (!domain.hostname) return jsonError(400, 'missing_hostname', 'A hostname is required.');
      const previousDomain = await readSettings(SITE_KV(env), key(clientId, brandId, 'domain'), null);
      const previousSettings = await readSettingsDocument(env, clientId, brandId);
      const ok = await writeKvJson(SITE_KV(env), key(clientId, brandId, 'domain'), domain);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The domain configuration could not be saved.');
      // The hostname registry read by the No-Code Client Worker / checkoutworker.
      // Preserve any existing routing fields (client_worker_url, subdomain, mode, brand_unique_code).
      const existingHostnameRec = (await readKvJson(SITE_KV(env), `section:site:hostname:${domain.hostname}`, null)) || {};
      await writeKvJson(SITE_KV(env), `section:site:hostname:${domain.hostname}`, {
        ...existingHostnameRec,
        hostname: domain.hostname,
        brand_id: brandId,
        client_id: clientId,
        status: domain.status === 'active' ? 'on' : (existingHostnameRec.status || 'pending'),
        updated_at: domain.updated_at,
      });
      // site_settings + gatewayworker routing record (hostname -> brand_unique_code).
      const brand = await readBrandRecord(env, clientId, brandId);
      const settings = normalizeSiteSettings({
        ...(previousSettings || {}),
        client_id: clientId,
        brand_id: brandId,
        brand_unique_code: brand?.brand_unique_code || '',
        domain: domain.hostname,
        subdomain: String(body?.subdomain || '').trim() || undefined,
        origin_url: String(body?.origin_url || '').trim(),
        domain_status: domain.status,
        custom_hostname_id: domain.hostname_id,
        ssl_status: domain.ssl_status,
        updated_at: domain.updated_at,
      });
      await writeKvJson(SITE_KV(env), settingsKey(clientId, brandId), settings);
      await syncHostRegistries(env, {
        clientId,
        brandId,
        settings,
        previousSettings,
        previousDomain,
      });
      await syncBrandRecord(env, { clientId, brandId, settings, brand });
      return { ok: true, domain };
    },
  },
  {
    method: 'POST',
    path: '/tracking',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await requireBrand(env, auth, brandId);
      if (owned.response) return owned.response;
      const current = await readSettings(SITE_KV(env), key(clientId, brandId, 'tracking'), {});
      const tracking = normalizeTrackingConfig({
        ...current,
        ...body,
        capi_token: String(body?.capi_token || '').trim() || current.capi_token || '',
        brand_id: brandId,
        updated_at: new Date().toISOString(),
      });
      const ok = await writeKvJson(SITE_KV(env), key(clientId, brandId, 'tracking'), {
        ...tracking,
        capi_token: String(body?.capi_token || '').trim() || current.capi_token || '',
      });
      if (!ok) return jsonError(503, 'kv_write_failed', 'The tracking settings could not be saved.');
      return { ok: true, tracking };
    },
  },
  {
    method: 'POST',
    path: '/catalog',
    handler: async (context) => saveSiteRow({ ...context, kind: 'catalog' }),
  },
  {
    method: 'POST',
    path: '/courses',
    handler: async (context) => saveSiteRow({ ...context, kind: 'courses' }),
  },
  {
    method: 'POST',
    path: '/categories',
    handler: async ({ env, email, body }) => {
      const result = await writeCategoryFeatures(SITE_KV(env), { ...body, updated_by: email });
      if (!result.ok) return jsonError(503, 'kv_write_failed', 'The category features could not be saved.');
      return { ok: true, features: result.features, labels: CATEGORY_FEATURE_LABELS };
    },
  },
  {
    method: 'POST',
    path: '/coupons',
    handler: async ({ env, auth, body }) => {
      const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
      const ctx = await brandCouponContext(env, auth, brandId);
      if (ctx.response) return ctx.response;
      const kv = BRAND_KV(env);
      if (!kv || typeof kv.put !== 'function') {
        return jsonError(503, 'kv_not_configured', 'The brand store is not configured.');
      }
      const op = String(body?.op || 'upsert').toLowerCase();
      const code = normalizeCouponCode(body?.code || body?.row?.code || '');
      if (!code) {
        return jsonError(400, 'invalid_code', 'A valid coupon code is required (A-Z, 0-9, _ and -).');
      }
      const key = couponKey(ctx.brandCode, code);
      if (op === 'delete') {
        if (typeof kv.delete === 'function') await kv.delete(key).catch(() => {});
        const remaining = await readBrandCoupons(env, ctx.brandCode);
        await syncBrandCouponIndex(env, ctx.brandCode, remaining);
        return { ok: true, deleted: code, coupons: remaining };
      }
      const existing = await readKvJson(kv, key, null);
      const merged = { ...(existing || {}), ...(body?.row || body), code };
      const enabled = couponEnabledInput(body);
      if (enabled !== undefined) merged.status = enabled === false || enabled === 'false' ? 'off' : 'active';
      merged.updated_at = new Date().toISOString();
      const record = normalizeCouponRecord(merged, code);
      if (!record) {
        return jsonError(400, 'invalid_coupon', 'Coupon type must be percent or flat with a value above 0.');
      }
      // `used_count` only ever grows on the paid transition — an admin save never resets it.
      const saved = {
        ...record,
        used_count: existing && Number(existing.used_count) > 0 ? Number(existing.used_count) : record.used_count,
      };
      if (!(await writeKvJson(kv, key, saved))) {
        return jsonError(503, 'kv_write_failed', 'The coupon could not be saved.');
      }
      const coupons = await readBrandCoupons(env, ctx.brandCode);
      await syncBrandCouponIndex(env, ctx.brandCode, coupons);
      return { ok: true, brand: ctx.brandCode, kv_key: brandCouponIndexKey(ctx.brandCode), coupon: saved, coupons };
    },
  },
];

// ---------------------------------------------------------------------------
// Website Builder: site_settings document + routing registries (KV only)
// ---------------------------------------------------------------------------

function settingsKey(clientId, brandId) {
  return sectionKey('site', clientId, 'settings', brandId);
}

function rowDocKey(clientId, brandId, kind) {
  return sectionKey('site', clientId, kind, brandId);
}

// `section:site:hostname:{host}` / `section:site:subdomain:{host}` — the anonymous
// resolver used by the public `/public-settings` route.
function hostRegistryKey(hostname) {
  return `section:site:hostname:${hostname}`;
}

function subdomainRegistryKey(hostname) {
  return `section:site:subdomain:${hostname}`;
}

async function readBrandRecord(env, clientId, brandId) {
  if (!brandId) return null;
  return readKvJson(BRAND_KV(env), `brand:${clientId}:${brandId}`, null);
}

// Single source of truth for Brand Logo across Checkout, Website Header, and Favicon.
async function resolveBrandLogoUrl(env, brand, brandCode = '') {
  const direct = String(brand?.logo_url || '').trim();
  if (direct) return direct;
  const code = String(brandCode || brand?.brand_unique_code || '').trim();
  if (!code) return '';
  const canonical = await readKvJson(BRAND_KV(env), `brand:${code}`, null);
  return String(canonical?.logo_url || '').trim();
}

async function brandCodeFor(env, clientId, brandId) {
  const brand = await readBrandRecord(env, clientId, brandId);
  return String(brand?.brand_unique_code || '').trim();
}

// Brand-scoped document first, then the legacy client-level `section:site:{client}:settings`.
async function readSettingsDocument(env, clientId, brandId) {
  const kv = SITE_KV(env);
  if (brandId) {
    const scoped = await readKvJson(kv, settingsKey(clientId, brandId), null);
    if (scoped) return scoped;
  }
  return readKvJson(kv, sectionKey('site', clientId, 'settings'), null);
}

// The newest `section:site:{client}:*:settings` document (legacy "first site of the user").
async function findLatestClientSettings(env, clientId) {
  const kv = SITE_KV(env);
  if (!kv || typeof kv.list !== 'function') return null;
  let listed = null;
  try {
    listed = await kv.list({ prefix: `section:site:${clientId}:`, limit: 200 });
  } catch {
    return null;
  }
  const names = (listed?.keys || [])
    .map((entry) => entry.name)
    .filter((name) => typeof name === 'string' && name.endsWith(':settings'));
  const docs = (await Promise.all(names.map((name) => readKvJson(kv, name, null)))).filter(Boolean);
  if (!docs.length) return null;
  docs.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return docs[0];
}

// Brand defaults fill gaps of a brand-new document WITHOUT forcing a cleared site_name.
function withBrandDefaults(stored, brand, clientId, brandId, liveBrandLogoUrl = '') {
  const record = brand && typeof brand === 'object' ? brand : {};
  const doc = stored && typeof stored === 'object' ? stored : {};
  const hasStoredName = Object.prototype.hasOwnProperty.call(doc, 'site_name');
  const brandLogo = String(liveBrandLogoUrl || record.logo_url || doc.brand_logo_url || doc.site_logo || '').trim();
  return normalizeSiteSettings({
    ...doc,
    id: doc.id || brandId || '',
    client_id: clientId,
    brand_id: brandId || doc.brand_id || '',
    brand_unique_code: doc.brand_unique_code || record.brand_unique_code || '',
    owner_email: doc.owner_email || record.owner_email || '',
    site_name: hasStoredName ? doc.site_name : '',
    site_logo: brandLogo,
    brand_logo_url: brandLogo,
    site_type: doc.site_type || record.site_type,
    site_mode: doc.site_mode || record.site_mode,
    website_url: doc.website_url || record.website_url || '',
    subdomain: doc.subdomain || record.subdomain || '',
    domain: doc.domain || record.custom_domain || record.hostname || '',
    created_at: doc.created_at || record.created_at || '',
    updated_at: doc.updated_at || '',
  });
}

// The brand record is what the Payment Hub / checkoutworker read, so keep it in sync.
async function syncBrandRecord(env, { clientId, brandId, settings, brand }) {
  const stamp = new Date().toISOString();
  const code = String(settings.brand_unique_code || brand?.brand_unique_code || '').trim();
  const patch = {
    site_mode: settings.site_mode,
    site_type: settings.site_type,
    hostname: settings.domain || '',
    custom_domain: settings.domain || '',
    subdomain: settings.subdomain || '',
    site_url: settings.domain
      ? `https://${settings.domain}`
      : (settings.subdomain ? `https://${settings.subdomain}` : ''),
    hostname_status: settings.domain_status,
    ssl_status: settings.ssl_status,
    website_service_active: settings.website_service_active,
    website_service_expires_at: settings.website_service_expires_at,
    updated_at: stamp,
  };
  const base = brand || (brandId ? await readBrandRecord(env, clientId, brandId) : null);
  if (base && brandId) {
    await writeKvJson(BRAND_KV(env), `brand:${clientId}:${brandId}`, { ...base, ...patch });
  }
  if (code) {
    const canonical = await readKvJson(BRAND_KV(env), `brand:${code}`, null);
    if (canonical) {
      await writeKvJson(BRAND_KV(env), `brand:${code}`, { ...canonical, ...patch });
    }
  }
}

function hostRecordBelongsToBrand(record, { clientId, brandId, brandCode }) {
  if (!record || typeof record !== 'object') return false;
  if (brandId && record.brand_id) {
    if (String(record.brand_id) !== String(brandId)) return false;
    if (clientId && record.client_id && String(record.client_id).toLowerCase() !== String(clientId).toLowerCase()) {
      return false;
    }
    return true;
  }
  if (brandCode && record.brand_unique_code) {
    return String(record.brand_unique_code).trim() === String(brandCode).trim();
  }
  return false;
}

async function deleteHostKeyIfOwned(kv, keyName, owner) {
  if (!kv || !keyName) return false;
  const existing = await readKvJson(kv, keyName, null);
  if (!hostRecordBelongsToBrand(existing, owner)) return false;
  return deleteKvKey(kv, keyName);
}

// One KV read in gatewayworker: `hostname -> { brand_unique_code, mode, client_worker_url }`.
// Existing fields (custom_hostname_id / ssl_status / origin / capi) are always preserved.
// Any previous hostname / subdomain keys belonging to this same brand are removed.
async function syncHostRegistries(env, { clientId, brandId, settings, previousSettings = null, previousDomain = null }) {
  const kv = SITE_KV(env);
  const code = String(settings.brand_unique_code || previousSettings?.brand_unique_code || '').trim();
  const host = normalizeHostnameValue(settings.domain);
  const subdomain = normalizeHostnameValue(settings.subdomain);
  const owner = { clientId, brandId, brandCode: code };
  const stamp = new Date().toISOString();
  const mode = settings.site_mode === 'external_site' ? 'external_site' : 'nocode';
  const siteUrl = host ? `https://${host}` : (subdomain ? `https://${subdomain}` : '');

  const existingSubBare = subdomain ? ((await readKvJson(kv, subdomain, null)) || {}) : {};
  const existingSubInternal = subdomain ? ((await readKvJson(kv, subdomainRegistryKey(subdomain), null)) || {}) : {};
  const existingHostBare = host ? ((await readKvJson(kv, host, null)) || {}) : {};
  const existingHostInternal = host ? ((await readKvJson(kv, hostRegistryKey(host), null)) || {}) : {};
  const existingHostAlias = host ? ((await readKvJson(kv, `host:${host}`, null)) || {}) : {};
  const existingServiceBrand = code ? ((await readKvJson(kv, `section:site:brand:${code}`, null)) || {}) : {};
  const brandKv = BRAND_KV(env);
  const existingBrandRecord = (code && brandKv)
    ? ((await readKvJson(brandKv, `brand:${code}`, null)) || (await readKvJson(brandKv, `site:${code}`, null)) || {})
    : {};
  const poolKv = env?.NC_POOL_STATE_KV;
  const existingPoolRecord = (code && poolKv)
    ? ((await readKvJson(poolKv, `nc:pool:site:${code}`, null)) || {})
    : {};

  const resolvedSubdomain = subdomain
    || normalizeHostnameValue(
      existingPoolRecord.subdomain
      || existingHostBare.subdomain
      || existingHostInternal.subdomain
      || existingHostAlias.subdomain
      || existingServiceBrand.subdomain
      || existingBrandRecord.subdomain
      || '',
    );
  const fallbackSubBare = resolvedSubdomain && resolvedSubdomain !== subdomain
    ? ((await readKvJson(kv, resolvedSubdomain, null)) || {})
    : {};
  const fallbackSubInternal = resolvedSubdomain && resolvedSubdomain !== subdomain
    ? ((await readKvJson(kv, subdomainRegistryKey(resolvedSubdomain), null)) || {})
    : {};

  const blockedWorkerHosts = new Set([host, subdomain, resolvedSubdomain].filter(Boolean));
  const pickDistinctWorkerUrl = (...candidates) => {
    for (const rawCandidate of candidates) {
      const candidate = String(rawCandidate || '').trim();
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
        const targetHost = normalizeHostnameValue(parsed.hostname);
        if (!targetHost || blockedWorkerHosts.has(targetHost)) continue;
        return parsed.origin;
      } catch {
        continue;
      }
    }
    return '';
  };
  // NEVER fall back to https://{subdomain} (causes 100:: self-loop / HTTP 522).
  const subdomainWorkerUrl = pickDistinctWorkerUrl(
    existingPoolRecord.client_worker_url,
    existingPoolRecord.clientWorkerUrl,
    existingPoolRecord.worker_url,
    existingPoolRecord.workerUrl,
    existingSubBare.client_worker_url,
    existingSubBare.clientWorkerUrl,
    existingSubBare.worker_url,
    existingSubBare.workerUrl,
    existingSubInternal.client_worker_url,
    existingSubInternal.clientWorkerUrl,
    existingSubInternal.worker_url,
    existingSubInternal.workerUrl,
    fallbackSubBare.client_worker_url,
    fallbackSubBare.clientWorkerUrl,
    fallbackSubBare.worker_url,
    fallbackSubBare.workerUrl,
    fallbackSubInternal.client_worker_url,
    fallbackSubInternal.clientWorkerUrl,
    fallbackSubInternal.worker_url,
    fallbackSubInternal.workerUrl,
    existingServiceBrand.client_worker_url,
    existingServiceBrand.clientWorkerUrl,
    existingServiceBrand.worker_url,
    existingServiceBrand.workerUrl,
    existingBrandRecord.client_worker_url,
    existingBrandRecord.clientWorkerUrl,
    existingBrandRecord.worker_url,
    existingBrandRecord.workerUrl,
    existingHostBare.client_worker_url,
    existingHostBare.clientWorkerUrl,
    existingHostBare.worker_url,
    existingHostBare.workerUrl,
    existingHostInternal.client_worker_url,
    existingHostInternal.clientWorkerUrl,
    existingHostInternal.worker_url,
    existingHostAlias.client_worker_url,
    existingHostAlias.clientWorkerUrl,
    existingHostAlias.worker_url,
  );
  const resolvedWorkerName = String(
    existingPoolRecord.worker_name
    || existingSubBare.worker_name
    || existingSubInternal.worker_name
    || fallbackSubBare.worker_name
    || fallbackSubInternal.worker_name
    || existingServiceBrand.worker_name
    || existingBrandRecord.worker_name
    || existingHostBare.worker_name
    || existingHostInternal.worker_name
    || existingHostAlias.worker_name
    || '',
  ).trim();
  const resolvedSiteId = String(
    settings.site_id
    || existingPoolRecord.site_id
    || existingSubBare.site_id
    || existingSubInternal.site_id
    || fallbackSubBare.site_id
    || existingHostBare.site_id
    || settings.id
    || brandId
    || '',
  ).trim();

  const existingSubIsNoCode = String(existingSubBare.mode || existingSubBare.site_mode || '').trim().toLowerCase() === 'nocode'
    || String(existingSubInternal.mode || existingSubInternal.site_mode || '').trim().toLowerCase() === 'nocode'
    || String(fallbackSubBare.mode || fallbackSubBare.site_mode || '').trim().toLowerCase() === 'nocode'
    || Boolean(existingPoolRecord.client_worker_url);

  const disconnectingCustomDomain = !host && Boolean(previousSettings?.domain || previousDomain?.hostname);
  const resolvedCustomDomain = host
    || (disconnectingCustomDomain ? '' : normalizeHostnameValue(existingSubInternal.custom_domain || existingSubBare.custom_domain || ''))
    || '';

  const internal = {
    client_id: clientId,
    brand_id: brandId || '',
    brand_unique_code: code,
    ...(resolvedSiteId ? { site_id: resolvedSiteId } : {}),
    ...(resolvedWorkerName ? { worker_name: resolvedWorkerName } : {}),
    site_name: settings.site_name,
    site_type: settings.site_type,
    mode,
    site_mode: mode,
    hostname: host || resolvedSubdomain,
    subdomain: resolvedSubdomain || '',
    custom_domain: host || '',
    site_url: siteUrl,
    status: 'on',
    updated_at: stamp,
  };
  if (mode === 'nocode' && subdomainWorkerUrl) {
    internal.client_worker_url = subdomainWorkerUrl;
  }
  const hostApex = host && host.startsWith('www.') && host.slice(4).includes('.') ? host.slice(4) : host;
  const customHostVariants = host ? [...new Set([host, hostApex, hostApex ? `www.${hostApex}` : ''].filter(Boolean))] : [];
  for (const hostVariant of customHostVariants) {
    const variantInternal = { ...internal, hostname: hostVariant, custom_domain: host };
    await writeKvJson(kv, hostRegistryKey(hostVariant), variantInternal);
    await writeKvJson(kv, `host:${hostVariant}`, variantInternal);
  }
  if (subdomain) {
    const subInternal = {
      ...existingSubInternal,
      ...internal,
      hostname: subdomain,
      subdomain,
      custom_domain: resolvedCustomDomain,
      mode: (existingSubIsNoCode || mode === 'nocode') ? 'nocode' : mode,
      site_mode: (existingSubIsNoCode || mode === 'nocode') ? 'nocode' : mode,
    };
    if (subdomainWorkerUrl) subInternal.client_worker_url = subdomainWorkerUrl;
    else delete subInternal.client_worker_url;
    await writeKvJson(kv, subdomainRegistryKey(subdomain), subInternal);
  }
  if (code && mode === 'nocode' && (subdomainWorkerUrl || resolvedSubdomain)) {
    const brandIdx = {
      ...existingServiceBrand,
      brand_unique_code: code,
      ...(resolvedSiteId ? { site_id: resolvedSiteId } : {}),
      ...(resolvedWorkerName ? { worker_name: resolvedWorkerName } : {}),
      mode: 'nocode',
      site_mode: 'nocode',
      status: 'on',
      updated_at: stamp,
    };
    if (resolvedSubdomain) brandIdx.subdomain = resolvedSubdomain;
    if (host) brandIdx.custom_domain = host;
    else if (disconnectingCustomDomain) delete brandIdx.custom_domain;
    if (subdomainWorkerUrl) brandIdx.client_worker_url = subdomainWorkerUrl;
    await writeKvJson(kv, `section:site:brand:${code}`, brandIdx);
    if (brandKv) {
      for (const bKey of [`brand:${code}`, `site:${code}`]) {
        const existingB = await readKvJson(brandKv, bKey, null);
        if (!existingB && bKey.startsWith('site:')) continue;
        const nextB = {
          ...(existingB && typeof existingB === 'object' ? existingB : {}),
          brand_unique_code: code,
          ...(resolvedSiteId ? { site_id: resolvedSiteId } : {}),
          ...(resolvedWorkerName ? { worker_name: resolvedWorkerName } : {}),
          mode: 'nocode',
          site_mode: 'nocode',
          status: 'on',
          ...(resolvedSubdomain ? { subdomain: resolvedSubdomain } : {}),
          ...(host ? { custom_domain: host } : {}),
          ...(subdomainWorkerUrl ? { client_worker_url: subdomainWorkerUrl } : {}),
          updated_at: stamp,
        };
        if (disconnectingCustomDomain && !host) delete nextB.custom_domain;
        await writeKvJson(brandKv, bKey, nextB);
      }
    }
  }

  const targetHosts = [...new Set([...customHostVariants, subdomain].filter(Boolean))];
  for (const hostname of targetHosts) {
    if (!code) continue;
    const isCustomHostVariant = customHostVariants.includes(hostname);
    const existing = (await readKvJson(kv, hostname, {})) || {};
    const record = {
      ...existing,
      hostname,
      brand_unique_code: code,
      ...(resolvedSiteId ? { site_id: resolvedSiteId } : {}),
      ...(resolvedWorkerName ? { worker_name: resolvedWorkerName } : {}),
      status: 'on',
      client_id: clientId,
      brand_id: brandId || '',
      site_name: settings.site_name,
      site_type: settings.site_type,
      updated_at: stamp,
    };
    if (siteUrl) record.site_url = siteUrl;
    const clientWorkerUrl = pickDistinctWorkerUrl(
      existing.client_worker_url,
      existing.worker_url,
      subdomainWorkerUrl,
    );

    if (isCustomHostVariant) {
      if (mode === 'external_site') {
        record.mode = 'external_site';
        record.site_mode = 'external_site';
        if (settings.origin_url) record.origin_url = settings.origin_url;
      } else {
        record.mode = 'nocode';
        record.site_mode = 'nocode';
        record.subdomain = resolvedSubdomain || normalizeHostnameValue(existing.subdomain || '') || '';
        record.custom_domain = host;
        if (clientWorkerUrl) record.client_worker_url = clientWorkerUrl;
        else delete record.client_worker_url;
      }
    } else if (subdomain && hostname === subdomain) {
      // Never omit mode/client_worker_url on the bare free subdomain key
      // (gatewayworker/src/registry.js defaults missing mode to "external_site").
      // Never clobber an existing nocode subdomain back to external_site.
      if (existingSubIsNoCode || mode === 'nocode') {
        record.mode = 'nocode';
        record.site_mode = 'nocode';
        record.subdomain = subdomain;
        record.custom_domain = host
          || (disconnectingCustomDomain ? '' : normalizeHostnameValue(existing.custom_domain || ''))
          || '';
        if (clientWorkerUrl) record.client_worker_url = clientWorkerUrl;
        else delete record.client_worker_url;
      } else {
        record.mode = mode;
        record.site_mode = mode;
        if (settings.origin_url) record.origin_url = settings.origin_url;
      }
    }
    await writeKvJson(kv, hostname, record);
  }

  const oldHosts = [...new Set([
    normalizeHostnameValue(previousSettings?.domain),
    normalizeHostnameValue(previousDomain?.hostname),
  ].filter((oldHost) => oldHost && oldHost !== host && !customHostVariants.includes(oldHost)))];

  const oldSubdomains = [...new Set([
    normalizeHostnameValue(previousSettings?.subdomain),
  ].filter((oldSub) => oldSub && oldSub !== subdomain))];

  const removed = [];
  for (const oldHost of oldHosts) {
    if (await deleteHostKeyIfOwned(kv, hostRegistryKey(oldHost), owner)) removed.push(hostRegistryKey(oldHost));
    if (await deleteHostKeyIfOwned(kv, `host:${oldHost}`, owner)) removed.push(`host:${oldHost}`);
    if (oldHost !== subdomain && await deleteHostKeyIfOwned(kv, oldHost, owner)) removed.push(oldHost);
  }
  for (const oldSub of oldSubdomains) {
    if (await deleteHostKeyIfOwned(kv, subdomainRegistryKey(oldSub), owner)) removed.push(subdomainRegistryKey(oldSub));
    if (oldSub !== host && await deleteHostKeyIfOwned(kv, oldSub, owner)) removed.push(oldSub);
  }
  return { host, subdomain, mode, removed };
}

// Server-Side Tracking -> the gateway hostname record's `capi` block (one KV write).
async function syncTrackingToGateway(env, { clientId, brandId, settings }) {
  const kv = SITE_KV(env);
  const host = normalizeHostnameValue(settings.domain);
  if (!host) return false;
  const channels = trackingGatewayView(settings);
  const existing = (await readKvJson(kv, host, {})) || {};
  const stamp = new Date().toISOString();
  return writeKvJson(kv, host, {
    ...existing,
    hostname: host,
    client_id: existing.client_id || clientId,
    brand_id: existing.brand_id || brandId || '',
    capi: channels,
    capi_updated_at: stamp,
    updated_at: stamp,
  });
}

// ---------------------------------------------------------------------------
// No-Code mirror (BRAND_KV `posts_index:{brand}:{category}` + `post:{brand}:{category}:{slug}`)
// ---------------------------------------------------------------------------

const SLUG_VALUE_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;

function slugOf(value, fallback = '') {
  const slug = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return SLUG_VALUE_RE.test(slug) ? slug : fallback;
}

async function syncNoCodePost(env, brandCode, row, { remove = false } = {}) {
  if (!brandCode) return false;
  const kv = BRAND_KV(env);
  if (!kv || typeof kv.put !== 'function') return false;
  const category = slugOf(row?.category_slug || row?.category, 'general');
  const slug = slugOf(row?.slug) || slugOf(row?.id);
  if (!slug) return false;
  const indexPath = `posts_index:${brandCode}:${category}`;
  const postPath = `post:${brandCode}:${category}:${slug}`;
  const existingIndex = await readKvJson(kv, indexPath, []);
  const index = Array.isArray(existingIndex) ? existingIndex : [];

  if (remove) {
    const next = index.filter((item) => String(item?.slug || '') !== slug);
    const ok = await writeKvJson(kv, indexPath, next);
    if (typeof kv.delete === 'function') await kv.delete(postPath).catch(() => {});
    return ok;
  }

  const serial = Number(row.serial) > 0 ? Math.floor(Number(row.serial)) : index.length + 1;
  const productType = String(row.product_type || 'digital').toLowerCase();
  const record = {
    slug,
    category,
    title: row.title || '',
    body: row.content || '',
    price: Number(row.price) || 0,
    product_type: productType,
    product_category: productType === 'digital' ? 'edtech' : 'ecommerce',
    type: productType,
    thumb_url: row.thumbnail || '',
    buttons: Array.isArray(row?.digital_settings?.buttons) ? row.digital_settings.buttons.slice(0, 6) : [],
    seoTitle: row.seo_title || '',
    seoDescription: row.seo_description || '',
    seoKeywords: Array.isArray(row.seo_keywords) ? row.seo_keywords : [],
    og_image: row.og_image || row.thumbnail || '',
    video_url: String(row.video_url || row?.digital_settings?.video_url || '').trim(),
    video_thumbnail: String(row.video_thumbnail || row?.digital_settings?.video_thumbnail || '').trim(),
    video_radius: Math.max(0, Math.min(40, Math.round(Number(row.video_radius ?? row?.digital_settings?.video_radius) || 0))),
    isHidden: row.is_hidden === true,
    course_id: row.course_id || '',
    product_category_tag: String(row.product_category_tag || '').trim().toLowerCase().slice(0, 40),
    authenticity_type: String(row.authenticity_type || '').trim().toLowerCase().slice(0, 24),
    serial,
    updatedAt: Date.now(),
  };
  const summary = {
    slug,
    title: record.title,
    category,
    serial,
    thumb_url: record.thumb_url,
    type: record.type,
    product_category: record.product_category,
    price: record.price,
    isHidden: record.isHidden,
    course_id: record.course_id,
  };
  const next = [...index.filter((item) => String(item?.slug || '') !== slug), summary];
  const [postOk] = await Promise.all([
    writeKvJson(kv, postPath, record),
    writeKvJson(kv, indexPath, next),
  ]);
  return postOk;
}

async function syncNoCodeCategories(env, brandCode, rows) {
  if (!brandCode) return false;
  const kv = BRAND_KV(env);
  if (!kv || typeof kv.put !== 'function') return false;
  const slugs = (Array.isArray(rows) ? rows : [])
    .map((row) => slugOf(row?.slug) || slugOf(row?.id))
    .filter(Boolean);
  const unique = [...new Set(slugs)];
  return writeKvJson(kv, `posts_cats:${brandCode}`, unique.length ? unique : ['general']);
}

// The customer portal (customer-read-worker) reads the same feature document.
export async function readPortalCategoryFeatures(env) {
  return readCategoryFeatures(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
}

// ---------------------------------------------------------------------------
// Website Builder routes — site_settings / posts / nav categories / pages
// ---------------------------------------------------------------------------

async function listBuilderRows(env, clientId, query, kind) {
  const brandId = String(query.brand_id || '').trim();
  const kv = SITE_KV(env);
  const scoped = await listDocumentRows(kv, rowDocKey(clientId, brandId, kind));
  if (!brandId) return { ok: true, rows: scoped.rows, updated_at: scoped.updated_at };
  // Legacy brand-less rows stay visible in the normal (owner) flow, never in shared mode.
  const includeClientScope = String(query.scope || 'brand_or_client') !== 'brand';
  if (!includeClientScope) return { ok: true, rows: scoped.rows, updated_at: scoped.updated_at };
  const shared = await listDocumentRows(kv, rowDocKey(clientId, '', kind));
  const seen = new Set(scoped.rows.map((row) => String(row.id)));
  const rows = [...scoped.rows, ...shared.rows.filter((row) => !seen.has(String(row.id)))];
  return { ok: true, rows: sortRows(rows), updated_at: scoped.updated_at || shared.updated_at };
}

const NC_SITE_BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;

function resolveMiddleWorkerBase(env) {
  const configured = String(env?.MIDDLE_WORKER_URL || 'https://nc-middle.socialagent.site').trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(configured);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // fall through to default
  }
  return 'https://nc-middle.socialagent.site';
}

async function assertBrandCodeOwned(env, auth, brandCode) {
  const kv = BRAND_KV(env);
  if (!kv || !brandCode) return null;
  const record = await readKvJson(kv, `brand:${brandCode}`, null);
  if (!record || typeof record !== 'object') return null;
  const owner = String(record.client_id || '').trim().toLowerCase();
  if (owner && auth?.clientId && owner !== auth.clientId) {
    return jsonError(403, 'cross_tenant_denied', 'This brand belongs to another client.');
  }
  return null;
}

async function forwardToMiddleWorker(env, auth, request, path, { method = 'GET', body } = {}) {
  const headers = new Headers({
    accept: 'application/json',
    'x-requested-with': 'nc-admin',
  });
  if (auth?.token) {
    headers.set('authorization', `Bearer ${auth.token}`);
  }
  const cookie = request?.headers?.get('cookie');
  if (cookie) {
    headers.set('cookie', cookie);
  }
  const init = { method, headers };
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    headers.set('content-type', 'application/json');
    init.body = JSON.stringify(body);
  }

  const binding = env?.NC_MIDDLE_WORKER;
  const hasBinding = binding && typeof binding.fetch === 'function';
  const targetUrl = hasBinding
    ? `https://nocode-middle-worker${path}`
    : `${resolveMiddleWorkerBase(env)}${path}`;

  try {
    const upstream = hasBinding
      ? await binding.fetch(new Request(targetUrl, init))
      : await fetch(new Request(targetUrl, init));
    const text = await upstream.text().catch(() => '');
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { ok: upstream.ok, message: text || `Upstream responded with HTTP ${upstream.status}.` };
    }
    return { status: upstream.status, body: parsed };
  } catch (error) {
    return {
      status: 502,
      body: {
        ok: false,
        error: 'middle_worker_unreachable',
        message: `Could not reach the site provisioning service: ${String(error?.message || error).slice(0, 140)}`,
      },
    };
  }
}

async function createNcSiteProxy({ env, auth, request, body }) {
  const brandCode = String(body?.brand_unique_code || '').trim();
  if (!NC_SITE_BRAND_CODE_RE.test(brandCode)) {
    return jsonError(400, 'invalid_brand_code', 'Valid brand_unique_code is required.');
  }
  const denied = await assertBrandCodeOwned(env, auth, brandCode);
  if (denied) return denied;
  return forwardToMiddleWorker(env, auth, request, '/api/nc/sites/create', {
    method: 'POST',
    body: {
      brand_unique_code: brandCode,
      subdomain: String(body?.subdomain || '').trim().toLowerCase(),
      site_type: body?.site_type,
      ...(body?.siteName !== undefined ? { siteName: body.siteName } : {}),
      ...(body?.design && typeof body.design === 'object' ? { design: body.design } : {}),
      ...(Array.isArray(body?.categories) ? { categories: body.categories } : {}),
    },
  });
}

async function getNcSiteProxy({ env, auth, request, params }) {
  const brandCode = String(params?.brandCode || '').trim();
  if (!NC_SITE_BRAND_CODE_RE.test(brandCode)) {
    return jsonError(400, 'invalid_brand_code', 'Invalid brand code.');
  }
  const denied = await assertBrandCodeOwned(env, auth, brandCode);
  if (denied) return denied;
  return forwardToMiddleWorker(env, auth, request, `/api/nc/sites/${encodeURIComponent(brandCode)}`, {
    method: 'GET',
  });
}

async function redeployNcSiteProxy({ env, auth, request, params, body }) {
  const brandCode = String(params?.brandCode || '').trim();
  if (!NC_SITE_BRAND_CODE_RE.test(brandCode)) {
    return jsonError(400, 'invalid_brand_code', 'Invalid brand code.');
  }
  const denied = await assertBrandCodeOwned(env, auth, brandCode);
  if (denied) return denied;
  let parsed = body && typeof body === 'object' ? body : null;
  if (!parsed && request?.bodyUsed === false) {
    parsed = await request.json().catch(() => null);
  }
  const clearBranding = parsed?.clear_branding === true || parsed?.clearBranding === true;
  return forwardToMiddleWorker(env, auth, request, `/api/nc/sites/${encodeURIComponent(brandCode)}/redeploy`, {
    method: 'POST',
    ...(clearBranding ? { body: { clear_branding: true } } : {}),
  });
}

async function proxyNcAdminToMiddleWorker({ env, auth, request, url, body }, targetPath, { raw = false } = {}) {
  const brandCode = String(request?.headers?.get('x-brand-code') || '').trim();
  const siteHost = String(request?.headers?.get('x-site-host') || '').trim();
  if (brandCode) {
    if (!NC_SITE_BRAND_CODE_RE.test(brandCode)) {
      return jsonError(400, 'invalid_brand_code', 'Invalid x-brand-code header.');
    }
    const denied = await assertBrandCodeOwned(env, auth, brandCode);
    if (denied) return denied;
  }
  const method = String(request?.method || 'GET').toUpperCase();
  const headers = new Headers({
    accept: raw ? '*/*' : 'application/json',
    'x-requested-with': 'nc-admin',
  });
  if (auth?.token) {
    headers.set('authorization', `Bearer ${auth.token}`);
  }
  const cookie = request?.headers?.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  const range = request?.headers?.get('range');
  if (range) headers.set('range', range);
  if (brandCode) headers.set('x-brand-code', brandCode);
  if (siteHost) headers.set('x-site-host', siteHost);

  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    if (raw) {
      const contentType = request?.headers?.get('content-type');
      if (contentType) headers.set('content-type', contentType);
      if (request?.body !== undefined && request?.body !== null) {
        init.body = request.body;
      }
    } else if (body !== undefined && !(method === 'DELETE' && Object.keys(body || {}).length === 0)) {
      headers.set('content-type', 'application/json');
      init.body = JSON.stringify(body);
    }
  }

  const search = url?.search || '';
  const fullPath = `${targetPath}${search}`;
  const binding = env?.NC_MIDDLE_WORKER;
  const hasBinding = binding && typeof binding.fetch === 'function';
  const targetUrl = hasBinding
    ? `https://nocode-middle-worker${fullPath}`
    : `${resolveMiddleWorkerBase(env)}${fullPath}`;

  try {
    const upstream = hasBinding
      ? await binding.fetch(new Request(targetUrl, init))
      : await fetch(new Request(targetUrl, init));
    if (raw) {
      const contentType = upstream.headers.get('content-type') || '';
      if ((method === 'GET' || method === 'HEAD') && (upstream.ok || upstream.status === 206 || upstream.status === 416) && !contentType.includes('application/json')) {
        const resHeaders = {
          'content-type': contentType || 'application/octet-stream',
          'cache-control': 'private, no-store',
        };
        for (const h of ['content-length', 'content-range', 'accept-ranges', 'content-disposition', 'access-control-expose-headers', 'x-content-type-options']) {
          const val = upstream.headers.get(h);
          if (val) resHeaders[h] = val;
        }
        return new Response(method === 'HEAD' ? null : upstream.body, {
          status: upstream.status,
          headers: resHeaders,
        });
      }
    }
    const text = await upstream.text().catch(() => '');
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { ok: upstream.ok, message: text || `Upstream responded with HTTP ${upstream.status}.` };
    }
    return { status: upstream.status, body: parsed };
  } catch (error) {
    return {
      status: 502,
      body: {
        ok: false,
        error: 'middle_worker_unreachable',
        message: `Could not reach the site admin service: ${String(error?.message || error).slice(0, 140)}`,
      },
    };
  }
}

function ncAdminMatch(regex, paramNames) {
  return (pathname) => {
    const m = regex.exec(pathname);
    if (!m) return null;
    const out = {};
    try {
      for (let i = 0; i < paramNames.length; i += 1) {
        out[paramNames[i]] = decodeURIComponent(m[i + 1]);
      }
      return out;
    } catch {
      return null;
    }
  };
}

export const SITE_BUILDER_READ_ROUTES = [
  {
    method: 'GET',
    path: '/nc-admin/courses',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/courses'),
  },
  {
    method: 'GET',
    path: '/nc-admin/courses/:courseId/chat',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)\/chat$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}/chat`,
    ),
  },
  {
    method: 'GET',
    path: '/nc-admin/posts',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/posts'),
  },
  {
    method: 'GET',
    path: '/nc-admin/exams',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/exams'),
  },
  {
    method: 'GET',
    path: '/nc-admin/coupons',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/coupons'),
  },
  {
    method: 'GET',
    path: '/nc-admin/courier/status',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/courier/status'),
  },
  {
    method: 'GET',
    path: '/nc-admin/edtech/quota',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/edtech/quota'),
  },
  {
    method: 'GET',
    path: '/nc-admin/reviews',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/reviews'),
  },
  {
    method: 'GET',
    path: '/nc-admin/media-proxy',
    handler: async ({ url, auth }) => {
      if (!auth) return jsonError(401, 'unauthorized', 'Authentication required.');
      const rawTarget = String(url?.searchParams?.get('url') || '').trim();
      if (!rawTarget) return jsonError(400, 'missing_url', 'Query param url is required.');
      let parsed;
      try {
        parsed = new URL(rawTarget);
      } catch {
        return jsonError(400, 'invalid_url', 'Invalid image URL.');
      }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return jsonError(400, 'invalid_protocol', 'Only public https:// image URLs are allowed.');
      }
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      const isPrivateHost = !host
        || host === 'localhost'
        || host.endsWith('.local')
        || host.endsWith('.internal')
        || /^127\./.test(host)
        || /^10\./.test(host)
        || /^192\.168\./.test(host)
        || /^169\.254\./.test(host)
        || /^0\./.test(host)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
        || host === '::1'
        || host.startsWith('fc')
        || host.startsWith('fd')
        || host.startsWith('fe80');
      if (isPrivateHost) {
        return jsonError(403, 'forbidden_host', 'Private or local addresses are not allowed.');
      }
      try {
        const upstream = await fetch(parsed.toString(), {
          method: 'GET',
          redirect: 'follow',
          headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' },
        });
        if (!upstream.ok) {
          return jsonError(upstream.status === 404 ? 404 : 502, 'image_fetch_failed', `Upstream image returned HTTP ${upstream.status}.`);
        }
        const ct = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!ct.startsWith('image/') || ct === 'image/svg+xml') {
          return jsonError(415, 'not_an_image', 'Proxy only allows raster image responses (PNG, JPG, WebP, GIF, AVIF).');
        }
        const maxBytes = 10 * 1024 * 1024;
        const lenHeader = Number(upstream.headers.get('content-length') || 0);
        if (lenHeader > maxBytes) {
          return jsonError(413, 'image_too_large', 'Image exceeds the 10 MB proxy limit.');
        }
        const buf = await upstream.arrayBuffer();
        if (buf.byteLength > maxBytes) {
          return jsonError(413, 'image_too_large', 'Image exceeds the 10 MB proxy limit.');
        }
        return new Response(buf, {
          status: 200,
          headers: {
            'content-type': ct,
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      } catch (err) {
        return jsonError(502, 'proxy_error', `Could not fetch image: ${String(err?.message || err).slice(0, 120)}`);
      }
    },
  },
  {
    method: 'GET',
    path: '/nc-admin/account/course/:courseId/media',
    match: ncAdminMatch(/^\/nc-admin\/account\/course\/([^/]+)\/media$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/account/course/${encodeURIComponent(ctx.params.courseId)}/media`,
      { raw: true },
    ),
  },
  {
    method: 'GET',
    path: '/nc-sites/:brandCode',
    match: (pathname) => {
      const m = /^\/nc-sites\/([^/]+)$/.exec(pathname);
      if (!m) return null;
      try {
        return { brandCode: decodeURIComponent(m[1]) };
      } catch {
        return null;
      }
    },
    handler: getNcSiteProxy,
  },
  {
    method: 'GET',
    path: '/settings',
    handler: async ({ env, clientId, query }) => {
      const brandId = String(query.brand_id || query.site_id || '').trim();
      const stored = brandId
        ? await readSettingsDocument(env, clientId, brandId)
        : await findLatestClientSettings(env, clientId);
      const brand = brandId ? await readBrandRecord(env, clientId, brandId) : null;
      const liveLogo = await resolveBrandLogoUrl(env, brand, stored?.brand_unique_code || '');
      return {
        ok: true,
        exists: Boolean(stored),
        settings: withBrandDefaults(stored, brand, clientId, brandId, liveLogo),
      };
    },
  },
  {
    method: 'GET',
    path: '/posts',
    handler: async ({ env, clientId, query }) => listBuilderRows(env, clientId, query, 'posts'),
  },
  {
    method: 'GET',
    path: '/site-categories',
    handler: async ({ env, clientId, query }) => listBuilderRows(env, clientId, query, 'categories'),
  },
  {
    method: 'GET',
    path: '/pages',
    handler: async ({ env, clientId, query }) => listBuilderRows(env, clientId, query, 'pages'),
  },
  {
    method: 'GET',
    path: '/tracking-settings',
    handler: async ({ env, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const stored = brandId
        ? await readKvJson(SITE_KV(env), rowDocKey(clientId, brandId, 'tracking_settings'), null)
        : null;
      const settings = normalizeTrackingSettings({ ...(stored || {}), brand_id: brandId, client_id: clientId });
      const capiConfig = readCapiConfig(stored || settings);
      const connectedChannels = connectedCapiChannels(capiConfig);
      let quota = null;
      if (brandId) {
        const brandCode = await brandCodeFor(env, clientId, brandId);
        quota = await readCapiQuotaStatus(env, brandCode || brandId, {
          clientId,
          serviceIds: ['social_capi', 'site_capi', 'capi'],
        }).catch(() => null);
      }
      return {
        ok: true,
        exists: Boolean(stored),
        settings,
        connected_channels: connectedChannels,
        social_capi_ready: connectedChannels.length > 0,
        quota,
      };
    },
  },
  {
    method: 'GET',
    path: '/agent-config',
    handler: async ({ env, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const agentType = String(query.agent_type || 'web').trim().toLowerCase() === 'social' ? 'social' : 'web';
      const stored = await readKvJson(SITE_KV(env), rowDocKey(clientId, brandId, `agent_${agentType}`), null);
      return {
        ok: true,
        exists: Boolean(stored),
        agent_type: agentType,
        config: stored && typeof stored.config === 'object' ? stored.config : {},
      };
    },
  },
  {
    method: 'GET',
    path: '/meta-ads',
    handler: async ({ env, auth, query }) => {
      const ctx = await metaAdsContext(env, auth, String(query.brand_id || '').trim());
      if (ctx.response) return ctx.response;
      const config = await readMetaAdsConfig(env, ctx.brandCode);
      const [insights, log] = await Promise.all([
        readMetaAdsCache(env, ctx.brandCode),
        readMetaAdsLog(env, ctx.brandCode),
      ]);
      return {
        ok: true,
        brand: ctx.brandCode,
        config: publicMetaAdsView(config),
        insights: insights || null,
        log,
        meta_only: true,
      };
    },
  },
  {
    method: 'GET',
    path: '/web-agent-key',
    handler: async ({ env, auth, clientId, query }) => readWebAgentKeyView(env, auth, {
      clientId,
      brandId: String(query.brand_id || '').trim(),
    }),
  },
  // Web Chat History (dashboard): brand-ownership-checked guest session list.
  // `requireBrand` returns 403 for a brand the signed-in owner does not own (IDOR-safe).
  {
    method: 'GET',
    path: '/web-chat-history/sessions',
    handler: async ({ env, auth, query }) => {
      const owned = await requireBrand(env, auth, String(query.brand_id || '').trim());
      if (owned.response) return owned;
      const brandCode = String(owned.brand?.brand_unique_code || '').trim();
      if (!brandCode) return { ok: false, response: jsonError(400, 'missing_brand_unique_code', 'This brand has no brand_unique_code yet.') };
      const result = await listGuestChatSessions(env, { brandCode, limit: query.limit || 100 });
      return { ok: true, brand_unique_code: brandCode, sessions: result.sessions || [] };
    },
  },
  {
    method: 'GET',
    path: '/web-chat-history',
    handler: async ({ env, auth, query }) => {
      const owned = await requireBrand(env, auth, String(query.brand_id || '').trim());
      if (owned.response) return owned;
      const brandCode = String(owned.brand?.brand_unique_code || '').trim();
      if (!brandCode) return { ok: false, response: jsonError(400, 'missing_brand_unique_code', 'This brand has no brand_unique_code yet.') };
      const guestSessionId = String(query.guest_session_id || '').trim();
      if (!guestSessionId) return { ok: false, response: jsonError(400, 'missing_guest_session_id', 'guest_session_id is required.') };
      const result = await readGuestChatHistory(env, { brandCode, guestSessionId, limit: query.limit || 30 });
      return { ok: true, brand_unique_code: brandCode, guest_session_id: guestSessionId, messages: result.messages || [] };
    },
  },
];

// ---------------------------------------------------------------------------
// Public (anonymous) routes — what a live storefront may read
// ---------------------------------------------------------------------------

export const SITE_PUBLIC_ROUTES = [
  {
    method: 'GET',
    path: '/public-settings',
    public: true,
    handler: async ({ env, query }) => {
      const host = normalizeHostnameValue(query.hostname || query.domain || '');
      const subdomain = normalizeHostnameValue(query.subdomain || '');
      const kv = SITE_KV(env);
      let registry = host ? await readKvJson(kv, hostRegistryKey(host), null) : null;
      if (!registry && subdomain) registry = await readKvJson(kv, subdomainRegistryKey(subdomain), null);
      const clientId = String(query.client_id || registry?.client_id || '').trim().toLowerCase();
      const brandId = String(query.brand_id || registry?.brand_id || '').trim();
      if (!clientId) {
        return jsonError(404, 'site_not_found', 'No site is registered for this hostname.');
      }
      const stored = await readSettingsDocument(env, clientId, brandId);
      const brand = brandId ? await readBrandRecord(env, clientId, brandId) : null;
      const liveLogo = await resolveBrandLogoUrl(env, brand, stored?.brand_unique_code || '');
      return {
        ok: true,
        exists: Boolean(stored),
        settings: publicSiteSettings(withBrandDefaults(stored, brand, clientId, brandId, liveLogo)),
      };
    },
  },
  {
    method: 'GET',
    path: '/public-rows',
    public: true,
    handler: async ({ env, query }) => {
      const clientId = String(query.client_id || '').trim().toLowerCase();
      const brandId = String(query.brand_id || '').trim();
      const kind = String(query.kind || 'posts').trim().toLowerCase();
      if (!clientId) return jsonError(400, 'missing_client_id', 'A client id is required.');
      if (!['posts', 'categories', 'pages'].includes(kind)) {
        return jsonError(400, 'invalid_kind', 'kind must be posts, categories or pages.');
      }
      const kv = SITE_KV(env);
      const scoped = await listDocumentRows(kv, rowDocKey(clientId, brandId, kind));
      const shared = await listDocumentRows(kv, rowDocKey(clientId, '', kind));
      const seen = new Set(scoped.rows.map((row) => String(row.id)));
      const rows = [...scoped.rows, ...shared.rows.filter((row) => !seen.has(String(row.id)))];
      return { ok: true, kind, rows: sortRows(rows) };
    },
  },
];

// ---------------------------------------------------------------------------
// Website Builder write routes — one KV document per brand, plus the routing mirrors
// ---------------------------------------------------------------------------

function mapTextSizeToClient(size) {
  const s = String(size || '').toLowerCase();
  if (s === 'small' || s === 'sm') return 'sm';
  if (s === 'large' || s === 'lg') return 'lg';
  return 'md';
}

export function buildMiddleDesignPayload(settings, { brandLogoUrl = '', categories = null } = {}) {
  const socialLinks = Array.isArray(settings.social_links) && settings.social_links.length
    ? settings.social_links
    : (Array.isArray(settings.footer_buttons) ? settings.footer_buttons : [])
        .map((btn) => ({ label: btn?.label || '', url: btn?.url || btn?.url_or_page || '' }))
        .filter((item) => item.label && item.url);
  const payload = {
    siteName: settings.site_name ?? '',
    tagline: settings.tagline ?? '',
    logoUrl: brandLogoUrl || settings.brand_logo_url || settings.site_logo || '',
    faviconUrl: '',
    showLogo: settings.show_logo !== false,
    showFavicon: settings.show_favicon !== false,
    showSiteName: settings.show_site_name !== false,
    showHeroHeading: settings.show_hero_heading === true,
    logoPosition: settings.logo_position || 'left',
    accountIconPosition: settings.account_icon_position || 'right',
    accountIconColor: settings.account_icon_color ?? '',
    accountIconBgColor: settings.account_icon_bg_color ?? '',
    siteNameColor: settings.site_name_color ?? '',
    siteNameMode: settings.site_name_mode || 'solid',
    siteNameGradientStops: Array.isArray(settings.site_name_gradient?.stops) ? settings.site_name_gradient.stops : [],
    siteNameGradientAngle: Number.isFinite(Number(settings.site_name_gradient?.angle)) ? Number(settings.site_name_gradient.angle) : 90,
    siteNameSize: settings.site_name_size || 'normal',
    siteNameBold: settings.site_name_bold !== false,
    siteNameFontStyle: settings.site_name_font_style || 'sans',
    noticeEnabled: settings.notice_enabled === true,
    noticeMode: settings.notice_mode || 'text',
    noticeText: settings.notice_text ?? '',
    noticeLink: settings.notice_link ?? '',
    noticeImageUrl: settings.notice_image_url ?? '',
    noticeImageWidth: Number(settings.notice_image_width) || 120,
    noticeImageHeight: Number(settings.notice_image_height) || 32,
    noticeDirection: settings.notice_direction || 'left',
    noticeSpeed: settings.notice_speed || 'normal',
    noticeBgColor: settings.notice_bg_color || '#0f172a',
    noticeTextColor: settings.notice_text_color || '#f8fafc',
    noticeSize: settings.notice_size || 'normal',
    noticeFontSize: Number(settings.notice_font_size) || 14,
    noticeBold: settings.notice_bold === true,
    noticeFontWeight: Number(settings.notice_font_weight) || (settings.notice_bold ? 700 : 500),
    noticeFontStyle: settings.notice_font_style || 'sans',
    categoryDisplayMode: settings.category_display_mode || 'text',
    categoryDesktopMax: Math.max(1, Math.trunc(Number(settings.category_desktop_max) || 8)),
    categoryMobileMax: Number.isFinite(Number(settings.category_mobile_max)) ? Math.max(0, Math.trunc(Number(settings.category_mobile_max))) : 3,
    categoryShowNamesDesktop: settings.category_show_names_desktop !== false,
    categoryShowNamesMobile: settings.category_show_names_mobile !== false,
    categoryTextColor: settings.category_text_color ?? '',
    categoryFontSize: Math.max(12, Math.min(20, Math.trunc(Number(settings.category_font_size) || 14))),
    categoryIconPosition: ['top', 'bottom', 'left', 'right'].includes(String(settings.category_icon_position || '').toLowerCase()) ? String(settings.category_icon_position).toLowerCase() : 'left',
    categoryIconSize: Math.max(12, Math.min(48, Math.round(Number(settings.category_icon_size) || 18))),
    adBannersEnabled: settings.ad_banners_enabled === true,
    adBanners: Array.isArray(settings.ad_banners) ? settings.ad_banners : [],
    adBannersDirection: settings.ad_banners_direction === 'rtl' ? 'rtl' : 'ltr',
    adBannersIntervalSec: [2, 3, 5, 7, 10].includes(Number(settings.ad_banners_interval_sec)) ? Number(settings.ad_banners_interval_sec) : 5,
    adBannersPauseOnHover: settings.ad_banners_pause_on_hover !== false,
    featuredCategoriesEnabled: settings.featured_categories_enabled !== false,
    featuredCategoriesTitle: settings.featured_categories_title || 'Featured Categories',
    featuredCategoriesAutoSlide: settings.featured_categories_auto_slide === true,
    homepageRows: Array.isArray(settings.homepage_rows) ? settings.homepage_rows : [],
    postStyle: settings.post_style || 'seamless',
    edtechCarousel: settings.edtech_carousel === true,
    primaryColor: settings.primary_color,
    bgColor: settings.bg_color,
    bgMode: settings.page_bg_mode || 'solid',
    bgGradientStops: Array.isArray(settings.page_gradient?.stops) ? settings.page_gradient.stops : [],
    bgGradientAngle: Number.isFinite(Number(settings.page_gradient?.angle)) ? Number(settings.page_gradient.angle) : 135,
    headerBgColor: settings.header_bg_color ?? '',
    headerBgMode: settings.header_bg_mode || 'solid',
    headerBgGradientStops: Array.isArray(settings.header_gradient?.stops) ? settings.header_gradient.stops : [],
    headerBgGradientAngle: Number.isFinite(Number(settings.header_gradient?.angle)) ? Number(settings.header_gradient.angle) : 90,
    cardBgColor: settings.card_bg_color,
    footerBgColor: settings.footer_bg_color ?? '',
    footerBgMode: settings.footer_bg_mode || 'solid',
    footerBgGradientStops: Array.isArray(settings.footer_gradient?.stops) ? settings.footer_gradient.stops : [],
    footerBgGradientAngle: Number.isFinite(Number(settings.footer_gradient?.angle)) ? Number(settings.footer_gradient.angle) : 90,
    textColor: settings.text_color,
    btnTextColor: settings.btn_text_color,
    customThemeCss: settings.custom_theme_css ?? '',
    footerNote: settings.footer_note ?? '',
    socialLinks,
    textSize: mapTextSizeToClient(settings.text_size),
    mobileCols: settings.mobile_cols,
    desktopCols: settings.desktop_cols,
  };
  if (Array.isArray(categories) && categories.length > 0) {
    payload.categories = categories
      .map((cat) => {
        const id = String(cat?.slug || cat?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
        const name = String(cat?.name || '').trim().slice(0, 60);
        if (!id || !name) return null;
        return {
          ...cat,
          id,
          slug: String(cat?.slug || id).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || id,
          name,
        };
      })
      .filter(Boolean);
  }
  return payload;
}

async function saveSettingsDocument(context) {
  const { env, clientId, body } = context;
  const incoming = body?.settings && typeof body.settings === 'object' ? body.settings : body;
  const brandId = String(body?.brand_id || incoming?.brand_id || '').trim();
  const keyName = settingsKey(clientId, brandId);
  const existing = await readKvJson(SITE_KV(env), keyName, null);
  const previousDomain = brandId ? await readSettings(SITE_KV(env), key(clientId, brandId, 'domain'), null) : null;
  const brand = brandId ? await readBrandRecord(env, clientId, brandId) : null;
  const brandCode = String(incoming?.brand_unique_code || existing?.brand_unique_code || brand?.brand_unique_code || '').trim();
  // Always read the Brand section's single public logo URL (never duplicate R2 paths).
  const liveBrandLogoUrl = await resolveBrandLogoUrl(env, brand, brandCode);
  const stamp = new Date().toISOString();
  const merged = normalizeSiteSettings({
    ...(existing || {}),
    ...(incoming || {}),
    client_id: clientId,
    brand_id: brandId || existing?.brand_id || '',
    brand_unique_code: brandCode,
    owner_email: incoming?.owner_email || existing?.owner_email || brand?.owner_email || '',
    site_logo: liveBrandLogoUrl,
    brand_logo_url: liveBrandLogoUrl,
    created_at: existing?.created_at || incoming?.created_at || stamp,
    updated_at: stamp,
  });
  const ok = await writeKvJson(SITE_KV(env), keyName, merged);
  if (!ok) return jsonError(503, 'kv_write_failed', 'The site settings could not be saved.');
  // Clear the separate domain document when custom_domain is explicitly removed.
  if (brandId && !merged.domain && (existing?.domain || previousDomain?.hostname)) {
    await deleteKvKey(SITE_KV(env), key(clientId, brandId, 'domain'));
  }
  // gatewayworker routing record + the brand record the Payment Hub reads.
  const routing = await syncHostRegistries(env, {
    clientId,
    brandId,
    settings: merged,
    previousSettings: existing,
    previousDomain,
  });
  await syncBrandRecord(env, { clientId, brandId, settings: merged, brand });

  // Automatically redeploy the No-Code Client Worker with the baked design payload via service binding.
  let redeployed = false;
  let redeployError = '';
  if (merged.brand_unique_code && NC_SITE_BRAND_CODE_RE.test(merged.brand_unique_code)) {
    const categoriesDoc = brandId
      ? await listDocumentRows(SITE_KV(env), rowDocKey(clientId, brandId, 'categories')).catch(() => ({ rows: [] }))
      : { rows: [] };
    const designPayload = buildMiddleDesignPayload(merged, {
      brandLogoUrl: liveBrandLogoUrl,
      categories: Array.isArray(categoriesDoc?.rows) && categoriesDoc.rows.length ? categoriesDoc.rows : null,
    });
    const hasBinding = Boolean(env?.NC_MIDDLE_WORKER && typeof env.NC_MIDDLE_WORKER.fetch === 'function');
    if (hasBinding || env?.MIDDLE_WORKER_URL || env?.NC_MIDDLE_WORKER_URL) {
      const upstream = await forwardToMiddleWorker(
        env,
        context.auth,
        context.request,
        `/api/nc/sites/${encodeURIComponent(merged.brand_unique_code)}/redeploy`,
        { method: 'POST', body: { design: designPayload } },
      );
      if (upstream.status >= 200 && upstream.status < 300) {
        redeployed = true;
      } else {
        redeployError = String(
          upstream.body?.message || upstream.body?.error || `Redeploy failed (HTTP ${upstream.status})`,
        ).slice(0, 240);
      }
    }
  }
  return {
    ok: true,
    created: !existing,
    settings: merged,
    routing,
    redeployed,
    redeploy_error: redeployError,
  };
}

async function saveBuilderRow(context, kind) {
  const { env, clientId, body } = context;
  const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
  const key = rowDocKey(clientId, brandId, kind);
  const op = String(body?.op || 'upsert').toLowerCase();

  if (op === 'delete') {
    const id = String(body?.id || '').trim();
    if (!id) return jsonError(400, 'missing_id', 'An id is required.');
    const document = await readDocument(SITE_KV(env), key);
    const target = document.rows.find((row) => String(row.id) === id) || null;
    const result = await deleteDocumentRow(SITE_KV(env), key, id);
    if (!result.removed) return jsonError(404, 'row_not_found', 'This record does not exist.');
    const code = await brandCodeFor(env, clientId, brandId);
    if (kind === 'posts' && code && target) await syncNoCodePost(env, code, target, { remove: true });
    if (kind === 'categories' && code) {
      const rows = (await listDocumentRows(SITE_KV(env), key)).rows;
      await syncNoCodeCategories(env, code, rows);
    }
    return { ok: true, deleted: id };
  }

  const build = SITE_ROW_BUILDERS[kind];
  const row = build({ ...(body?.row || body), brand_id: brandId });
  const saved = await upsertDocumentRow(SITE_KV(env), key, row);
  const code = await brandCodeFor(env, clientId, brandId);
  let mirrored = false;
  if (kind === 'posts' && code) mirrored = await syncNoCodePost(env, code, saved);
  if (kind === 'categories' && code) {
    const rows = (await listDocumentRows(SITE_KV(env), key)).rows;
    mirrored = await syncNoCodeCategories(env, code, rows);
  }
  return { ok: true, row: saved, nocode_synced: mirrored };
}

async function saveTrackingDocument(context) {
  const { env, clientId, body } = context;
  const brandId = String(body?.brand_id || '').trim();
  const key = rowDocKey(clientId, brandId, 'tracking_settings');
  const existing = await readKvJson(SITE_KV(env), key, null);
  const incoming = body?.settings && typeof body.settings === 'object' ? body.settings : body;
  const settings = normalizeTrackingSettings({
    ...(existing || {}),
    ...(incoming || {}),
    brand_id: brandId,
    client_id: clientId,
    updated_at: new Date().toISOString(),
  });
  const capiView = trackingGatewayView(settings);
  const ok = await writeKvJson(SITE_KV(env), key, { ...settings, capi: capiView });
  if (!ok) return jsonError(503, 'kv_write_failed', 'The tracking settings could not be saved.');

  // Keep the lightweight `tracking` document (booleans + pixel ids only) in sync.
  const brand = brandId ? await readBrandRecord(env, clientId, brandId) : null;
  const brandCode = String(brand?.brand_unique_code || '').trim();
  const siteSettings = withBrandDefaults(await readSettingsDocument(env, clientId, brandId), brand, clientId, brandId);
  const anyEnabled = settings.meta_enabled || settings.ga4_enabled || settings.tiktok_enabled
    || settings.twitter_enabled || settings.linkedin_enabled || settings.pinterest_enabled;
  await writeKvJson(SITE_KV(env), rowDocKey(clientId, brandId, 'tracking'), normalizeTrackingConfig({
    brand_id: brandId,
    capi_enabled: Boolean(anyEnabled),
    capi_provider: settings.meta_enabled ? 'meta' : (settings.ga4_enabled ? 'google' : (settings.tiktok_enabled ? 'tiktok' : 'none')),
    meta_pixel_id: settings.meta_pixel_id,
    tiktok_pixel_id: settings.tiktok_pixel_id,
    ga4_measurement_id: settings.ga4_measurement_id,
    server_side_tracking: Boolean(anyEnabled),
    updated_at: settings.updated_at,
  }));

  // Edge sync: gatewayworker reads `hostname -> record.capi` (one KV read, 6 channels).
  // Social CAPI brands without a custom domain still fire directly from `tracking_settings`.
  const edgeSynced = await syncTrackingToGateway(env, {
    clientId,
    brandId,
    settings: { ...settings, domain: settings.domain !== 'default' ? settings.domain : siteSettings.domain },
  });
  const connectedChannels = connectedCapiChannels(capiView);
  const quota = brandId
    ? await readCapiQuotaStatus(env, brandCode || brandId, {
        clientId,
        serviceIds: ['social_capi', 'site_capi', 'capi'],
      }).catch(() => null)
    : null;
  return {
    ok: true,
    settings,
    edge_synced: edgeSynced,
    connected_channels: connectedChannels,
    social_capi_ready: connectedChannels.length > 0,
    quota,
  };
}

const SAFE_CAPI_TEST_EVENTS = new Set(['PageView', 'ViewContent', 'InitiateCheckout', 'Purchase']);

async function testCapiConnection(context) {
  const { env, clientId, body } = context;
  const brandId = String(body?.brand_id || '').trim();
  if (!brandId) return jsonError(400, 'missing_brand_id', 'Select a brand before sending a test event.');

  const stored = await readKvJson(SITE_KV(env), rowDocKey(clientId, brandId, 'tracking_settings'), null);
  if (!stored) {
    return jsonError(400, 'no_tracking_config', 'Save your CAPI credentials before sending a test event.');
  }
  const baseConfig = readCapiConfig(stored);
  const connectedChannels = connectedCapiChannels(baseConfig);
  if (!connectedChannels.length) {
    return jsonError(400, 'no_capi_channels', 'Enable and save at least one platform credential before sending a test event.');
  }

  const brand = await readBrandRecord(env, clientId, brandId);
  const brandCode = String(brand?.brand_unique_code || '').trim();
  const quotaBrand = brandCode || brandId;
  const quotaBefore = await readCapiQuotaStatus(env, quotaBrand, {
    clientId,
    serviceIds: ['social_capi', 'site_capi', 'capi'],
  });
  if (quotaBefore.service_expired) {
    return jsonError(402, 'capi_subscription_expired', 'Your Social CAPI subscription has expired. Renew in Service & Billing to continue.');
  }
  if (quotaBefore.exceeded) {
    return jsonError(429, 'capi_quota_exceeded', 'Monthly CAPI event quota exceeded. Purchase Extra CAPI Events (+100K) to continue.');
  }

  const requestedEvent = String(body?.event_name || 'PageView').trim();
  const eventName = SAFE_CAPI_TEST_EVENTS.has(requestedEvent) ? requestedEvent : 'PageView';
  const testEventCode = String(body?.test_event_code || '').trim().replace(/[^\w-]/g, '').slice(0, 64);
  const configForSend = testEventCode && baseConfig.meta
    ? { ...baseConfig, meta: { ...baseConfig.meta, test_event_code: testEventCode } }
    : baseConfig;

  const siteSettings = withBrandDefaults(await readSettingsDocument(env, clientId, brandId), brand, clientId, brandId);
  const hostname = normalizeHostnameValue(siteSettings?.domain || stored?.domain || '') || 'socialagent.site';
  const payload = normalizePingPayload({
    event_name: eventName,
    event_id: `sa-test-${Date.now().toString(36)}`,
    url: `https://${hostname}/`,
    title: 'Social CAPI Test Event',
    value: eventName === 'Purchase' ? 1 : undefined,
    currency: eventName === 'Purchase' ? 'BDT' : undefined,
  }, { hostname });

  const results = await dispatchCapi(env, configForSend, payload, {
    ip: '',
    userAgent: 'SocialAgent-CAPI-Test/1.0',
  });
  const safeResults = results.map((r) => ({
    channel: r.channel,
    ok: Boolean(r.ok),
    status: Number(r.status) || 0,
  }));
  const quota = safeResults.length > 0
    ? await consumeCapiQuota(env, quotaBrand, safeResults.length, { clientId })
    : quotaBefore;

  return {
    ok: safeResults.some((r) => r.ok),
    event_name: payload.event_name,
    event_id: payload.event_id,
    connected_channels: connectedChannels,
    results: safeResults,
    quota,
  };
}

async function saveAgentDocument(context) {
  const { env, clientId, body } = context;
  const brandId = String(body?.brand_id || '').trim();
  const agentType = String(body?.agent_type || 'web').trim().toLowerCase() === 'social' ? 'social' : 'web';
  const key = rowDocKey(clientId, brandId, `agent_${agentType}`);
  const existing = await readKvJson(SITE_KV(env), key, null);
  const agent = normalizeAgentConfig({
    ...(existing || {}),
    ...(body || {}),
    client_id: clientId,
    brand_id: brandId,
    agent_type: agentType,
    updated_at: new Date().toISOString(),
  });
  const ok = await writeKvJson(SITE_KV(env), key, agent);
  if (!ok) return jsonError(503, 'kv_write_failed', 'The agent configuration could not be saved.');
  return { ok: true, agent_type: agentType, config: agent.config, updated_at: agent.updated_at };
}

// ---------------------------------------------------------------------------
// Custom Website AI Agent — per-brand `sa_web_...` key (generate / rotate / read)
// ---------------------------------------------------------------------------

export function webAgentEmbedScript(publicId = '') {
  const id = String(publicId || '').trim();
  if (!id) return '';
  return `<script async src="https://socialagent.site/api/web-agent/widget.js?key=${id}"></script>`;
}

// Reads the current key record + the brand's registered hostnames (no secret).
async function readWebAgentKeyView(env, auth, { clientId, brandId }) {
  const owned = await requireBrand(env, auth, brandId);
  if (owned.response) return owned;
  const brandCode = String(owned.brand?.brand_unique_code || '').trim();
  if (!brandCode) return { ok: false, response: jsonError(400, 'missing_brand_unique_code', 'This brand has no brand_unique_code yet.') };
  const stored = await readKvJson(BRAND_KV(env), webAgentBrandRecordKey(brandCode), null);
  const hosts = await readRegisteredHosts(env, { brandCode, clientId, brandId });
  const view = webAgentKeyView(stored || {});
  return {
    ok: true,
    brand_unique_code: brandCode,
    registered_hostnames: hosts,
    key: view,
    embed_script: view.public_id ? webAgentEmbedScript(view.public_id) : '',
  };
}

// Generate (first time) or rotate (revokes the previous key immediately). The raw
// `sa_web_...` key is returned ONCE and never stored — only its SHA-256 hash is kept.
async function saveWebAgentKey(context, { rotate = false } = {}) {
  const { env, clientId, body } = context;
  const brandId = String(body?.brand_id || '').trim();
  const owned = await requireBrand(env, context.auth, brandId);
  if (owned.response) return owned.response;
  const brandCode = String(owned.brand?.brand_unique_code || body?.brand_unique_code || '').trim();
  if (!brandCode) return jsonError(400, 'missing_brand_unique_code', 'This brand has no brand_unique_code yet.');

  const kv = BRAND_KV(env);
  const brandKey = webAgentBrandRecordKey(brandCode);
  const existing = await readKvJson(kv, brandKey, null);
  if (existing && !rotate) {
    const view = webAgentKeyView(existing);
    return {
      ok: true,
      created: false,
      brand_unique_code: brandCode,
      key: view,
      embed_script: view.public_id ? webAgentEmbedScript(view.public_id) : '',
      message: 'A key already exists. Use rotate to issue a new one (the old key stops working).',
    };
  }

  const generated = await generateWebAgentKey();
  const hosts = await readRegisteredHosts(env, { brandCode, clientId, brandId });
  const now = new Date().toISOString();
  const record = normalizeWebAgentRecord({
    public_id: generated.public_id,
    brand_unique_code: brandCode,
    client_id: clientId,
    brand_id: brandId,
    key_hash: generated.key_hash,
    status: 'active',
    registered_hostnames: hosts,
    created_at: existing?.created_at || now,
    rotated_at: rotate ? now : '',
  });

  // Revoke the previous key first so an old embed can never keep working.
  if (existing?.public_id && existing.public_id !== record.public_id) {
    const revoked = normalizeWebAgentRecord({ ...existing, status: 'revoked', rotated_at: now });
    await writeKvJson(kv, webAgentKeyRecordKey(existing.public_id), revoked);
    await writeKvJson(kv, `webagent:hash:${existing.key_hash || ''}`, revoked);
  }
  await writeKvJson(kv, webAgentKeyRecordKey(record.public_id), record);
  await writeKvJson(kv, `webagent:hash:${record.key_hash}`, record);
  await writeKvJson(kv, brandKey, record);

  // The No-Code Client Worker uses this per-brand secret for its same-origin proxy.
  const proxyKey = webAgentProxyRecordKey(brandCode);
  if (!(await readKvJson(kv, proxyKey, null))) {
    await writeKvJson(kv, proxyKey, { brand_unique_code: brandCode, secret: generateWebAgentProxySecret(), created_at: now });
  }

  return {
    ok: true,
    created: true,
    rotated: rotate,
    brand_unique_code: brandCode,
    public_id: record.public_id,
    api_key: generated.api_key,
    key: webAgentKeyView(record),
    embed_script: webAgentEmbedScript(record.public_id),
    registered_hostnames: hosts,
    warning: 'Copy the api_key now — it is never shown again.',
  };
}

// ---------------------------------------------------------------------------
// Meta Ads Control — write handlers
// ---------------------------------------------------------------------------

async function saveMetaAdsSettings({ env, auth, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await metaAdsContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const existing = await readMetaAdsConfig(env, ctx.brandCode);
  const input = body?.config && typeof body.config === 'object' ? body.config : body;
  let applied;
  try {
    applied = await applyMetaAdsConfigInput(env, existing, input);
  } catch (error) {
    if (String(error?.message || '').includes('encryption_secret_missing')) {
      return jsonError(503, 'encryption_secret_missing', 'Secure credential storage is not configured.');
    }
    throw error;
  }
  if (!applied.ok) {
    return jsonError(400, applied.error, 'Ad Account ID must look like act_1234567890.');
  }
  const saved = await saveMetaAdsConfig(env, {
    ...applied.config,
    brand_code: ctx.brandCode,
    client_id: auth.clientId,
    brand_id: brandId,
  });
  if (!saved) return jsonError(503, 'kv_write_failed', 'The Meta Ads settings could not be saved.');
  await setEnabledBrand(env, ctx.brandCode, saved.enabled);
  return { ok: true, brand: ctx.brandCode, config: publicMetaAdsView(saved) };
}

async function disconnectMetaAds({ env, auth, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await metaAdsContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const cleared = {
    ...emptyMetaAdsConfig(ctx.brandCode),
    client_id: auth.clientId,
    brand_id: brandId,
  };
  const saved = await saveMetaAdsConfig(env, cleared);
  if (!saved) return jsonError(503, 'kv_write_failed', 'The Meta Ads settings could not be cleared.');
  await setEnabledBrand(env, ctx.brandCode, false);
  await deleteKvKey(BRAND_KV(env), metaAdsCacheKey(ctx.brandCode));
  await deleteKvKey(BRAND_KV(env), metaAdsLogKey(ctx.brandCode));
  return { ok: true, brand: ctx.brandCode, config: publicMetaAdsView(saved), disconnected: true };
}

async function metaAdsInsightsRoute({ env, auth, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await metaAdsContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const config = await readMetaAdsConfig(env, ctx.brandCode);
  if (!config.ad_account_id) return jsonError(409, 'ad_account_id_missing', 'Save an Ad Account ID first.');
  const result = await metaAdsSnapshot(env, ctx.brandCode, config, body?.date_preset);
  if (!result.ok) return jsonError(502, result.error || 'graph_request_failed', 'Meta did not answer this insights request.');
  return {
    ok: true,
    brand: ctx.brandCode,
    config: publicMetaAdsView(config),
    insights: result.snapshot,
    cached: result.cached === true,
    log: await readMetaAdsLog(env, ctx.brandCode),
  };
}

async function metaAdsToggleRoute({ env, auth, body, action }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await metaAdsContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const config = await readMetaAdsConfig(env, ctx.brandCode);
  if (!config.access_token) return jsonError(409, 'access_token_missing', 'Save a System User access token first.');
  const objectId = String(body?.object_id || '').trim();
  if (!objectId) return jsonError(400, 'object_id_missing', 'An object id is required.');
  const result = await applyMetaAdsAction(env, {
    brandCode: ctx.brandCode,
    config,
    objectId,
    objectType: body?.object_type,
    action,
    reason: 'manual',
    source: 'manual',
    name: body?.name || '',
  });
  if (!result.ok) return jsonError(502, result.error || 'graph_action_failed', 'Meta rejected this action.');
  const next = { ...config, last_action_at: new Date().toISOString() };
  if (action === 'pause') next.last_pause_at = next.last_action_at;
  await saveMetaAdsConfig(env, next);
  return { ok: true, brand: ctx.brandCode, action: result.action, object_id: result.object_id, log: await readMetaAdsLog(env, ctx.brandCode) };
}

async function metaAdsDryRunRoute({ env, auth, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await metaAdsContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const config = await readMetaAdsConfig(env, ctx.brandCode);
  let snapshot = await readMetaAdsCache(env, ctx.brandCode);
  if (!snapshot && config.ad_account_id && config.access_token) {
    const synced = await metaAdsSnapshot(env, ctx.brandCode, config, body?.date_preset);
    if (synced.ok) snapshot = synced.snapshot;
  }
  const plan = evaluateAutoRules({ config, snapshot: snapshot || {}, now: Date.now() });
  return {
    ok: true,
    brand: ctx.brandCode,
    dry_run: true,
    config: publicMetaAdsView(config),
    insights: snapshot || null,
    would_toggle: plan.actions,
    skipped: plan.skipped,
    cooldown: plan.cooldown === true,
  };
}

export const SITE_BUILDER_WRITE_ROUTES = [
  {
    method: 'POST',
    path: '/nc-admin/courses',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/courses'),
  },
  {
    method: 'POST',
    path: '/nc-admin/courses/:courseId/import',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)\/import$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}/import`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/courses/:courseId/reorder',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)\/reorder$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}/reorder`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/courses/:courseId/chat',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)\/chat$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}/chat`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/courses/:courseId',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}`,
    ),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/courses/:courseId',
    match: ncAdminMatch(/^\/nc-admin\/courses\/([^/]+)$/, ['courseId']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/courses/${encodeURIComponent(ctx.params.courseId)}`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/posts',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/posts'),
  },
  {
    method: 'PATCH',
    path: '/nc-admin/posts/reorder',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/posts/reorder'),
  },
  {
    method: 'PUT',
    path: '/nc-admin/posts/:category/:slug',
    match: ncAdminMatch(/^\/nc-admin\/posts\/([^/]+)\/([^/]+)$/, ['category', 'slug']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/posts/${encodeURIComponent(ctx.params.category)}/${encodeURIComponent(ctx.params.slug)}`,
    ),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/posts/:category/:slug',
    match: ncAdminMatch(/^\/nc-admin\/posts\/([^/]+)\/([^/]+)$/, ['category', 'slug']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/posts/${encodeURIComponent(ctx.params.category)}/${encodeURIComponent(ctx.params.slug)}`,
    ),
  },
  {
    method: 'PUT',
    path: '/nc-admin/posts/:slug',
    match: ncAdminMatch(/^\/nc-admin\/posts\/([^/]+)$/, ['slug']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/posts/${encodeURIComponent(ctx.params.slug)}`,
    ),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/posts/:slug',
    match: ncAdminMatch(/^\/nc-admin\/posts\/([^/]+)$/, ['slug']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/posts/${encodeURIComponent(ctx.params.slug)}`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/categories',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/categories'),
  },
  {
    method: 'POST',
    path: '/nc-admin/design',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/design'),
  },
  {
    method: 'POST',
    path: '/nc-admin/reviews/moderate',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/reviews/moderate'),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/reviews/:id',
    match: ncAdminMatch(/^\/nc-admin\/reviews\/([^/]+)$/, ['id']),
    handler: (ctx) => proxyNcAdminToMiddleWorker(
      ctx,
      `/api/nc/v1/admin/reviews/${encodeURIComponent(ctx.params.id)}`,
    ),
  },
  {
    method: 'POST',
    path: '/nc-admin/upload',
    rawBody: true,
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/upload', { raw: true }),
  },
  {
    method: 'POST',
    path: '/nc-admin/exams',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/exams'),
  },
  {
    method: 'POST',
    path: '/nc-admin/exams/pdf-upload',
    rawBody: true,
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/exams/pdf-upload', { raw: true }),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/exams',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/exams'),
  },
  {
    method: 'POST',
    path: '/nc-admin/coupons',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/coupons'),
  },
  {
    method: 'POST',
    path: '/nc-admin/access',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/access'),
  },
  {
    method: 'POST',
    path: '/nc-admin/courier/config',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/courier/config'),
  },
  {
    method: 'POST',
    path: '/nc-admin/courier/send',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/courier/send'),
  },
  {
    method: 'POST',
    path: '/nc-admin/edtech/media-upload',
    rawBody: true,
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/edtech/media-upload', { raw: true }),
  },
  {
    method: 'DELETE',
    path: '/nc-admin/edtech/media',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/edtech/media'),
  },
  {
    method: 'POST',
    path: '/nc-admin/stream/direct-upload',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/stream/direct-upload'),
  },
  {
    method: 'POST',
    path: '/nc-admin/edtech/r2-presign',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/edtech/r2-presign'),
  },
  {
    method: 'POST',
    path: '/nc-admin/live/room',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/live/room'),
  },
  {
    method: 'POST',
    path: '/nc-admin/live/teacher-link',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/v1/admin/live/teacher-link'),
  },
  {
    method: 'POST',
    path: '/nc-admin/custom-hostname',
    handler: (ctx) => proxyNcAdminToMiddleWorker(ctx, '/api/nc/custom-hostname'),
  },
  { method: 'POST', path: '/nc-sites/create', handler: createNcSiteProxy },
  {
    method: 'POST',
    path: '/nc-sites/:brandCode/redeploy',
    match: (pathname) => {
      const m = /^\/nc-sites\/([^/]+)\/redeploy$/.exec(pathname);
      if (!m) return null;
      try {
        return { brandCode: decodeURIComponent(m[1]) };
      } catch {
        return null;
      }
    },
    handler: redeployNcSiteProxy,
  },
  { method: 'POST', path: '/meta-ads/config', handler: saveMetaAdsSettings },
  { method: 'POST', path: '/meta-ads/disconnect', handler: disconnectMetaAds },
  { method: 'POST', path: '/meta-ads/insights', handler: metaAdsInsightsRoute },
  { method: 'POST', path: '/meta-ads/pause', handler: async (context) => metaAdsToggleRoute({ ...context, action: 'pause' }) },
  { method: 'POST', path: '/meta-ads/resume', handler: async (context) => metaAdsToggleRoute({ ...context, action: 'resume' }) },
  { method: 'POST', path: '/meta-ads/dry-run', handler: metaAdsDryRunRoute },
  { method: 'POST', path: '/settings', handler: saveSettingsDocument },
  { method: 'POST', path: '/posts', handler: async (context) => saveBuilderRow(context, 'posts') },
  { method: 'POST', path: '/site-categories', handler: async (context) => saveBuilderRow(context, 'categories') },
  { method: 'POST', path: '/pages', handler: async (context) => saveBuilderRow(context, 'pages') },
  { method: 'POST', path: '/tracking-settings', handler: saveTrackingDocument },
  { method: 'POST', path: '/capi-test', handler: testCapiConnection },
  { method: 'POST', path: '/agent-config', handler: saveAgentDocument },
  { method: 'POST', path: '/web-agent-key', handler: async (context) => saveWebAgentKey(context, { rotate: false }) },
  { method: 'POST', path: '/web-agent-key/rotate', handler: async (context) => saveWebAgentKey(context, { rotate: true }) },
];

export default {
  SITE_READ_ROUTES,
  SITE_WRITE_ROUTES,
  SITE_BUILDER_READ_ROUTES,
  SITE_BUILDER_WRITE_ROUTES,
  SITE_PUBLIC_ROUTES,
  readPortalCategoryFeatures,
};
