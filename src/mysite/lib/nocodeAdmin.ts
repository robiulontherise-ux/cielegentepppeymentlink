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


function resolveAdminProxyUrl(path: string, method: string): string {
  const m = String(method || 'GET').toUpperCase();
  const base = m === 'GET' || m === 'HEAD' ? '/api/site/read/nc-admin' : '/api/site/write/nc-admin';
  if (path.startsWith('/api/nc/v1/admin/')) {
    return `${base}/${path.slice('/api/nc/v1/admin/'.length)}`;
  }
  if (path.startsWith('/api/nc/v1/account/')) {
    return `${base}/account/${path.slice('/api/nc/v1/account/'.length)}`;
  }
  return `${MIDDLE_WORKER_URL}${path}`;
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
  const method = (options.method || 'POST').toUpperCase();
  const targetUrl = resolveAdminProxyUrl(path, method);
  const isSameOriginProxy = targetUrl.startsWith('/api/site/');
  const headers: Record<string, string> = {
    'x-requested-with': isSameOriginProxy ? 'sa-section' : 'nc-admin',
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
  const response = await fetch(targetUrl, {
    method,
    headers,
    credentials: isSameOriginProxy ? 'same-origin' : 'include',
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
  product_category_tag?: string;
  payment_mode?: 'full_advance' | 'partial_advance' | 'full_cod';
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
  is_private?: boolean;
  is_custom_page?: boolean;
  show_as_landing?: boolean;
  homepage_placement?: 'below_banner' | 'below_grid';
  status?: 'published' | 'draft';
  show_on_home?: boolean;
  show_views?: boolean;
  reviews_enabled?: boolean;
  serial?: number;
  course_id?: string;
  sync_to_social_agent?: boolean;
  video_url?: string;
  video_thumbnail?: string;
  video_radius?: number;
  card_animation?: string;
  card_aspect?: '1:1' | '4:3' | '4:5' | 'auto';
  card_fit?: 'cover' | 'contain';
  show_card_title?: boolean;
  card_action_mode?: 'none' | 'buy_now' | 'enroll_now' | 'custom';
  card_action_label?: string;
  // Phase 3 multi-variant product gallery, BD delivery zones & custom order fields.
  advance_amount?: number;
  slider_interval_ms?: number;
  sold_badge?: string;
  stock_status?: 'in_stock' | 'low_stock' | 'out_of_stock';
  show_trust_accordion?: boolean;
  product_details?: string;
  trust_points?: string[];
  order_instructions?: string;
  order_video_url?: string;
  delivery_zones?: {
    inside_dhaka: number;
    sub_dhaka: number;
    outside_dhaka: number;
    custom_zones?: Array<{ key?: string; label: string; fee: number }>;
  };
  variants?: Array<{
    id: string;
    label: string;
    image_url: string;
    price?: number;
    sizes: Array<{ size: string; price_override?: number; stock?: number }>;
  }>;
  customer_fields?: Array<{
    name: string;
    label: string;
    type: 'text' | 'email' | 'tel' | 'number' | 'textarea' | 'select';
    required: boolean;
    placeholder?: string;
    options?: string[];
  }>;
}

export interface NcProvisionSitePayload {
  brand_unique_code: string;
  subdomain: string;
  site_type: 'ecommerce' | 'edtech';
  siteName?: string;
}

export interface NcProvisionSiteResult {
  ok?: boolean;
  serial?: number;
  account_slot?: string;
  site?: {
    brand_unique_code?: string;
    site_type?: 'ecommerce' | 'edtech';
    serial?: number;
    worker_name?: string;
    account_slot?: string;
    subdomain?: string;
    site_url?: string;
    status?: string;
  };
  message?: string;
  code?: string;
}

// Provisioning & status checks use the same-origin dashboard routes so the HttpOnly
// `session` cookie set on socialagent.site is attached automatically and verified
// before forwarding to the No-Code Middle Worker.
export async function ncCreateSite(payload: NcProvisionSitePayload): Promise<NcResult<NcProvisionSiteResult>> {
  const token = getNcSessionToken();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-requested-with': 'sa-section',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch('/api/site/write/nc-sites/create', {
    method: 'POST',
    headers,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data as NcProvisionSiteResult };
}

export async function ncGetSite(brandCode: string): Promise<NcResult<NcProvisionSiteResult>> {
  const cleanCode = String(brandCode || '').trim();
  if (!BRAND_CODE_RE.test(cleanCode)) {
    return { ok: false, status: 400, data: { ok: false, message: 'Invalid brand_unique_code.' } };
  }
  const token = getNcSessionToken();
  const headers: Record<string, string> = {
    'x-requested-with': 'sa-section',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`/api/site/read/nc-sites/${encodeURIComponent(cleanCode)}`, {
    method: 'GET',
    headers,
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data as NcProvisionSiteResult };
}

export async function ncRedeploySite(
  brandCode: string,
  options?: { clearBranding?: boolean },
): Promise<NcResult<NcProvisionSiteResult>> {
  const cleanCode = String(brandCode || '').trim();
  if (!BRAND_CODE_RE.test(cleanCode)) {
    return { ok: false, status: 400, data: { ok: false, message: 'Invalid brand_unique_code.' } };
  }
  const token = getNcSessionToken();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-requested-with': 'sa-section',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`/api/site/write/nc-sites/${encodeURIComponent(cleanCode)}/redeploy`, {
    method: 'POST',
    headers,
    credentials: 'same-origin',
    ...(options?.clearBranding ? { body: JSON.stringify({ clear_branding: true }) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data as NcProvisionSiteResult };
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

export function ncSaveCategories(site: NcSiteRef | null, categories: Array<Record<string, any>>) {
  return ncRequest('/api/nc/v1/admin/categories', { method: 'POST', site, body: { categories } });
}

export function ncSaveDesign(site: NcSiteRef | null, design: Record<string, any>) {
  return ncRequest('/api/nc/v1/admin/design', { method: 'POST', site, body: design });
}

export function ncUploadFile(site: NcSiteRef | null, file: File) {
  const form = new FormData();
  form.append('file', file);
  return ncRequest<{ ok: boolean; key?: string; url?: string; message?: string }>(
    '/api/nc/v1/admin/upload',
    { method: 'POST', site, form },
  );
}

/**
 * Uploads a public post promo video (MP4/WebM <= 25 MB) to nc-sites/{brand}/videos/
 * via the existing /api/nc/v1/admin/upload endpoint. Thumbnail is optional.
 */
export function ncUploadPromoVideo(
  site: NcSiteRef | null,
  payload: {
    file: File;
    thumbnailFile?: File | null;
    thumbnailUrl?: string;
  },
) {
  const form = new FormData();
  form.append('file', payload.file);
  if (payload.thumbnailFile) {
    form.append('thumbnail', payload.thumbnailFile);
  } else if (payload.thumbnailUrl && payload.thumbnailUrl.trim()) {
    form.append('thumbnail_url', payload.thumbnailUrl.trim());
  }
  return ncRequest<{
    ok: boolean;
    key?: string;
    url?: string;
    kind?: string;
    thumbnail_key?: string;
    thumbnail_url?: string;
    message?: string;
  }>('/api/nc/v1/admin/upload', { method: 'POST', site, form });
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

export function ncImportCourseContent(
  site: NcSiteRef | null,
  targetCourseId: string,
  payload: {
    source_course_id: string;
    mode: 'subject' | 'lesson';
    source_subject_id?: string;
    source_lesson_id?: string;
    target_subject_id?: string;
    target_subject_name?: string;
  },
) {
  return ncRequest<{ ok: boolean; course?: any; imported_count?: number; message?: string }>(
    `/api/nc/v1/admin/courses/${encodeURIComponent(targetCourseId)}/import`,
    { method: 'POST', site, body: payload },
  );
}

// ---------- EdTech Exams & Quizzes (wired to /api/nc/v1/admin/exams) ----------

export function ncListExams(site: NcSiteRef | null, courseId: string) {
  return ncRequest<{ ok: boolean; course_id?: string; groups?: any[]; updated_at?: string; message?: string }>(
    `/api/nc/v1/admin/exams?course_id=${encodeURIComponent(courseId)}`,
    { method: 'GET', site },
  );
}

export function ncSaveExam(site: NcSiteRef | null, courseId: string, exam: Record<string, any>) {
  return ncRequest<{ ok: boolean; course_id?: string; exam?: any; groups?: any[]; message?: string }>(
    '/api/nc/v1/admin/exams',
    { method: 'POST', site, body: { course_id: courseId, exam } },
  );
}

export function ncDeleteExam(site: NcSiteRef | null, courseId: string, examId: string) {
  return ncRequest<{ ok: boolean; course_id?: string; deleted?: string; groups?: any[]; message?: string }>(
    `/api/nc/v1/admin/exams?course_id=${encodeURIComponent(courseId)}&exam_id=${encodeURIComponent(examId)}`,
    { method: 'DELETE', site },
  );
}

export function ncGetExamAnalytics(site: NcSiteRef | null, courseId: string) {
  return ncRequest<{
    ok: boolean;
    course_id?: string;
    total_attempts?: number;
    participation?: number;
    avg_percent?: number;
    top_percent?: number;
    pass_rate?: number;
    passed_count?: number;
    negative_total?: number;
    exam_wise?: Array<{
      id: string;
      title?: string;
      exam_type?: string;
      subject_id?: string;
      subject_name?: string;
      attempts: number;
      participation?: number;
      avg_percent: number;
      top_percent: number;
      pass_rate?: number;
      negative_total?: number;
    }>;
    subject_wise?: Array<{
      id: string;
      subject_name?: string;
      attempts: number;
      participation?: number;
      avg_percent: number;
      top_percent: number;
      pass_rate?: number;
      negative_total?: number;
    }>;
    message?: string;
  }>(
    `/api/nc/v1/admin/exams/analytics?course_id=${encodeURIComponent(courseId)}`,
    { method: 'GET', site },
  );
}

export async function ncUploadExamPdf(
  site: NcSiteRef | null,
  payload: {
    course_id: string;
    exam_id?: string;
    doc_type?: 'question' | 'ideal_answer';
    exam_type?: 'online_mcq' | 'offline_omr' | 'offline_cq';
    file: File;
  },
): Promise<NcResult<{
  ok: boolean;
  doc_type?: string;
  exam_type?: string;
  pdf_key?: string;
  ideal_answer_key?: string;
  filename?: string;
  size_bytes?: number;
  storage?: string;
  message?: string;
  code?: string;
}>> {
  const token = getNcSessionToken();
  const siteHeaders = getNcSiteHeaders(site);
  if (!siteHeaders['x-brand-code'] && !siteHeaders['x-site-host']) {
    return { ok: false, status: 400, data: { ok: false, message: 'This site has no brand code or hostname configured.' } };
  }
  const form = new FormData();
  form.append('course_id', payload.course_id);
  if (payload.exam_id) form.append('exam_id', payload.exam_id);
  if (payload.doc_type) form.append('doc_type', payload.doc_type);
  if (payload.exam_type) form.append('exam_type', payload.exam_type);
  form.append('file', payload.file);
  const headers: Record<string, string> = {
    accept: 'application/json',
    'x-requested-with': 'nc-admin',
    ...siteHeaders,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const path = '/api/nc/v1/admin/exams/pdf-upload';
  const res = await fetch(resolveAdminProxyUrl(path, 'POST'), {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data?.ok !== false, status: res.status, data };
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

// ---------- EdTech private media & Adaptive Streaming uploads ----------

export interface NcEdtechQuota {
  video_total: number;
  video_used: number;
  video_left: number;
  video_percent: number;
  video_exhausted: boolean;
  live_total: number;
  live_used: number;
  live_left: number;
  live_remaining?: number;
  live_percent: number;
  live_exhausted: boolean;
  live_trial_granted?: boolean;
  live_trial_total?: number;
  live_trial_left?: number;
  live_trial_active?: boolean;
  r2_bytes_total: number;
  r2_bytes_used: number;
  r2_bytes_left: number;
  r2_gb_used: number;
  r2_gb_total: number;
  r2_gb_left: number;
  r2_percent: number;
  r2_exhausted: boolean;
}

export interface NcEdtechMediaUploadResult {
  ok?: boolean;
  error?: string;
  code?: string;
  client_id?: string;
  brand_unique_code?: string;
  course_id?: string;
  lesson_id?: string;
  video_r2_key?: string;
  thumb_r2_key?: string;
  notes_key?: string;
  notes_r2_key?: string;
  notes_name?: string;
  bytes_uploaded?: number;
  video_playback_url?: string;
  thumb_playback_url?: string;
  notes_download_url?: string;
  message?: string;
  quota?: NcEdtechQuota;
}

export interface NcStreamDirectUploadResult {
  ok?: boolean;
  configured?: boolean;
  signed_playback?: boolean;
  require_signed_urls?: boolean;
  state?: string;
  code?: string;
  upload_url?: string;
  uid?: string;
  message?: string;
  quota?: NcEdtechQuota;
}

function parseXhrJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export function ncUploadEdtechMedia(
  site: NcSiteRef | null,
  payload: {
    course_id: string;
    lesson_id?: string;
    video?: File | null;
    thumbnail?: File | null;
    notes?: File | null;
  },
  onProgress?: (percent: number) => void,
): Promise<NcResult<NcEdtechMediaUploadResult>> {
  const token = getNcSessionToken();
  const siteHeaders = getNcSiteHeaders(site);
  if (!siteHeaders['x-brand-code'] && !siteHeaders['x-site-host']) {
    return Promise.reject(new Error('This site has no brand code or hostname configured.'));
  }

  const form = new FormData();
  form.append('course_id', payload.course_id);
  if (payload.lesson_id) form.append('lesson_id', payload.lesson_id);
  if (payload.video) form.append('video', payload.video);
  if (payload.thumbnail) form.append('thumbnail', payload.thumbnail);
  if (payload.notes) form.append('notes', payload.notes);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/site/write/nc-admin/edtech/media-upload', true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-requested-with', 'sa-section');
    for (const [k, v] of Object.entries(siteHeaders)) {
      xhr.setRequestHeader(k, v);
    }
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);

    if (xhr.upload && typeof onProgress === 'function') {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }

    xhr.onload = () => {
      const data = parseXhrJson(xhr.responseText || '');
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        data: data as NcEdtechMediaUploadResult,
      });
    };
    xhr.onerror = () => {
      reject(new Error('Network error while uploading media. Please check your connection and retry.'));
    };
    xhr.onabort = () => {
      reject(new Error('Upload was cancelled.'));
    };
    xhr.send(form);
  });
}

export function ncStreamDirectUpload(
  site: NcSiteRef | null,
  payload: { course_id: string; name?: string; max_duration_seconds?: number },
) {
  return ncRequest<NcStreamDirectUploadResult>('/api/nc/v1/admin/stream/direct-upload', {
    method: 'POST',
    site,
    body: payload,
  });
}

export function ncCreateLiveRoom(
  site: NcSiteRef | null,
  payload: {
    title?: string;
    duration_mins?: number;
    course_id?: string;
    live_class_id?: string;
    defer_billing?: boolean;
    billing_mode?: 'actual' | 'upfront_capped';
  },
) {
  return ncRequest<{
    ok?: boolean;
    configured?: boolean;
    private_room?: boolean;
    state?: string;
    code?: string;
    brand_unique_code?: string;
    missing_env?: string[];
    upstream_status?: number;
    upstream_code?: string | number;
    meeting_id?: string;
    join_url?: string;
    live_class_id?: string;
    message?: string;
    live_total?: number;
    live_used?: number;
    live_remaining?: number;
    live_trial_granted?: boolean;
    live_trial_total?: number;
    quota?: NcEdtechQuota;
  }>('/api/nc/v1/admin/live/room', {
    method: 'POST',
    site,
    body: payload,
  });
}

export function ncMintLiveJoinLink(
  site: NcSiteRef | null,
  payload: {
    course_id: string;
    live_class_id?: string;
    meeting_id?: string;
    role?: 'host' | 'speaker' | 'listener';
    name?: string;
    email?: string;
    ttl_minutes?: number;
  },
) {
  return ncRequest<{
    ok?: boolean;
    join_url?: string;
    token?: string;
    expires_at?: number;
    ttl_minutes?: number;
    meeting_id?: string;
    message?: string;
    error?: string;
  }>('/api/nc/v1/admin/live/teacher-link', {
    method: 'POST',
    site,
    body: payload,
  });
}

export function ncGetEdtechQuota(site: NcSiteRef | null) {
  return ncRequest<{ ok?: boolean; brand_unique_code?: string; kv_key?: string; quota?: NcEdtechQuota; integrations?: Record<string, any>; message?: string }>(
    '/api/nc/v1/admin/edtech/quota',
    { method: 'GET', site },
  );
}

export interface NcExamWalletLedgerEntry {
  id: string;
  kind: string;
  exam_type: string;
  course_id?: string;
  exam_id?: string;
  pages?: number;
  rate_usd?: number;
  amount_usd: number;
  balance_after_usd: number;
  note?: string;
  created_at: string;
}

export interface NcExamWallet {
  brand_unique_code?: string;
  month: string;
  balance_usd: number;
  balance_display: number;
  free_quota: number;
  free_used: number;
  free_remaining: number;
  rates: {
    mcqFreeExamsPerMonth: number;
    mcqExtraExamUsd: number;
    omrPerPageUsd: number;
    cqPerPageUsd: number;
  };
  ledger: NcExamWalletLedgerEntry[];
  updated_at?: string;
}

export function ncGetExamWallet(site: NcSiteRef | null) {
  return ncRequest<{ ok?: boolean; message?: string } & Partial<NcExamWallet>>(
    '/api/nc/v1/admin/edtech/exam-wallet',
    { method: 'GET', site },
  );
}

export function ncDeleteEdtechMedia(
  site: NcSiteRef | null,
  key: string,
  skipCourseId?: string,
) {
  const params = new URLSearchParams({ key });
  if (skipCourseId) params.set('skip_course_id', skipCourseId);
  return ncRequest<{ ok?: boolean; deleted?: boolean; skipped?: boolean; freed_bytes?: number; quota?: NcEdtechQuota; message?: string }>(
    `/api/nc/v1/admin/edtech/media?${params.toString()}`,
    { method: 'DELETE', site },
  );
}

export function ncPresignEdtechR2Upload(
  site: NcSiteRef | null,
  payload: { course_id: string; lesson_id?: string; filename: string; content_type: string; file_size: number },
) {
  return ncRequest<{
    ok?: boolean;
    configured?: boolean;
    error?: string;
    missing_env?: string[];
    worker_proxy_max_bytes?: number;
    key?: string;
    upload_url?: string;
    content_type?: string;
    expires_in?: number;
    quota?: NcEdtechQuota;
    message?: string;
  }>('/api/nc/v1/admin/edtech/r2-presign', {
    method: 'POST',
    site,
    body: payload,
  });
}

export function ncUploadToPresignedPut(
  uploadUrl: string,
  file: File,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<{ ok: boolean; status: number; message?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    if (contentType) xhr.setRequestHeader('Content-Type', contentType);
    if (xhr.upload && typeof onProgress === 'function') {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve({ ok: true, status: xhr.status });
      } else {
        resolve({ ok: false, status: xhr.status, message: `Direct R2 upload failed (HTTP ${xhr.status}).` });
      }
    };
    xhr.onerror = () => reject(new Error('Network error during direct R2 upload (check bucket CORS settings).'));
    xhr.send(file);
  });
}

export function ncUploadToDirectUrl(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{ ok: boolean; status: number; message?: string }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    if (xhr.upload && typeof onProgress === 'function') {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ ok: true, status: xhr.status });
        return;
      }
      const data = parseXhrJson(xhr.responseText || '');
      resolve({
        ok: false,
        status: xhr.status,
        message: data?.errors?.[0]?.message || data?.message || `Upload failed (HTTP ${xhr.status}).`,
      });
    };
    xhr.onerror = () => {
      reject(new Error('Network error while uploading video to Adaptive Streaming.'));
    };
    xhr.onabort = () => {
      reject(new Error('Video upload was cancelled.'));
    };
    xhr.send(form);
  });
}

export async function ncFetchCourseMediaUrl(
  site: NcSiteRef | null,
  courseId: string,
  key: string,
): Promise<string | null> {
  if (!courseId || !key) return null;
  const token = getNcSessionToken();
  const siteHeaders = getNcSiteHeaders(site);
  if (!siteHeaders['x-brand-code'] && !siteHeaders['x-site-host']) return null;
  const headers: Record<string, string> = {
    'x-requested-with': 'sa-section',
    ...siteHeaders,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const response = await fetch(
      `/api/site/read/nc-admin/account/course/${encodeURIComponent(courseId)}/media?key=${encodeURIComponent(key)}`,
      { method: 'GET', headers, credentials: 'same-origin' },
    );
    if (!response.ok) return null;
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export interface NcAdminReviewItem {
  id: string;
  brand_code: string;
  target_type: 'post' | 'course' | 'page';
  target_id: string;
  reviewer_name: string;
  invoice_id: string;
  rating: number;
  comment: string;
  status: 'approved' | 'pending' | 'hidden';
  verified_purchase?: boolean;
  target_title?: string;
  target_reviews_enabled?: boolean;
  created_at: string;
  updated_at?: string;
}

export interface NcReviewTargetSummary {
  target_type: 'post' | 'course' | 'page';
  target_id: string;
  title: string;
  reviews_enabled: boolean;
  count: number;
}

export interface NcReviewSubscriptionInfo {
  service_id: string;
  active: boolean;
  state: string;
  reason?: string;
  days_left?: number | null;
  expires_at?: string | null;
  price_bdt?: number;
  price_usd?: number;
}

export function ncListReviews(
  site: NcSiteRef | null,
  params?: { status?: string; target_type?: string; target_id?: string },
) {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.target_type) qs.set('target_type', params.target_type);
  if (params?.target_id) qs.set('target_id', params.target_id);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return ncRequest<{
    ok: boolean;
    moderation?: 'auto' | 'approve_first';
    counts?: { total: number; approved: number; pending: number; hidden: number };
    targets?: NcReviewTargetSummary[];
    subscription?: NcReviewSubscriptionInfo;
    reviews?: NcAdminReviewItem[];
    message?: string;
  }>(`/api/nc/v1/admin/reviews${query}`, { method: 'GET', site });
}

export function ncModerateReview(
  site: NcSiteRef | null,
  payload: { id?: string; action?: 'approve' | 'hide' | 'pending' | 'delete'; moderation?: 'auto' | 'approve_first' },
) {
  return ncRequest<{
    ok: boolean;
    action?: string;
    moderation?: 'auto' | 'approve_first';
    review?: NcAdminReviewItem;
    deleted?: string;
    message?: string;
  }>('/api/nc/v1/admin/reviews/moderate', { method: 'POST', site, body: payload });
}

export function ncDeleteReview(site: NcSiteRef | null, reviewId: string) {
  return ncRequest<{ ok: boolean; deleted?: string; message?: string }>(
    `/api/nc/v1/admin/reviews/${encodeURIComponent(reviewId)}`,
    { method: 'DELETE', site },
  );
}

// ---------- Per-course Group Chat (teacher controls + live room) ----------

export interface NcCourseChatSettings {
  enabled: boolean;
  students_can_chat: boolean;
  pinned_notice: string;
  group_name: string;
  updated_at?: string;
}

export interface NcCourseChatComment {
  id: string;
  post_id: string;
  sender_role: 'teacher' | 'student';
  user_key?: string;
  display_name: string;
  avatar_url?: string;
  text: string;
  created_at: string;
}

export interface NcCourseChatReactionCounts {
  like: number;
  love: number;
}

export interface NcCourseChatProfile {
  display_name: string;
  avatar_url: string;
}

export interface NcCourseChatMessage {
  id: string;
  sender_role: 'teacher' | 'student';
  user_key?: string;
  display_name: string;
  avatar_url?: string;
  text: string;
  is_notice?: boolean;
  reaction_counts?: NcCourseChatReactionCounts;
  my_reaction?: 'like' | 'love' | '';
  comments?: NcCourseChatComment[];
  created_at: string;
}

export interface NcCourseChatMutedUser {
  user_key: string;
  display_name: string;
  muted_at?: string;
}

export interface NcCourseChatState {
  ok: boolean;
  course_id?: string;
  role?: 'teacher' | 'student';
  settings?: NcCourseChatSettings;
  is_muted?: boolean;
  my_profile?: NcCourseChatProfile | null;
  messages?: NcCourseChatMessage[];
  muted_users?: NcCourseChatMutedUser[];
  code?: string;
  message?: string;
}

export function ncGetCourseChat(site: NcSiteRef | null, courseId: string) {
  return ncRequest<NcCourseChatState>(
    `/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}/chat`,
    { method: 'GET', site },
  );
}

export function ncSaveCourseChatSettings(
  site: NcSiteRef | null,
  courseId: string,
  settings: Partial<Pick<NcCourseChatSettings, 'enabled' | 'students_can_chat' | 'pinned_notice' | 'group_name'>>,
) {
  return ncRequest<{ ok: boolean; settings?: NcCourseChatSettings; code?: string; message?: string }>(
    `/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}/chat`,
    { method: 'POST', site, body: { action: 'settings', ...settings } },
  );
}

export function ncCourseChatAction(
  site: NcSiteRef | null,
  courseId: string,
  payload:
    | { action: 'send_message'; text: string; display_name?: string; avatar_url?: string; is_notice?: boolean }
    | { action: 'update_profile'; display_name: string; avatar_url?: string }
    | { action: 'react'; post_id: string; reaction: 'like' | 'love' | '' }
    | { action: 'add_comment'; post_id: string; text: string; display_name?: string; avatar_url?: string }
    | { action: 'delete_comment'; post_id: string; comment_id: string }
    | { action: 'delete_message'; message_id: string }
    | { action: 'mute_user'; user_key: string; display_name?: string }
    | { action: 'unmute_user'; user_key: string },
) {
  return ncRequest<{
    ok: boolean;
    message?: NcCourseChatMessage | string;
    comment?: NcCourseChatComment;
    profile?: NcCourseChatProfile;
    post_id?: string;
    comment_id?: string;
    reaction_counts?: NcCourseChatReactionCounts;
    my_reaction?: 'like' | 'love' | '';
    deleted_id?: string;
    muted_users?: NcCourseChatMutedUser[];
    code?: string;
  }>(
    `/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}/chat`,
    { method: 'POST', site, body: payload },
  );
}

export function ncBuildCourseChatWsUrl(
  site: NcSiteRef | null,
  courseId: string,
  displayName = '',
  avatarUrl = '',
): string {
  if (!MIDDLE_WORKER_URL || !courseId) return '';
  const wsBase = MIDDLE_WORKER_URL.replace(/^http/i, 'ws');
  const qs = new URLSearchParams();
  const brandCode = String(site?.brand_unique_code || '').trim();
  if (BRAND_CODE_RE.test(brandCode)) qs.set('brand', brandCode);
  const token = getNcSessionToken();
  if (token) qs.set('token', token);
  if (displayName.trim()) qs.set('display_name', displayName.trim().slice(0, 40));
  if (avatarUrl.trim() && /^https:\/\//i.test(avatarUrl.trim())) qs.set('avatar_url', avatarUrl.trim().slice(0, 500));
  return `${wsBase}/api/nc/v1/admin/courses/${encodeURIComponent(courseId)}/chat/ws?${qs.toString()}`;
}

export default {
  getNcSessionToken,
  getNcSiteHeaders,
  ncIsSiteConfigured,
  ncCreateSite,
  ncGetSite,
  ncRedeploySite,
  ncListPosts,
  ncPublishPost,
  ncDeletePost,
  ncReorderPosts,
  ncSaveCategories,
  ncSaveDesign,
  ncUploadFile,
  ncUploadPromoVideo,
  ncListCourses,
  ncSaveCourse,
  ncDeleteCourse,
  ncImportCourseContent,
  ncGetCourseChat,
  ncSaveCourseChatSettings,
  ncCourseChatAction,
  ncBuildCourseChatWsUrl,
  ncListExams,
  ncSaveExam,
  ncDeleteExam,
  ncListReviews,
  ncModerateReview,
  ncDeleteReview,
  ncUploadEdtechMedia,
  ncDeleteEdtechMedia,
  ncMintLiveJoinLink,
  ncGetEdtechQuota,
  ncGetExamWallet,
  ncStreamDirectUpload,
  ncUploadToDirectUrl,
  ncFetchCourseMediaUrl,
  ncListCoupons,
  ncSaveCoupon,
  ncCourierStatus,
  ncSaveCourierConfig,
  ncSendToCourier,
};


