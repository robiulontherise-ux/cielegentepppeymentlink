// Site Section routes — site mode (nocode vs external_site), custom domain/CNAME,
// CAPI/tracking, products/categories/pages, EdTech courses/classes/live classes and
// the Admin-controlled category feature flags.
//
// Zero Neon: KV only (`section:site:*` + `platform:category-features`).

import { assertBrandOwned, jsonError, readKvJson, writeKvJson } from './sectionRuntime.js';
import {
  CATEGORY_FEATURE_LABELS,
  defaultCategoryFeatures,
  deleteDocumentRow,
  listDocumentRows,
  normalizeCategory,
  normalizeClass,
  normalizeCourse,
  normalizeDomainConfig,
  normalizeLiveClass,
  normalizePage,
  normalizeProduct,
  normalizeSiteModeConfig,
  normalizeTrackingConfig,
  readCategoryFeatures,
  readSettings,
  sectionKey,
  upsertDocumentRow,
  writeCategoryFeatures,
} from './sectionStore.js';

const SITE_KV = (env) => env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;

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
      const ok = await writeKvJson(SITE_KV(env), key(clientId, brandId, 'domain'), domain);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The domain configuration could not be saved.');
      // The hostname registry read by the No-Code Client Worker / checkoutworker.
      await writeKvJson(SITE_KV(env), `section:site:hostname:${domain.hostname}`, {
        hostname: domain.hostname,
        brand_id: brandId,
        client_id: clientId,
        status: domain.status === 'active' ? 'on' : 'pending',
        updated_at: domain.updated_at,
      });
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
];

// The customer portal (customer-read-worker) reads the same feature document.
export async function readPortalCategoryFeatures(env) {
  return readCategoryFeatures(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
}

export default { SITE_READ_ROUTES, SITE_WRITE_ROUTES, readPortalCategoryFeatures };

