// JWT-authenticated bridge from the mother-site Admin Panel to the No-Code Middle Worker.
//
// Nothing secret lives here: the session JWT comes from the authworker cookie (or the token
// returned by the dashboard login) and the Middle Worker re-verifies it with JWT_Secret.
// No INTERNAL_AUTH_SECRET, no ADMIN_EMAILS / isSuperAdmin checks and no SQL/Neon access.
//
// Endpoints used (all on the Middle Worker):
//   GET    /api/nc/v1/admin/posts?category=..
//   POST   /api/nc/v1/admin/posts
//   PUT    /api/nc/v1/admin/posts/{category}/{slug}
//   DELETE /api/nc/v1/admin/posts/{category}/{slug}
//   PATCH  /api/nc/v1/admin/posts/reorder
//   POST   /api/nc/v1/admin/categories
//   POST   /api/nc/v1/admin/upload   (R2 thumbnail / exam PDF)
//   GET/POST/DELETE /api/nc/v1/admin/courses

const MIDDLE_WORKER_URL = String(
  (import.meta as any)?.env?.VITE_NC_MIDDLE_WORKER_URL || 'https://nc-middle.socialagent.site',
).replace(/\/+$/, '');

const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const STORAGE_KEYS = ['sa_session_token', 'session_token', 'nc_session_token', 'auth_token', 'token'];
const COOKIE_KEYS = ['nc_session', 'session'];

export interface NcSiteRef {
  brand_unique_code?: string | null;
  subdomain?: string | null;
  domain?: string | null;
  site_type?: string | null;
}

export interface NcResult<T = any> {
  ok: boolean;
  status: number;
  data: T;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined' || !document.cookie) return '';
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      try {
        return decodeURIComponent(trimmed.slice(name.length + 1)).trim();
      } catch {
        return trimmed.slice(name.length + 1).trim();
      }
    }
  }
  return '';
}

export function getNcSessionToken(): string {
  for (const key of COOKIE_KEYS) {
    const value = readCookie(key);
    if (value) return value;
  }
  if (typeof window === 'undefined' || !window.localStorage) return '';
  for (const key of STORAGE_KEYS) {
    try {
      const value = window.localStorage.getItem(key);
      if (value && value.split('.').length === 3) return value.trim();
    } catch {
      // ignore storage access errors (private mode / sandboxed iframe)
    }
  }
  return '';
}

function normalizeHost(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

// The Middle Worker accepts x-brand-code OR x-site-host (resolved through the hostname KV).
export function getNcSiteHeaders(site?: NcSiteRef | null): Record<string, string> {
  const headers: Record<string, string> = {};
  const brandCode = String(site?.brand_unique_code || '').trim();
  if (BRAND_CODE_RE.test(brandCode)) headers['x-brand-code'] = brandCode;
  const host = normalizeHost(site?.subdomain) || normalizeHost(site?.domain);
  if (host && HOSTNAME_RE.test(host)) headers['x-site-host'] = host;
  return headers;
}

// The dashboard session is an HttpOnly cookie set by the authworker (SameSite=None; Partitioned),
// so it cannot be read from JS — cross-origin requests just send it with credentials:'include'.
// A readable JWT (localStorage) is used as an Authorization header only when present.
export function ncIsSiteConfigured(site?: NcSiteRef | null): boolean {
  const headers = getNcSiteHeaders(site);
  return Boolean(headers['x-brand-code'] || headers['x-site-host']);
}


async function ncRequest<T = any>(
  path: string,
  options: { method?: string; body?: any; site?: NcSiteRef | null; form?: FormData } = {},
): Promise<NcResult<T>> {
  const token = getNcSessionToken();
  const siteHeaders = getNcSiteHeaders(options.site);
  if (!siteHeaders['x-brand-code'] && !siteHeaders['x-site-host']) {
    throw new Error('This site has no brand code or hostname to publish to.');
  }
  const headers: Record<string, string> = {
    'x-requested-with': 'nc-admin',
    ...siteHeaders,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (options.form) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${MIDDLE_WORKER_URL}${path}`, {
    method: options.method || 'POST',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data as T };
}

export interface NcPostPayload {
  slug: string;
  title: string;
  body?: string;
  category?: string;
  price?: number;
  thumb_url?: string;
  product_type?: string;
  // Inventory (3 ON/OFF controls) — separate from the courier settings.
  stock?: number;
  stock_auto_decrement?: boolean;
  stock_block_when_zero?: boolean;
  low_stock_alert?: boolean;
  low_stock_threshold?: number;
  // Gadget authenticity (mandatory for product_type "gadget").
  authenticity_type?: string;
  // Auto courier per product-type switches.
  courier_auto?: { full_cod?: boolean; partial_cod?: boolean; prepaid?: boolean };
  buttons?: Array<{ label: string; url: string }>;
  seoTitle?: string;
  seoDescription?: string;
  seoKeywords?: string[] | string;
  og_image?: string;
  isHidden?: boolean;
  serial?: number;
  course_id?: string;
}

export function ncListPosts(site: NcSiteRef | null, category?: string) {
  const query = category ? `?category=${encodeURIComponent(category)}` : '';
  return ncRequest(`/api/nc/v1/admin/posts${query}`, { method: 'GET', site });
}

export function ncPublishPost(
  site: NcSiteRef | null,
  payload: NcPostPayload,
  existing?: { category?: string; slug?: string } | null,
) {
  if (existing && existing.category && existing.slug) {
    return ncRequest(
      `/api/nc/v1/admin/posts/${encodeURIComponent(existing.category)}/${encodeURIComponent(existing.slug)}`,
      { method: 'PUT', site, body: payload },
    );
  }
  return ncRequest('/api/nc/v1/admin/posts', { method: 'POST', site, body: payload });
}

export function ncDeletePost(site: NcSiteRef | null, slug: string, category?: string) {
  const path = category
    ? `/api/nc/v1/admin/posts/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`
    : `/api/nc/v1/admin/posts/${encodeURIComponent(slug)}`;
  return ncRequest(path, { method: 'DELETE', site });
}

// serial edit: renumbers 1..n inside one category (index + KV records stay in sync).
export function ncReorderPosts(site: NcSiteRef | null, category: string, slugs: string[]) {
  return ncRequest('/api/nc/v1/admin/posts/reorder', {
    method: 'PATCH',
    site,
    body: { category, slugs },
  });
}

export function ncSaveCategories(site: NcSiteRef | null, categories: Array<{ id: string; name: string }>) {
  return ncRequest('/api/nc/v1/admin/categories', { method: 'POST', site, body: { categories } });
}

export function ncUploadFile(site: NcSiteRef | null, file: File) {
  const form = new FormData();
  form.append('file', file);
  return ncRequest<{ ok: boolean; key?: string; url?: string; message?: string }>(
    '/api/nc/v1/admin/upload',
    { method: 'POST', site, form },
  );
}

export function ncListCourses(site: NcSiteRef | null) {
  return ncRequest('/api/nc/v1/admin/courses', { method: 'GET', site });
}

export function ncSaveCourse(site: NcSiteRef | null, courseId: string, patch: Record<string, any>) {
  return ncRequest(`/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}`, {
    method: 'POST',
    site,
    body: { course_id: courseId, ...patch },
  });
}

export function ncDeleteCourse(site: NcSiteRef | null, courseId: string) {
  return ncRequest(`/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}`, { method: 'DELETE', site });
}

// Coupons (ecommerce + edtech). Validation and used_count happen on the server.
export function ncListCoupons(site: NcSiteRef | null) {
  return ncRequest('/api/nc/v1/admin/coupons', { method: 'GET', site });
}

export function ncSaveCoupon(
  site: NcSiteRef | null,
  payload: {
    code: string;
    type: 'percent' | 'fixed';
    value: number;
    min_total?: number;
    max_discount?: number;
    max_uses?: number;
    status?: 'active' | 'off';
    expires_at?: string;
  },
) {
  return ncRequest('/api/nc/v1/admin/coupons', { method: 'POST', site, body: payload });
}

// Owner-granted course access (manual payment / invoice) — opens /account/course/:course_id.
export function ncGrantAccess(
  site: NcSiteRef | null,
  payload: { email: string; course_id: string; status?: 'active' | 'revoked'; expires_at?: string; invoice_id?: string },
) {
  return ncRequest('/api/nc/v1/admin/access', { method: 'POST', site, body: payload });
}

// ---------- Auto courier (separate from inventory) ----------

export interface NcCourierStatus {
  configured: boolean;
  provider: string;
  ready: boolean;
  missing: string[];
  has_api_key?: boolean;
  has_secret_key?: boolean;
  has_access_token?: boolean;
  store_id?: string;
  delivery_area_id?: string;
  updated_at?: string;
}

export function ncCourierStatus(site: NcSiteRef | null) {
  return ncRequest<{ ok: boolean; courier: NcCourierStatus }>('/api/nc/v1/admin/courier/status', { method: 'GET', site });
}

// Real provider credentials only. They are stored in BRAND_KV by the Worker and are never
// returned to the browser (the response carries `has_*` booleans instead).
export function ncSaveCourierConfig(
  site: NcSiteRef | null,
  payload: {
    provider: 'steadfast' | 'pathao' | 'redx';
    api_key?: string;
    secret_key?: string;
    store_id?: string;
    access_token?: string;
    delivery_area_id?: string;
  },
) {
  return ncRequest<{ ok: boolean; courier: NcCourierStatus }>('/api/nc/v1/admin/courier/config', {
    method: 'POST',
    site,
    body: payload,
  });
}

// The 1-click "Send to Courier" button. Returns a clear error when the merchant has not
// stored real credentials — never a fabricated SF-/PTH-/RED- tracking id.
export function ncSendToCourier(
  site: NcSiteRef | null,
  parcel: {
    order_id: string;
    recipient_name: string;
    recipient_phone: string;
    recipient_address: string;
    delivery_area?: string;
    delivery_area_id?: string;
    cod_amount?: number;
    weight?: number;
    note?: string;
  },
) {
  return ncRequest<{
    ok: boolean;
    status?: string;
    provider?: string;
    tracking_code?: string;
    tracking_url?: string;
    error?: string;
    missing?: string[];
    message?: string;
  }>('/api/nc/v1/admin/courier/send', { method: 'POST', site, body: { parcel } });
}

export default {
  getNcSessionToken,
  getNcSiteHeaders,
  ncIsSiteConfigured,
  ncListPosts,
  ncPublishPost,
  ncDeletePost,
  ncReorderPosts,
  ncSaveCategories,
  ncUploadFile,
  ncListCourses,
  ncSaveCourse,
  ncDeleteCourse,
  ncListCoupons,
  ncSaveCoupon,
  ncCourierStatus,
  ncSaveCourierConfig,
  ncSendToCourier,
};

