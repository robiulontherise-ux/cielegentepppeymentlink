// Website Builder data access — 100% Cloudflare KV + Durable Objects.
//
//   Site Section reads   GET  /api/site/read/{settings,posts,site-categories,pages,
//                                            tracking-settings,agent-config,
//                                            public-settings,public-rows}
//   Site Section writes  POST /api/site/write/{settings,posts,site-categories,pages,
//                                             tracking-settings,agent-config}
//
// The Workers store every document in KV (`section:site:{client_id}:{brand_id}:{kind}`),
// mirror the routing record into SOCIAL_AGENT_WEBSITE_SERVICE_KV so `gatewayworker`
// resolves a hostname in one read, and mirror posts/categories into BRAND_KV so the
// No-Code Client Worker renders the same content. NO Supabase, NO Neon.
//
// Every call is same-origin with the HttpOnly session cookie and the
// `x-requested-with: sa-section` CSRF header the Workers require.
//
// Preview fallback: when the API route is not reachable at all (for example the plain
// `vite dev` server or a `*.pages.dev` preview without the zone routes) the same calls
// fall back to a localStorage mirror so the builder still renders. In production
// (socialagent.site) the KV API always answers first.

const READ_BASE = '/api/site/read';
const WRITE_BASE = '/api/site/write';
const CSRF_HEADERS = { 'x-requested-with': 'sa-section' };
const MIRROR_PREFIX = 'sa_site_kv_v1';

export class SiteStoreError extends Error {
  constructor(message, status = 0, code = '') {
    super(message || 'The site service is unavailable.');
    this.name = 'SiteStoreError';
    this.status = status;
    this.code = code;
  }
}

function buildUrl(base, path, query) {
  const url = new URL(`${base}${path}`, window.location.origin);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function mirrorKey(kind, scope) {
  return `${MIRROR_PREFIX}:${scope}:${kind}`;
}

function readMirror(kind, scope, fallback) {
  try {
    const raw = window.localStorage.getItem(mirrorKey(kind, scope));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeMirror(kind, scope, value) {
  try {
    window.localStorage.setItem(mirrorKey(kind, scope), JSON.stringify(value));
  } catch {
    // storage disabled / quota — the KV copy is the source of truth anyway
  }
}

// `network_error` / `unreachable` mean "no Worker answered at all" (static host / dev server).
async function request(mode, path, { method = 'GET', query = null, body = null } = {}) {
  const base = mode === 'read' ? READ_BASE : WRITE_BASE;
  const headers = { accept: 'application/json', ...CSRF_HEADERS };
  if (body !== null) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(buildUrl(base, path, query), {
      method,
      credentials: 'same-origin',
      headers,
      body: body === null ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new SiteStoreError(error?.message || 'The site service is unreachable.', 0, 'network_error');
  }
  const raw = await response.text().catch(() => '');
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = null;
  }
  if (data === null) {
    // An HTML body means the request never reached the Worker (Pages/dev fallback).
    throw new SiteStoreError('The site service is unreachable.', 0, 'unreachable');
  }
  if (!response.ok || data?.ok === false) {
    throw new SiteStoreError(
      data?.message || data?.error || 'The request was rejected.',
      response.status,
      data?.error || '',
    );
  }
  return data;
}

export function resolveOwnerId(user, sharedContext = null) {
  return String(
    sharedContext?.clientId
    || user?.client_id
    || user?.clientId
    || user?.id
    || user?.user_id
    || user?.sub
    || user?.email
    || '',
  ).trim();
}

function scopeOf(brandId, clientId) {
  const safeClient = String(clientId || 'me').trim().toLowerCase() || 'me';
  const safeBrand = String(brandId || 'all').trim() || 'all';
  return `${safeClient}:${safeBrand}`;
}

function updateRowMirror(kind, scope, row) {
  if (!row || !row.id) return;
  const cached = readMirror(kind, scope, { ok: true, rows: [] });
  const rows = Array.isArray(cached?.rows) ? cached.rows : [];
  const merged = [row, ...rows.filter((entry) => String(entry?.id) !== String(row.id))];
  writeMirror(kind, scope, { ok: true, rows: merged, updated_at: row.updated_at || new Date().toISOString() });
}

function removeRowMirror(kind, scope, id) {
  const cached = readMirror(kind, scope, { ok: true, rows: [] });
  const rows = (Array.isArray(cached?.rows) ? cached.rows : []).filter((entry) => String(entry?.id) !== String(id));
  writeMirror(kind, scope, { ok: true, rows, updated_at: new Date().toISOString() });
}

async function readOrMirror(path, query, kind, brandId, clientId, fallback) {
  try {
    const data = await request('read', path, { query });
    writeMirror(kind, scopeOf(brandId, clientId), data);
    return { ...data, source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    const cached = readMirror(kind, scopeOf(brandId, clientId), fallback);
    return { ...cached, source: 'mirror' };
  }
}

// ---------------------------------------------------------------------------
// site_settings
// ---------------------------------------------------------------------------

export async function getSiteSettings({ brandId = '', siteId = '', clientId = '' } = {}) {
  const scopeId = String(brandId || siteId || '').trim();
  const data = await readOrMirror('/settings', { brand_id: scopeId }, 'settings', scopeId, clientId, {
    ok: true,
    exists: false,
    settings: null,
  });
  return { exists: data.exists === true, settings: data.settings || null, source: data.source };
}

export async function saveSiteSettings(settings = {}, { brandId = '', clientId = '' } = {}) {
  const resolvedBrandId = String(brandId || settings?.brand_id || '').trim();
  const resolvedClientId = String(clientId || settings?.client_id || '').trim();
  const payload = {
    ...(settings || {}),
    ...(resolvedBrandId ? { brand_id: resolvedBrandId } : {}),
    ...(resolvedClientId ? { client_id: resolvedClientId } : {}),
  };
  const scope = scopeOf(resolvedBrandId, resolvedClientId);
  try {
    const data = await request('write', '/settings', { method: 'POST', body: payload });
    const mirrorValue = {
      ok: true,
      exists: true,
      settings: data?.settings || payload,
    };
    writeMirror('settings', scope, mirrorValue);
    if (data?.settings?.brand_id || data?.settings?.client_id) {
      const serverScope = scopeOf(data.settings.brand_id || resolvedBrandId, data.settings.client_id || resolvedClientId);
      if (serverScope !== scope) writeMirror('settings', serverScope, mirrorValue);
    }
    return { ...data, source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    const cached = readMirror('settings', scope, { settings: null });
    const merged = { ...(cached?.settings || {}), ...payload };
    writeMirror('settings', scope, { ok: true, exists: true, settings: merged });
    return { ok: true, created: !cached?.settings, settings: merged, source: 'mirror' };
  }
}

// ---------------------------------------------------------------------------
// Collections: posts / nav categories / pages
// ---------------------------------------------------------------------------

const COLLECTIONS = {
  posts: { read: '/posts', write: '/posts' },
  categories: { read: '/site-categories', write: '/site-categories' },
  pages: { read: '/pages', write: '/pages' },
};

function collectionOf(kind) {
  const entry = COLLECTIONS[kind];
  if (!entry) throw new SiteStoreError(`Unknown collection "${kind}".`, 0, 'unknown_collection');
  return entry;
}

export async function listRows(kind, { brandId = '', clientId = '', scope = 'brand_or_client' } = {}) {
  const entry = collectionOf(kind);
  const data = await readOrMirror(entry.read, { brand_id: String(brandId || '').trim(), scope }, kind, brandId, clientId, {
    ok: true,
    rows: [],
  });
  return { rows: Array.isArray(data.rows) ? data.rows : [], source: data.source };
}

export async function upsertRow(kind, row = {}, { brandId = '', clientId = '' } = {}) {
  const entry = collectionOf(kind);
  const resolvedBrandId = String(brandId || row?.brand_id || '').trim();
  const resolvedClientId = String(clientId || row?.client_id || '').trim();
  const payload = { ...(row || {}), brand_id: resolvedBrandId };
  const scope = scopeOf(resolvedBrandId, resolvedClientId);
  try {
    const data = await request('write', entry.write, { method: 'POST', body: payload });
    if (data?.row) updateRowMirror(kind, scope, data.row);
    return { ...data, source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    const id = payload.id || `local_${Date.now()}`;
    const next = { ...payload, id, updated_at: new Date().toISOString() };
    updateRowMirror(kind, scope, next);
    return { ok: true, row: next, source: 'mirror' };
  }
}

export async function deleteRow(kind, id, { brandId = '', clientId = '' } = {}) {
  const entry = collectionOf(kind);
  if (!id) throw new SiteStoreError('An id is required.', 400, 'missing_id');
  const resolvedBrandId = String(brandId || '').trim();
  const scope = scopeOf(resolvedBrandId, clientId);
  try {
    const data = await request('write', entry.write, { method: 'POST', body: { op: 'delete', id, brand_id: resolvedBrandId } });
    removeRowMirror(kind, scope, id);
    return data;
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    removeRowMirror(kind, scope, id);
    return { ok: true, deleted: id, source: 'mirror' };
  }
}

// ---------------------------------------------------------------------------
// Server-Side Tracking + Custom Agent config
// ---------------------------------------------------------------------------

export async function getTrackingSettings({ brandId = '', clientId = '' } = {}) {
  const data = await readOrMirror('/tracking-settings', { brand_id: brandId }, 'tracking', brandId, clientId, {
    ok: true,
    exists: false,
    settings: null,
  });
  return {
    exists: data.exists === true,
    settings: data.settings || null,
    quota: data.quota || null,
    connected_channels: Array.isArray(data.connected_channels) ? data.connected_channels : [],
    social_capi_ready: data.social_capi_ready === true,
    source: data.source,
  };
}

export async function saveTrackingSettings(settings = {}, { brandId = '', clientId = '' } = {}) {
  const payload = { ...(settings || {}), brand_id: brandId || settings?.brand_id || '' };
  try {
    const data = await request('write', '/tracking-settings', { method: 'POST', body: payload });
    writeMirror('tracking', scopeOf(payload.brand_id, clientId), data);
    return { ...data, source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    writeMirror('tracking', scopeOf(payload.brand_id, clientId), { ok: true, settings: payload });
    return { ok: true, settings: payload, edge_synced: false, source: 'mirror' };
  }
}

export async function testTrackingConnection({ brandId = '', eventName = 'PageView', testEventCode = '' } = {}) {
  return request('write', '/capi-test', {
    method: 'POST',
    body: {
      brand_id: brandId,
      event_name: eventName,
      test_event_code: testEventCode,
    },
  });
}

export async function getAgentConfig({ brandId = '', clientId = '', agentType = 'web' } = {}) {
  const kind = agentType === 'social' ? 'social' : 'web';
  const data = await readOrMirror(
    '/agent-config',
    { brand_id: brandId, agent_type: kind },
    `agent_${kind}`,
    brandId,
    clientId,
    { ok: true, exists: false, config: {} },
  );
  return { exists: data.exists === true, config: data.config || {}, source: data.source };
}

export async function saveAgentConfig(config = {}, { brandId = '', clientId = '', agentType = 'web' } = {}) {
  const kind = agentType === 'social' ? 'social' : 'web';
  const payload = { brand_id: brandId, agent_type: kind, config: config || {} };
  try {
    const data = await request('write', '/agent-config', { method: 'POST', body: payload });
    writeMirror(`agent_${kind}`, scopeOf(brandId, clientId), { ok: true, config: data.config || config });
    return { ...data, source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    writeMirror(`agent_${kind}`, scopeOf(brandId, clientId), { ok: true, config });
    return { ok: true, config, source: 'mirror' };
  }
}

// ---------------------------------------------------------------------------
// Public (anonymous) storefront reads — used by the live/preview site app
// ---------------------------------------------------------------------------

export async function getPublicSiteSettings({ hostname = '', subdomain = '', clientId = '', brandId = '' } = {}) {
  const data = await request('read', '/public-settings', {
    query: { hostname, subdomain, client_id: clientId, brand_id: brandId },
  });
  return { exists: data.exists === true, settings: data.settings || null };
}

export async function listPublicRows(kind, { clientId = '', brandId = '' } = {}) {
  const data = await request('read', '/public-rows', { query: { client_id: clientId, brand_id: brandId, kind } });
  return { rows: Array.isArray(data.rows) ? data.rows : [] };
}

// ---------------------------------------------------------------------------
// Brand (client-owned) coupons — BRAND_KV only
//   coupon:{brand_unique_code}:{CODE}  one coupon
//   coupons:{brand_unique_code}        the list (mirror of the per-code records)
// checkoutworker / apiworker / middle-worker validate + redeem these server-side.
// ---------------------------------------------------------------------------

export async function listBrandCoupons({ brandId = '', clientId = '' } = {}) {
  try {
    const data = await request('read', '/coupons', { query: { brand_id: brandId } });
    writeMirror('coupons', scopeOf(brandId, clientId), { coupons: data.coupons || [] });
    return { coupons: Array.isArray(data.coupons) ? data.coupons : [], source: 'kv' };
  } catch (error) {
    if (error?.code !== 'network_error' && error?.code !== 'unreachable') throw error;
    const cached = readMirror('coupons', scopeOf(brandId, clientId), { coupons: [] });
    return { coupons: Array.isArray(cached?.coupons) ? cached.coupons : [], source: 'mirror' };
  }
}

export async function saveBrandCoupon(coupon = {}, { brandId = '', clientId = '' } = {}) {
  const payload = { ...(coupon || {}), brand_id: brandId || coupon?.brand_id || '' };
  // A coupon is never faked locally: a failed KV write must surface to the admin.
  const data = await request('write', '/coupons', { method: 'POST', body: payload });
  writeMirror('coupons', scopeOf(payload.brand_id, clientId), { coupons: data.coupons || [] });
  return data;
}

export async function deleteBrandCoupon(code, { brandId = '', clientId = '' } = {}) {
  const data = await request('write', '/coupons', {
    method: 'POST',
    body: { op: 'delete', code, brand_id: brandId },
  });
  writeMirror('coupons', scopeOf(brandId, clientId), { coupons: data.coupons || [] });
  return data;
}

export default {
  SiteStoreError,
  getSiteSettings,
  saveSiteSettings,
  listRows,
  upsertRow,
  deleteRow,
  getTrackingSettings,
  saveTrackingSettings,
  testTrackingConnection,
  getAgentConfig,
  saveAgentConfig,
  getPublicSiteSettings,
  listPublicRows,
  listBrandCoupons,
  saveBrandCoupon,
  deleteBrandCoupon,
};
