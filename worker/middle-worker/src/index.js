// KV + R2 only Middle Worker for the No-Code Website Builder (zero SQL / zero Hyperdrive).
//
// Storage split
// -------------
// NC_POOL_STATE_KV  (middle-worker only) -> site records, per-account serials/counters, site lists
// BRAND_KV                                -> posts only: posts_index:{brand} + post:{brand}:{slug}
// SOCIAL_AGENT_WEBSITE_SERVICE_KV         -> hostname -> { brand_unique_code, status: "on"|"off" }
// SITE_ASSETS (R2)                        -> uploaded media
//
// Worker pool
// -----------
// Account 1 keeps 50 Workers reserved, so the first No-Code site gets serial 51 and each new
// site adds one (51, 52, ... 500). When an account's serial range is exhausted the next
// configured account (CF_ACCOUNT_2_ID + CF_ACCOUNT_2_TOKEN, then CF_ACCOUNT_3_*) is used.
// Cross-account Worker Routes do not work, so a site's free-subdomain route is always created
// in the zone of the account that owns the Worker (CF_ACCOUNT_N_ZONE_ID).
//
// Auth: the only secret used for user sessions is JWT_Secret (same value as authworker).
// JWT_Secret is never embedded into a Client Worker. Cache purges use each Worker's own
// WORKER_API_KEY.

import {
  DEFAULT_DESIGN,
  sanitizeDesign,
  sanitizeCategories,
  buildClientWorkerSource,
} from './clientTemplate.js';
import { resolveAlertTarget, sendTelegramAlert } from '../../shared/alertTarget.js';
import { generateWebAgentProxySecret } from '../../shared/webAgentKey.js';
import {
  readExamWalletState,
  creditExamWallet,
  refundExamWallet,
  chargeOnlineMcqCreation,
  countSubmissionPages,
  chargeOfflineSubmission,
  sanitizeCourseDeliverables,
  issueCourseTelegramInvite,
  isStrictHttpsUrl,
} from '../../shared/edtechBilling.js';
import {
  COURSE_CHAT_DISABLED_MESSAGE,
  courseChatDoName,
  hashCourseChatUserKey,
} from './courseChat.js';
import {
  addQuotaUsage,
  addR2Bytes,
  applyLessonProgressUpdate,
  applyLiveAttendanceEvent,
  applyLiveTrialGrant,
  applyRecordingToCourse,
  applyRoomChatMessage,
  applyRoomEvent,
  applyRoomHandEvent,
  applyRoomHostModeration,
  applyRoomLayout,
  applyRoomPermissions,
  buildCourseAnalyticsSummary,
  buildRealtimeKitParticipantRequest,
  buildRealtimeKitRoomRequest,
  buildStreamDirectUploadRequest,
  buildTeacherJoinClaims,
  bytesToGb,
  CALL_RETRY_POLICY,
  checkSitePaymentGate,
  courseReferencesMediaKey,
  creditQuota,
  EDTECH_MEDIA_PRESET,
  emptyLiveAttendance,
  emptyRoomState,
  emptyStudentCourseProgress,
  ENROLLMENT_MAX_LIST,
  formatRealtimeKitError,
  importCurriculumFromCourse,
  integrationState,
  isStreamSigningConfigured,
  LINE_BUSY_MESSAGE,
  listenerQueuePosition,
  liveAttendanceSummary,
  mintStreamPlaybackToken,
  normalizeCurriculum,
  normalizeEdtechQuota,
  normalizeLessonId,
  normalizeLiveClassId,
  normalizeRoomLayout,
  normalizeRoomPermissions,
  normalizeStudentId,
  normalizeTeacherJoinRole,
  normalizeTopupPackages,
  quotaView,
  r2DirectUploadMissingEnv,
  readEdtechStreamEnabled,
  recordingIsReady,
  recordingSignatureText,
  reorderCurriculum,
  resolveRealtimeKitPreset,
  resolveR2PlanBytesFromServices,
  roomEventSignatureText,
  roomPresenceView,
  sanitizeClassroomJoinError,
  sanitizeLiveChatList,
  sanitizeLiveDisplayName,
  signTeacherJoinToken,
  speakerQueueFullMessage,
  subtractR2Bytes,
  teacherJoinUrl,
  validateLiveDisplayName,
  verifyTeacherJoinToken,
  withCallRetry,
} from './edtech.js';
import {
  classroomHtmlResponse,
  renderLiveClassroomErrorPage,
  renderLiveClassroomPage,
} from './liveClassroomPage.js';
import {
  DEFAULT_VARIANT_DELIVERY_ZONES,
  formatOrderItemsNote,
  normalizeVariantConfig,
  sanitizeStoredOrderItems,
} from '../../shared/productVariants.js';
import {
  applyStockDecrement,
  authenticityView,
  flagOn,
  inventoryItems,
  inventorySignatureText,
  lowStockState,
  normalizeAuthenticityType,
  normalizeLowStockThreshold,
  normalizeStock,
  stockBlocksCheckout,
  stockView,
} from '../../shared/inventory.js';
import {
  buildCreateCustomHostnameRequest,
  buildDeleteCustomHostnameRequest,
  buildLookupCustomHostnameRequest,
  customHostnameOrigin,
  normalizeHostname as normalizeCustomHostname,
  summarizeCustomHostname,
} from './custom-hostname.js';
import {
  bookCourier,
  courierKey,
  courierStatusView,
  courierSwitchOn,
  normalizeCourierConfig,
  shouldAutoBook,
  verifyCourierAuto,
} from './courier.js';
import { currentTimestamp, hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { couponKey, normalizeCouponCode, normalizeCouponRecord } from '../../shared/coupons.js';
import { withSecretCompat } from '../../shared/secretCompat.js';
import { isNonShippableOrder } from '../../shared/canonicalSchema.js';
import { isStrictPhysicalOrder } from '../../shared/courierAuto.js';
import { checkServiceActive } from '../../shared/serviceAccess.js';
import {
  applyExamReportReview,
  buildAnalytics,
  buildAnswerSheetJson,
  buildCourseLeaderboard,
  buildExamEvalJob,
  buildRanking,
  canAccessOfflineExamPdf,
  evaluatePassStatus,
  examQueueFor,
  examReportIndexKey,
  examReportKey,
  examTypeLabel,
  finalExamMark,
  findExamGroup,
  gradeMcq,
  isExamFieldReleased,
  isMcqExam,
  normalizeCourseExams,
  normalizeExamReport,
  normalizeExamType,
  sanitizeLeaderboardForStudent,
  sanitizeMcqGradeForRelease,
  teacherScopeLookupKeys,
} from './exam.js';
import { readExamResults, upsertExamResult } from './exam-results.js';
import { handleExamEvalQueue } from './exam-queue.js';
// NOTE: the ExamSessionObject Durable Object is exported by `src/worker-entry.js`, so this
// router stays importable from plain `node --test` (no `cloudflare:workers` import).

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]?$/;
const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/;
const ZONE_ID_RE = /^[a-f0-9]{32}$/i;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const JWT_ISSUER = 'social-agent';
const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
// Exam question papers / handwritten answer scans (metadata only for now, see EDTECH_EXAM_PLAN.md).
const PDF_UPLOAD_TYPES = { 'application/pdf': 'pdf' };
const PDF_MAX_BYTES = 10 * 1024 * 1024;
const PUBLIC_VIDEO_UPLOAD_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const PUBLIC_VIDEO_MAX_BYTES = 25 * 1024 * 1024; // 25 MB cap for public post promo videos
const PUBLIC_VIDEO_FILE_RE = /^[a-zA-Z0-9_-]+\.(?:mp4|webm)$/i;

// 50 Workers are reserved on Account 1, so the first No-Code site serial is 51.
export const FIRST_SITE_SERIAL = 51;
export const DEFAULT_ACCOUNT_LIMIT = 500;

const poolKeys = {
  counters: 'nc:pool:counters',
  sites: 'nc:pool:sites',
  index: 'nc:pool:index',
  site: (brand) => `nc:pool:site:${brand}`,
  owner: (email) => `nc:pool:owner:${email}`,
  hostname: (host) => `nc:pool:hostname:${host}`,
};

// ---------- Site types ----------
// "ecommerce" -> /account dashboard shows the fixed buttons Orders + Access.
// "edtech"    -> /account dashboard shows Orders, Access, Classes, Live Class, Exams, Results
//                and the public site gets a Products/Shop button for product posts.
export const SITE_TYPES = Object.freeze(['ecommerce', 'edtech']);
export const DEFAULT_SITE_TYPE = 'ecommerce';

export const ACCOUNT_MENU = Object.freeze({
  ecommerce: Object.freeze([
    Object.freeze({ id: 'orders', label: 'Orders', href: '/account/orders' }),
    Object.freeze({ id: 'access', label: 'Access', href: '/account/access' }),
  ]),
  edtech: Object.freeze([
    Object.freeze({ id: 'orders', label: 'Orders', href: '/account/orders' }),
    Object.freeze({ id: 'access', label: 'Access', href: '/account/access' }),
    Object.freeze({ id: 'classes', label: 'Classes', href: '/account/classes' }),
    Object.freeze({ id: 'live', label: 'Live Class', href: '/account/live-class' }),
    Object.freeze({ id: 'exams', label: 'Exams', href: '/account/exams' }),
    Object.freeze({ id: 'results', label: 'Results', href: '/account/results' }),
  ]),
});

export function normalizeSiteType(value) {
  const type = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return SITE_TYPES.includes(type) ? type : '';
}

export function accountMenuFor(siteType) {
  return ACCOUNT_MENU[normalizeSiteType(siteType) || DEFAULT_SITE_TYPE];
}

// KV layout (hostname is never used as a key, only brand_unique_code):
//   posts_cats:{brand}                       -> ['general', 'classes', ...]
//   posts_index:{brand}:{category_slug}      -> [{ slug, title, serial, thumb_url, type, price, isHidden, course_id }]
//   post:{brand}:{category_slug}:{post_slug} -> full post + seoTitle/seoDescription/seoKeywords/og_image/...
const postKeys = {
  categories: (brand) => `posts_cats:${brand}`,
  index: (brand, category) => `posts_index:${brand}:${category}`,
  post: (brand, category, slug) => `post:${brand}:${category}:${slug}`,
  // Pre-category-slug layout, read-only fallback so already published posts keep rendering.
  legacyIndex: (brand) => `posts_index:${brand}`,
  legacyPost: (brand, slug) => `post:${brand}:${slug}`,
};

// EdTech course access pages: one record per course_id, auto-created from a course post.
const courseKeys = {
  index: (brand) => `courses_index:${brand}`,
  course: (brand, courseId) => `course:${brand}:${courseId}`,
};

// Owner-granted access (manual payment / admin grant). Marketplace-driven access lives in the
// authworker NoCodeAuthObject access_list; this KV grant is the second, independent source.
const accessKeys = {
  grant: (brand, email, courseId) => `access:${brand}:${normalizeEmail(email)}:${courseId}`,
};

// ---------- CORS / JSON ----------

function getCorsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = new Set();
  if (typeof env.ALLOWED_ORIGINS === 'string') {
    for (const raw of env.ALLOWED_ORIGINS.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try { allowed.add(new URL(candidate).origin); } catch { /* ignore malformed entry */ }
    }
  }
  try { allowed.add(new URL(request.url).origin); } catch { /* ignore invalid request URL */ }
  if (allowed.has(origin)) {
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization,content-type,x-requested-with,x-brand-code,x-site-host,x-worker-key',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      vary: 'Origin',
    };
  }
  return {};
}

function json(data, status = 200, request = null, env = null, extraHeaders = {}) {
  const cors = request && env ? getCorsHeaders(request, env) : {};
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...cors,
      ...extraHeaders,
    },
  });
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  return timingSafeEqualBytes(enc.encode(a), enc.encode(b));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return bytesToHex(new Uint8Array(digest));
}

function randomSecret(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const MAX_SAFE_URL_LENGTH = 2048;

function safeHttpsUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.slice(0, MAX_SAFE_URL_LENGTH);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, MAX_SAFE_URL_LENGTH);
  } catch {
    return '';
  }
  return '';
}

// ---------- KV helpers ----------

function poolKv(env) {
  if (!env.NC_POOL_STATE_KV) throw new Error('NC_POOL_STATE_KV binding is not configured.');
  return env.NC_POOL_STATE_KV;
}

function brandKv(env) {
  if (!env.BRAND_KV) throw new Error('BRAND_KV binding is not configured.');
  return env.BRAND_KV;
}

async function readJsonKv(kv, key, fallback) {
  const raw = await kv.get(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

async function writeJsonKv(kv, key, value) {
  await kv.put(key, JSON.stringify(value));
}

function readPool(env, key, fallback) {
  return readJsonKv(poolKv(env), key, fallback);
}

function writePool(env, key, value) {
  return writeJsonKv(poolKv(env), key, value);
}

function readBrandKv(env, key, fallback) {
  return readJsonKv(brandKv(env), key, fallback);
}

function writeBrandKv(env, key, value) {
  return writeJsonKv(brandKv(env), key, value);
}

// ---------- SOCIAL_AGENT_WEBSITE_SERVICE_KV (hostname registry) ----------
// Shared with the mother-site website service: key = hostname, value = JSON with
// brand_unique_code + status. Existing unknown fields are preserved on update.

export async function upsertServiceHost(env, {
  hostname,
  brandCode,
  status,
  siteUrl,
  customHostnameId,
  hostnameStatus,
  sslStatus,
  origin,
  mode,
  siteMode,
  clientWorkerUrl,
  originUrl,
  subdomain,
  customDomain,
  workerName,
  siteId,
  cacheVersion,
} = {}) {
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeHostname(hostname);
  if (!kv || !host || !BRAND_CODE_RE.test(String(brandCode || ''))) return false;

  let existing = null;
  const raw = await kv.get(host);
  if (raw) {
    try { existing = JSON.parse(raw); } catch { existing = null; }
  }
  const base = existing && typeof existing === 'object' ? existing : {};
  const record = {
    ...base,
    hostname: host,
    brand_unique_code: brandCode,
    status: status === 'off' ? 'off' : 'on',
    site_url: siteUrl || base.site_url || '',
    updated_at: new Date().toISOString(),
  };
  if (customHostnameId !== undefined) record.custom_hostname_id = String(customHostnameId || '');
  if (hostnameStatus !== undefined) record.hostname_status = String(hostnameStatus || '');
  if (sslStatus !== undefined) record.ssl_status = String(sslStatus || '');
  if (origin !== undefined) record.origin = String(origin || '');
  if (mode !== undefined && mode) record.mode = String(mode);
  if (siteMode !== undefined && siteMode) record.site_mode = String(siteMode);
  if (workerName !== undefined && workerName) record.worker_name = String(workerName);
  if (siteId !== undefined && siteId) record.site_id = String(siteId);
  if (clientWorkerUrl !== undefined) {
    if (clientWorkerUrl) record.client_worker_url = String(clientWorkerUrl);
    else delete record.client_worker_url;
  }
  if (originUrl !== undefined) {
    const cleanOrigin = String(originUrl || '').trim();
    if (cleanOrigin) record.origin_url = cleanOrigin;
    else delete record.origin_url;
  }
  if (cacheVersion !== undefined) {
    record.cache_version = Math.max(0, Number(cacheVersion) || 0);
  }
  if (subdomain !== undefined) record.subdomain = normalizeHostname(subdomain) || '';
  if (customDomain !== undefined) {
    const cleanCustom = normalizeHostname(customDomain);
    record.custom_domain = cleanCustom || normalizeHostname(base.custom_domain || '') || '';
  }
  await kv.put(host, JSON.stringify(record));
  if (record.mode === 'nocode' && record.client_worker_url) {
    const hostApex = host.startsWith('www.') && host.slice(4).includes('.') ? host.slice(4) : host;
    const isCustomDomain = !hostApex.endsWith('.socialagent.site') && hostApex !== 'socialagent.site';
    const variants = isCustomDomain
      ? [...new Set([host, hostApex, hostApex.includes('.') ? `www.${hostApex}` : ''].filter(Boolean))]
      : [host];
    const writes = [];
    for (const variant of variants) {
      const variantRecord = variant === host
        ? record
        : { ...record, hostname: variant, custom_domain: record.custom_domain || hostApex };
      if (variant !== host) {
        writes.push(kv.put(variant, JSON.stringify(variantRecord)).catch(() => {}));
      }
      writes.push(kv.put(`host:${variant}`, JSON.stringify(variantRecord)).catch(() => {}));
      if (isCustomDomain) {
        writes.push(kv.put(`section:site:hostname:${variant}`, JSON.stringify(variantRecord)).catch(() => {}));
      }
    }
    if (brandCode && BRAND_CODE_RE.test(String(brandCode))) {
      const brandKey = `section:site:brand:${brandCode}`;
      let existingBrand = {};
      try {
        const rawBrand = await kv.get(brandKey);
        if (rawBrand) {
          const parsedBrand = JSON.parse(rawBrand);
          if (parsedBrand && typeof parsedBrand === 'object') existingBrand = parsedBrand;
        }
      } catch {
        existingBrand = {};
      }
      const brandRecord = {
        ...existingBrand,
        brand_unique_code: brandCode,
        mode: 'nocode',
        site_mode: 'nocode',
        status: record.status,
        client_worker_url: record.client_worker_url,
        ...(record.subdomain ? { subdomain: record.subdomain } : {}),
        ...(record.custom_domain ? { custom_domain: record.custom_domain } : {}),
        ...(record.worker_name ? { worker_name: record.worker_name } : {}),
        ...(record.site_id ? { site_id: record.site_id } : {}),
        updated_at: record.updated_at,
      };
      writes.push(kv.put(brandKey, JSON.stringify(brandRecord)).catch(() => {}));
    }
    await Promise.all(writes);
  }
  return true;
}

function normalizeWorkersDevSubdomain(value) {
  let clean = String(value || '').trim().toLowerCase();
  if (!clean) return '';
  clean = clean.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (clean.endsWith('.workers.dev')) {
    clean = clean.slice(0, -'.workers.dev'.length);
  }
  clean = clean.replace(/\.+$/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(clean) ? clean : '';
}

function isSelfLoopWorkerUrl(candidateUrl, hostsToAvoid = []) {
  const raw = String(candidateUrl || '').trim();
  if (!raw) return true;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return true;
  const targetHost = normalizeHostname(parsed.hostname);
  if (!targetHost) return true;
  const blocked = new Set(
    (Array.isArray(hostsToAvoid) ? hostsToAvoid : [hostsToAvoid])
      .map((item) => normalizeHostname(item))
      .filter(Boolean),
  );
  return blocked.has(targetHost);
}

function collectSitePublicHosts(siteRecord, extraHosts = []) {
  const customList = Array.isArray(siteRecord?.custom_domains)
    ? siteRecord.custom_domains.map((item) => (typeof item === 'string' ? item : item?.hostname))
    : [];
  return [...new Set([
    siteRecord?.subdomain,
    siteRecord?.site_url,
    ...customList,
    ...extraHosts,
  ].map((item) => normalizeHostname(item)).filter(Boolean))];
}

function resolveNoCodeClientWorkerUrl(env, account, siteRecord, fallbackHost = '', workersDevSubdomain = '') {
  const hostsToAvoid = collectSitePublicHosts(siteRecord, [fallbackHost]);
  const existingUrl = String(siteRecord?.client_worker_url || siteRecord?.worker_url || '').trim();
  if (existingUrl && !isSelfLoopWorkerUrl(existingUrl, hostsToAvoid)) {
    try {
      return new URL(existingUrl).origin;
    } catch {
      // fall through to workers.dev resolution
    }
  }
  const devSub = normalizeWorkersDevSubdomain(
    workersDevSubdomain || account?.workersDomain || env?.CF_WORKERS_DEV_SUBDOMAIN || '',
  );
  const workerName = String(siteRecord?.worker_name || '').trim().toLowerCase();
  if (devSub && workerName) {
    const candidate = `https://${workerName}.${devSub}.workers.dev`;
    if (!isSelfLoopWorkerUrl(candidate, hostsToAvoid)) return candidate;
  }
  // NEVER fall back to https://{subdomain}.socialagent.site (causes 100:: self-loop / HTTP 522).
  return '';
}

async function lookupAccountWorkersDevSubdomain(account, env) {
  const configured = normalizeWorkersDevSubdomain(
    account?.workersDomain || env?.CF_WORKERS_DEV_SUBDOMAIN || '',
  );
  if (configured) return configured;
  if (!account?.apiToken || !account?.accountId) return '';
  try {
    const result = await cfRequest(
      account.apiToken,
      `/accounts/${encodeURIComponent(account.accountId)}/workers/subdomain`,
      { method: 'GET' },
    );
    return normalizeWorkersDevSubdomain(result?.subdomain || '');
  } catch {
    return '';
  }
}

async function enableWorkerWorkersDevRoute({ cfToken, accountId, workerName }) {
  if (!cfToken || !accountId || !workerName) return false;
  try {
    await cfRequest(
      cfToken,
      `/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(workerName)}/subdomain`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
    );
    return true;
  } catch {
    return false;
  }
}

async function refreshNoCodeSubdomainRegistry(env, {
  hostname,
  brandCode,
  status = 'on',
  siteUrl = '',
  clientWorkerUrl = '',
  siteType = '',
  siteName = '',
  customDomain = '',
} = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeHostname(hostname);
  if (!kv || !host || !BRAND_CODE_RE.test(String(brandCode || ''))) return false;
  const resolvedSiteUrl = siteUrl || `https://${host}`;

  // Keep the internal subdomain lookup key aligned with the bare gateway key.
  const subKey = `section:site:subdomain:${host}`;
  let existingSub = null;
  const rawSub = await kv.get(subKey);
  if (rawSub) {
    try { existingSub = JSON.parse(rawSub); } catch { existingSub = null; }
  }
  const subBase = existingSub && typeof existingSub === 'object' ? existingSub : {};
  const resolvedCustomDomain = normalizeHostname(customDomain) || normalizeHostname(subBase.custom_domain || '') || '';
  const hostsToAvoid = [host, resolvedCustomDomain].filter(Boolean);
  const candidateWorkerUrl = String(clientWorkerUrl || '').trim();
  const existingSubWorkerUrl = String(subBase.client_worker_url || '').trim();
  const resolvedWorkerUrl = !isSelfLoopWorkerUrl(candidateWorkerUrl, hostsToAvoid)
    ? new URL(candidateWorkerUrl).origin
    : (!isSelfLoopWorkerUrl(existingSubWorkerUrl, hostsToAvoid) ? new URL(existingSubWorkerUrl).origin : '');

  await upsertServiceHost(env, {
    hostname: host,
    brandCode,
    status: status === 'off' ? 'off' : 'on',
    siteUrl: resolvedSiteUrl,
    mode: 'nocode',
    siteMode: 'nocode',
    subdomain: host,
    customDomain: resolvedCustomDomain,
    // Explicitly clear poisoned self-looping values if no distinct worker URL is available.
    clientWorkerUrl: resolvedWorkerUrl,
  });

  const subRecord = {
    ...subBase,
    hostname: host,
    subdomain: host,
    custom_domain: resolvedCustomDomain,
    brand_unique_code: brandCode,
    status: status === 'off' ? 'off' : 'on',
    mode: 'nocode',
    site_mode: 'nocode',
    site_url: resolvedSiteUrl,
    updated_at: new Date().toISOString(),
  };
  if (resolvedWorkerUrl) subRecord.client_worker_url = resolvedWorkerUrl;
  else delete subRecord.client_worker_url;
  if (siteType && !subRecord.site_type) subRecord.site_type = siteType;
  if (siteName && !subRecord.site_name) subRecord.site_name = siteName;
  await kv.put(subKey, JSON.stringify(subRecord));
  if (brandCode && BRAND_CODE_RE.test(String(brandCode))) {
    const brandKey = `section:site:brand:${brandCode}`;
    let existingBrand = {};
    try {
      const rawBrand = await kv.get(brandKey);
      if (rawBrand) {
        const parsedBrand = JSON.parse(rawBrand);
        if (parsedBrand && typeof parsedBrand === 'object') existingBrand = parsedBrand;
      }
    } catch {
      existingBrand = {};
    }
    const brandRecord = {
      ...existingBrand,
      brand_unique_code: brandCode,
      subdomain: host,
      ...(resolvedCustomDomain ? { custom_domain: resolvedCustomDomain } : {}),
      mode: 'nocode',
      site_mode: 'nocode',
      status: status === 'off' ? 'off' : 'on',
      site_url: resolvedSiteUrl,
      updated_at: new Date().toISOString(),
    };
    if (resolvedWorkerUrl) brandRecord.client_worker_url = resolvedWorkerUrl;
    if (siteType && !brandRecord.site_type) brandRecord.site_type = siteType;
    if (siteName && !brandRecord.site_name) brandRecord.site_name = siteName;
    await kv.put(brandKey, JSON.stringify(brandRecord)).catch(() => {});

    const bKv = brandKv(env);
    if (bKv) {
      for (const bKey of [`brand:${brandCode}`, `site:${brandCode}`]) {
        const rawB = await bKv.get(bKey).catch(() => null);
        if (!rawB && bKey.startsWith('site:')) continue;
        let baseB = {};
        if (rawB) {
          try {
            const parsedB = JSON.parse(rawB);
            if (parsedB && typeof parsedB === 'object') baseB = parsedB;
          } catch {
            baseB = {};
          }
        }
        const nextB = {
          ...baseB,
          brand_unique_code: brandCode,
          subdomain: host,
          ...(resolvedCustomDomain ? { custom_domain: resolvedCustomDomain } : {}),
          mode: 'nocode',
          site_mode: 'nocode',
          status: status === 'off' ? 'off' : 'on',
          site_url: resolvedSiteUrl,
          ...(resolvedWorkerUrl ? { client_worker_url: resolvedWorkerUrl } : {}),
          updated_at: new Date().toISOString(),
        };
        await bKv.put(bKey, JSON.stringify(nextB)).catch(() => {});
      }
    }
  }
  return true;
}

export async function removeServiceHost(env, hostname) {
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeHostname(hostname);
  if (!kv || !host) return false;
  await kv.delete(host);
  return true;
}

export async function readServiceHost(env, hostname) {
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeHostname(hostname);
  if (!kv || !host) return null;
  const raw = await kv.get(host);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        hostname: host,
        brandUniqueCode: String(parsed.brand_unique_code || '').trim(),
        status: String(parsed.status || 'on').trim().toLowerCase() || 'on',
      };
    }
  } catch {
    // legacy bare brand-code value
  }
  return { hostname: host, brandUniqueCode: String(raw).trim(), status: 'on' };
}

// ---------- Account pool & serial allocation ----------

export function getAccountLimit(env) {
  const parsed = Number(env && env.ACCOUNT_WORKER_LIMIT);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_ACCOUNT_LIMIT;
  return Math.min(Math.floor(parsed), DEFAULT_ACCOUNT_LIMIT);
}

// Account 1: 51..500 (the first 50 Workers stay reserved), Account 2: 501..1000, and so on.
export function computeSerialRange(slot, limit = DEFAULT_ACCOUNT_LIMIT) {
  const safeSlot = Math.max(1, Math.floor(Number(slot) || 1));
  const cap = Math.max(1, Math.floor(Number(limit) || DEFAULT_ACCOUNT_LIMIT));
  const end = cap * safeSlot;
  const start = safeSlot === 1 ? Math.min(FIRST_SITE_SERIAL, end) : end - cap + 1;
  return { slot: safeSlot, start, end, capacity: Math.max(0, end - start + 1) };
}

export function allocateSerial({ counters, limit, slots }) {
  const list = Array.isArray(slots) ? slots : [];
  for (const slot of list) {
    const range = computeSerialRange(slot, limit);
    const entry = counters && counters[slot] ? counters[slot] : {};
    const used = Math.max(0, Number(entry.used) || 0);
    if (used < range.capacity) {
      return { slot, serial: range.start + used, used, range };
    }
  }
  return null;
}

export function getConfiguredAccounts(env) {
  const accounts = [];
  for (let slot = 1; slot <= 20; slot += 1) {
    const accountId = String(env[`CF_ACCOUNT_${slot}_ID`] || '').trim();
    const apiToken = String(env[`CF_ACCOUNT_${slot}_TOKEN`] || '').trim();
    if (!ACCOUNT_ID_RE.test(accountId) || apiToken.length < 20) continue;
    const zoneId = slot === 1
      ? String(env.MAIN_ZONE_ID || '').trim()
      : String(env[`CF_ACCOUNT_${slot}_ZONE_ID`] || '').trim();
    const rootDomain = slot === 1
      ? String(env.SITE_ROOT_DOMAIN || '').trim().toLowerCase()
      : String(env[`CF_ACCOUNT_${slot}_ROOT_DOMAIN`] || '').trim().toLowerCase();
    const workersDomain = normalizeWorkersDevSubdomain(
      env[`CF_ACCOUNT_${slot}_WORKERS_DEV_SUBDOMAIN`] || (slot === 1 ? env.CF_WORKERS_DEV_SUBDOMAIN : '') || '',
    );
    accounts.push({ slot, accountId, apiToken, zoneId, rootDomain, workersDomain });
  }
  return accounts;
}

export function findAccountBySlot(env, slot) {
  return getConfiguredAccounts(env).find((account) => String(account.slot) === String(slot)) || null;
}


// ---------- JWT verification (matches authworker HS256 format) ----------

async function importJwtKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('JWT_Secret must be configured with at least 32 characters.');
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
}

function extractBearerOrCookie(request) {
  const auth = request.headers.get('authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return { token, fromCookie: false };
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('session=')) return { token: trimmed.slice('session='.length).trim(), fromCookie: true };
    if (trimmed.startsWith('nc_session=')) return { token: trimmed.slice('nc_session='.length).trim(), fromCookie: true };
  }
  return { token: '', fromCookie: false };
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return false;
  try {
    if (origin === new URL(request.url).origin) return true;
  } catch { /* ignore invalid request URL */ }
  if (typeof env.ALLOWED_ORIGINS === 'string') {
    for (const raw of env.ALLOWED_ORIGINS.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try { if (origin === new URL(candidate).origin) return true; } catch { /* ignore */ }
    }
  }
  return false;
}

export async function authenticateUser(request, env) {
  const { token, fromCookie } = extractBearerOrCookie(request);
  if (!token) return null;
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
  if (fromCookie && isMutation && !isOriginAllowed(request, env) && !request.headers.get('x-requested-with')) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [hSeg, pSeg, sSeg] = parts;
  const hBytes = base64UrlDecodeToBytes(hSeg);
  const pBytes = base64UrlDecodeToBytes(pSeg);
  const sBytes = base64UrlDecodeToBytes(sSeg);
  if (!hBytes || !pBytes || !sBytes) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(hBytes));
    payload = JSON.parse(new TextDecoder().decode(pBytes));
  } catch {
    return null;
  }
  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

  const key = await importJwtKey(env.JWT_Secret);
  const valid = await crypto.subtle.verify('HMAC', key, sBytes, new TextEncoder().encode(`${hSeg}.${pSeg}`));
  if (!valid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload?.iss !== JWT_ISSUER
    || typeof payload?.sub !== 'string'
    || !EMAIL_RE.test(payload.sub)
    || typeof payload?.exp !== 'number'
    || payload.exp <= nowSec
  ) {
    return null;
  }

  return {
    email: normalizeEmail(payload.sub),
    clientId: payload.client_id ? String(payload.client_id) : '',
    brandCode: payload.brand_unique_code ? String(payload.brand_unique_code) : '',
  };
}

// ---------- Worker-to-Worker auth (X-Brand-Code + X-Worker-Key) ----------

export async function authenticateWorker(request, env) {
  const brandCode = String(request.headers.get('x-brand-code') || '').trim();
  const workerKey = String(request.headers.get('x-worker-key') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode) || workerKey.length < 24) return null;

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site?.worker_key_hash) return null;

  const providedHash = await sha256Hex(workerKey);
  if (!timingSafeEqualText(providedHash, site.worker_key_hash)) return null;

  const hostHeader = normalizeHostname(request.headers.get('x-site-host') || '');
  if (hostHeader && HOSTNAME_RE.test(hostHeader)) {
    const host = await readServiceHost(env, hostHeader);
    if (!host || host.brandUniqueCode !== brandCode) return null;
  }
  return site;
}

// ---------- Cloudflare REST API helpers ----------

async function cfRequest(token, path, options = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const errMsg = data?.errors?.map((error) => error.message).join('; ') || `Cloudflare API HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data.result;
}

async function attachZoneRoute({ cfToken, zoneId, pattern, workerName }) {
  return cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pattern, script: workerName }),
  });
}

async function deleteZoneRoute({ cfToken, zoneId, routeId }) {
  if (!zoneId || !routeId) return;
  await cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes/${encodeURIComponent(routeId)}`, {
    method: 'DELETE',
  });
}

async function listZoneRoutes({ cfToken, zoneId }) {
  if (!cfToken || !zoneId) return [];
  const res = await cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes`, {
    method: 'GET',
  });
  return Array.isArray(res) ? res : [];
}

async function updateZoneRoute({ cfToken, zoneId, routeId, pattern, workerName }) {
  return cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes/${encodeURIComponent(routeId)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pattern, script: workerName }),
  });
}

// Direct Custom Hostname Worker Routes: routes <apex>/* and www.<apex>/* straight
// to the brand's Client Worker script (takes precedence over gatewayworker's */* route).
// Zero extra hop, zero loop, zero Error 1042.
async function ensureCustomDomainZoneRoutes({ env, site, hostname, workerName = '' }) {
  const cleanHost = normalizeCustomHostname(hostname);
  const hostApex = stripWwwHost(cleanHost);
  const targetWorker = String(workerName || site?.worker_name || '').trim();
  const zoneId = String(site?.zone_id || env?.CF_CUSTOM_HOSTNAME_ZONE_ID || env?.MAIN_ZONE_ID || '').trim();
  const account = findAccountBySlot(env, site?.account_slot);
  const cfToken = String(account?.apiToken || env?.CF_ACCOUNT_1_TOKEN || env?.CF_CUSTOM_HOSTNAME_TOKEN || '').trim();

  const existingRoutes = site?.domain_routes && typeof site.domain_routes === 'object' ? { ...site.domain_routes } : {};
  if (!hostApex || !hostApex.includes('.') || hostApex.endsWith('.socialagent.site') || !targetWorker || !zoneId || !cfToken || !ZONE_ID_RE.test(zoneId)) {
    return { routes: existingRoutes, attached: [], skipped: true, errors: [] };
  }

  const patterns = [...new Set([`${hostApex}/*`, `www.${hostApex}/*`])];
  const attached = [];
  const errors = [];
  let cachedZoneRoutes = null;

  for (const pattern of patterns) {
    const routeKey = pattern.replace(/\/\*$/, '');
    const existingMeta = existingRoutes[routeKey];
    if (existingMeta?.route_id && existingMeta?.zone_id === zoneId && existingMeta?.script === targetWorker) {
      attached.push({ pattern, route_id: existingMeta.route_id, status: 'existing' });
      continue;
    }
    try {
      const created = await attachZoneRoute({ cfToken, zoneId, pattern, workerName: targetWorker });
      const routeId = created?.id || null;
      existingRoutes[routeKey] = {
        zone_id: zoneId,
        route_id: routeId,
        route_type: 'route',
        pattern,
        script: targetWorker,
      };
      attached.push({ pattern, route_id: routeId, status: 'created' });
    } catch (err) {
      const errMsg = String(err?.message || '');
      const isDuplicate = /already exists|duplicate|conflict|10020/i.test(errMsg);
      if (isDuplicate) {
        try {
          if (cachedZoneRoutes === null) {
            cachedZoneRoutes = await listZoneRoutes({ cfToken, zoneId });
          }
          const match = cachedZoneRoutes.find((r) => String(r?.pattern || '').trim().toLowerCase() === pattern.toLowerCase());
          if (match?.id) {
            if (match.script !== targetWorker) {
              await updateZoneRoute({ cfToken, zoneId, routeId: match.id, pattern, workerName: targetWorker });
            }
            existingRoutes[routeKey] = {
              zone_id: zoneId,
              route_id: match.id,
              route_type: 'route',
              pattern,
              script: targetWorker,
            };
            attached.push({ pattern, route_id: match.id, status: match.script === targetWorker ? 'adopted' : 'updated' });
            continue;
          }
        } catch (lookupErr) {
          errors.push(`${pattern}: ${String(lookupErr?.message || errMsg)}`);
          continue;
        }
      }
      errors.push(`${pattern}: ${errMsg}`);
    }
  }

  return { routes: existingRoutes, attached, skipped: false, errors };
}

async function removeCustomDomainZoneRoutes({ env, site, hostname }) {
  const cleanHost = normalizeCustomHostname(hostname);
  const hostApex = stripWwwHost(cleanHost);
  const nextRoutes = site?.domain_routes && typeof site.domain_routes === 'object' ? { ...site.domain_routes } : {};
  const account = findAccountBySlot(env, site?.account_slot);
  const cfToken = String(account?.apiToken || env?.CF_ACCOUNT_1_TOKEN || env?.CF_CUSTOM_HOSTNAME_TOKEN || '').trim();
  const keysToRemove = [...new Set([cleanHost, hostApex, hostApex ? `www.${hostApex}` : ''].filter(Boolean))];
  const deleted = [];

  for (const key of keysToRemove) {
    const meta = nextRoutes[key];
    if (!meta) continue;
    if (cfToken && meta.route_id && meta.zone_id) {
      await deleteZoneRoute({ cfToken, zoneId: meta.zone_id, routeId: meta.route_id }).catch(() => {});
      deleted.push(key);
    }
    delete nextRoutes[key];
  }
  return { routes: nextRoutes, deleted };
}

async function attachWorkerCustomDomain({ cfToken, accountId, zoneId, hostname, workerName }) {
  return cfRequest(cfToken, `/accounts/${encodeURIComponent(accountId)}/workers/domains`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      zone_id: zoneId,
      hostname,
      service: workerName,
      environment: 'production',
    }),
  });
}

// ---------- Client Worker deploy / purge ----------

// KV namespaces injected into a generated Client Worker so it can read the brand's
// `agent_web` config + the hostname registry directly (no API hop). These are public
// namespace ids (same values as the wrangler.toml bindings), never secrets.
const CLIENT_WORKER_BRAND_KV_ID = 'eb698fbd3df04952beb3b36fd34164b3';
const CLIENT_WORKER_SERVICE_KV_ID = '01699c50a3a441f5bed029bc009cfe80';
const MAIN_CF_ACCOUNT_ID = 'fb351b8bac2c238f7705938e9ca75f71';

// Deploys (or redeploys) the self-contained Client Worker into the site's own account.
// The Client Worker never receives JWT_Secret or the global HMAC_SECRET — only public
// URLs, its own API key and its own per-brand AI proxy secret.
export async function deployClientWorkerScript({ env, account, workerName, brandCode, design, workerKey, siteType, status }) {
  const source = buildClientWorkerSource({ design });
  const normalizedType = normalizeSiteType(siteType) || DEFAULT_SITE_TYPE;
  const brandRecord = await readBrandKv(env, `brand:${brandCode}`, null);
  const clientId = String(brandRecord?.client_id || '').trim();
  const brandId = String(brandRecord?.brand_id || brandRecord?.id || '').trim();

  // Per-brand proxy secret for the signed AI hop (generated once, stored in BRAND_KV).
  let proxySecret = '';
  if (env?.BRAND_KV && brandCode) {
    const existing = await readBrandKv(env, `webagent:proxy:${brandCode}`, null);
    proxySecret = String(existing?.secret || '').trim();
    if (!proxySecret) {
      proxySecret = generateWebAgentProxySecret();
      await writeBrandKv(env, `webagent:proxy:${brandCode}`, {
        brand_unique_code: brandCode,
        secret: proxySecret,
        created_at: new Date().toISOString(),
      });
    }
  }

  const middleUrl = String(env.MIDDLE_WORKER_URL || env.NC_MIDDLE_WORKER_URL || '').trim();
  const authLoginUrl = String(env.AUTH_LOGIN_URL || '').trim();
  const bindings = [
    { type: 'plain_text', name: 'BRAND_UNIQUE_CODE', text: brandCode },
    // ecommerce -> Orders/Access dashboard; edtech -> Orders/Access/Classes/Live Class/Exams/Results.
    { type: 'plain_text', name: 'SITE_TYPE', text: normalizedType },
    { type: 'plain_text', name: 'SITE_NAME', text: design.siteName },
    { type: 'plain_text', name: 'SITE_TAGLINE', text: design.tagline },
    { type: 'plain_text', name: 'LOGO_URL', text: design.logoUrl },
    { type: 'plain_text', name: 'ORDER_ACCESS_URL', text: design.orderAccessUrl },
    { type: 'plain_text', name: 'ORDER_ACCESS_LABEL', text: design.orderAccessLabel },
    // Automatic AI widget: same-origin proxy -> socialagent-ai-worker (HMAC-signed).
    { type: 'plain_text', name: 'AI_WORKER_URL', text: String(env.AI_WORKER_URL || 'https://socialagent.site/api/ai') },
    { type: 'plain_text', name: 'SA_CLIENT_ID', text: clientId },
    { type: 'plain_text', name: 'SA_BRAND_ID', text: brandId },
  ];
  // Only set MIDDLE_WORKER_URL / AUTH_LOGIN_URL when non-empty; otherwise keep_bindings
  // preserves the existing Worker binding so a redeploy never wipes live data fetches.
  if (middleUrl) {
    bindings.push({ type: 'plain_text', name: 'MIDDLE_WORKER_URL', text: middleUrl });
  }
  if (authLoginUrl) {
    bindings.push({ type: 'plain_text', name: 'AUTH_LOGIN_URL', text: authLoginUrl });
  }
  if (proxySecret) {
    bindings.push({ type: 'secret_text', name: 'AI_PROXY_SECRET', text: proxySecret });
  }
  // KV namespaces only exist in the main account; a cross-account slot keeps the public
  // signed route and simply renders no widget (never a broken deploy).
  if (account.accountId === String(env.MAIN_CF_ACCOUNT_ID || MAIN_CF_ACCOUNT_ID)) {
    bindings.push({ type: 'kv_namespace', name: 'BRAND_KV', namespace_id: CLIENT_WORKER_BRAND_KV_ID });
    bindings.push({ type: 'kv_namespace', name: 'SOCIAL_AGENT_WEBSITE_SERVICE_KV', namespace_id: CLIENT_WORKER_SERVICE_KV_ID });
    bindings.push({ type: 'service', name: 'AUTH_WORKER', service: 'authworker' });
  }
  if (workerKey) {
    bindings.push({ type: 'secret_text', name: 'WORKER_API_KEY', text: workerKey });
  }

  const keepBindings = [];
  if (!workerKey) keepBindings.push('secret_text');
  if (!middleUrl || !authLoginUrl) keepBindings.push('plain_text');

  const metadata = {
    main_module: 'index.js',
    compatibility_date: '2026-12-22',
    bindings,
    // Keep existing secrets/URLs when omitted so redeploy never drops live bindings.
    keep_bindings: keepBindings,
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
  form.append('index.js', new Blob([source], { type: 'application/javascript+module' }), 'index.js');

  await cfRequest(
    account.apiToken,
    `/accounts/${encodeURIComponent(account.accountId)}/workers/scripts/${encodeURIComponent(workerName)}`,
    { method: 'PUT', body: form },
  );
  // Enable the distinct *.workers.dev route so gatewayworker never loops onto 100:: (HTTP 522).
  await enableWorkerWorkersDevRoute({
    cfToken: account.apiToken,
    accountId: account.accountId,
    workerName,
  });
  return source;
}

// SSRF-safe purge: only calls the KV-stored hostname over HTTPS with the Worker's own key,
// and bumps gateway cache_version for any linked custom domains so edge caches invalidate.
async function bumpServiceHostCacheVersion(env, hostname) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeCustomHostname(hostname);
  if (!kv || !host) return { bumped: false, cache_version: 0, touchedHosts: [] };
  const apex = host.startsWith('www.') && host.slice(4).includes('.') ? host.slice(4) : host;
  const variants = [...new Set([host, apex, `www.${apex}`].filter(Boolean))];
  let nextVersion = 1;
  const touchedHosts = [];
  for (const variant of variants) {
    const raw = await kv.get(variant).catch(() => null);
    if (!raw) continue;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (!parsed || typeof parsed !== 'object') continue;
    const prevVersion = Math.max(0, Number(parsed.cache_version) || 0);
    const bumped = Math.max(prevVersion + 1, nextVersion);
    nextVersion = bumped;
    parsed.cache_version = bumped;
    parsed.cache_purged_at = new Date().toISOString();
    parsed.updated_at = parsed.cache_purged_at;
    await kv.put(variant, JSON.stringify(parsed));
    touchedHosts.push({ host: variant, prevVersion, nextVersion: bumped });
  }
  try {
    const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
    if (cache) {
      const targets = touchedHosts.length ? touchedHosts : [{ host, prevVersion: 0, nextVersion }];
      for (const item of targets) {
        const urls = [`https://${item.host}/`];
        if (item.prevVersion > 0) urls.push(`https://${item.host}/?__sa_cv=${item.prevVersion}`);
        for (const u of urls) {
          await cache.delete(new Request(u, { method: 'GET' })).catch(() => {});
        }
      }
    }
  } catch {
    // Non-blocking: cache_version bump invalidates subsequent edge reads regardless.
  }
  return { bumped: touchedHosts.length > 0, cache_version: nextVersion, touchedHosts };
}

async function purgeClientWorkerCache(site, env) {
  const customDomains = Array.isArray(site?.custom_domains) ? site.custom_domains : [];
  for (const domain of customDomains) {
    await bumpServiceHostCacheVersion(env, domain).catch(() => {});
  }
  const host = normalizeHostname(site?.subdomain || site?.site_url || '');
  if (!host || !HOSTNAME_RE.test(host) || !site?.worker_key) return false;
  try {
    const res = await fetch(`https://${host}/__purge`, {
      method: 'POST',
      headers: { 'x-worker-key': site.worker_key },
    });
    return res.ok;
  } catch {
    // Non-blocking: the cache TTL expires cleanly even if the Worker is unreachable.
    return false;
  }
}

async function redeploySite(env, site, design, status) {
  const account = findAccountBySlot(env, site.account_slot);
  if (!account) {
    throw new Error(`Cloudflare account slot ${site.account_slot} is not configured (CF_ACCOUNT_${site.account_slot}_ID / CF_ACCOUNT_${site.account_slot}_TOKEN).`);
  }
  await deployClientWorkerScript({
    env,
    account,
    workerName: site.worker_name,
    brandCode: site.brand_unique_code,
    design,
    workerKey: null,
    siteType: site.site_type,
    status,
  });
  const now = new Date().toISOString();
  const discoveredDevSub = resolveNoCodeClientWorkerUrl(env, account, site, site.subdomain || '')
    ? ''
    : await lookupAccountWorkersDevSubdomain(account, env);
  const resolvedWorkerUrl = resolveNoCodeClientWorkerUrl(env, account, site, site.subdomain || '', discoveredDevSub);
  const nextStatus = status === 'off' ? 'off' : 'on';
  const next = {
    ...site,
    ...(resolvedWorkerUrl ? { client_worker_url: resolvedWorkerUrl } : {}),
    design_config: design,
    status: nextStatus,
    last_deployed_at: now,
    updated_at: now,
  };
  await writePool(env, poolKeys.site(site.brand_unique_code), next);
  const customList = Array.isArray(next.custom_domains)
    ? next.custom_domains.map((item) => normalizeHostname(typeof item === 'string' ? item : item?.hostname)).filter(Boolean)
    : [];
  const primaryCustom = customList[0] || '';
  if (next.subdomain) {
    await refreshNoCodeSubdomainRegistry(env, {
      hostname: next.subdomain,
      brandCode: next.brand_unique_code,
      status: nextStatus,
      siteUrl: next.site_url || `https://${next.subdomain}`,
      clientWorkerUrl: resolvedWorkerUrl,
      siteType: next.site_type || '',
      siteName: design?.siteName || '',
      customDomain: primaryCustom,
    }).catch(() => {});
  }
  if (customList.length > 0 && next.worker_name) {
    let mergedRoutes = next.domain_routes && typeof next.domain_routes === 'object' ? { ...next.domain_routes } : {};
    let routesChanged = false;
    for (const customHost of customList) {
      const routeRes = await ensureCustomDomainZoneRoutes({
        env,
        site: { ...next, domain_routes: mergedRoutes },
        hostname: customHost,
        workerName: next.worker_name,
      }).catch(() => null);
      if (routeRes && routeRes.attached.length > 0) {
        mergedRoutes = routeRes.routes;
        routesChanged = true;
      }
    }
    if (routesChanged) {
      next.domain_routes = mergedRoutes;
      await writePool(env, poolKeys.site(site.brand_unique_code), next).catch(() => {});
    }
  }
  if (resolvedWorkerUrl && customList.length > 0) {
    await Promise.all(customList.map((customHost) => upsertServiceHost(env, {
      hostname: customHost,
      brandCode: next.brand_unique_code,
      status: nextStatus,
      siteUrl: `https://${customHost}`,
      mode: 'nocode',
      siteMode: 'nocode',
      subdomain: next.subdomain || '',
      customDomain: customHost,
      workerName: next.worker_name || '',
      clientWorkerUrl: resolvedWorkerUrl,
    }).catch(() => {})));
  }
  return next;
}

// ---------- Public views ----------

export function publicSiteView(site) {
  const siteType = normalizeSiteType(site.site_type) || DEFAULT_SITE_TYPE;
  return {
    brand_unique_code: site.brand_unique_code,
    site_type: siteType,
    account_menu: accountMenuFor(siteType),
    serial: site.serial,
    worker_name: site.worker_name,
    account_slot: site.account_slot,
    subdomain: site.subdomain,
    site_url: site.site_url || (site.subdomain ? `https://${site.subdomain}` : ''),
    custom_domains: site.custom_domains || [],
    status: site.status || 'on',
    design_config: site.design_config || DEFAULT_DESIGN,
    categories: (site.design_config && site.design_config.categories) || [],
    created_at: site.created_at,
    last_deployed_at: site.last_deployed_at,
  };
}

function normalizePostIndex(list) {
  const items = Array.isArray(list) ? list.slice() : [];
  return items
    .map((item, index) => {
      const rawOrder = Number(item?.serial ?? item?.order ?? item?.position);
      const order = Number.isFinite(rawOrder) && rawOrder > 0 ? rawOrder : index + 1;
      return { ...item, order, position: order, serial: order };
    })
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({ ...item, order: index + 1, position: index + 1, serial: index + 1 }));
}

// Category slugs are the KV key segment, so they are restricted to a-z0-9-_ (same as design ids).
export function normalizeCategorySlug(value) {
  const slug = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  return slug.slice(0, 40) || 'general';
}

// serial is admin controlled: an explicit positive integer wins, otherwise max+1.
export function normalizeSerial(value, fallback = 0) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  const safeFallback = Number(fallback);
  return Number.isFinite(safeFallback) && safeFallback > 0 ? Math.floor(safeFallback) : 0;
}

export function nextSerial(index) {
  const list = Array.isArray(index) ? index : [];
  let max = 0;
  for (const item of list) {
    const serial = Number(item && item.serial);
    if (Number.isFinite(serial) && serial > max) max = Math.floor(serial);
  }
  return max + 1;
}

// posts_index:{brand}:{category} summary rows (serial order, hidden flag preserved).
export function postSummary(record, serial) {
  const stock = stockView(record);
  const authenticity = authenticityView(record);
  return {
    slug: record.slug,
    title: record.title,
    category: record.category,
    serial,
    thumb_url: record.thumb_url || '',
    type: record.product_type || 'digital',
    product_category: record.product_category || 'ecommerce',
    price: Number(record.price) || 0,
    isHidden: record.isHidden === true || record.is_private === true,
    is_private: record.is_custom_page === true ? (record.isHidden === true || record.is_private === true) : false,
    ...(record.is_custom_page === true ? { is_custom_page: true } : {}),
    homepage_placement: record.homepage_placement === 'below_banner' ? 'below_banner' : 'below_grid',
    ...(record.show_as_landing === true ? { show_as_landing: true } : {}),
    status: normalizePostStatus(record.status),
    show_on_home: (record.is_custom_page === true && (record.isHidden === true || record.is_private === true))
      ? false
      : (record.show_on_home !== false),
    show_views: record.show_views !== false,
    reviews_enabled: record.reviews_enabled !== false,
    ...(record.seoTitle ? { seoTitle: String(record.seoTitle).slice(0, 70) } : {}),
    ...(record.seoDescription ? { seoDescription: String(record.seoDescription).slice(0, 160) } : {}),
    ...(Number.isFinite(Number(record.rating)) && Number(record.rating) > 0 ? { rating: Number(record.rating) } : {}),
    ...(Number.isFinite(Number(record.rating_count)) && Number(record.rating_count) > 0 ? { rating_count: Math.floor(Number(record.rating_count)) } : {}),
    ...(Number.isFinite(Number(record.views_count)) && Number(record.views_count) >= 0 ? { views_count: Math.floor(Number(record.views_count)) } : {}),
    course_id: record.course_id || '',
    // Inventory summary (3 ON/OFF controls) + gadget authenticity badge.
    stock: stock.stock,
    out_of_stock: stock.out_of_stock,
    stock_blocked: stock.blocked,
    low_stock: stock.low_stock,
    authenticity_type: authenticity.type,
    authenticity_label: authenticity.label,
    sync_to_social_agent: record.sync_to_social_agent !== false,
    ...(record.link_id ? { link_id: record.link_id } : {}),
    ...(record.pay_url ? { pay_url: record.pay_url } : {}),
    ...(Array.isArray(record.variants) && record.variants.length > 0 ? { has_variants: true, variant_count: record.variants.length } : {}),
    ...(record.sold_badge ? { sold_badge: record.sold_badge } : {}),
    ...(record.card_animation && record.card_animation !== 'none' ? { card_animation: record.card_animation } : {}),
    ...(record.card_aspect && record.card_aspect !== '4:3' ? { card_aspect: record.card_aspect } : {}),
    ...(record.card_fit === 'contain' ? { card_fit: 'contain' } : {}),
    ...(record.show_card_title === false ? { show_card_title: false } : {}),
    ...(record.card_action_mode && record.card_action_mode !== 'none' ? { card_action_mode: record.card_action_mode } : {}),
    ...(record.card_action_label ? { card_action_label: record.card_action_label } : {}),
  };
}

function sortIndexBySerial(list) {
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
    const sa = Number(a && a.serial);
    const sb = Number(b && b.serial);
    const na = Number.isFinite(sa) && sa > 0 ? sa : Number.MAX_SAFE_INTEGER;
    const nb = Number.isFinite(sb) && sb > 0 ? sb : Number.MAX_SAFE_INTEGER;
    if (na !== nb) return na - nb;
    return String((a && a.slug) || '').localeCompare(String((b && b.slug) || ''));
  });
}
async function readCategoryList(env, brandCode) {
  const raw = await readBrandKv(env, postKeys.categories(brandCode), []);
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.map((item) => normalizeCategorySlug(item)))];
}

async function writeCategoryList(env, brandCode, categories) {
  const list = [...new Set((Array.isArray(categories) ? categories : []).map((item) => normalizeCategorySlug(item)))];
  await writeBrandKv(env, postKeys.categories(brandCode), list);
  return list;
}

async function readCategoryIndex(env, brandCode, category) {
  const slug = normalizeCategorySlug(category);
  const raw = await readBrandKv(env, postKeys.index(brandCode, slug), []);
  return sortIndexBySerial(Array.isArray(raw) ? raw : []);
}

async function writeCategoryIndex(env, brandCode, category, list) {
  const slug = normalizeCategorySlug(category);
  const next = sortIndexBySerial(list);
  await writeBrandKv(env, postKeys.index(brandCode, slug), next);
  const categories = await readCategoryList(env, brandCode);
  if (!categories.includes(slug)) await writeCategoryList(env, brandCode, [...categories, slug]);
  return next;
}

// Every category index of a brand, concatenated in serial order (public feed + sitemap).
export async function readAllPostIndex(env, brandCode) {
  const categories = await readCategoryList(env, brandCode);
  if (!categories.length) {
    const legacy = await readBrandKv(env, postKeys.legacyIndex(brandCode), []);
    return normalizePostIndex(Array.isArray(legacy) ? legacy : []);
  }
  const lists = await Promise.all(categories.map((category) => readCategoryIndex(env, brandCode, category)));
  const seen = new Set();
  const merged = [];
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.category}:${item.slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...item, category: item.category || 'general' });
    }
  }
  return sortIndexBySerial(merged);
}

export const POST_STATUSES = Object.freeze(['published', 'draft']);

export function normalizePostStatus(value, fallback = 'published') {
  const raw = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (raw === 'draft' || raw === 'unpublished') return 'draft';
  if (raw === 'published') return 'published';
  return fallback;
}

export function filterPublicPosts(list) {
  return (Array.isArray(list) ? list : []).filter(
    (item) => item
      && item.is_private !== true
      && !(item.is_custom_page === true && (item.isHidden === true || item.is_private === true))
      && !(item.isHidden === true && item.is_custom_page !== false)
      && normalizePostStatus(item.status) !== 'draft'
      && item.show_on_home !== false,
  );
}

// Locate a post record without knowing its category (legacy /:slug admin routes).
async function findPostLocation(env, brandCode, slug) {
  const categories = await readCategoryList(env, brandCode);
  for (const category of categories) {
    const index = await readCategoryIndex(env, brandCode, category);
    if (index.some((item) => item.slug === slug)) return { category, index, legacy: false };
  }
  const legacy = await readBrandKv(env, postKeys.legacyPost(brandCode, slug), null);
  if (legacy) {
    const category = normalizeCategorySlug(legacy.category);
    return { category, index: await readCategoryIndex(env, brandCode, category), legacy: true };
  }
  return null;
}
// ---------- EdTech courses (auto-linked hidden access pages) ----------

export function normalizeCourseId(value) {
  const id = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return id.slice(0, 60);
}

function safeText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeInt(value, fallback = 0, max = 100000) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

// Course record: video (Stream video_uid or R2 url), live class schedule, exam PDF metadata and
// the one-time Telegram invite slot. The exam engine (MCQ + Vision queue + ranking) lives in
// exam.js / exam-session-object.js.
//
// Course STATE (a course is never deleted by the teacher):
//   active   -> sells + visible in the student's My Courses
//   hidden   -> new sales stop; existing students keep access unless their email is in
//               `revoked_access` (per-student revoke)
//   archived -> moves to the student's Archive tab: old recordings + results stay readable,
//               new live classes / exams are closed
export const COURSE_STATES = Object.freeze(['active', 'hidden', 'archived']);

export function normalizeCourseState(value, fallback = 'active') {
  const state = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return COURSE_STATES.includes(state) ? state : fallback;
}

export function normalizeCourseRecord(body = {}, existing = null) {
  const base = existing || {};
  const liveInput = (body.live_class && typeof body.live_class === 'object') ? body.live_class : {};
  const examInput = (body.exam && typeof body.exam === 'object') ? body.exam : {};
  const telegramInput = (body.telegram && typeof body.telegram === 'object') ? body.telegram : {};
  const liveBase = base.live_class || {};
  const examBase = base.exam || {};
  const telegramBase = base.telegram || {};
  // Class -> Subject -> Serial Lessons curriculum (drag-and-drop order + paging).
  const curriculum = normalizeCurriculum(body, base);
  // `revoke_access` is a per-student list of emails; `state` is never a delete.
  const revokedInput = body.revoke_access !== undefined ? body.revoke_access : base.revoked_access;
  const revokedAccess = (Array.isArray(revokedInput) ? revokedInput : [])
    .map((email) => String(email || '').trim().toLowerCase())
    .filter((email) => EMAIL_RE.test(email))
    .slice(0, 500);
  const normalizeLiveEntry = (raw, fallbackIdx = 0) => {
    const entry = raw && typeof raw === 'object' ? raw : {};
    const rawId = String(entry.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    return {
      id: rawId || `live-${fallbackIdx + 1}`,
      subject_id: safeText(entry.subject_id, 64),
      title: safeText(entry.title, 120),
      schedule_at: safeText(entry.schedule_at, 40),
      join_url: safeHttpsUrl(entry.join_url),
      replay_url: safeHttpsUrl(entry.replay_url),
      meeting_id: safeText(entry.meeting_id, 128),
      placeholder: safeText(entry.placeholder, 200),
    };
  };
  const legacyLive = {
    title: safeText(liveInput.title !== undefined ? liveInput.title : liveBase.title, 120),
    schedule_at: safeText(liveInput.schedule_at !== undefined ? liveInput.schedule_at : liveBase.schedule_at, 40),
    join_url: safeHttpsUrl(liveInput.join_url !== undefined ? liveInput.join_url : liveBase.join_url),
    replay_url: safeHttpsUrl(liveInput.replay_url !== undefined ? liveInput.replay_url : liveBase.replay_url),
    meeting_id: safeText(liveInput.meeting_id !== undefined ? liveInput.meeting_id : liveBase.meeting_id, 128),
    placeholder: safeText(liveInput.placeholder !== undefined ? liveInput.placeholder : liveBase.placeholder, 200),
  };
  let liveClasses = [];
  if (Array.isArray(body.live_classes)) {
    liveClasses = body.live_classes
      .slice(0, 40)
      .map((item, idx) => normalizeLiveEntry(item, idx))
      .filter((item) => item.title || item.schedule_at || item.join_url || item.replay_url || item.meeting_id);
  } else if (Array.isArray(base.live_classes) && base.live_classes.length > 0) {
    liveClasses = base.live_classes.slice(0, 40).map((item, idx) => normalizeLiveEntry(item, idx));
  } else if (legacyLive.title || legacyLive.schedule_at || legacyLive.join_url || legacyLive.replay_url || legacyLive.meeting_id) {
    liveClasses = [{ id: 'live-1', subject_id: '', ...legacyLive }];
  }
  const hasExplicitLiveClass = body.live_class && typeof body.live_class === 'object';
  const effectiveLiveClass = (Array.isArray(body.live_classes) && !hasExplicitLiveClass)
    ? (() => {
        if (!liveClasses.length) return { title: '', schedule_at: '', join_url: '', replay_url: '', meeting_id: '', placeholder: '' };
        const now = Date.now();
        const upcoming = liveClasses
          .map((item) => ({ item, ts: Date.parse(item.schedule_at || '') }))
          .filter((entry) => Number.isFinite(entry.ts) && entry.ts >= now - 2 * 60 * 60 * 1000)
          .sort((a, b) => a.ts - b.ts)[0]?.item;
        const primary = upcoming || liveClasses[0];
        return {
          title: primary.title,
          schedule_at: primary.schedule_at,
          join_url: primary.join_url,
          replay_url: primary.replay_url,
          meeting_id: primary.meeting_id || '',
          placeholder: primary.placeholder,
        };
      })()
    : legacyLive;
  return {
    course_id: normalizeCourseId(body.course_id || base.course_id),
    title: safeText(body.title, 140) || base.title || '',
    description: safeText(body.description !== undefined ? body.description : base.description, 1000),
    state: normalizeCourseState(
      body.state !== undefined ? body.state : (body.status !== undefined ? body.status : base.state),
      'active',
    ),
    status: normalizeCourseState(
      body.state !== undefined ? body.state : (body.status !== undefined ? body.status : base.state),
      'active',
    ),
    revoked_access: revokedAccess,
    class_name: curriculum.class_name,
    subject: curriculum.subject,
    subjects: curriculum.subjects,
    display: curriculum.display,
    thumb_url: safeHttpsUrl(body.thumb_url !== undefined ? body.thumb_url : base.thumb_url),
    video_uid: safeText(body.video_uid !== undefined ? body.video_uid : base.video_uid, 120),
    video_signed: body.video_signed !== undefined ? body.video_signed === true : base.video_signed === true,
    video_url: safeHttpsUrl(body.video_url !== undefined ? body.video_url : base.video_url),
    video_serial: normalizeSerial(body.video_serial !== undefined ? body.video_serial : base.video_serial, 1) || 1,
    live_class: effectiveLiveClass,
    live_classes: liveClasses,
    exam: {
      pdf_url: safeHttpsUrl(examInput.pdf_url !== undefined ? examInput.pdf_url : examBase.pdf_url),
      pdf_key: safeText(examInput.pdf_key !== undefined ? examInput.pdf_key : examBase.pdf_key, 300),
      available_window_hours: safeInt(
        examInput.available_window_hours !== undefined ? examInput.available_window_hours : examBase.available_window_hours,
        24,
        8760,
      ),
      duration_mins: safeInt(examInput.duration_mins !== undefined ? examInput.duration_mins : examBase.duration_mins, 60, 1440),
      grace_mins: safeInt(examInput.grace_mins !== undefined ? examInput.grace_mins : examBase.grace_mins, 5, 240),
      // Placeholders for the future MCQ + AI queue (not implemented yet).
      mcq_enabled: false,
      ai_check_queue: '',
    },
    telegram: {
      invite_link: safeHttpsUrl(telegramInput.invite_link !== undefined ? telegramInput.invite_link : telegramBase.invite_link),
      member_limit: 1,
      tg_used: telegramBase.tg_used === true,
    },
    deliverables: sanitizeCourseDeliverables(body.deliverables, base.deliverables, { strict: false }).deliverables,
    reviews_enabled: body.reviews_enabled !== undefined
      ? !(body.reviews_enabled === false || body.reviews_enabled === 'false' || body.reviews_enabled === 0 || body.reviews_enabled === '0')
      : (base.reviews_enabled !== false),
    seoTitle: safeText(
      body.seoTitle !== undefined ? body.seoTitle : (body.seo_title !== undefined ? body.seo_title : base.seoTitle),
      70,
    ),
    seoDescription: safeText(
      body.seoDescription !== undefined ? body.seoDescription : (body.seo_description !== undefined ? body.seo_description : base.seoDescription),
      160,
    ),
    updated_at: new Date().toISOString(),
    created_at: base.created_at || new Date().toISOString(),
  };
}

async function ensureCourseRecord(env, brandCode, courseId, patch = {}, { onlySeedMissing = false } = {}) {
  const id = normalizeCourseId(courseId);
  if (!id) return null;
  const key = courseKeys.course(brandCode, id);
  const existing = await readBrandKv(env, key, null);
  const effectivePatch = { ...patch };
  if (onlySeedMissing && existing) {
    if (existing.title) delete effectivePatch.title;
    if (existing.thumb_url) delete effectivePatch.thumb_url;
  }
  const record = normalizeCourseRecord({ course_id: id, ...effectivePatch }, existing);
  await writeBrandKv(env, key, record);
  const index = await readBrandKv(env, courseKeys.index(brandCode), []);
  const list = Array.isArray(index) ? index.slice() : [];
  if (!list.includes(id)) {
    list.push(id);
    await writeBrandKv(env, courseKeys.index(brandCode), list);
  }
  return record;
}



// ---------- EdTech quota wallet (Video & Live Class minutes) ----------
// Stored per brand in BRAND_KV: edtech_quota:{brand} -> { video_total, video_used,
// live_total, live_used }. The Top-Up packages are read from
// SOCIAL_AGENT_WEBSITE_SERVICE_KV `platform:edtech-topup` (or platform:pricing).

const edtechKeys = {
  quota: (brand) => `edtech_quota:${brand}`,
  quotaAlert: (brand, kind, total) => `edtech_quota_alert:${brand}:${kind}:${total}`,
  topup: (brand, invoiceNo) => `edtech_topup:${brand}:${invoiceNo}`,
  enrollments: (brand, courseId) => `course_enrollments:${brand}:${courseId}`,
  liveAttendance: (brand, courseId, liveClassId) => `live_attendance:${brand}:${courseId}:${normalizeLiveClassId(liveClassId)}`,
  studentProgress: (brand, courseId, studentId) => `course_progress:${brand}:${courseId}:${normalizeStudentId(studentId)}`,
  courseAnalytics: (brand, courseId) => `course_analytics:${brand}:${courseId}`,
};

async function recordCourseEnrollment(env, brandCode, courseId, rawStudentId) {
  const sid = normalizeStudentId(rawStudentId);
  const cid = normalizeCourseId(courseId);
  if (!sid || !cid) return 0;
  try {
    const key = edtechKeys.enrollments(brandCode, cid);
    const existing = await readBrandKv(env, key, null);
    const list = Array.isArray(existing?.students) ? existing.students.filter(Boolean) : [];
    const set = new Set(list.map((s) => normalizeStudentId(s)).filter(Boolean));
    if (set.has(sid)) return set.size;
    if (set.size < ENROLLMENT_MAX_LIST) set.add(sid);
    await writeBrandKv(env, key, {
      course_id: cid,
      students: [...set],
      updated_at: new Date().toISOString(),
    });
    return set.size;
  } catch {
    return 0;
  }
}

async function removeCourseEnrollment(env, brandCode, courseId, rawStudentId) {
  const sid = normalizeStudentId(rawStudentId);
  const cid = normalizeCourseId(courseId);
  if (!sid || !cid) return;
  try {
    const key = edtechKeys.enrollments(brandCode, cid);
    const existing = await readBrandKv(env, key, null);
    if (!existing || !Array.isArray(existing.students)) return;
    const next = existing.students.filter((s) => normalizeStudentId(s) !== sid);
    if (next.length !== existing.students.length) {
      await writeBrandKv(env, key, {
        course_id: cid,
        students: next,
        updated_at: new Date().toISOString(),
      });
    }
  } catch {
    // Non-fatal enrollment index cleanup.
  }
}

async function readCourseEnrolledCount(env, brandCode, courseId) {
  const cid = normalizeCourseId(courseId);
  if (!cid) return 0;
  const set = new Set();
  try {
    const stored = await readBrandKv(env, edtechKeys.enrollments(brandCode, cid), null);
    if (Array.isArray(stored?.students)) {
      for (const s of stored.students) {
        const norm = normalizeStudentId(s);
        if (norm) set.add(norm);
      }
    }
  } catch {
    // Ignore KV read error.
  }
  const kv = brandKv(env);
  if (kv && typeof kv.list === 'function') {
    try {
      const prefix = `access:${brandCode}:`;
      const suffix = `:${cid}`;
      const listed = await kv.list({ prefix, limit: 500 });
      const keys = Array.isArray(listed?.keys) ? listed.keys : [];
      const matching = keys
        .map((k) => String(k?.name || ''))
        .filter((name) => name.endsWith(suffix));
      const grantDocs = await Promise.all(matching.map((name) => readBrandKv(env, name, null)));
      for (let i = 0; i < matching.length; i += 1) {
        const doc = grantDocs[i];
        if (!doc || doc.status !== 'active') continue;
        const rawEmail = matching[i].slice(prefix.length, matching[i].length - suffix.length);
        const norm = normalizeStudentId(doc.email || rawEmail);
        if (norm) set.add(norm);
      }
    } catch {
      // Ignore list errors when KV binding does not support listing.
    }
  }
  return set.size;
}

async function readCourseLiveAttendanceMap(env, brandCode, course) {
  const map = {};
  if (!course || !course.course_id) return map;
  const ids = new Set();
  if (Array.isArray(course.live_classes)) {
    for (const entry of course.live_classes) {
      if (entry && entry.id) ids.add(normalizeLiveClassId(entry.id));
    }
  }
  if (ids.size === 0 && (course.live_class?.title || course.live_class?.join_url || course.live_class?.schedule_at)) {
    ids.add('live-1');
  }
  const list = [...ids];
  const docs = await Promise.all(
    list.map((lid) => readBrandKv(env, edtechKeys.liveAttendance(brandCode, course.course_id, lid), null)),
  );
  for (let i = 0; i < list.length; i += 1) {
    const lid = list[i];
    if (docs[i]) {
      map[lid] = liveAttendanceSummary(docs[i]);
    } else {
      map[lid] = liveAttendanceSummary(emptyLiveAttendance(course.course_id, lid));
    }
  }
  return map;
}

async function readEdtechQuota(env, brandCode, site = null) {
  const raw = await readBrandKv(env, edtechKeys.quota(brandCode), null);
  const trialResult = applyLiveTrialGrant(raw);
  const stored = trialResult.granted
    ? await writeEdtechQuota(env, brandCode, trialResult.quota)
    : trialResult.quota;
  let clientId = String(site?.client_id || '').trim();
  if (!clientId && brandCode && env?.NC_POOL_STATE_KV) {
    try {
      const resolvedSite = await readPool(env, poolKeys.site(brandCode), null);
      clientId = String(resolvedSite?.client_id || '').trim();
    } catch {
      clientId = '';
    }
  }
  if (!clientId && brandCode && env?.BRAND_KV) {
    try {
      const brandDoc = await readBrandKv(env, `brand:${brandCode}`, null);
      clientId = String(brandDoc?.client_id || brandDoc?.clientId || brandDoc?.profile_id || '').trim();
    } catch {
      clientId = '';
    }
  }
  if (!clientId || !env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV?.get) return stored;
  try {
    const servicesRaw = await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get(`client:${clientId}:services`);
    if (servicesRaw) {
      const parsed = JSON.parse(servicesRaw);
      const planBytes = resolveR2PlanBytesFromServices(parsed);
      if (planBytes > 0) {
        return { ...stored, r2_bytes_total: planBytes };
      }
    }
  } catch {
    // Keep stored/default R2 quota when service KV lookup fails.
  }
  return stored;
}

async function writeEdtechQuota(env, brandCode, quota) {
  const normalized = normalizeEdtechQuota(quota);
  await writeBrandKv(env, edtechKeys.quota(brandCode), normalized);
  return normalized;
}

// Non-blocking 80% quota warning via the shared 3-tier alertTarget priority.
// Deduped per brand + quota kind + total threshold so it fires ONCE per top-up
// cycle and automatically resets when creditQuota / storage upgrade increases the total.
export async function maybeSendEdtechQuotaAlert(env, { brandCode, site, kind, quota, packages } = {}) {
  try {
    const safeKind = kind === 'live' ? 'live' : (kind === 'r2' ? 'r2' : 'video');
    const view = quotaView(quota, packages);
    const total = safeKind === 'live'
      ? view.live_total
      : (safeKind === 'r2' ? view.r2_bytes_total : view.video_total);
    const used = safeKind === 'live'
      ? view.live_used
      : (safeKind === 'r2' ? view.r2_bytes_used : view.video_used);
    const left = safeKind === 'live'
      ? view.live_left
      : (safeKind === 'r2' ? view.r2_bytes_left : view.video_left);
    const percent = safeKind === 'live'
      ? view.live_percent
      : (safeKind === 'r2' ? view.r2_percent : view.video_percent);
    if (total <= 0 || percent < 80) return { skipped: true, reason: 'below_threshold', percent };

    const alertKey = edtechKeys.quotaAlert(brandCode, safeKind, total);
    const alreadySent = await readBrandKv(env, alertKey, null);
    if (alreadySent && alreadySent.sent_at) return { skipped: true, reason: 'already_sent', key: alertKey };

    let contact = null;
    try {
      const resolvedSite = site || await readPool(env, poolKeys.site(brandCode), null);
      const clientId = String(resolvedSite?.client_id || '').trim();
      if (clientId) contact = await readBrandKv(env, `client:${clientId}:contact`, null);
    } catch {
      contact = null;
    }

    const target = resolveAlertTarget(contact || {}, env);
    if (target.channel !== 'telegram') {
      return { skipped: true, reason: 'no_telegram_target', tier: target.tier, channel: target.channel };
    }

    let text = '';
    if (safeKind === 'r2') {
      const usedGb = bytesToGb(used).toFixed(2);
      const totalGb = bytesToGb(total).toFixed(2);
      const leftGb = bytesToGb(left).toFixed(2);
      text = `⚠️ EdTech Storage Quota Warning (${percent}%)\n`
        + `Brand: ${brandCode}\n`
        + `আপনার প্রাইভেট স্টোরেজের ${percent}% ব্যবহার হয়ে গেছে (${usedGb} GB / ${totalGb} GB, বাকি ${leftGb} GB)। `
        + `আপলোড চালু রাখতে দ্রুত স্টোরেজ প্ল্যান আপগ্রেড করুন (Please upgrade your EdTech storage plan soon).`;
    } else {
      const labelEn = safeKind === 'live' ? 'Live Class' : 'Video';
      const labelBn = safeKind === 'live' ? 'লাইভ ক্লাস' : 'ভিডিও';
      text = `⚠️ EdTech ${labelEn} Quota Warning (${percent}%)\n`
        + `Brand: ${brandCode}\n`
        + `আপনার ${labelBn} মিনিটের ${percent}% ব্যবহার হয়ে গেছে (${used}/${total} মিনিট, বাকি ${left} মিনিট)। `
        + `সার্ভিস চালু রাখতে দ্রুত টপ-আপ করুন (Please top up your ${labelEn.toLowerCase()} minutes soon).`;
    }
    const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text });
    if (sent?.ok) {
      await writeBrandKv(env, alertKey, {
        brand_unique_code: brandCode,
        kind: safeKind,
        total,
        used,
        percent,
        tier: target.tier,
        sent_at: new Date().toISOString(),
      });
    }
    return { ...sent, via: 'telegram', tier: target.tier, key: alertKey };
  } catch (error) {
    return { ok: false, skipped: true, reason: 'alert_error', message: String(error?.message || 'Alert failed.') };
  }
}

async function readEdtechTopupPackages(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const direct = await kv?.get('platform:edtech-topup');
    if (direct) raw = JSON.parse(direct);
  } catch {
    raw = null;
  }
  if (!raw) {
    try {
      const pricing = await kv?.get('platform:pricing');
      if (pricing) {
        const parsed = JSON.parse(pricing);
        if (parsed?.edtech_topup) raw = parsed.edtech_topup;
      }
    } catch {
      raw = null;
    }
  }
  return normalizeTopupPackages(raw);
}

function findTopupPackage(packages, kind, packageId) {
  const list = packages && Array.isArray(packages[kind]) ? packages[kind] : [];
  return list.find((entry) => entry.id === String(packageId || '').trim().toLowerCase()) || null;
}

export async function handleAdminEdtechQuota(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const [quota, packages, streamEnabled] = await Promise.all([
    readEdtechQuota(env, check.brandCode, check.site),
    readEdtechTopupPackages(env),
    readEdtechStreamEnabled(env),
  ]);
  return json({
    ok: true,
    brand_unique_code: check.brandCode,
    kv_key: edtechKeys.quota(check.brandCode),
    edtech_stream_enabled: streamEnabled,
    quota: quotaView(quota, packages),
    integrations: integrationState(env, { streamEnabled }),
  }, 200, request, env);
}

// Creates a pending billingworker top-up invoice (price always from KV).
export async function handleAdminEdtechTopup(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const kind = body.kind === 'live' ? 'live' : 'video';
  const packages = await readEdtechTopupPackages(env);
  const pack = findTopupPackage(packages, kind, body.package_id);
  if (!pack) return json({ message: 'Choose a valid top-up package.', packages }, 400, request, env);

  const secret = String(env?.HMAC_SECRET || '');
  const clientId = String(check.site?.client_id || check.site?.owner_email || check.brandCode).trim();
  if (!secret) {
    return json({
      ok: false,
      configured: false,
      state: 'clean_setup',
      message: 'HMAC_SECRET is not configured on the Middle Worker.',
    }, 503, request, env);
  }
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(secret, `topup|${check.brandCode}|${clientId}|${kind}|${pack.id}|${ts}`);
  const payload = JSON.stringify({
    brand_unique_code: check.brandCode,
    client_id: clientId,
    kind,
    package_id: pack.id,
    ts,
    signature,
  });
  const binding = env?.BILLING_WORKER;
  const base = String(env?.BILLING_URL || 'https://billing.socialagent.site').replace(/\/+$/, '');
  const authHeader = request.headers.get('authorization') || '';
  const callHeaders = {
    'content-type': 'application/json',
    ...(authHeader ? { authorization: authHeader } : {}),
  };
  try {
    const response = binding && typeof binding.fetch === 'function'
      ? await binding.fetch(new Request('https://billingworker/api/topup/invoices', {
        method: 'POST',
        headers: callHeaders,
        body: payload,
      }))
      : await fetch(`${base}/api/topup/invoices`, {
        method: 'POST',
        headers: callHeaders,
        body: payload,
      });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok !== true) {
      return json({
        ok: false,
        message: data.message || 'The top-up invoice could not be created.',
        packages,
      }, response.status || 502, request, env);
    }
    return json({
      ok: true,
      configured: true,
      package: pack,
      invoice_no: data.invoice_no,
      amount: data.amount,
      currency: data.currency,
      pay_url: data.pay_url,
      billing_base: base,
    }, 201, request, env);
  } catch (error) {
    return json({
      ok: false,
      message: String(error?.message || 'Billing Worker is unreachable.'),
      packages,
    }, 503, request, env);
  }
}

// Cloudflare Stream direct creator upload (auto HLS). Blocked when the video
// minutes quota is exhausted — the page then shows the Top-Up card instead.
export async function handleAdminStreamDirectUpload(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const streamEnabled = await readEdtechStreamEnabled(env);
  if (!streamEnabled) {
    return json({
      ok: false,
      error: 'stream_feature_disabled',
      code: 'stream_feature_disabled',
      message: 'Adaptive Streaming is coming soon. Please use Standard / Direct Upload.',
    }, 403, request, env);
  }
  const body = await readJson(request);
  const quota = await readEdtechQuota(env, check.brandCode);
  const packages = await readEdtechTopupPackages(env);
  const view = quotaView(quota, packages);
  if (view.video_exhausted) {
    return json({
      ok: false,
      code: 'quota_exhausted',
      message: 'Video minutes are exhausted. Top up to upload more.',
      quota: view,
    }, 402, request, env);
  }
  const maxSeconds = Math.min(Math.max(Number(body.max_duration_seconds) || 3600, 60), 86400);
  const signingConfigured = isStreamSigningConfigured(env);
  const requestSpec = buildStreamDirectUploadRequest({
    accountId: env?.STREAM_ACCOUNT_ID,
    token: env?.STREAM_API_TOKEN,
    maxDurationSeconds: maxSeconds,
    name: body.name,
    requireSignedURLs: signingConfigured,
  });
  if (!requestSpec.ok) {
    return json({
      ok: true,
      configured: false,
      signed_playback: signingConfigured,
      state: 'clean_setup',
      message: 'Add STREAM_ACCOUNT_ID and STREAM_API_TOKEN to enable Cloudflare Stream uploads.',
      required_env: ['STREAM_ACCOUNT_ID', 'STREAM_API_TOKEN'],
      signing_env: ['STREAM_SIGNING_KEY_ID', 'STREAM_SIGNING_JWK'],
      quota: view,
    }, 200, request, env);
  }
  try {
    const response = await fetch(requestSpec.url, {
      method: 'POST',
      headers: requestSpec.headers,
      body: JSON.stringify(requestSpec.body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true) {
      return json({ ok: false, message: data.errors?.[0]?.message || 'Stream upload could not be created.' }, 502, request, env);
    }
    const used = await writeEdtechQuota(
      env,
      check.brandCode,
      addQuotaUsage(quota, { video_minutes: Math.ceil(maxSeconds / 60) }),
    );
    await maybeSendEdtechQuotaAlert(env, {
      brandCode: check.brandCode,
      site: check.site,
      kind: 'video',
      quota: used,
      packages,
    }).catch(() => {});
    return json({
      ok: true,
      configured: true,
      signed_playback: signingConfigured,
      require_signed_urls: signingConfigured,
      upload_url: data.result?.uploadURL || '',
      uid: data.result?.uid || '',
      quota: quotaView(used, packages),
    }, 201, request, env);
  } catch (error) {
    return json({ ok: false, message: String(error?.message || 'Stream upload failed.') }, 502, request, env);
  }
}

// Cloudflare RealtimeKit SFU room for a live class. Blocked when live minutes are
// exhausted. Missing env vars -> a clean setup state (no error, no fake room).
export async function handleAdminLiveRoom(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const quota = await readEdtechQuota(env, check.brandCode, check.site);
  const packages = await readEdtechTopupPackages(env);
  const view = quotaView(quota, packages);
  if (view.live_exhausted) {
    const trialUsed = Boolean(view.live_trial_granted);
    return json({
      ok: false,
      code: 'quota_exhausted',
      brand_unique_code: check.brandCode,
      message: `Live class minutes are exhausted (brand: ${check.brandCode}, ${view.live_left}/${view.live_total} min remaining, trial used: ${trialUsed ? 'yes' : 'no'}). Top up to start a new live class.`,
      live_total: view.live_total,
      live_used: view.live_used,
      live_remaining: view.live_left,
      live_trial_granted: trialUsed,
      live_trial_total: Number(view.live_trial_total || 0),
      quota: view,
    }, 402, request, env);
  }
  const requestedDurationMins = Math.min(Math.max(Number(body.duration_mins) || 60, 1), 600);
  const durationMins = Math.min(requestedDurationMins, Math.max(view.live_left, 1));
  const trialCapped = view.live_trial_active && durationMins < requestedDurationMins;
  const requestSpec = buildRealtimeKitRoomRequest({
    accountId: env?.REALTIMEKIT_ACCOUNT_ID || env?.STREAM_ACCOUNT_ID,
    appId: env?.REALTIMEKIT_APP_ID,
    token: env?.REALTIMEKIT_API_TOKEN,
    title: body.title,
  });
  if (!requestSpec.ok) {
    const missingEnv = Array.isArray(requestSpec.missing_env) && requestSpec.missing_env.length > 0
      ? requestSpec.missing_env
      : ['REALTIMEKIT_ACCOUNT_ID', 'REALTIMEKIT_APP_ID', 'REALTIMEKIT_API_TOKEN'];
    return json({
      ok: true,
      configured: false,
      state: 'clean_setup',
      code: 'realtimekit_not_configured',
      missing_env: missingEnv,
      message: `missing_env: ${missingEnv.join(', ')}`,
      required_env: ['REALTIMEKIT_ACCOUNT_ID', 'REALTIMEKIT_APP_ID', 'REALTIMEKIT_API_TOKEN'],
      quota: view,
      media: EDTECH_MEDIA_PRESET,
      retry: CALL_RETRY_POLICY,
    }, 200, request, env);
  }
  // Concurrent / 429 / 5xx answers are retried 3 times with a 2 second gap; the admin
  // UI keeps showing a Loading state until then. Only a real failure shows "লাইন ব্যস্ত".
  const created = await withCallRetry(async () => {
    const response = await fetch(requestSpec.url, {
      method: 'POST',
      headers: requestSpec.headers,
      body: JSON.stringify(requestSpec.body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true) {
      const formatted = formatRealtimeKitError({ status: response.status, data });
      const error = new Error(formatted.message);
      error.status = response.status;
      error.code = formatted.code;
      error.upstreamCode = formatted.upstream_code;
      error.upstreamStatus = formatted.upstream_status;
      throw error;
    }
    return data.result || data.data || {};
  }, { attempts: CALL_RETRY_POLICY.attempts, delayMs: CALL_RETRY_POLICY.delay_ms });

  if (!created.ok) {
    if (created.busy) {
      return json({
        ok: false,
        code: 'line_busy',
        message: LINE_BUSY_MESSAGE,
        retry: { attempts: created.attempts, delay_ms: CALL_RETRY_POLICY.delay_ms },
        quota: view,
      }, 503, request, env);
    }
    const errCode = String(created.error?.code || 'realtimekit_api_error');
    const upstreamStatus = Number(created.error?.upstreamStatus || created.error?.status || 502);
    const upstreamCode = String(created.error?.upstreamCode || '');
    const httpOut = (upstreamStatus === 401 || upstreamStatus === 403) ? 502 : 502;
    return json({
      ok: false,
      code: errCode,
      upstream_status: upstreamStatus,
      ...(upstreamCode ? { upstream_code: upstreamCode } : {}),
      message: String(created.error?.message || 'Live room creation failed.'),
      retry: { attempts: created.attempts, delay_ms: CALL_RETRY_POLICY.delay_ms },
    }, httpOut, request, env);
  }

  const result = created.value;
  // Default to actual/deferred billing so creating or scheduling a room never burns 60 min upfront.
  // Callers that explicitly want upfront reservation must pass billing_mode: 'upfront_capped'.
  const deferBilling = body.billing_mode === 'upfront_capped' ? false : body.defer_billing !== false;
  const upfrontMins = deferBilling ? 0 : durationMins;
  const used = upfrontMins > 0
    ? await writeEdtechQuota(
        env,
        check.brandCode,
        addQuotaUsage(quota, { live_minutes: upfrontMins }),
      )
    : quota;
  const roomCourseId = normalizeCourseId(body.course_id || '');
  const roomLiveId = normalizeLiveClassId(body.live_class_id || result.id || result.meeting_id || 'live-1');
  if (roomCourseId && upfrontMins > 0) {
    const attKey = edtechKeys.liveAttendance(check.brandCode, roomCourseId, roomLiveId);
    const existingAtt = await readBrandKv(env, attKey, null);
    const baseAtt = existingAtt && typeof existingAtt === 'object'
      ? existingAtt
      : emptyLiveAttendance(roomCourseId, roomLiveId);
    await writeBrandKv(env, attKey, {
      ...baseAtt,
      upfront_billed_minutes: Math.max(0, Math.floor(Number(baseAtt.upfront_billed_minutes) || 0)) + upfrontMins,
      updated_at: new Date().toISOString(),
    });
  }
  if (upfrontMins > 0) {
    await maybeSendEdtechQuotaAlert(env, {
      brandCode: check.brandCode,
      site: check.site,
      kind: 'live',
      quota: used,
      packages,
    }).catch(() => {});
  }
  const meetingId = String(result.id || result.meeting_id || '').trim();
  let joinUrl = safeHttpsUrl(result.join_link || result.link || result.url || '');
  // Cloudflare RealtimeKit POST .../meetings returns { result: { id, title } } without a join_link.
  // When no external link is present, mint a signed private teacher join URL when HMAC_SECRET + course_id exist.
  const hmacSecret = String(env?.HMAC_SECRET || env?.hmac_secret || '');
  if (!joinUrl && meetingId && roomCourseId && hmacSecret) {
    const built = buildTeacherJoinClaims({
      brand: check.brandCode,
      courseId: roomCourseId,
      role: 'host',
      name: check.auth?.email || 'Host',
      email: check.auth?.email || '',
      ttlMinutes: Math.max(durationMins + 60, 120),
      meetingId,
      liveClassId: roomLiveId,
    });
    if (built.ok) {
      const token = await signTeacherJoinToken(built.claims, hmacSecret);
      if (token) {
        const base = String(env.MIDDLE_WORKER_URL || new URL(request.url).origin);
        joinUrl = teacherJoinUrl(base, token);
      }
    }
  }
  return json({
    ok: true,
    configured: true,
    private_room: true,
    meeting_id: meetingId,
    join_url: joinUrl,
    live_class_id: roomLiveId,
    duration_mins: durationMins,
    ...(trialCapped ? { trial_capped: true } : {}),
    billing_mode: deferBilling ? 'actual' : 'upfront_capped',
    upfront_billed_minutes: upfrontMins,
    quota: quotaView(used, packages),
    media: EDTECH_MEDIA_PRESET,
    retry: { attempts: created.attempts, delay_ms: CALL_RETRY_POLICY.delay_ms },
  }, 201, request, env);
}

// Drag-and-drop save for subjects / serial lessons.
export async function handleAdminReorderCurriculum(request, env, courseIdParam) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const existing = await readBrandKv(env, courseKeys.course(check.brandCode, courseId), null);
  if (!existing) return json({ message: 'Course not found.' }, 404, request, env);
  const body = await readJson(request);
  const curriculum = reorderCurriculum(existing, body);
  const record = normalizeCourseRecord({
    course_id: courseId,
    class_name: curriculum.class_name,
    subject: curriculum.subject,
    subjects: curriculum.subjects,
    display: curriculum.display,
  }, existing);
  await writeBrandKv(env, courseKeys.course(check.brandCode, courseId), record);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, course: record }, 200, request, env);
}

// billingworker -> Middle Worker: credit a paid EdTech top-up (HMAC verified).
export async function handleInternalEdtechTopupCredit(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const kind = body.kind === 'live' ? 'live' : 'video';
  const minutes = Math.min(Math.max(Math.floor(Number(body.minutes) || 0), 0), 1000000);
  const invoiceNo = String(body.invoice_no || '').trim().slice(0, 128);
  const ts = String(body.ts || '');
  const signature = String(body.signature || '');
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !invoiceNo || !secret) {
    return json({ message: 'brand_unique_code, invoice_no and HMAC_SECRET are required.' }, 400, request, env);
  }
  const expected = await hmacSha256Hex(secret, `topup-credit|${brand}|${kind}|${minutes}|${invoiceNo}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return json({ message: 'The top-up credit signature is not valid.' }, 401, request, env);
  }
  const stampSec = Number(ts);
  if (!Number.isInteger(stampSec) || Math.abs(Math.floor(Date.now() / 1000) - stampSec) > 900) {
    return json({ message: 'The top-up credit signature has expired.' }, 401, request, env);
  }
  const existing = await readBrandKv(env, edtechKeys.topup(brand, invoiceNo), null);
  if (existing && existing.status === 'credited') {
    const quota = await readEdtechQuota(env, brand);
    const packages = await readEdtechTopupPackages(env);
    return json({ ok: true, already: true, quota: quotaView(quota, packages) }, 200, request, env);
  }
  const quota = await readEdtechQuota(env, brand);
  const updated = await writeEdtechQuota(env, brand, creditQuota(quota, { kind, minutes }));
  await writeBrandKv(env, edtechKeys.topup(brand, invoiceNo), {
    invoice_no: invoiceNo,
    kind,
    minutes,
    status: 'credited',
    credited_at: new Date().toISOString(),
  });
  const packages = await readEdtechTopupPackages(env);
  return json({ ok: true, already: false, quota: quotaView(updated, packages) }, 200, request, env);
}

// GET /api/nc/v1/admin/edtech/exam-wallet -> Exam Credits balance, monthly MCQ quota, canonical rates & ledger.
export async function handleAdminExamWallet(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const wallet = await readExamWalletState(env, check.brandCode);
  return json({ ok: true, ...wallet }, 200, request, env);
}

// billingworker -> Middle Worker: credit prepaid Exam Wallet USD balance (HMAC verified, idempotent by reference).
export async function handleInternalExamWalletCredit(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const amountNum = Number(body.amount_usd);
  const reference = String(body.reference || body.invoice_no || '').trim().slice(0, 120);
  const note = String(body.note || 'Exam credit top-up').trim().slice(0, 200);
  const ts = String(body.ts || '');
  const signature = String(body.signature || '');
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !reference || !Number.isFinite(amountNum) || amountNum <= 0 || !secret) {
    return json({ message: 'brand_unique_code, amount_usd, reference and HMAC_SECRET are required.' }, 400, request, env);
  }
  const amountStr = amountNum.toFixed(2);
  const expected = await hmacSha256Hex(secret, `exam-wallet-credit|${brand}|${amountStr}|${reference}|${ts}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return json({ message: 'The exam wallet credit signature is not valid.' }, 401, request, env);
  }
  const stampSec = Number(ts);
  if (!Number.isInteger(stampSec) || Math.abs(Math.floor(Date.now() / 1000) - stampSec) > 900) {
    return json({ message: 'The exam wallet credit signature has expired.' }, 401, request, env);
  }
  const idemKey = `edtech_exam_topup_ref:${brand}:${reference}`;
  const existingRef = await readBrandKv(env, idemKey, null);
  if (existingRef && existingRef.status === 'credited') {
    const wallet = await readExamWalletState(env, brand);
    return json({ ok: true, already: true, wallet }, 200, request, env);
  }
  const credited = await creditExamWallet(env, { brandCode: brand, amountUsd: Number(amountStr), note, reference });
  if (!credited.ok) {
    return json({ message: credited.error || 'Could not credit exam wallet.' }, 400, request, env);
  }
  await writeBrandKv(env, idemKey, {
    reference,
    amount_usd: Number(amountStr),
    status: 'credited',
    credited_at: new Date().toISOString(),
  });
  const wallet = await readExamWalletState(env, brand);
  return json({ ok: true, already: false, wallet }, 200, request, env);
}

// ---------- Coupons (shared with checkoutworker / apiworker) ----------
// coupon:{brand}:{CODE} -> { code, type: percent|fixed, value, min_total, max_discount,
// max_uses, used_count, status, expires_at }. Validation + used_count +1 happen on the
// server (checkoutworker / apiworker), never in the browser.

export async function handleAdminListCoupons(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const kv = brandKv(env);
  if (!kv) return json({ message: 'KV storage is not configured.' }, 503, request, env);
  try {
    const listed = await kv.list({ prefix: `coupon:${check.brandCode}:`, limit: 200 });
    const keys = (listed?.keys || []).map((entry) => entry.name);
    const records = await Promise.all(keys.map((key) => readBrandKv(env, key, null)));
    return json({
      ok: true,
      coupons: records.map((record) => normalizeCouponRecord(record)).filter(Boolean),
    }, 200, request, env);
  } catch {
    return json({ ok: true, coupons: [] }, 200, request, env);
  }
}

export async function handleAdminSaveCoupon(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const code = normalizeCouponCode(body.code);
  if (!code) return json({ message: 'A valid coupon code is required (A-Z, 0-9, _ and -).' }, 400, request, env);
  const record = normalizeCouponRecord({ ...body, code, updated_at: new Date().toISOString() }, code);
  if (!record) return json({ message: 'Coupon type/value is not valid.' }, 400, request, env);
  const existing = await readBrandKv(env, couponKey(check.brandCode, code), null);
  const saved = {
    ...record,
    // used_count is only ever incremented by the paid transition.
    used_count: existing && Number(existing.used_count) > 0 ? Number(existing.used_count) : record.used_count,
  };
  await writeBrandKv(env, couponKey(check.brandCode, code), saved);
  return json({ ok: true, coupon: saved }, 201, request, env);
}

// Customer order list (invoice info + Complete badge + PDF on /account/orders).
export async function handleAccountOrders(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  }
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  let origin = '';
  try { origin = new URL(base).origin; } catch { origin = ''; }
  const token = bearerFromRequest(request);
  if (!origin || !token) return json({ ok: true, orders: [] }, 200, request, env);
  try {
    const response = await fetch(`${origin}/api/auth/nc/orders?brand=${encodeURIComponent(brandCode)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return json({ message: data.message || 'Orders are unavailable.' }, response.status, request, env);
    return json({ ok: true, orders: Array.isArray(data.orders) ? data.orders : [] }, 200, request, env);
  } catch {
    return json({ ok: true, orders: [] }, 200, request, env);
  }
}

// ---------- Storefront Views Counter + E-Commerce Wishlist ----------

const VIEW_BOT_UA_RE = /(bot|crawl|spider|slurp|facebookexternalhit|facebot|twitterbot|whatsapp|telegrambot|discordbot|linkedinbot|embedly|pinterest|googlebot|bingbot|duckduckbot|yandex|baiduspider|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|lighthouse|pagespeed|gtmetrix|headlesschrome|phantomjs|puppeteer|playwright|curl|wget|python-requests|go-http-client|java\/|okhttp|axios|node-fetch|undici|uptimerobot|pingdom|statuscake|healthcheck|monitor)/i;
const VIEW_DEBOUNCE_SECONDS = 600;
const WISHLIST_MAX_ITEMS = 100;

export function postViewsKey(brandCode, slug) {
  return `views:${String(brandCode || '').trim()}:${String(slug || '').trim().toLowerCase()}`;
}

export function wishlistKey(brandCode, customerEmail) {
  return `wishlist:${String(brandCode || '').trim()}:${normalizeEmail(customerEmail)}`;
}

export function isBotOrPrefetch(request) {
  if (!request) return false;
  const method = String(request.method || 'GET').toUpperCase();
  if (method === 'HEAD' || method === 'OPTIONS') return true;
  const ua = String(
    request.headers.get('x-sa-viewer-ua') || request.headers.get('user-agent') || '',
  ).trim();
  if (!ua || VIEW_BOT_UA_RE.test(ua)) return true;
  const purpose = String(
    request.headers.get('x-sa-purpose')
    || request.headers.get('sec-purpose')
    || request.headers.get('purpose')
    || request.headers.get('x-purpose')
    || request.headers.get('x-moz')
    || '',
  ).trim().toLowerCase();
  if (purpose && /(prefetch|prerender|preview)/.test(purpose)) return true;
  const nextPrefetch = String(request.headers.get('next-router-prefetch') || '').trim();
  if (nextPrefetch === '1') return true;
  return false;
}

async function hashViewerId(raw) {
  const bytes = new TextEncoder().encode(String(raw || 'anon'));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readPostViewsCount(env, brandCode, slug) {
  if (!env?.BRAND_KV || !brandCode || !slug) return 0;
  try {
    const raw = await env.BRAND_KV.get(postViewsKey(brandCode, slug));
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

async function attachViewsCounts(env, brandCode, posts) {
  if (!Array.isArray(posts) || posts.length === 0) return [];
  const counts = await Promise.all(posts.map((p) => readPostViewsCount(env, brandCode, p && p.slug)));
  return posts.map((p, i) => ({
    ...p,
    show_views: p.show_views !== false,
    views_count: counts[i] || 0,
  }));
}

// ---------- Brand-Scoped Verified Reviews & Comments (ONE KV store per brand) ----------

const REVIEW_TARGET_TYPES = new Set(['post', 'course', 'page']);
const REVIEW_STATUS_VALUES = new Set(['approved', 'pending', 'hidden']);
const MAX_BRAND_REVIEWS = 500;
const REVIEW_RATE_LIMIT_MAX = 5;
const REVIEW_RATE_LIMIT_WINDOW_S = 60;
const REVIEW_INVOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,80}$/;
const REVIEW_PAID_STATUSES = new Set(['paid', 'completed', 'complete']);
const REVIEW_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const REVIEW_PHONE_RE = /(?:\+?\d[\d\s().-]{5,}\d)/g;

export const reviewKeys = {
  store: (brand) => `reviews:${String(brand || '').trim()}`,
  rateLimit: (brand, hash) => `review_rl:${String(brand || '').trim()}:${String(hash || '')}`,
};

export function normalizeReviewTargetType(value, fallback = 'post') {
  const raw = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return REVIEW_TARGET_TYPES.has(raw) ? raw : fallback;
}

export function normalizeReviewModeration(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return raw === 'approve_first' ? 'approve_first' : 'auto';
}

export function safeReviewerName(value, fallback = 'Verified Customer') {
  let clean = String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(REVIEW_EMAIL_RE, '')
    .replace(REVIEW_PHONE_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!clean || clean.length < 2) return fallback;
  return clean;
}

export function sanitizeReviewComment(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 1000);
}

export function publicReviewView(review) {
  if (!review || typeof review !== 'object') return null;
  return {
    id: String(review.id || ''),
    target_type: normalizeReviewTargetType(review.target_type),
    target_id: String(review.target_id || ''),
    reviewer_name: safeReviewerName(review.reviewer_name),
    rating: Math.max(1, Math.min(5, Math.round(Number(review.rating) || 5))),
    comment: String(review.comment || '').slice(0, 1000),
    verified_purchase: true,
    status: 'approved',
    created_at: String(review.created_at || ''),
  };
}

function adminReviewView(review) {
  if (!review || typeof review !== 'object') return null;
  const status = REVIEW_STATUS_VALUES.has(String(review.status || '').toLowerCase())
    ? String(review.status).toLowerCase()
    : 'pending';
  return {
    id: String(review.id || ''),
    brand_code: String(review.brand_code || ''),
    target_type: normalizeReviewTargetType(review.target_type),
    target_id: String(review.target_id || ''),
    reviewer_name: safeReviewerName(review.reviewer_name),
    invoice_id: String(review.invoice_id || ''),
    rating: Math.max(1, Math.min(5, Math.round(Number(review.rating) || 5))),
    comment: String(review.comment || '').slice(0, 1000),
    verified_purchase: true,
    status,
    created_at: String(review.created_at || ''),
  };
}

export async function readBrandReviews(env, brandCode) {
  if (!brandCode) return [];
  const list = await readBrandKv(env, reviewKeys.store(brandCode), []);
  return Array.isArray(list) ? list : [];
}

async function writeBrandReviews(env, brandCode, list) {
  const clean = (Array.isArray(list) ? list : []).slice(-MAX_BRAND_REVIEWS);
  await writeBrandKv(env, reviewKeys.store(brandCode), clean);
  return clean;
}

export function summarizeApprovedReviews(reviews, targetType, targetId) {
  const wantId = String(targetId || '').trim().toLowerCase();
  const wantType = targetType ? normalizeReviewTargetType(targetType) : '';
  const approved = (Array.isArray(reviews) ? reviews : []).filter((r) => {
    if (!r || r.status !== 'approved') return false;
    if (String(r.target_id || '').trim().toLowerCase() !== wantId) return false;
    if (wantType) {
      const rt = normalizeReviewTargetType(r.target_type);
      if ((wantType === 'post' || wantType === 'page') && (rt === 'post' || rt === 'page')) return true;
      return rt === wantType;
    }
    return true;
  });
  if (!approved.length) return { average_rating: 0, review_count: 0, approved: [] };
  const sum = approved.reduce((acc, r) => acc + Math.max(1, Math.min(5, Number(r.rating) || 0)), 0);
  return {
    average_rating: Math.round((sum / approved.length) * 10) / 10,
    review_count: approved.length,
    approved,
  };
}

async function attachReviewStats(env, brandCode, posts) {
  if (!Array.isArray(posts) || posts.length === 0) return [];
  const reviews = await readBrandReviews(env, brandCode);
  return posts.map((p) => {
    if (!p || !p.slug) return p;
    const tType = p.is_custom_page === true ? 'page' : 'post';
    const summary = summarizeApprovedReviews(reviews, tType, p.slug);
    return {
      ...p,
      reviews_enabled: p.reviews_enabled !== false,
      rating: summary.review_count > 0 ? summary.average_rating : (Number(p.rating) || 0),
      rating_count: summary.review_count > 0 ? summary.review_count : (Number(p.rating_count) || 0),
    };
  });
}

async function checkReviewRateLimit(env, brandCode, keyRaw) {
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return true;
  try {
    const hash = await hashViewerId(`${brandCode}:${keyRaw || 'anon'}`);
    const rlKey = reviewKeys.rateLimit(brandCode, hash);
    const current = Number(await kv.get(rlKey)) || 0;
    if (current >= REVIEW_RATE_LIMIT_MAX) return false;
    await kv.put(rlKey, String(current + 1), { expirationTtl: REVIEW_RATE_LIMIT_WINDOW_S });
    return true;
  } catch {
    return true;
  }
}

async function resolveReviewTargetRecord(env, brandCode, targetType, targetId) {
  if (targetType === 'course') {
    const course = await readBrandKv(env, courseKeys.course(brandCode, targetId), null);
    if (!course) return null;
    return { record: course, canonicalType: 'course', canonicalId: normalizeCourseId(course.course_id || targetId) };
  }
  const location = await findPostLocation(env, brandCode, targetId);
  let post = location ? await readBrandKv(env, postKeys.post(brandCode, location.category, targetId), null) : null;
  if (!post) post = await readBrandKv(env, postKeys.legacyPost(brandCode, targetId), null);
  if (!post || normalizePostStatus(post.status) === 'draft') return null;
  const canonicalType = post.is_custom_page === true ? 'page' : 'post';
  return { record: post, canonicalType, canonicalId: String(post.slug || targetId).trim().toLowerCase() };
}

function orderMatchesInvoiceId(order, wantInvoiceUpper) {
  const candidates = [order?.invoice_id, order?.invoice_no, order?.invoiceId, order?.id];
  return candidates.some((c) => typeof c === 'string' && c.trim().toUpperCase() === wantInvoiceUpper);
}

function orderMatchesTarget(order, targetType, targetId, targetRecord) {
  const wantId = String(targetId || '').trim().toLowerCase();
  const wantLinkId = String((targetRecord && targetRecord.link_id) || '').trim().toLowerCase();
  if (targetType === 'course') {
    const orderCourseId = String(order?.course_id || '').trim().toLowerCase();
    if (orderCourseId) return orderCourseId === wantId;
    if (Array.isArray(order?.order_items) && order.order_items.length > 0) {
      const tagged = order.order_items.filter((it) => it && (it.course_id || it.slug || it.product_slug || it.link_id));
      if (tagged.length > 0) {
        return tagged.some((it) => {
          const cid = String(it.course_id || '').trim().toLowerCase();
          const sl = String(it.product_slug || it.slug || '').trim().toLowerCase();
          const lid = String(it.link_id || '').trim().toLowerCase();
          return (cid && cid === wantId) || (sl && sl === wantId) || (wantLinkId && lid && lid === wantLinkId);
        });
      }
    }
    return false;
  }
  if (Array.isArray(order?.order_items) && order.order_items.length > 0) {
    const tagged = order.order_items.filter((it) => it && (it.slug || it.product_slug || it.link_id || it.course_id));
    if (tagged.length > 0) {
      return tagged.some((it) => {
        const sl = String(it.product_slug || it.slug || '').trim().toLowerCase();
        const lid = String(it.link_id || '').trim().toLowerCase();
        return (sl && sl === wantId) || (wantLinkId && lid && lid === wantLinkId);
      });
    }
  }
  const directSlug = String(order?.product_slug || order?.slug || '').trim().toLowerCase();
  if (directSlug) return directSlug === wantId;
  const directLink = String(order?.link_id || '').trim().toLowerCase();
  if (directLink && wantLinkId) return directLink === wantLinkId;
  // When an order is paid on this brand without item slug metadata, verify via product_name match ONLY if provided; otherwise fail-closed?
  // Note: legacy/manual orders recorded without order_items carry course_id/item_type only — allow paid brand orders when no conflicting item metadata is set.
  return true;
}

async function verifyPaidInvoiceForReview(request, env, auth, brandCode, invoiceId, targetType, targetId, targetRecord) {
  const wantUpper = String(invoiceId || '').trim().toUpperCase();
  if (targetType === 'course') {
    const grant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, targetId), null);
    if (
      grant
      && grant.status === 'active'
      && typeof grant.invoice_id === 'string'
      && grant.invoice_id.trim().toUpperCase() === wantUpper
    ) {
      return { ok: true, source: 'course_grant' };
    }
  }
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  let origin = '';
  try { origin = new URL(base).origin; } catch { origin = ''; }
  const token = bearerFromRequest(request);
  if (!origin || !token) {
    return { ok: false, status: 403, error: 'invoice_verification_unavailable', message: 'Unable to verify invoice right now.' };
  }
  let data;
  try {
    const response = await fetch(`${origin}/api/auth/nc/orders?brand=${encodeURIComponent(brandCode)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!response.ok) {
      return { ok: false, status: 403, error: 'invoice_not_found', message: 'Invoice ID could not be verified for your account.' };
    }
    data = await response.json().catch(() => ({}));
  } catch {
    return { ok: false, status: 503, error: 'invoice_verification_unavailable', message: 'Unable to verify invoice right now.' };
  }
  const orders = Array.isArray(data?.orders) ? data.orders : [];
  const matched = orders.find((o) => orderMatchesInvoiceId(o, wantUpper));
  if (!matched) {
    return { ok: false, status: 403, error: 'invoice_not_found', message: 'Invoice ID was not found for your account on this store.' };
  }
  if (matched.brand_unique_code && String(matched.brand_unique_code).trim() !== brandCode) {
    return { ok: false, status: 403, error: 'invoice_wrong_brand', message: 'This invoice belongs to a different store.' };
  }
  const orderStatus = String(matched.status || matched.payment_status || '').trim().toLowerCase();
  if (!REVIEW_PAID_STATUSES.has(orderStatus)) {
    return { ok: false, status: 400, error: 'invoice_not_paid', message: 'Only paid or completed invoices can submit a verified review.' };
  }
  if (!orderMatchesTarget(matched, targetType, targetId, targetRecord)) {
    return { ok: false, status: 403, error: 'invoice_item_mismatch', message: 'This invoice is not linked to this item or course.' };
  }
  return { ok: true, source: 'orders_api' };
}

export async function handleGetReviews(request, env, url) {
  const workerSite = await authenticateWorker(request, env);
  let brandCode = workerSite ? workerSite.brand_unique_code : '';
  if (!brandCode) {
    const candidate = String(request.headers.get('x-brand-code') || url?.searchParams?.get('brand') || '').trim();
    if (!BRAND_CODE_RE.test(candidate)) {
      return json({ ok: false, message: 'Valid x-brand-code header is required.' }, 400, request, env);
    }
    brandCode = candidate;
  }
  const site = workerSite || await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ ok: false, message: 'Site not found.' }, 404, request, env);
  const sub = await checkServiceActive(env, {
    serviceId: 'verified_reviews',
    clientId: String(site?.client_id || '').trim(),
    requireRecord: false,
  });
  const targetType = normalizeReviewTargetType(url?.searchParams?.get('target_type'), 'post');
  const rawTargetId = String(url?.searchParams?.get('target_id') || '').trim().toLowerCase();
  if (!rawTargetId || !SLUG_RE.test(rawTargetId)) {
    return json({ ok: false, message: 'Valid target_id is required.' }, 400, request, env);
  }
  const target = await resolveReviewTargetRecord(env, brandCode, targetType, rawTargetId);
  const itemReviewsEnabled = target ? target.record.reviews_enabled !== false : true;
  const canonicalType = target ? target.canonicalType : targetType;
  const moderation = normalizeReviewModeration(site?.design_config?.reviewsModeration);
  if (!sub.allowed) {
    return json({
      ok: true,
      brand_code: brandCode,
      target_type: canonicalType,
      target_id: rawTargetId,
      reviews_enabled: false,
      subscription_active: false,
      subscription_state: sub.state,
      subscription_reason: sub.reason,
      moderation,
      average_rating: 0,
      review_count: 0,
      reviews: [],
    }, 200, request, env);
  }
  const allReviews = await readBrandReviews(env, brandCode);
  const summary = summarizeApprovedReviews(allReviews, canonicalType, rawTargetId);
  return json({
    ok: true,
    brand_code: brandCode,
    target_type: canonicalType,
    target_id: rawTargetId,
    reviews_enabled: itemReviewsEnabled,
    subscription_active: true,
    moderation,
    average_rating: summary.average_rating,
    review_count: summary.review_count,
    reviews: summary.approved
      .slice()
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map(publicReviewView),
  }, 200, request, env);
}

export async function handleSubmitReview(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ ok: false, error: 'auth_required', message: 'Please sign in to submit a verified review.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ ok: false, message: 'Valid x-brand-code header is required.' }, 400, request, env);
  }
  if (auth.brandCode && auth.brandCode !== brandCode) {
    return json({ ok: false, error: 'brand_mismatch', message: 'Cross-brand review submission is denied.' }, 403, request, env);
  }
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ ok: false, message: 'Site not found.' }, 404, request, env);

  const sub = await checkServiceActive(env, {
    serviceId: 'verified_reviews',
    clientId: String(site?.client_id || '').trim(),
    requireRecord: false,
  });
  if (!sub.allowed) {
    return json({
      ok: false,
      error: sub.reason || 'subscription_inactive',
      state: sub.state,
      message: sub.reason === 'service_disabled'
        ? 'Verified Reviews add-on is currently paused globally.'
        : 'Verified Reviews add-on is inactive or expired. Ask the store owner to enable or renew it in Service & Billing.',
    }, sub.http_status || 402, request, env);
  }

  const clientIp = String(request.headers.get('x-sa-viewer-ip') || request.headers.get('cf-connecting-ip') || '').split(',')[0].trim();
  const rlOk = await checkReviewRateLimit(env, brandCode, `${auth.email}:${clientIp}`);
  if (!rlOk) {
    return json({ ok: false, error: 'rate_limited', message: 'Too many review attempts. Please wait a minute and try again.' }, 429, request, env);
  }

  const body = await readJson(request);
  const targetType = normalizeReviewTargetType(body.target_type, '');
  if (!REVIEW_TARGET_TYPES.has(targetType)) {
    return json({ ok: false, error: 'invalid_target_type', message: 'target_type must be post, course, or page.' }, 400, request, env);
  }
  const rawTargetId = String(body.target_id || '').trim().toLowerCase();
  if (!rawTargetId || !SLUG_RE.test(rawTargetId)) {
    return json({ ok: false, error: 'invalid_target_id', message: 'Valid target_id is required.' }, 400, request, env);
  }
  const invoiceId = String(body.invoice_id || '').trim();
  if (!REVIEW_INVOICE_ID_RE.test(invoiceId)) {
    return json({ ok: false, error: 'invalid_invoice_id', message: 'Enter a valid paid invoice ID.' }, 400, request, env);
  }
  const ratingNum = Number(body.rating);
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    return json({ ok: false, error: 'invalid_rating', message: 'Rating must be between 1 and 5 stars.' }, 400, request, env);
  }
  const comment = sanitizeReviewComment(body.comment);
  if (!comment || comment.length < 3) {
    return json({ ok: false, error: 'invalid_comment', message: 'Please write a short review comment (at least 3 characters).' }, 400, request, env);
  }

  const target = await resolveReviewTargetRecord(env, brandCode, targetType, rawTargetId);
  if (!target) {
    return json({ ok: false, error: 'target_not_found', message: 'Item not found.' }, 404, request, env);
  }
  if (target.record.reviews_enabled === false) {
    return json({ ok: false, error: 'reviews_disabled', message: 'Verified reviews are disabled for this item.' }, 403, request, env);
  }

  const invoiceUpper = invoiceId.toUpperCase();
  const reviews = await readBrandReviews(env, brandCode);
  const duplicate = reviews.some((r) => {
    if (!r) return false;
    const sameInvoice = String(r.invoice_id || '').trim().toUpperCase() === invoiceUpper;
    const sameTarget = String(r.target_id || '').trim().toLowerCase() === target.canonicalId;
    const rt = normalizeReviewTargetType(r.target_type);
    const sameType = rt === target.canonicalType
      || ((rt === 'post' || rt === 'page') && (target.canonicalType === 'post' || target.canonicalType === 'page'));
    return sameInvoice && sameTarget && sameType;
  });
  if (duplicate) {
    return json({ ok: false, error: 'duplicate_review', message: 'A review has already been submitted with this invoice ID for this item.' }, 409, request, env);
  }

  const verification = await verifyPaidInvoiceForReview(
    request,
    env,
    auth,
    brandCode,
    invoiceId,
    target.canonicalType,
    target.canonicalId,
    target.record,
  );
  if (!verification.ok) {
    return json({ ok: false, error: verification.error, message: verification.message }, verification.status, request, env);
  }

  const moderation = normalizeReviewModeration(site?.design_config?.reviewsModeration);
  const status = moderation === 'approve_first' ? 'pending' : 'approved';
  const reviewRecord = {
    id: `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    brand_code: brandCode,
    target_type: target.canonicalType,
    target_id: target.canonicalId,
    user_id: auth.email,
    reviewer_name: safeReviewerName(body.reviewer_name, 'Verified Customer'),
    invoice_id: invoiceUpper,
    rating: ratingNum,
    comment,
    status,
    verified_purchase: true,
    created_at: new Date().toISOString(),
  };
  await writeBrandReviews(env, brandCode, [...reviews, reviewRecord]);
  if (status === 'approved') {
    await purgeClientWorkerCache(site, env).catch(() => {});
  }
  const summary = summarizeApprovedReviews([...reviews, reviewRecord], target.canonicalType, target.canonicalId);
  return json({
    ok: true,
    status,
    verified_purchase: true,
    average_rating: summary.average_rating,
    review_count: summary.review_count,
    review: status === 'approved'
      ? publicReviewView(reviewRecord)
      : { ...publicReviewView(reviewRecord), status: 'pending' },
    message: status === 'approved'
      ? 'Thank you! Your verified review is now live.'
      : 'Thank you! Your verified review is awaiting admin approval.',
  }, 201, request, env);
}

export async function handleAdminListReviews(request, env, url) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const sub = await checkServiceActive(env, {
    serviceId: 'verified_reviews',
    clientId: String(check.site?.client_id || '').trim(),
    requireRecord: false,
  });
  const all = await readBrandReviews(env, check.brandCode);
  const filterStatus = String(url?.searchParams?.get('status') || '').trim().toLowerCase();
  const filterType = String(url?.searchParams?.get('target_type') || '').trim().toLowerCase();
  const filterId = String(url?.searchParams?.get('target_id') || '').trim().toLowerCase();
  const counts = { total: all.length, approved: 0, pending: 0, hidden: 0 };
  const targetMap = new Map();
  for (const r of all) {
    if (r?.status === 'approved') counts.approved += 1;
    else if (r?.status === 'hidden') counts.hidden += 1;
    else counts.pending += 1;
    if (!r || !r.target_id) continue;
    const tType = normalizeReviewTargetType(r.target_type);
    const tId = String(r.target_id || '').trim().toLowerCase();
    const key = `${tType}:${tId}`;
    const existing = targetMap.get(key) || { target_type: tType, target_id: tId, title: tId, reviews_enabled: true, count: 0 };
    existing.count += 1;
    targetMap.set(key, existing);
  }
  await Promise.all(Array.from(targetMap.values()).map(async (entry) => {
    const resolved = await resolveReviewTargetRecord(env, check.brandCode, entry.target_type, entry.target_id).catch(() => null);
    if (resolved && resolved.record) {
      entry.title = String(resolved.record.title || resolved.record.name || entry.target_id).trim() || entry.target_id;
      entry.reviews_enabled = resolved.record.reviews_enabled !== false;
    }
  }));
  const targets = Array.from(targetMap.values()).sort((a, b) => a.title.localeCompare(b.title));
  const filtered = all
    .filter((r) => !filterStatus || r.status === filterStatus)
    .filter((r) => !filterType || normalizeReviewTargetType(r.target_type) === filterType)
    .filter((r) => !filterId || String(r.target_id || '').toLowerCase() === filterId)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .map((r) => {
      const view = adminReviewView(r);
      if (!view) return null;
      const meta = targetMap.get(`${view.target_type}:${view.target_id.toLowerCase()}`);
      return {
        ...view,
        target_title: meta ? meta.title : view.target_id,
        target_reviews_enabled: meta ? meta.reviews_enabled : true,
      };
    })
    .filter(Boolean);
  return json({
    ok: true,
    moderation: normalizeReviewModeration(check.site?.design_config?.reviewsModeration),
    counts,
    targets,
    subscription: {
      service_id: 'verified_reviews',
      active: sub.allowed,
      state: sub.state,
      reason: sub.reason,
      days_left: sub.days_left ?? null,
      expires_at: sub.expires_at ?? null,
      price_bdt: 250,
      price_usd: 2,
    },
    reviews: filtered,
  }, 200, request, env);
}

export async function handleAdminModerateReview(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  if (body.moderation !== undefined && !body.id) {
    const nextMod = normalizeReviewModeration(body.moderation);
    const nextDesign = sanitizeDesign(
      { ...(check.site.design_config || {}), reviewsModeration: nextMod },
      DEFAULT_DESIGN,
    );
    const failure = await saveDesignAndRedeploy(request, env, check, nextDesign);
    if (failure) return failure;
    return json({ ok: true, moderation: nextMod }, 200, request, env);
  }
  const reviewId = String(body.id || '').trim();
  const action = String(body.action || '').trim().toLowerCase();
  if (!reviewId || !['approve', 'hide', 'pending', 'delete'].includes(action)) {
    return json({ ok: false, message: 'Valid review id and action (approve|hide|pending|delete) are required.' }, 400, request, env);
  }
  const all = await readBrandReviews(env, check.brandCode);
  const idx = all.findIndex((r) => r && r.id === reviewId);
  if (idx === -1) return json({ ok: false, message: 'Review not found.' }, 404, request, env);
  let next;
  let updated = null;
  if (action === 'delete') {
    next = all.filter((r) => r && r.id !== reviewId);
  } else {
    const nextStatus = action === 'approve' ? 'approved' : (action === 'hide' ? 'hidden' : 'pending');
    updated = { ...all[idx], status: nextStatus, updated_at: new Date().toISOString() };
    next = all.slice();
    next[idx] = updated;
  }
  await writeBrandReviews(env, check.brandCode, next);
  await purgeClientWorkerCache(check.site, env).catch(() => {});
  return json({
    ok: true,
    action,
    ...(updated ? { review: adminReviewView(updated) } : { deleted: reviewId }),
  }, 200, request, env);
}

export async function handleAdminDeleteReview(request, env, reviewIdParam) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const reviewId = String(reviewIdParam || '').trim();
  if (!reviewId) return json({ ok: false, message: 'Review id is required.' }, 400, request, env);
  const all = await readBrandReviews(env, check.brandCode);
  const next = all.filter((r) => r && r.id !== reviewId);
  if (next.length === all.length) return json({ ok: false, message: 'Review not found.' }, 404, request, env);
  await writeBrandReviews(env, check.brandCode, next);
  await purgeClientWorkerCache(check.site, env).catch(() => {});
  return json({ ok: true, deleted: reviewId }, 200, request, env);
}

export async function handleWorkerRecordView(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const brand = site.brand_unique_code;
  const body = await readJson(request);
  const slug = String(body.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'Invalid slug.' }, 400, request, env);

  const currentCount = await readPostViewsCount(env, brand, slug);
  const viewerUa = String(body.ua || request.headers.get('x-sa-viewer-ua') || request.headers.get('user-agent') || '').trim();
  const viewerPurpose = String(body.purpose || request.headers.get('x-sa-purpose') || request.headers.get('sec-purpose') || request.headers.get('purpose') || '').trim();
  const syntheticReq = {
    method: 'GET',
    headers: {
      get: (name) => {
        const k = String(name || '').toLowerCase();
        if (k === 'user-agent' || k === 'x-sa-viewer-ua') return viewerUa;
        if (k === 'purpose' || k === 'sec-purpose' || k === 'x-sa-purpose') return viewerPurpose;
        return request.headers.get(name) || '';
      },
    },
  };
  if (isBotOrPrefetch(syntheticReq)) {
    return json({ ok: true, slug, views_count: currentCount, counted: false, reason: 'bot_or_prefetch' }, 200, request, env);
  }

  const viewerIp = String(
    body.viewer_id
    || request.headers.get('x-sa-viewer-ip')
    || request.headers.get('cf-connecting-ip')
    || request.headers.get('x-forwarded-for')
    || '',
  ).split(',')[0].trim();
  const ipHash = await hashViewerId(`${brand}:${slug}:${viewerIp || viewerUa}`);
  const seenKey = `views_seen:${brand}:${slug}:${ipHash}`;
  const kv = env.BRAND_KV;
  if (kv) {
    try {
      const seen = await kv.get(seenKey);
      if (seen) {
        return json({ ok: true, slug, views_count: currentCount, counted: false, reason: 'debounced' }, 200, request, env);
      }
      const nextCount = currentCount + 1;
      await Promise.all([
        kv.put(postViewsKey(brand, slug), String(nextCount)),
        kv.put(seenKey, '1', { expirationTtl: VIEW_DEBOUNCE_SECONDS }),
      ]);
      return json({ ok: true, slug, views_count: nextCount, counted: true }, 200, request, env);
    } catch {
      return json({ ok: true, slug, views_count: currentCount, counted: false, reason: 'kv_error' }, 200, request, env);
    }
  }
  return json({ ok: true, slug, views_count: currentCount, counted: false, reason: 'no_kv' }, 200, request, env);
}

async function resolveBrandSiteType(env, brandCode) {
  if (!brandCode) return DEFAULT_SITE_TYPE;
  const site = await readPool(env, poolKeys.site(brandCode), null).catch(() => null);
  return normalizeSiteType(site && site.site_type) || DEFAULT_SITE_TYPE;
}

export async function handleAccountWishlist(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  }
  if (auth.brandCode && auth.brandCode !== brandCode) {
    return json({ message: 'Cross-brand wishlist access denied.' }, 403, request, env);
  }
  const siteType = await resolveBrandSiteType(env, brandCode);
  if (siteType !== 'ecommerce') {
    return json({ ok: false, error: 'wishlist_ecommerce_only', message: 'Wishlist is available only for e-commerce stores.' }, 403, request, env);
  }
  const key = wishlistKey(brandCode, auth.email);
  const rawList = await readBrandKv(env, key, []);
  const list = Array.isArray(rawList) ? rawList : [];

  if (request.method === 'GET') {
    const hydrated = await Promise.all(list.map(async (item) => {
      if (!item || !item.slug) return null;
      const slug = String(item.slug).trim().toLowerCase();
      let post = null;
      if (item.category) {
        post = await readBrandKv(env, postKeys.post(brandCode, normalizeCategorySlug(item.category), slug), null);
      }
      if (!post) {
        const loc = await findPostLocation(env, brandCode, slug);
        if (loc) post = await readBrandKv(env, postKeys.post(brandCode, loc.category, slug), null);
      }
      if (post && normalizePostStatus(post.status) !== 'draft') {
        const stock = stockView(post);
        return {
          slug: post.slug,
          category: post.category || item.category || 'general',
          title: post.title || item.title || slug,
          thumb_url: post.thumb_url || item.thumb_url || '',
          price: Number(post.price) || 0,
          out_of_stock: stock.out_of_stock,
          added_at: Number(item.added_at) || Date.now(),
        };
      }
      return {
        slug,
        category: item.category || 'general',
        title: item.title || slug,
        thumb_url: item.thumb_url || '',
        price: Number(item.price) || 0,
        out_of_stock: false,
        added_at: Number(item.added_at) || Date.now(),
      };
    }));
    return json({ ok: true, items: hydrated.filter(Boolean) }, 200, request, env);
  }

  if (request.method === 'POST') {
    const body = await readJson(request);
    const slug = String(body.slug || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return json({ message: 'Valid slug is required.' }, 400, request, env);
    const categoryInput = body.category ? normalizeCategorySlug(body.category) : '';
    let post = categoryInput
      ? await readBrandKv(env, postKeys.post(brandCode, categoryInput, slug), null)
      : null;
    if (!post) {
      const loc = await findPostLocation(env, brandCode, slug);
      if (loc) post = await readBrandKv(env, postKeys.post(brandCode, loc.category, slug), null);
    }
    if (!post || normalizePostStatus(post.status) === 'draft') {
      return json({ ok: false, error: 'post_not_found', message: 'Product not found.' }, 404, request, env);
    }
    const entry = {
      slug: post.slug,
      category: post.category || 'general',
      title: String(post.title || slug).slice(0, 140),
      thumb_url: String(post.thumb_url || ''),
      price: Math.max(0, Number(post.price) || 0),
      added_at: Date.now(),
    };
    const nextList = [entry, ...list.filter((it) => it && String(it.slug).toLowerCase() !== slug)].slice(0, WISHLIST_MAX_ITEMS);
    await writeBrandKv(env, key, nextList);
    return json({ ok: true, saved: true, item: entry, items: nextList }, 200, request, env);
  }

  if (request.method === 'DELETE') {
    const urlObj = new URL(request.url);
    const body = await readJson(request).catch(() => ({}));
    const slug = String(urlObj.searchParams.get('slug') || body.slug || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return json({ message: 'Valid slug is required.' }, 400, request, env);
    const nextList = list.filter((it) => it && String(it.slug).toLowerCase() !== slug);
    await writeBrandKv(env, key, nextList);
    return json({ ok: true, removed: true, slug, items: nextList }, 200, request, env);
  }

  return json({ message: 'Method not allowed.' }, 405, request, env);
}






// ---------- A. Site lifecycle (serial 51..500 on Account 1, then automatic rollover) ----------

export async function handleCreateSite(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const sub = String(body.subdomain || '').trim().toLowerCase();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ message: 'Valid brand_unique_code is required.' }, 400, request, env);
  }
  if (!SUBDOMAIN_RE.test(sub)) {
    return json({ message: 'Subdomain must be 3-50 lowercase letters, numbers, or hyphens.' }, 400, request, env);
  }
  // site_type is chosen in WebsiteBuilderHub before Create can be pressed. A missing value is
  // treated as "ecommerce" for older clients; anything else must be ecommerce or edtech.
  const requestedSiteType = body.site_type === undefined || body.site_type === null || body.site_type === ''
    ? DEFAULT_SITE_TYPE
    : normalizeSiteType(body.site_type);
  if (!requestedSiteType) {
    return json({
      message: 'site_type must be "ecommerce" or "edtech".',
      allowed: SITE_TYPES,
    }, 400, request, env);
  }

  const existing = await readPool(env, poolKeys.site(brandCode), null);
  if (existing) {
    if (existing.owner_email && existing.owner_email !== auth.email) {
      return json({ message: 'Forbidden.' }, 403, request, env);
    }
    const existingHost = normalizeHostname(existing.subdomain || existing.site_url || '');
    const existingSiteUrl = existing.site_url || (existingHost ? `https://${existingHost}` : '');
    const existingAccount = findAccountBySlot(env, existing.account_slot);
    const existingWorkersDev = await lookupAccountWorkersDevSubdomain(existingAccount, env);
    const existingWorkerUrl = resolveNoCodeClientWorkerUrl(env, existingAccount, existing, existingHost, existingWorkersDev);
    const existingCustomDomain = Array.isArray(existing.custom_domains)
      ? (typeof existing.custom_domains[0] === 'string' ? existing.custom_domains[0] : (existing.custom_domains[0]?.hostname || ''))
      : '';
    if (existingHost) {
      if (existingWorkerUrl && existingAccount && existing.worker_name) {
        await enableWorkerWorkersDevRoute({
          cfToken: existingAccount.apiToken,
          accountId: existingAccount.accountId,
          workerName: existing.worker_name,
        });
      }
      if (existingWorkerUrl && existing.client_worker_url !== existingWorkerUrl) {
        existing.client_worker_url = existingWorkerUrl;
        existing.updated_at = new Date().toISOString();
        await writePool(env, poolKeys.site(brandCode), existing);
      }
      await refreshNoCodeSubdomainRegistry(env, {
        hostname: existingHost,
        brandCode,
        status: existing.status || 'on',
        siteUrl: existingSiteUrl,
        clientWorkerUrl: existingWorkerUrl,
        siteType: normalizeSiteType(existing.site_type) || DEFAULT_SITE_TYPE,
        siteName: existing.design_config?.siteName || '',
        customDomain: existingCustomDomain,
      });
      if (existingWorkerUrl && Array.isArray(existing.custom_domains)) {
        for (const item of existing.custom_domains) {
          const customHost = normalizeHostname(typeof item === 'string' ? item : item?.hostname);
          if (!customHost || customHost === existingHost) continue;
          const customRec = await readServiceHostRecord(env, customHost);
          if (customRec?.brand_unique_code && customRec.brand_unique_code !== brandCode) continue;
          await upsertServiceHost(env, {
            hostname: customHost,
            brandCode,
            status: existing.status || 'on',
            siteUrl: `https://${customHost}`,
            mode: 'nocode',
            siteMode: 'nocode',
            subdomain: existingHost,
            customDomain: customHost,
            clientWorkerUrl: existingWorkerUrl,
          });
        }
      }
    }
    if (!existingWorkerUrl) {
      return json({
        ok: false,
        code: 'MISSING_WORKERS_DEV_SUBDOMAIN',
        message: 'Set CF_WORKERS_DEV_SUBDOMAIN (or enable a workers.dev subdomain on this Cloudflare account) so No-Code sites resolve to a real *.workers.dev worker URL instead of timing out with HTTP 522.',
        site: publicSiteView(existing),
      }, 503, request, env);
    }
    let currentSite = existing;
    if (existingAccount && existing.worker_name) {
      const design = sanitizeDesign(existing.design_config || {}, DEFAULT_DESIGN);
      try {
        currentSite = await redeploySite(env, existing, design, existing.status);
        await purgeClientWorkerCache(currentSite, env);
      } catch (error) {
        return json({
          ok: false,
          code: 'REDEPLOY_FAILED',
          message: `Redeploy failed: ${error.message}`,
          site: publicSiteView(existing),
        }, 503, request, env);
      }
    }
    return json({ message: 'A site already exists for this brand.', site: publicSiteView(currentSite) }, 409, request, env);
  }

  const accounts = getConfiguredAccounts(env);
  if (!accounts.length) {
    return json({
      message: 'No Cloudflare account is configured. Set CF_ACCOUNT_1_ID plus the CF_ACCOUNT_1_TOKEN secret.',
      code: 'NO_ACCOUNT',
    }, 503, request, env);
  }

  const limit = getAccountLimit(env);
  const counters = await readPool(env, poolKeys.counters, {});
  const assignment = allocateSerial({ counters, limit, slots: accounts.map((account) => account.slot) });
  if (!assignment) {
    return json({
      message: `All configured Cloudflare accounts reached the ${limit}-worker limit. Add CF_ACCOUNT_N_ID + CF_ACCOUNT_N_TOKEN to roll over automatically.`,
      code: 'POOL_EXHAUSTED',
      accounts_configured: accounts.length,
      limit,
    }, 503, request, env);
  }

  const account = accounts.find((item) => item.slot === assignment.slot);
  const rootDomain = account.rootDomain || String(env.SITE_ROOT_DOMAIN || '').trim().toLowerCase();
  const fullSubdomain = rootDomain ? `${sub}.${rootDomain}` : '';
  if (fullSubdomain && !HOSTNAME_RE.test(fullSubdomain)) {
    return json({ message: 'SITE_ROOT_DOMAIN is not configured properly.' }, 500, request, env);
  }
  if (fullSubdomain) {
    const taken = await readPool(env, poolKeys.hostname(fullSubdomain), null);
    if (taken) return json({ message: 'This subdomain is already taken.' }, 409, request, env);
  }

  const workerName = `nc-${brandCode.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48)}`;
  const workersDevSubdomain = await lookupAccountWorkersDevSubdomain(account, env);
  const clientWorkerUrl = resolveNoCodeClientWorkerUrl(
    env,
    account,
    { worker_name: workerName, subdomain: fullSubdomain },
    fullSubdomain,
    workersDevSubdomain,
  );
  if (!clientWorkerUrl) {
    return json({
      ok: false,
      code: 'MISSING_WORKERS_DEV_SUBDOMAIN',
      message: 'Set CF_WORKERS_DEV_SUBDOMAIN (or enable a workers.dev subdomain on this Cloudflare account) so No-Code sites resolve to a real *.workers.dev worker URL instead of timing out with HTTP 522.',
    }, 503, request, env);
  }

  const designInput = {
    ...(body.design && typeof body.design === 'object' ? body.design : {}),
    ...(typeof body.siteName === 'string' ? { siteName: body.siteName } : {}),
    categories: (body.design && body.design.categories) || body.categories || [],
  };
  const design = sanitizeDesign(designInput, DEFAULT_DESIGN);

  const workerKey = randomSecret(32);
  const workerKeyHash = await sha256Hex(workerKey);

  // 1. Deploy the Client Worker straight into the account that owns this serial
  //    (and enable its distinct *.workers.dev route).
  //    SITE_TYPE decides the fixed /account buttons + the edtech Products/Shop button.
  await deployClientWorkerScript({
    env,
    account,
    workerName,
    brandCode,
    design,
    workerKey,
    siteType: requestedSiteType,
    status: 'on',
  });

  // 2. Free-subdomain route lives in THIS account's own zone (cross-account routes fail).
  let routeId = null;
  if (fullSubdomain && account.zoneId && ZONE_ID_RE.test(account.zoneId)) {
    const route = await attachZoneRoute({
      cfToken: account.apiToken,
      zoneId: account.zoneId,
      pattern: `${fullSubdomain}/*`,
      workerName,
    });
    routeId = route?.id || null;
  }

  const now = new Date().toISOString();
  const siteRecord = {
    brand_unique_code: brandCode,
    site_type: requestedSiteType,
    owner_email: auth.email,
    account_slot: String(assignment.slot),
    cf_account_id: account.accountId,
    zone_id: account.zoneId || '',
    worker_name: workerName,
    worker_key: workerKey,
    worker_key_hash: workerKeyHash,
    serial: assignment.serial,
    subdomain: fullSubdomain,
    site_url: fullSubdomain ? `https://${fullSubdomain}` : '',
    client_worker_url: clientWorkerUrl,
    route_id: routeId,
    custom_domains: [],
    domain_routes: {},
    design_config: design,
    status: 'on',
    created_at: now,
    updated_at: now,
    last_deployed_at: now,
  };

  const previous = counters?.[assignment.slot] || {};
  const nextCounters = {
    ...counters,
    [assignment.slot]: {
      used: assignment.used + 1,
      active: Math.max(0, Number(previous.active) || 0) + 1,
      last_serial: assignment.serial,
      serial_start: assignment.range.start,
      serial_end: assignment.range.end,
      limit,
    },
  };
  const perAccount = await readPool(env, poolKeys.sites, {});
  const slotSites = Array.isArray(perAccount?.[assignment.slot]) ? perAccount[assignment.slot] : [];
  const nextSites = { ...perAccount, [assignment.slot]: [...slotSites, brandCode] };
  const index = await readPool(env, poolKeys.index, []);
  const ownerList = await readPool(env, poolKeys.owner(auth.email), []);

  await Promise.all([
    writePool(env, poolKeys.site(brandCode), siteRecord),
    writePool(env, poolKeys.counters, nextCounters),
    writePool(env, poolKeys.sites, nextSites),
    writePool(env, poolKeys.index, index.includes(brandCode) ? index : [...index, brandCode]),
    writePool(env, poolKeys.owner(auth.email), ownerList.includes(brandCode) ? ownerList : [...ownerList, brandCode]),
    fullSubdomain ? writePool(env, poolKeys.hostname(fullSubdomain), brandCode) : Promise.resolve(true),
    // New category-scoped post keys + the legacy empty index (kept for older data/tests).
    writeBrandKv(env, postKeys.categories(brandCode), []),
    writeBrandKv(env, postKeys.legacyIndex(brandCode), []),
    writeBrandKv(env, courseKeys.index(brandCode), []),
    fullSubdomain ? refreshNoCodeSubdomainRegistry(env, {
      hostname: fullSubdomain,
      brandCode,
      status: 'on',
      siteUrl: siteRecord.site_url,
      clientWorkerUrl,
      siteType: requestedSiteType,
      siteName: design.siteName,
      customDomain: '',
    }) : Promise.resolve(true),
  ]);

  return json({
    ok: true,
    serial: assignment.serial,
    account_slot: String(assignment.slot),
    site: publicSiteView(siteRecord),
  }, 201, request, env);
}
export async function handleListSites(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const codes = await readPool(env, poolKeys.owner(auth.email), []);
  const list = Array.isArray(codes) ? codes : [];
  const sites = (await Promise.all(list.map((code) => readPool(env, poolKeys.site(code), null))))
    .filter(Boolean)
    .map(publicSiteView);
  return json({ ok: true, sites }, 200, request, env);
}

export async function handleGetSite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);
  return json({ ok: true, site: publicSiteView(site) }, 200, request, env);
}

function mergeDesignPreservingExisting(existingDesign, incomingDesign) {
  const merged = { ...(existingDesign && typeof existingDesign === 'object' ? existingDesign : {}) };
  if (!incomingDesign || typeof incomingDesign !== 'object') return merged;
  for (const [k, v] of Object.entries(incomingDesign)) {
    if (v === undefined || v === null) continue;
    // Never overwrite existing branding/content fields with blank strings or empty arrays
    // during automatic/partial redeploys (use clear_branding: true for explicit resets).
    if (typeof v === 'string' && v.trim() === '' && typeof merged[k] === 'string' && merged[k].trim() !== '') {
      continue;
    }
    if (
      Array.isArray(v)
      && v.length === 0
      && Array.isArray(merged[k])
      && merged[k].length > 0
      && k !== 'adBanners'
      && k !== 'ad_banners'
      && k !== 'homepageRows'
      && k !== 'homepage_rows'
    ) {
      continue;
    }
    merged[k] = v;
  }
  return merged;
}

export async function handleRedeploySite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const body = request.method === 'POST'
    ? await request.json().catch(() => ({}))
    : {};
  const clearBranding = body?.clear_branding === true || body?.clearBranding === true;
  const rawDesign = site.design_config && typeof site.design_config === 'object' ? site.design_config : {};
  const incomingDesign = body?.design && typeof body.design === 'object' && !Array.isArray(body.design)
    ? body.design
    : null;
  let designInput = clearBranding
    ? {
        ...rawDesign,
        siteName: '',
        tagline: '',
        logoUrl: '',
        faviconUrl: '',
        siteNameColor: '',
        footerNote: '',
        socialLinks: [],
        orderAccessUrl: '',
        orderAccessEnabled: false,
      }
    : (incomingDesign ? mergeDesignPreservingExisting(rawDesign, incomingDesign) : { ...rawDesign });
  // Keep logo synced with the single canonical Brand logo when not explicitly cleared/supplied.
  if (!clearBranding && !(incomingDesign && typeof incomingDesign.logoUrl === 'string' && incomingDesign.logoUrl.trim())) {
    const brandRecord = await readBrandKv(env, `brand:${brandCode}`, null).catch(() => null);
    const liveBrandLogo = typeof brandRecord?.logo_url === 'string' ? brandRecord.logo_url.trim() : '';
    if (liveBrandLogo) designInput = { ...designInput, logoUrl: liveBrandLogo };
  }
  const design = sanitizeDesign(designInput, DEFAULT_DESIGN);
  try {
    const saved = await redeploySite(env, site, design, site.status);
    await purgeClientWorkerCache(saved, env);
    return json({ ok: true, brand_unique_code: brandCode, cleared_branding: clearBranding, site: publicSiteView(saved) }, 200, request, env);
  } catch (error) {
    return json({ message: `Redeploy failed: ${error.message}` }, 503, request, env);
  }
}

export async function handleDeleteSite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  return json({
    ok: false,
    error: 'delete_disabled',
    message: 'No-Code sites cannot be deleted once created.',
  }, 403, request, env);
}

// Keep legacy internal helper unreachable from DELETE /api/nc/sites/:brandCode
async function _legacyDeleteSiteDisabled(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const account = findAccountBySlot(env, site.account_slot);
  if (account && site.route_id && site.zone_id) {
    await deleteZoneRoute({ cfToken: account.apiToken, zoneId: site.zone_id, routeId: site.route_id }).catch(() => {});
  }
  if (account && site.domain_routes) {
    for (const [host, meta] of Object.entries(site.domain_routes)) {
      if (meta?.route_id && meta?.zone_id) {
        await deleteZoneRoute({ cfToken: account.apiToken, zoneId: meta.zone_id, routeId: meta.route_id }).catch(() => {});
      }
      await removeServiceHost(env, host).catch(() => {});
    }
  }
  if (site.subdomain) await removeServiceHost(env, site.subdomain).catch(() => {});

  const categories = await readCategoryList(env, brandCode);
  const legacyPosts = normalizePostIndex(await readBrandKv(env, postKeys.legacyIndex(brandCode), []));
  const postKeysToDelete = [postKeys.categories(brandCode), postKeys.legacyIndex(brandCode), courseKeys.index(brandCode), reviewKeys.store(brandCode)];
  for (const category of categories) {
    const index = await readCategoryIndex(env, brandCode, category);
    postKeysToDelete.push(postKeys.index(brandCode, category));
    for (const post of index) postKeysToDelete.push(postKeys.post(brandCode, category, post.slug));
  }
  for (const post of legacyPosts) postKeysToDelete.push(postKeys.legacyPost(brandCode, post.slug));
  const courseIds = await readBrandKv(env, courseKeys.index(brandCode), []);
  for (const courseId of Array.isArray(courseIds) ? courseIds : []) {
    postKeysToDelete.push(courseKeys.course(brandCode, courseId));
  }
  await Promise.all(postKeysToDelete.map((key) => brandKv(env).delete(key).catch(() => {})));

  const counters = await readPool(env, poolKeys.counters, {});
  const previous = counters?.[site.account_slot] || {};
  // `used` stays monotonic so a serial is never reissued; only the active count drops.
  const nextCounters = {
    ...counters,
    [site.account_slot]: {
      ...previous,
      active: Math.max(0, (Number(previous.active) || 0) - 1),
    },
  };
  const perAccount = await readPool(env, poolKeys.sites, {});
  const slotSites = (Array.isArray(perAccount?.[site.account_slot]) ? perAccount[site.account_slot] : [])
    .filter((code) => code !== brandCode);
  const ownerList = (await readPool(env, poolKeys.owner(site.owner_email), [])).filter((code) => code !== brandCode);
  const index = (await readPool(env, poolKeys.index, [])).filter((code) => code !== brandCode);

  await Promise.all([
    poolKv(env).delete(poolKeys.site(brandCode)),
    site.subdomain ? poolKv(env).delete(poolKeys.hostname(site.subdomain)).catch(() => {}) : Promise.resolve(true),
    writePool(env, poolKeys.counters, nextCounters),
    writePool(env, poolKeys.sites, { ...perAccount, [site.account_slot]: slotSites }),
    writePool(env, poolKeys.owner(site.owner_email), ownerList),
    writePool(env, poolKeys.index, index),
  ]);

  return json({ ok: true, deleted: brandCode }, 200, request, env);
}

// ---------- B. Domains (route must live in the account that owns the Worker) ----------

export async function handleAttachDomain(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const hostname = normalizeHostname(body.hostname);
  const zoneId = String(body.cf_zone_id || '').trim();
  const routeType = body.route_type === 'custom_domain' ? 'custom_domain' : 'route';

  if (!BRAND_CODE_RE.test(brandCode) || !HOSTNAME_RE.test(hostname) || !ZONE_ID_RE.test(zoneId)) {
    return json({ message: 'Valid brand_unique_code, hostname, and cf_zone_id are required.' }, 400, request, env);
  }

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const account = findAccountBySlot(env, site.account_slot);
  if (!account) {
    return json({ message: `Cloudflare account slot ${site.account_slot} is not configured.` }, 503, request, env);
  }

  let routeId = null;
  try {
    if (routeType === 'custom_domain') {
      const domain = await attachWorkerCustomDomain({
        cfToken: account.apiToken,
        accountId: account.accountId,
        zoneId,
        hostname,
        workerName: site.worker_name,
      });
      routeId = domain?.id || null;
    } else {
      const route = await attachZoneRoute({
        cfToken: account.apiToken,
        zoneId,
        pattern: `${hostname}/*`,
        workerName: site.worker_name,
      });
      routeId = route?.id || null;
    }
  } catch (error) {
    return json({
      message: `Could not attach ${hostname}: ${error.message}. The zone must belong to Cloudflare account slot ${site.account_slot}.`,
    }, 502, request, env);
  }

  const nextDomains = (site.custom_domains || []).includes(hostname)
    ? site.custom_domains
    : [...(site.custom_domains || []), hostname];
  const nextRoutes = { ...(site.domain_routes || {}), [hostname]: { zone_id: zoneId, route_id: routeId, route_type: routeType } };

  const siteSubdomain = normalizeHostname(site.subdomain || '');
  const attachWorkerUrl = resolveNoCodeClientWorkerUrl(env, account, site, hostname);

  await Promise.all([
    writePool(env, poolKeys.site(brandCode), {
      ...site,
      custom_domains: nextDomains,
      domain_routes: nextRoutes,
      ...(attachWorkerUrl && !site.client_worker_url ? { client_worker_url: attachWorkerUrl } : {}),
      updated_at: new Date().toISOString(),
    }),
    upsertServiceHost(env, {
      hostname,
      brandCode,
      status: site.status || 'on',
      siteUrl: `https://${hostname}`,
      mode: 'nocode',
      siteMode: 'nocode',
      subdomain: siteSubdomain,
      customDomain: hostname,
      ...(attachWorkerUrl ? { clientWorkerUrl: attachWorkerUrl } : {}),
    }),
  ]);

  return json({ ok: true, hostname, route_type: routeType, cf_route_id: routeId }, 200, request, env);
}

export async function handleDetachDomain(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const hostname = normalizeHostname(body.hostname);
  if (!BRAND_CODE_RE.test(brandCode) || !HOSTNAME_RE.test(hostname)) {
    return json({ message: 'Valid brand_unique_code and hostname are required.' }, 400, request, env);
  }

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const meta = site.domain_routes?.[hostname];
  const account = findAccountBySlot(env, site.account_slot);
  if (account && meta?.route_type === 'route' && meta?.route_id && meta?.zone_id) {
    await deleteZoneRoute({ cfToken: account.apiToken, zoneId: meta.zone_id, routeId: meta.route_id }).catch(() => {});
  }

  const nextRoutes = { ...(site.domain_routes || {}) };
  delete nextRoutes[hostname];
  const nextDomains = (site.custom_domains || []).filter((domain) => domain !== hostname);

  await Promise.all([
    removeServiceHost(env, hostname).catch(() => {}),
    writePool(env, poolKeys.site(brandCode), {
      ...site,
      custom_domains: nextDomains,
      domain_routes: nextRoutes,
      updated_at: new Date().toISOString(),
    }),
  ]);

  return json({ ok: true, detached: hostname }, 200, request, env);
}
export async function handleDomainStatus(request, env, url) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(url.searchParams.get('brand_unique_code') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ message: 'Valid brand_unique_code is required.' }, 400, request, env);
  }

  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  return json({
    ok: true,
    subdomain: site.subdomain,
    status: site.status || 'on',
    custom_domains: site.custom_domains || [],
    domain_routes: site.domain_routes || {},
  }, 200, request, env);
}

// ---------- C. Account pool stats (authenticated; no account IDs or tokens leak) ----------

export async function handleAccountsStats(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const limit = getAccountLimit(env);
  const accounts = getConfiguredAccounts(env);
  const counters = await readPool(env, poolKeys.counters, {});
  const stats = accounts.map((account) => {
    const range = computeSerialRange(account.slot, limit);
    const used = Math.max(0, Number(counters?.[account.slot]?.used) || 0);
    return {
      slot: account.slot,
      serial_start: range.start,
      serial_end: range.end,
      capacity: range.capacity,
      used_workers: used,
      active_sites: Math.max(0, Number(counters?.[account.slot]?.active) || 0),
      remaining: Math.max(0, range.capacity - used),
      zone_configured: Boolean(account.zoneId),
    };
  });

  return json({
    ok: true,
    first_serial: FIRST_SITE_SERIAL,
    needs_next_account: stats.length > 0 && stats.every((entry) => entry.remaining === 0),
    accounts: stats,
  }, 200, request, env);
}

// ---------- D. Live site data API (Client Worker -> Middle Worker) ----------

export async function handleWorkerGetPosts(request, env, url) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const brand = site.brand_unique_code;
  const requestedCategory = url && url.searchParams.get('category')
    ? normalizeCategorySlug(url.searchParams.get('category'))
    : '';
  const includeHidden = Boolean(url && url.searchParams.get('include_hidden') === '1');
  const index = requestedCategory
    ? await readCategoryIndex(env, brand, requestedCategory)
    : await readAllPostIndex(env, brand);
  const postsWithViews = await attachViewsCounts(env, brand, includeHidden ? index : filterPublicPosts(index));
  const posts = await attachReviewStats(env, brand, postsWithViews);
  return json({
    ok: true,
    category: requestedCategory || '',
    categories: await readCategoryList(env, brand),
    posts,
  }, 200, request, env);
}

// Public single post lookup: /api/nc/v1/posts/:slug (legacy) or /:category/:slug (new keys).
export async function handleWorkerGetPost(request, env, slug, categoryParam) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(cleanSlug)) return json({ message: 'Invalid slug.' }, 400, request, env);
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const brand = site.brand_unique_code;

  let post = null;
  if (categoryParam) {
    const category = normalizeCategorySlug(categoryParam);
    post = await readBrandKv(env, postKeys.post(brand, category, cleanSlug), null);
  } else {
    const location = await findPostLocation(env, brand, cleanSlug);
    if (location) post = await readBrandKv(env, postKeys.post(brand, location.category, cleanSlug), null);
    if (!post) post = await readBrandKv(env, postKeys.legacyPost(brand, cleanSlug), null);
  }
  if (!post) return json({ message: 'Post not found.' }, 404, request, env);
  if (normalizePostStatus(post.status) === 'draft') {
    return json({ message: 'Post not found.' }, 404, request, env);
  }
  const [viewsCount, allReviews] = await Promise.all([
    readPostViewsCount(env, brand, cleanSlug),
    readBrandReviews(env, brand),
  ]);
  const targetType = post.is_custom_page === true ? 'page' : 'post';
  const summary = summarizeApprovedReviews(allReviews, targetType, cleanSlug);
  return json({
    ok: true,
    post: {
      ...post,
      show_views: post.show_views !== false,
      reviews_enabled: post.reviews_enabled !== false,
      views_count: viewsCount,
      rating: summary.review_count > 0 ? summary.average_rating : (Number(post.rating) || 0),
      rating_count: summary.review_count > 0 ? summary.review_count : (Number(post.rating_count) || 0),
      reviews: summary.approved
        .slice()
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .map(publicReviewView),
    },
  }, 200, request, env);
}

// sitemap.xml source: public (isHidden !== true) posts only, serial order per category.
export async function handleWorkerGetSitemap(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const brand = site.brand_unique_code;
  const posts = filterPublicPosts(await readAllPostIndex(env, brand));
  return json({
    ok: true,
    brand_unique_code: brand,
    site_url: site.site_url || (site.subdomain ? `https://${site.subdomain}` : ''),
    categories: await readCategoryList(env, brand),
    posts: posts.map((post) => ({
      slug: post.slug,
      title: post.title,
      category: post.category,
      serial: post.serial,
      updated_at: post.updated_at || '',
    })),
  }, 200, request, env);
}

export async function handleWorkerGetBrand(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const design = site.design_config || DEFAULT_DESIGN;
  const siteType = normalizeSiteType(site.site_type) || DEFAULT_SITE_TYPE;
  return json({
    ok: true,
    brand: {
      brand_unique_code: site.brand_unique_code,
      site_type: siteType,
      account_menu: accountMenuFor(siteType),
      name: design.siteName || site.brand_unique_code,
      logo_url: design.logoUrl || '',
      subdomain: site.subdomain || '',
      site_url: site.site_url || '',
      status: site.status || 'on',
      custom_domains: site.custom_domains || [],
      categories: design.categories || [],
    },
  }, 200, request, env);
}

export async function handleVerifyAllowedHost(request, env, url) {
  const host = normalizeHostname(url.searchParams.get('host') || '');
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  if (!HOSTNAME_RE.test(host) || !BRAND_CODE_RE.test(brandCode)) {
    return json({ ok: false, allowed: false }, 400, request, env);
  }
  const entry = await readServiceHost(env, host);
  const allowed = Boolean(entry && entry.brandUniqueCode === brandCode && entry.status !== 'off');
  return json({ ok: true, allowed, status: entry ? entry.status : 'unknown' }, 200, request, env);
}

const SAFE_MEDIA_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const PUBLIC_COURSE_FILE_RE = /^[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp|pdf)$/i;

export function isSafePublicMediaKey(objectKey) {
  if (typeof objectKey !== 'string' || !objectKey || objectKey.length > 300) return false;
  if (objectKey.startsWith('/') || objectKey.includes('..') || objectKey.includes('\\') || objectKey.includes('%') || objectKey.includes('//')) {
    return false;
  }
  if (/[\u0000-\u001f\u007f]/.test(objectKey)) return false;
  const parts = objectKey.split('/');
  if (parts.some((seg) => !seg || seg === '.' || seg === '..' || !SAFE_MEDIA_SEGMENT_RE.test(seg))) return false;
  // Legacy layout: nc-sites/{brand}/{media|docs}/{file} and public promo videos: nc-sites/{brand}/videos/{uuid}.{mp4|webm}
  if (parts[0] === 'nc-sites') {
    if (parts.length < 3) return false;
    if (parts[2] === 'videos') {
      return parts.length === 4
        && BRAND_CODE_RE.test(parts[1])
        && PUBLIC_VIDEO_FILE_RE.test(parts[3]);
    }
    return true;
  }
  // Course layout written by handleAdminUpload: {brandCode}/{courseId}/{thumbnails|notes}/{uuid}.{ext}
  if (parts.length === 4) {
    const [brandCode, courseId, kind, file] = parts;
    return BRAND_CODE_RE.test(brandCode)
      && /^[a-z0-9][a-z0-9_-]{0,59}$/i.test(courseId)
      && (kind === 'thumbnails' || kind === 'notes')
      && PUBLIC_COURSE_FILE_RE.test(file);
  }
  return false;
}

// Public R2 media reader (fallback when no public R2 custom domain is bound)
export async function handleGetPublicMedia(env, objectKey, request = null) {
  if (!env.SITE_ASSETS) return new Response('Storage unavailable', { status: 503 });
  if (!isSafePublicMediaKey(objectKey)) {
    return new Response('Not found', { status: 404 });
  }
  const rangeHeader = request?.headers?.get?.('range') || '';
  const object = await env.SITE_ASSETS.get(objectKey);
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'content-length,content-range,accept-ranges',
  });
  if (typeof object.writeHttpMetadata === 'function') {
    object.writeHttpMetadata(headers);
  }
  if (!headers.get('content-type')) {
    headers.set('content-type', inferEdtechMime(objectKey, 'application/octet-stream'));
  }

  const totalSize = Number(object.size);
  if (rangeHeader && Number.isFinite(totalSize) && totalSize > 0) {
    const parsedRange = parseByteRange(rangeHeader, totalSize);
    if (parsedRange?.invalid) {
      headers.set('content-range', `bytes */${totalSize}`);
      return new Response(null, { status: 416, headers });
    }
    if (parsedRange) {
      const rangedObj = await env.SITE_ASSETS.get(objectKey, {
        range: { offset: parsedRange.offset, length: parsedRange.length },
      }).catch(() => null);
      let sliceBody = null;
      if (rangedObj && rangedObj.range) {
        sliceBody = rangedObj.body;
      } else if (object.body && (object.body instanceof Uint8Array || object.body instanceof ArrayBuffer)) {
        const bytes = object.body instanceof Uint8Array ? object.body : new Uint8Array(object.body);
        sliceBody = bytes.slice(parsedRange.offset, parsedRange.end + 1);
      }
      if (sliceBody !== null) {
        headers.set('content-range', `bytes ${parsedRange.offset}-${parsedRange.end}/${totalSize}`);
        headers.set('content-length', String(parsedRange.length));
        return new Response(sliceBody, { status: 206, headers });
      }
    }
  }

  if (Number.isFinite(totalSize) && totalSize >= 0) {
    headers.set('content-length', String(totalSize));
  }
  return new Response(object.body, { headers });
}


// ---------- E. Admin panel API (JWT + site ownership; no super-admin list) ----------

async function requireOwnedSite(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return { error: json({ ok: false, error: 'auth_required', message: 'Authentication required.' }, 401, request, env) };

  // x-brand-code is preferred; x-site-host (subdomain / custom domain) is resolved through the
  // hostname registry so the dashboard can call this API without knowing the brand code.
  let brandCode = String(request.headers.get('x-brand-code') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) brandCode = String(auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    const host = normalizeHostname(request.headers.get('x-site-host') || '');
    if (host && HOSTNAME_RE.test(host)) {
      const mapped = await readPool(env, poolKeys.hostname(host), null);
      if (typeof mapped === 'string') brandCode = mapped.trim();
    }
  }
  if (!BRAND_CODE_RE.test(brandCode)) {
    return { error: json({ message: 'Valid x-brand-code or x-site-host header is required.' }, 400, request, env) };
  }
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return { error: json({ message: 'Site not found.' }, 404, request, env) };
  const ownerEmail = String(site.owner_email || '').trim().toLowerCase();
  const authEmail = String(auth.email || '').trim().toLowerCase();
  if (!ownerEmail || ownerEmail !== authEmail) {
    return { error: json({ message: 'Forbidden.' }, 403, request, env) };
  }
  return { auth, site, brandCode };
}

export async function handleAdminSession(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  return json({ ok: true, owner: true }, 200, request, env);
}

async function saveDesignAndRedeploy(request, env, check, design) {
  try {
    const saved = await redeploySite(env, check.site, design, check.site.status);
    await purgeClientWorkerCache(saved, env);
    return null;
  } catch (error) {
    return json({ message: `Redeploy failed: ${error.message}` }, 503, request, env);
  }
}

// Full design (colours, sizes, radii, social links, order button, categories) in one call.
export async function handleAdminUpdateDesign(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const design = sanitizeDesign(body, check.site.design_config || DEFAULT_DESIGN);
  const failure = await saveDesignAndRedeploy(request, env, check, design);
  if (failure) return failure;
  return json({ ok: true, design }, 200, request, env);
}

export async function handleAdminSaveCategories(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const rawList = Array.isArray(body.categories) ? body.categories : [];
  const existingIds = new Set(
    (Array.isArray(check.site?.design_config?.categories) ? check.site.design_config.categories : [])
      .map((c) => String(c?.id || c?.slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40))
      .filter(Boolean),
  );
  for (const raw of rawList.slice(0, 50)) {
    const id = String(raw?.id || raw?.slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
    const name = String(raw?.name || '').trim();
    if (!id || !name) continue;
    const rawDesc = typeof raw?.description === 'string' ? raw.description : '';
    if (rawDesc.length > 500) {
      return json({
        ok: false,
        error: 'description_too_long',
        category_id: id,
        message: `Category "${name}" description must be 500 characters or fewer.`,
      }, 400, request, env);
    }
    const isNew = !existingIds.has(id);
    if (isNew && !rawDesc.trim()) {
      return json({
        ok: false,
        error: 'description_required',
        category_id: id,
        message: `Category "${name}" requires an SEO description (up to 500 characters).`,
      }, 400, request, env);
    }
  }

  const categories = sanitizeCategories(rawList);
  const design = sanitizeDesign(
    { ...(check.site.design_config || {}), categories },
    DEFAULT_DESIGN,
  );
  const failure = await saveDesignAndRedeploy(request, env, check, design);
  if (failure) return failure;
  return json({ ok: true, categories: design.categories }, 200, request, env);
}

export async function handleAdminSaveSocial(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const design = sanitizeDesign(
    { ...(check.site.design_config || {}), socialLinks: body.socialLinks },
    DEFAULT_DESIGN,
  );
  const failure = await saveDesignAndRedeploy(request, env, check, design);
  if (failure) return failure;
  return json({ ok: true, socialLinks: design.socialLinks }, 200, request, env);
}

export async function handleAdminSaveOrderAccess(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const design = sanitizeDesign(
    {
      ...(check.site.design_config || {}),
      orderAccessLabel: body.orderAccessLabel,
      orderAccessUrl: body.orderAccessUrl,
      orderAccessEnabled: body.orderAccessEnabled,
    },
    DEFAULT_DESIGN,
  );
  const failure = await saveDesignAndRedeploy(request, env, check, design);
  if (failure) return failure;
  return json({
    ok: true,
    orderAccessLabel: design.orderAccessLabel,
    orderAccessUrl: design.orderAccessUrl,
    orderAccessEnabled: design.orderAccessEnabled,
  }, 200, request, env);
}

// Turn a site on/off. "off" blocks every login through SOCIAL_AGENT_WEBSITE_SERVICE_KV.
export async function handleAdminSiteStatus(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const status = body.status === 'off' ? 'off' : 'on';
  const design = sanitizeDesign(check.site.design_config || {}, DEFAULT_DESIGN);
  const failure = await saveDesignAndRedeploy(request, env, check, design);
  if (failure) return failure;

  const hosts = [check.site.subdomain, ...(check.site.custom_domains || [])].filter(Boolean);
  await Promise.all(hosts.map((host) => upsertServiceHost(env, {
    hostname: host,
    brandCode: check.brandCode,
    status,
    siteUrl: check.site.site_url,
  })));

  return json({ ok: true, status, hosts }, 200, request, env);
}

export async function handleAdminPurge(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const purged = await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, purged }, 200, request, env);
}

// ---------- F. Posts ----------
// KV only: posts_index:{brand}:{category_slug} (serial summaries) +
// post:{brand}:{category_slug}:{post_slug} (full data + SEO + hidden + course_id).
// serial is admin controlled (max+1 when omitted) and every list is served serial-sorted.

function parsePostFields(body, existing, siteType = '') {
  const base = existing || {};
  const keywordsInput = body.seoKeywords !== undefined ? body.seoKeywords : base.seoKeywords;
  const keywords = Array.isArray(keywordsInput)
    ? keywordsInput.map((item) => String(item).trim()).filter(Boolean).slice(0, 20)
    : String(keywordsInput || '').split(',').map((item) => item.trim()).filter(Boolean).slice(0, 20);
  const thumbInput = body.thumb_url !== undefined ? body.thumb_url : (body.thumb !== undefined ? body.thumb : base.thumb_url);
  const typeInput = String(body.product_type !== undefined ? body.product_type : (base.product_type || '')).trim().toLowerCase();
  // Legacy post types stay valid; the four payment product types are accepted too so a
  // product can carry the exact checkout policy (physical_cod / advance / full / digital).
  // `gadget` is the E-commerce electronics type: it additionally REQUIRES authenticity_type.
  const productType = [
    'physical', 'digital', 'course', 'just_form', 'gadget',
    'physical_cod', 'physical_advance', 'physical_full_payment',
  ].includes(typeInput)
    ? typeInput
    : (base.product_type || 'digital');
  // E-commerce / EdTech category is explicit per product (an EdTech site may sell books).
  const categoryInput = String(
    body.product_category !== undefined ? body.product_category : (base.product_category || ''),
  ).trim().toLowerCase();
  const productCategory = ['ecommerce', 'edtech'].includes(categoryInput)
    ? categoryInput
    : (normalizeSiteType(siteType) || DEFAULT_SITE_TYPE);
  const hasExplicitCustomPage = body.is_custom_page !== undefined ? body.is_custom_page : base.is_custom_page;
  const isCustomPageFlag = hasExplicitCustomPage === true || hasExplicitCustomPage === 'true' || hasExplicitCustomPage === 1 || hasExplicitCustomPage === '1';
  const hiddenInput = body.is_private !== undefined
    ? body.is_private
    : (body.isHidden !== undefined ? body.isHidden : (base.is_private !== undefined ? base.is_private : base.isHidden));
  const rawIsHidden = hiddenInput === true || hiddenInput === 'true' || hiddenInput === 1 || hiddenInput === '1';
  const isHidden = isCustomPageFlag ? rawIsHidden : (hasExplicitCustomPage === false ? false : rawIsHidden);
  const rawShowAsLanding = body.show_as_landing !== undefined ? body.show_as_landing : base.show_as_landing;
  const showAsLandingFlag = rawShowAsLanding === true || rawShowAsLanding === 'true' || rawShowAsLanding === 1 || rawShowAsLanding === '1';
  const placementRaw = String(body.homepage_placement !== undefined ? body.homepage_placement : (base.homepage_placement || 'below_grid')).trim().toLowerCase();
  const homepagePlacement = placementRaw === 'below_banner' ? 'below_banner' : 'below_grid';
  const requestedShowOnHome = body.show_on_home !== undefined
    ? !(body.show_on_home === false || body.show_on_home === 'false' || body.show_on_home === 0 || body.show_on_home === '0')
    : (base.show_on_home !== false);
  // Strict server-side lock: private pages or standalone landing pages NEVER appear on Home.
  const effectiveShowOnHome = (isCustomPageFlag && (isHidden || showAsLandingFlag)) ? false : requestedShowOnHome;
  // Inventory: -1 means "unlimited". `stock_auto_decrement` / `stock_block_when_zero`
  // are the automation flags consumed by /api/nc/v1/internal/inventory/order-paid.
  const stockInput = body.stock !== undefined ? body.stock : base.stock;
  const stock = stockInput === undefined || stockInput === null || stockInput === ''
    ? -1
    : Math.max(-1, Math.trunc(Number(stockInput) || 0));
  const autoInput = body.stock_auto_decrement !== undefined ? body.stock_auto_decrement : base.stock_auto_decrement;
  const blockInput = body.stock_block_when_zero !== undefined ? body.stock_block_when_zero : base.stock_block_when_zero;
  const lowAlertInput = body.low_stock_alert !== undefined ? body.low_stock_alert : base.low_stock_alert;
  const lowThresholdInput = body.low_stock_threshold !== undefined ? body.low_stock_threshold : base.low_stock_threshold;
  const truthyFlag = flagOn;
  // Gadget authenticity: only `original` | `master_copy` | `copy` are accepted, and the
  // value is mandatory for product_type "gadget" (enforced by the admin form + publish).
  const authenticityType = normalizeAuthenticityType(
    body.authenticity_type !== undefined ? body.authenticity_type : base.authenticity_type,
  );
  // Auto courier is a SEPARATE per-product-type switch set (never mixed with inventory).
  // Missing switches are OFF: nothing books a parcel until the merchant opts in.
  // Both the nested `courier_auto` object and the flat client-admin form fields are accepted.
  const baseCourierAuto = base.courier_auto && typeof base.courier_auto === 'object' ? base.courier_auto : {};
  const bodyCourierAuto = body.courier_auto && typeof body.courier_auto === 'object' ? body.courier_auto : {};
  const courierAutoInput = {
    full_cod: body.courier_full_cod !== undefined ? body.courier_full_cod : (bodyCourierAuto.full_cod !== undefined ? bodyCourierAuto.full_cod : baseCourierAuto.full_cod),
    partial_cod: body.courier_partial_cod !== undefined ? body.courier_partial_cod : (bodyCourierAuto.partial_cod !== undefined ? bodyCourierAuto.partial_cod : baseCourierAuto.partial_cod),
    prepaid: body.courier_prepaid !== undefined ? body.courier_prepaid : (bodyCourierAuto.prepaid !== undefined ? bodyCourierAuto.prepaid : baseCourierAuto.prepaid),
  };
  const courierAuto = {
    full_cod: courierSwitchOn(courierAutoInput.full_cod),
    partial_cod: courierSwitchOn(courierAutoInput.partial_cod),
    prepaid: courierSwitchOn(courierAutoInput.prepaid),
  };
  const basePrice = body.price !== undefined ? Math.max(0, Number(body.price) || 0) : (Number(base.price) || 0);
  const variantInput = {
    slider_interval_ms: body.slider_interval_ms !== undefined ? body.slider_interval_ms : base.slider_interval_ms,
    sold_badge: body.sold_badge !== undefined ? body.sold_badge : base.sold_badge,
    stock_status: body.stock_status !== undefined ? body.stock_status : base.stock_status,
    show_trust_accordion: body.show_trust_accordion !== undefined ? body.show_trust_accordion : base.show_trust_accordion,
    product_details: body.product_details !== undefined ? body.product_details : base.product_details,
    trust_points: body.trust_points !== undefined ? body.trust_points : base.trust_points,
    order_instructions: body.order_instructions !== undefined ? body.order_instructions : base.order_instructions,
    order_video_url: body.order_video_url !== undefined ? body.order_video_url : base.order_video_url,
    delivery_zones: body.delivery_zones !== undefined ? body.delivery_zones : (base.delivery_zones || DEFAULT_VARIANT_DELIVERY_ZONES),
    variants: body.variants !== undefined ? body.variants : base.variants,
    customer_fields: body.customer_fields !== undefined ? body.customer_fields : base.customer_fields,
  };
  const variantCfg = normalizeVariantConfig(variantInput, basePrice);
  const hasAdvance = body.advance_amount !== undefined ? body.advance_amount : base.advance_amount;
  const advanceAmount = Math.max(0, Math.round((Number(hasAdvance) || 0) * 100) / 100);
  return {
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 140) : (base.title || ''),
    body: typeof body.body === 'string' ? body.body.slice(0, 100_000) : (base.body || ''),
    price: basePrice,
    advance_amount: advanceAmount,
    stock,
    stock_auto_decrement: truthyFlag(autoInput),
    stock_block_when_zero: truthyFlag(blockInput),
    low_stock_alert: truthyFlag(lowAlertInput),
    low_stock_threshold: normalizeLowStockThreshold(lowThresholdInput),
    stock_blocked: base.stock_blocked === true && !(stock > 0),
    authenticity_type: authenticityType,
    courier_auto: courierAuto,
    thumb_url: safeHttpsUrl(thumbInput),
    product_type: productType,
    product_category: productCategory,
    type: productType,
    buttons: Array.isArray(body.buttons)
      ? body.buttons.slice(0, 6)
        .map((button) => ({ label: String(button?.label || '').trim().slice(0, 40), url: safeHttpsUrl(button?.url || '') }))
        .filter((button) => button.label && button.url)
      : (Array.isArray(base.buttons) ? base.buttons : []),
    seoTitle: safeText(
      body.seoTitle !== undefined ? body.seoTitle : (body.seo_title !== undefined ? body.seo_title : base.seoTitle),
      70,
    ) || (base.seoTitle || ''),
    seoDescription: safeText(
      body.seoDescription !== undefined ? body.seoDescription : (body.seo_description !== undefined ? body.seo_description : base.seoDescription),
      160,
    ) || (base.seoDescription || ''),
    seoKeywords: keywords,
    og_image: safeHttpsUrl(body.og_image !== undefined ? body.og_image : (base.og_image || thumbInput)),
    video_url: safeHttpsUrl(body.video_url !== undefined ? body.video_url : base.video_url),
    video_thumbnail: safeHttpsUrl(body.video_thumbnail !== undefined ? body.video_thumbnail : base.video_thumbnail),
    video_radius: Math.max(0, Math.min(40, Math.round(Number(body.video_radius !== undefined ? body.video_radius : base.video_radius) || 0))),
    card_animation: ['none', 'fade-up', 'slide-left', 'slide-right', 'hover-lift', 'zoom-soft', 'glow-border'].includes(String(body.card_animation !== undefined ? body.card_animation : base.card_animation || '').trim().toLowerCase())
      ? String(body.card_animation !== undefined ? body.card_animation : base.card_animation || '').trim().toLowerCase()
      : 'none',
    card_aspect: ['1:1', '4:3', '4:5', 'auto'].includes(String(body.card_aspect !== undefined ? body.card_aspect : base.card_aspect || '').trim())
      ? String(body.card_aspect !== undefined ? body.card_aspect : base.card_aspect || '').trim()
      : '4:3',
    card_fit: String(body.card_fit !== undefined ? body.card_fit : base.card_fit || '').trim().toLowerCase() === 'contain'
      ? 'contain'
      : 'cover',
    show_card_title: body.show_card_title !== undefined
      ? !(body.show_card_title === false || body.show_card_title === 'false' || body.show_card_title === 0 || body.show_card_title === '0')
      : (base.show_card_title !== false),
    card_action_mode: ['none', 'buy_now', 'enroll_now', 'custom'].includes(String(body.card_action_mode !== undefined ? body.card_action_mode : base.card_action_mode || '').trim().toLowerCase())
      ? String(body.card_action_mode !== undefined ? body.card_action_mode : base.card_action_mode || '').trim().toLowerCase()
      : 'none',
    card_action_label: safeText(body.card_action_label !== undefined ? body.card_action_label : base.card_action_label, 40),
    product_category_tag: safeText(body.product_category_tag !== undefined ? body.product_category_tag : base.product_category_tag, 40).toLowerCase(),
    payment_mode: ['full_advance', 'partial_advance', 'full_cod'].includes(String(body.payment_mode !== undefined ? body.payment_mode : base.payment_mode || '').trim().toLowerCase())
      ? String(body.payment_mode !== undefined ? body.payment_mode : base.payment_mode || '').trim().toLowerCase()
      : '',
    slider_interval_ms: variantCfg.slider_interval_ms,
    sold_badge: variantCfg.sold_badge,
    stock_status: variantCfg.stock_status,
    show_trust_accordion: variantCfg.show_trust_accordion,
    product_details: variantCfg.product_details,
    trust_points: variantCfg.trust_points,
    order_instructions: variantCfg.order_instructions,
    order_video_url: variantCfg.order_video_url,
    delivery_zones: variantCfg.delivery_zones,
    variants: variantCfg.variants,
    customer_fields: variantCfg.customer_fields,
    isHidden,
    is_private: isCustomPageFlag ? isHidden : false,
    ...(hasExplicitCustomPage !== undefined ? { is_custom_page: isCustomPageFlag } : {}),
    show_as_landing: showAsLandingFlag,
    homepage_placement: homepagePlacement,
    status: normalizePostStatus(body.status !== undefined ? body.status : base.status, 'published'),
    show_on_home: effectiveShowOnHome,
    show_views: body.show_views !== undefined
      ? !(body.show_views === false || body.show_views === 'false' || body.show_views === 0 || body.show_views === '0')
      : (base.show_views !== false),
    reviews_enabled: body.reviews_enabled !== undefined
      ? !(body.reviews_enabled === false || body.reviews_enabled === 'false' || body.reviews_enabled === 0 || body.reviews_enabled === '0')
      : (base.reviews_enabled !== false),
    course_id: normalizeCourseId(body.course_id !== undefined ? body.course_id : base.course_id),
    post_coupon: (() => {
      const raw = body.post_coupon !== undefined ? body.post_coupon : base.post_coupon;
      if (!raw || typeof raw !== 'object') return null;
      const code = normalizeCouponCode(raw.code || '');
      if (!code) return null;
      const type = String(raw.type || '').toLowerCase() === 'percent' ? 'percent' : 'fixed';
      const value = Math.max(0, Number(raw.value) || 0);
      if (value <= 0) return null;
      return {
        code,
        type,
        value: type === 'percent' ? Math.min(value, 100) : value,
        max_uses: Math.max(Math.trunc(Number(raw.max_uses) || 0), 0),
        expires_at: typeof raw.expires_at === 'string' ? raw.expires_at.trim().slice(0, 40) : '',
      };
    })(),
    sync_to_social_agent: body.sync_to_social_agent !== undefined
      ? truthyFlag(body.sync_to_social_agent)
      : (base.sync_to_social_agent !== false),
    link_id: typeof base.link_id === 'string' ? base.link_id : '',
    pay_url: typeof base.pay_url === 'string' ? base.pay_url : '',
    updatedAt: Date.now(),
  };
}

function mapPostToCheckoutProductType(postType = '') {
  const raw = String(postType || '').trim().toLowerCase();
  if (raw === 'physical_cod' || raw === 'just_form') return 'physical_cod';
  if (raw === 'physical_advance') return 'physical_advance';
  if (raw === 'physical_full_payment' || raw === 'physical' || raw === 'gadget') return 'physical_full_payment';
  return 'digital';
}

function derivePostLinkId(slug, existingLinkId = '') {
  const cleanExisting = String(existingLinkId || '').trim();
  if (/^[A-Za-z0-9_-]{4,64}$/.test(cleanExisting)) return cleanExisting;
  const cleanSlug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const id = `nc_${cleanSlug || 'post'}`.slice(0, 64);
  return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : `nc_${cleanSlug.padEnd(4, '0')}`.slice(0, 64);
}

async function upsertDocRowInServiceKv(kv, docKey, matchFn, nextRow) {
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return;
  let existing = null;
  try {
    const raw = await kv.get(docKey);
    existing = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
  } catch {
    existing = null;
  }
  const rows = Array.isArray(existing?.rows) ? existing.rows.slice() : [];
  const idx = rows.findIndex((item) => item && matchFn(item));
  const stamp = new Date().toISOString();
  if (idx >= 0) {
    rows[idx] = { ...rows[idx], ...nextRow, id: rows[idx].id || nextRow.id, updated_at: stamp };
  } else {
    rows.push({ ...nextRow, created_at: stamp, updated_at: stamp });
  }
  await kv.put(docKey, JSON.stringify({ rows, updated_at: stamp }));
}

async function syncNoCodePostPaylink(request, env, check, record) {
  if (record.sync_to_social_agent === false) {
    return { synced: false, status: 'skipped', reason: 'sync_disabled' };
  }
  const checkoutProductType = mapPostToCheckoutProductType(record.product_type);
  const price = Math.max(0, Number(record.price) || 0);
  if (price <= 0 && checkoutProductType !== 'physical_cod') {
    return { synced: false, status: 'skipped', reason: 'no_price' };
  }
  const binding = env?.CHECKOUT_WORKER;
  const base = String(env?.CHECKOUT_URL || '').replace(/\/+$/, '');
  if ((!binding || typeof binding.fetch !== 'function') && !base) {
    return { synced: false, status: 'unavailable', reason: 'checkout_worker_not_bound' };
  }

  const brandCode = check.brandCode;
  const brandRecord = await readBrandKv(env, `brand:${brandCode}`, null);
  const clientId = String(
    brandRecord?.client_id || brandRecord?.clientId || check.site?.client_id || check.auth?.clientId || '',
  ).trim().toLowerCase();
  // Payment-service gate: website-only clients (nocode_website active without active site_payment)
  // can still publish posts/pages, while payment link creation is blocked cleanly.
  if (clientId && env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV && typeof env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get === 'function') {
    try {
      const rawServices = await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get(`client:${clientId}:services`);
      if (rawServices) {
        const servicesState = typeof rawServices === 'string' ? JSON.parse(rawServices) : rawServices;
        const gate = checkSitePaymentGate(servicesState);
        if (!gate.allowed) {
          return {
            synced: false,
            status: 'payment_service_required',
            code: gate.code,
            reason: gate.reason,
            message: gate.message,
          };
        }
      }
    } catch {
      // Malformed services doc should not break existing active merchants.
    }
  }
  const brandId = String(brandRecord?.brand_id || brandRecord?.id || check.site?.brand_id || '').trim();
  const linkId = derivePostLinkId(record.slug, record.link_id);
  const siteUrl = String(check.site?.site_url || '').replace(/\/+$/, '');
  const successUrl = siteUrl ? `${siteUrl}/${record.category}/${record.slug}` : '';
  const deliveryZones = record.delivery_zones && typeof record.delivery_zones === 'object'
    ? {
        inside_dhaka: Number(record.delivery_zones.inside_dhaka ?? DEFAULT_VARIANT_DELIVERY_ZONES.inside_dhaka),
        sub_dhaka: Number(record.delivery_zones.sub_dhaka ?? DEFAULT_VARIANT_DELIVERY_ZONES.sub_dhaka),
        outside_dhaka: Number(record.delivery_zones.outside_dhaka ?? DEFAULT_VARIANT_DELIVERY_ZONES.outside_dhaka),
        ...(Array.isArray(record.delivery_zones.custom_zones) && record.delivery_zones.custom_zones.length > 0
          ? { custom_zones: record.delivery_zones.custom_zones }
          : {}),
      }
    : DEFAULT_VARIANT_DELIVERY_ZONES;
  const variants = Array.isArray(record.variants) ? record.variants : [];
  const customerFields = Array.isArray(record.customer_fields) && record.customer_fields.length > 0
    ? record.customer_fields
    : undefined;
  const paylinkPayload = {
    link_id: linkId,
    title: record.title,
    description: safeText(record.seoDescription || '', 500),
    image_url: record.thumb_url || '',
    payable_amount: price,
    advance_amount: Number(record.advance_amount) || 0,
    currency: String(brandRecord?.currency || 'BDT').toUpperCase(),
    product_category: record.product_category === 'edtech' ? 'edtech' : 'ecommerce',
    product_type: checkoutProductType,
    product_category_tag: record.product_category_tag || '',
    authenticity_type: record.authenticity_type || '',
    require_login: record.product_category === 'edtech' || Boolean(record.course_id),
    coupon_enabled: true,
    course_id: record.course_id || '',
    success_url: successUrl,
    delivery_zones: deliveryZones,
    delivery_fees: { ...deliveryZones, free: 0 },
    ...(variants.length > 0 ? {
      variants,
      slider_interval_ms: record.slider_interval_ms || 0,
      sold_badge: record.sold_badge || '',
      stock_status: record.stock_status || 'in_stock',
      show_trust_accordion: record.show_trust_accordion !== false,
      product_details: record.product_details || '',
      trust_points: Array.isArray(record.trust_points) ? record.trust_points : [],
      order_instructions: record.order_instructions || '',
      order_video_url: record.order_video_url || '',
    } : {}),
    ...(customerFields ? { fields: customerFields, customer_fields: customerFields } : {}),
  };

  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'application/json',
    'x-section-bridge': '1',
  });
  const cookie = request.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('authorization', authorization);

  const reqBody = JSON.stringify({
    ...(clientId ? { client_id: clientId } : {}),
    brand_unique_code: brandCode,
    paylink: paylinkPayload,
  });

  try {
    const response = binding && typeof binding.fetch === 'function'
      ? await binding.fetch(new Request('https://checkoutworker/internal/section/paylinks/upsert', {
        method: 'POST',
        headers,
        body: reqBody,
      }))
      : await fetch(`${base}/internal/section/paylinks/upsert`, {
        method: 'POST',
        headers,
        body: reqBody,
      });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true || !data?.link_id || !data?.pay_url) {
      return {
        synced: false,
        status: 'failed',
        reason: data?.error || `http_${response.status}`,
      };
    }

    const syncedLinkId = String(data.link_id);
    const syncedPayUrl = String(data.pay_url);
    const syncedSig = String(data.sig || '');
    const syncedTs = String(data.ts || '');

    // Mirror into section catalog & payment_links KV so Social Agent / Web Agent
    // and Payment Links share the exact same canonical link_id without duplicates.
    const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
    if (serviceKv && clientId && brandId) {
      const catalogKey = `section:site:${clientId}:${brandId}:catalog`;
      await upsertDocRowInServiceKv(
        serviceKv,
        catalogKey,
        (row) => row.row_type === 'product' && (row.slug === record.slug || row.link_id === syncedLinkId),
        {
          id: `prd_${syncedLinkId}`,
          row_type: 'product',
          brand_id: brandId,
          brand_unique_code: brandCode,
          name: record.title,
          slug: record.slug,
          price,
          currency: paylinkPayload.currency,
          image_url: record.thumb_url || '',
          description: paylinkPayload.description,
          link_id: syncedLinkId,
          pay_url: syncedPayUrl,
          sync_to_social_agent: true,
          active: record.isHidden !== true && normalizePostStatus(record.status) !== 'draft',
        },
      ).catch(() => {});

      const paylinksKey = `section:pay:${clientId}:payment_links`;
      await upsertDocRowInServiceKv(
        serviceKv,
        paylinksKey,
        (row) => row.link_id === syncedLinkId || row.id === syncedLinkId,
        {
          id: syncedLinkId,
          link_id: syncedLinkId,
          brand_id: brandId,
          brand_unique_code: brandCode,
          client_id: clientId,
          product_name: record.title,
          description: paylinkPayload.description,
          price,
          currency: paylinkPayload.currency,
          product_image: record.thumb_url || '',
          redirect_link: successUrl,
          success_url: successUrl,
          payment_note: paylinkPayload.description,
          product_category: paylinkPayload.product_category,
          product_type: checkoutProductType,
          coupon_enabled: true,
          sync_to_social_agent: true,
          course_id: record.course_id || '',
          pay_url: syncedPayUrl,
          sig: syncedSig,
          ts: syncedTs,
          slug: record.slug,
          active: record.isHidden !== true && normalizePostStatus(record.status) !== 'draft',
          source: 'nocode_post',
        },
      ).catch(() => {});
    }

    return {
      synced: true,
      status: 'synced',
      link_id: syncedLinkId,
      pay_url: syncedPayUrl,
    };
  } catch (error) {
    return {
      synced: false,
      status: 'failed',
      reason: String(error?.message || 'paylink_sync_error').slice(0, 120),
    };
  }
}

export async function handleAdminListPosts(request, env, url) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const requestedCategory = url && url.searchParams.get('category')
    ? normalizeCategorySlug(url.searchParams.get('category'))
    : '';
  const index = requestedCategory
    ? await readCategoryIndex(env, check.brandCode, requestedCategory)
    : await readAllPostIndex(env, check.brandCode);
  const records = await Promise.all(index.map((item) => readBrandKv(
    env,
    postKeys.post(check.brandCode, item.category || 'general', item.slug),
    null,
  )));
  const rawPosts = records
    .map((record, position) => (record ? { ...record, serial: index[position].serial } : null))
    .filter(Boolean);
  const posts = await attachViewsCounts(env, check.brandCode, rawPosts);
  return json({
    ok: true,
    category: requestedCategory,
    categories: await readCategoryList(env, check.brandCode),
    posts,
  }, 200, request, env);
}

export async function handleAdminCreatePost(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const slug = String(body.slug || '').trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug)) {
    return json({ message: 'Valid slug (lowercase letters, numbers, hyphens) is required.' }, 400, request, env);
  }
  const fields = parsePostFields(body, null, check.site?.site_type);
  if (!fields.title) return json({ message: 'A title is required.' }, 400, request, env);
  if (fields.product_type === 'gadget' && !fields.authenticity_type) {
    return json({
      message: 'Gadget products must declare authenticity_type: original | master_copy | copy.',
      error: 'authenticity_type_required',
    }, 400, request, env);
  }

  const brand = check.brandCode;
  const category = normalizeCategorySlug(body.category || 'general');
  const location = await findPostLocation(env, brand, slug);
  const existing = location
    ? await readBrandKv(env, postKeys.post(brand, location.category, slug), null)
    : null;
  if (existing && body.allow_upsert !== true) {
    return json({
      ok: false,
      error: 'duplicate_slug',
      message: 'A post with this slug already exists in this brand. Choose a unique slug or edit the existing post.',
    }, 409, request, env);
  }
  const merged = existing ? { ...existing, ...fields } : fields;
  const targetIndex = await readCategoryIndex(env, brand, category);
  const previousSerial = location && location.category === category
    ? normalizeSerial((targetIndex.find((item) => item.slug === slug) || {}).serial, 0)
    : 0;
  const serial = normalizeSerial(body.serial, previousSerial || nextSerial(targetIndex));
  const record = { slug, category, ...merged, serial, updatedAt: Date.now() };

  // Category change: remove the old index row + old KV record first.
  if (location && location.category !== category) {
    const oldIndex = (await readCategoryIndex(env, brand, location.category)).filter((item) => item.slug !== slug);
    await writeCategoryIndex(env, brand, location.category, oldIndex);
    await brandKv(env).delete(postKeys.post(brand, location.category, slug)).catch(() => {});
  }

  const nextIndex = [...targetIndex.filter((item) => item.slug !== slug), postSummary(record, serial)];
  await Promise.all([
    writeBrandKv(env, postKeys.post(brand, category, slug), record),
    writeCategoryIndex(env, brand, category, nextIndex),
  ]);

  // EdTech course post -> hidden access page /account/course/:course_id is auto-created (never overwrites an existing course's title/thumbnail).
  const rawSiteType = String(check.site.site_type || '').trim().toLowerCase();
  if (record.course_id && (normalizeSiteType(rawSiteType) === 'edtech' || rawSiteType === 'digital' || record.product_type === 'course')) {
    await ensureCourseRecord(env, brand, record.course_id, {
      title: record.title,
      thumb_url: record.thumb_url,
    }, { onlySeedMissing: true });
  }

  const paylinkSync = await syncNoCodePostPaylink(request, env, check, record);
  if (paylinkSync.synced) {
    record.link_id = paylinkSync.link_id;
    record.pay_url = paylinkSync.pay_url;
    const syncedIndex = [...targetIndex.filter((item) => item.slug !== slug), postSummary(record, serial)];
    await Promise.all([
      writeBrandKv(env, postKeys.post(brand, category, slug), record),
      writeCategoryIndex(env, brand, category, syncedIndex),
    ]);
  }
  const effectiveLinkId = derivePostLinkId(record.slug, record.link_id);
  if (record.post_coupon && record.post_coupon.code && effectiveLinkId) {
    const cCode = normalizeCouponCode(record.post_coupon.code);
    const existingCoupon = cCode ? await readBrandKv(env, couponKey(brand, cCode), null) : null;
    const cRecord = cCode ? normalizeCouponRecord({
      ...record.post_coupon,
      code: cCode,
      link_id: effectiveLinkId,
      status: 'active',
      updated_at: new Date().toISOString(),
    }, cCode) : null;
    if (cRecord) {
      await writeBrandKv(env, couponKey(brand, cCode), {
        ...cRecord,
        used_count: existingCoupon && Number(existingCoupon.used_count) > 0 ? Number(existingCoupon.used_count) : cRecord.used_count,
      });
    }
  }

  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, post: record, serial, category, paylink_sync: paylinkSync }, existing ? 200 : 201, request, env);
}

export async function handleAdminUpdatePost(request, env, slugParam, categoryParam) {
  const slug = String(slugParam || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'Invalid slug.' }, 400, request, env);

  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const brand = check.brandCode;

  const location = categoryParam
    ? { category: normalizeCategorySlug(categoryParam) }
    : await findPostLocation(env, brand, slug);
  if (!location) return json({ message: 'Post not found.' }, 404, request, env);
  const existing = await readBrandKv(env, postKeys.post(brand, location.category, slug), null);
  if (!existing) return json({ message: 'Post not found.' }, 404, request, env);

  const body = await readJson(request);
  const nextCategory = body.category !== undefined ? normalizeCategorySlug(body.category) : location.category;
  const index = await readCategoryIndex(env, brand, nextCategory);
  const previousSerial = normalizeSerial((index.find((item) => item.slug === slug) || {}).serial, existing.serial);
  const serial = normalizeSerial(body.serial, previousSerial || nextSerial(index));
  const nextPost = {
    ...existing,
    ...parsePostFields(body, existing, check.site?.site_type),
    slug,
    category: nextCategory,
    serial,
  };
  if (nextPost.product_type === 'gadget' && !nextPost.authenticity_type) {
    return json({
      message: 'Gadget products must declare authenticity_type: original | master_copy | copy.',
      error: 'authenticity_type_required',
    }, 400, request, env);
  }

  if (nextCategory !== location.category) {
    const oldIndex = (await readCategoryIndex(env, brand, location.category)).filter((item) => item.slug !== slug);
    await writeCategoryIndex(env, brand, location.category, oldIndex);
    await brandKv(env).delete(postKeys.post(brand, location.category, slug)).catch(() => {});
  }

  const nextIndex = [...index.filter((item) => item.slug !== slug), postSummary(nextPost, serial)];
  await Promise.all([
    writeBrandKv(env, postKeys.post(brand, nextCategory, slug), nextPost),
    writeCategoryIndex(env, brand, nextCategory, nextIndex),
  ]);

  if (nextPost.course_id) {
    await ensureCourseRecord(env, brand, nextPost.course_id, {
      title: nextPost.title,
      thumb_url: nextPost.thumb_url,
    }, { onlySeedMissing: true });
  }

  const paylinkSync = await syncNoCodePostPaylink(request, env, check, nextPost);
  if (paylinkSync.synced) {
    nextPost.link_id = paylinkSync.link_id;
    nextPost.pay_url = paylinkSync.pay_url;
    const syncedIndex = [...index.filter((item) => item.slug !== slug), postSummary(nextPost, serial)];
    await Promise.all([
      writeBrandKv(env, postKeys.post(brand, nextCategory, slug), nextPost),
      writeCategoryIndex(env, brand, nextCategory, syncedIndex),
    ]);
  }
  const effectiveLinkId = derivePostLinkId(nextPost.slug, nextPost.link_id);
  if (nextPost.post_coupon && nextPost.post_coupon.code && effectiveLinkId) {
    const cCode = normalizeCouponCode(nextPost.post_coupon.code);
    const existingCoupon = cCode ? await readBrandKv(env, couponKey(brand, cCode), null) : null;
    const cRecord = cCode ? normalizeCouponRecord({
      ...nextPost.post_coupon,
      code: cCode,
      link_id: effectiveLinkId,
      status: 'active',
      updated_at: new Date().toISOString(),
    }, cCode) : null;
    if (cRecord) {
      await writeBrandKv(env, couponKey(brand, cCode), {
        ...cRecord,
        used_count: existingCoupon && Number(existingCoupon.used_count) > 0 ? Number(existingCoupon.used_count) : cRecord.used_count,
      });
    }
  }

  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, post: nextPost, serial, category: nextCategory, paylink_sync: paylinkSync }, 200, request, env);
}

export async function handleAdminDeletePost(request, env, slugParam, categoryParam) {
  const slug = String(slugParam || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'Invalid slug.' }, 400, request, env);

  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const brand = check.brandCode;

  const location = categoryParam
    ? { category: normalizeCategorySlug(categoryParam) }
    : await findPostLocation(env, brand, slug);
  if (!location) return json({ message: 'Post not found.' }, 404, request, env);

  const index = (await readCategoryIndex(env, brand, location.category)).filter((item) => item.slug !== slug);
  await Promise.all([
    brandKv(env).delete(postKeys.post(brand, location.category, slug)).catch(() => {}),
    brandKv(env).delete(postKeys.legacyPost(brand, slug)).catch(() => {}),
    writeCategoryIndex(env, brand, location.category, index),
  ]);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, deleted: slug, category: location.category }, 200, request, env);
}

// serial edit: { category, slugs: [...] } renumbers 1..n inside that category (index + records).
export async function handleAdminReorderPosts(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const brand = check.brandCode;
  const category = normalizeCategorySlug(body.category || 'general');
  const orderedSlugs = Array.isArray(body.slugs)
    ? body.slugs.map((slug) => String(slug).trim().toLowerCase()).filter((slug) => SLUG_RE.test(slug))
    : [];
  const index = await readCategoryIndex(env, brand, category);
  const orderMap = new Map(orderedSlugs.map((slug, position) => [slug, position + 1]));
  const reordered = index
    .map((item, position) => ({
      ...item,
      serial: orderMap.has(item.slug) ? orderMap.get(item.slug) : orderedSlugs.length + position + 1,
    }))
    .sort((a, b) => Number(a.serial) - Number(b.serial))
    .map((item, position) => ({ ...item, serial: position + 1 }));

  await writeCategoryIndex(env, brand, category, reordered);
  await Promise.all(reordered.map(async (item) => {
    const key = postKeys.post(brand, category, item.slug);
    const record = await readBrandKv(env, key, null);
    if (record) await writeBrandKv(env, key, { ...record, serial: item.serial });
  }));

  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, category, posts: reordered }, 200, request, env);
}

function isSafePublicThumbnailUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value || value.length > 1000) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.startsWith('/api/nc/v1/media/')) {
    let mediaKey = '';
    try {
      mediaKey = decodeURIComponent(value.slice('/api/nc/v1/media/'.length));
    } catch {
      return false;
    }
    return isSafePublicMediaKey(mediaKey);
  }
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export async function handleAdminUpload(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  if (!env.SITE_ASSETS) return json({ message: 'R2 storage is not configured.' }, 503, request, env);

  let form;
  try { form = await request.formData(); } catch { return json({ message: 'Invalid multipart upload.' }, 400, request, env); }
  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function') return json({ message: 'Image, promo video, or PDF file is required.' }, 400, request, env);
  const rawContentType = String(file.type || '').split(';')[0].trim().toLowerCase();
  const fileName = String(file.name || '').trim().toLowerCase();
  const fileExt = (/\.([a-z0-9]+)$/i.exec(fileName)?.[1] || '').toLowerCase();
  const inferredMimeByExt = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    pdf: 'application/pdf',
  };
  let contentType = rawContentType === 'image/jpg' ? 'image/jpeg' : (rawContentType === 'video/x-m4v' ? 'video/mp4' : rawContentType);
  if (!contentType || contentType === 'application/octet-stream') {
    contentType = inferredMimeByExt[fileExt] || contentType;
  }
  const isPdf = PDF_UPLOAD_TYPES[contentType] === 'pdf';
  const isVideo = Boolean(PUBLIC_VIDEO_UPLOAD_TYPES[contentType]);
  const maxBytes = isVideo ? PUBLIC_VIDEO_MAX_BYTES : (isPdf ? PDF_MAX_BYTES : UPLOAD_MAX_BYTES);
  if (file.size <= 0 || file.size > maxBytes) {
    const limitMessage = isVideo
      ? 'Promo videos must be 25 MB or smaller.'
      : (isPdf ? 'PDF files must be 10 MB or smaller.' : 'Images must be 3 MB or smaller.');
    return json({ message: limitMessage }, 413, request, env);
  }
  const ext = isVideo
    ? PUBLIC_VIDEO_UPLOAD_TYPES[contentType]
    : (isPdf ? PDF_UPLOAD_TYPES[contentType] : ALLOWED_UPLOAD_TYPES[contentType]);
  if (!ext) {
    return json({ message: 'Only JPG, PNG, WebP images, MP4/WebM promo videos, and PDF documents are allowed.' }, 415, request, env);
  }

  let originFallback = '';
  try { originFallback = new URL(request.url).origin; } catch { originFallback = ''; }
  const publicBase = String(env.SITE_ASSETS_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  const fallbackBase = String(env.MIDDLE_WORKER_URL || originFallback || '').replace(/\/+$/, '');
  const buildMediaUrl = (key) => (publicBase ? `${publicBase}/${key}` : `${fallbackBase}/api/nc/v1/media/${key}`);

  if (isVideo) {
    const thumbFile = form.get('thumbnail');
    const hasThumbFile = thumbFile && typeof thumbFile.arrayBuffer === 'function';
    const rawThumbUrl = String(form.get('thumbnail_url') || '').trim();
    let thumbKey = '';
    let thumbContentType = '';
    let thumbExt = '';

    if (hasThumbFile) {
      const rawThumbType = String(thumbFile.type || '').split(';')[0].trim().toLowerCase();
      const thumbFileExt = (/\.([a-z0-9]+)$/i.exec(String(thumbFile.name || '').trim().toLowerCase())?.[1] || '').toLowerCase();
      thumbContentType = rawThumbType === 'image/jpg' ? 'image/jpeg' : rawThumbType;
      if (!thumbContentType || thumbContentType === 'application/octet-stream') {
        thumbContentType = inferredMimeByExt[thumbFileExt] || thumbContentType;
      }
      thumbExt = ALLOWED_UPLOAD_TYPES[thumbContentType] || '';
      if (!thumbExt) {
        return json({ message: 'Video thumbnail must be a JPG, PNG, or WebP image.' }, 415, request, env);
      }
      if (thumbFile.size <= 0 || thumbFile.size > UPLOAD_MAX_BYTES) {
        return json({ message: 'Video thumbnail must be 3 MB or smaller.' }, 413, request, env);
      }
    } else if (rawThumbUrl && !isSafePublicThumbnailUrl(rawThumbUrl)) {
      return json({
        message: 'Video thumbnail_url must be a valid http(s) URL (or leave blank — thumbnail is optional).',
      }, 400, request, env);
    }

    if (hasThumbFile) {
      thumbKey = `nc-sites/${check.brandCode}/media/${crypto.randomUUID()}.${thumbExt}`;
      await env.SITE_ASSETS.put(thumbKey, await thumbFile.arrayBuffer(), {
        httpMetadata: { contentType: thumbContentType, cacheControl: 'public, max-age=31536000, immutable' },
      });
    }

    // Public post promo videos are always stored under nc-sites/{brand}/videos/{uuid}.{ext}
    // (never inside the private {brand}/{courseId}/videos/ course namespace).
    const videoKey = `nc-sites/${check.brandCode}/videos/${crypto.randomUUID()}.${ext}`;
    await env.SITE_ASSETS.put(videoKey, await file.arrayBuffer(), {
      httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
    });

    const videoUrl = buildMediaUrl(videoKey);
    const thumbnailUrl = thumbKey ? buildMediaUrl(thumbKey) : rawThumbUrl;
    return json({
      ok: true,
      key: videoKey,
      url: videoUrl,
      kind: 'video',
      thumbnail_key: thumbKey,
      thumbnail_url: thumbnailUrl,
      course_id: normalizeCourseId(form.get('course_id')),
    }, 201, request, env);
  }

  // R2 layout: {brand_unique_code}/{course_id}/thumbnails/... and .../notes/...
  // (legacy posts keep nc-sites/{brand}/{media|docs}/...).
  const uploadCourseId = normalizeCourseId(form.get('course_id'));
  const uploadKindRaw = String(form.get('kind') || '').toLowerCase();
  const uploadKind = uploadKindRaw === 'notes' || uploadKindRaw === 'note' || isPdf ? 'notes' : 'thumbnails';
  const folder = isPdf ? 'docs' : 'media';
  const objectKey = uploadCourseId
    ? `${check.brandCode}/${uploadCourseId}/${uploadKind}/${crypto.randomUUID()}.${ext}`
    : `nc-sites/${check.brandCode}/${folder}/${crypto.randomUUID()}.${ext}`;
  await env.SITE_ASSETS.put(objectKey, await file.arrayBuffer(), {
    httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
  });
  const mediaUrl = buildMediaUrl(objectKey);
  return json({
    ok: true,
    key: objectKey,
    url: mediaUrl,
    kind: uploadCourseId ? uploadKind : (isPdf ? 'pdf' : 'image'),
    course_id: uploadCourseId,
  }, 201, request, env);
}

// ---------- F1b. Private EdTech Direct Video + Thumbnail R2 (`EDTECH_MEDIA`) ----------

const EDTECH_VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const EDTECH_VIDEO_MAX_BYTES = 100 * 1024 * 1024; // 100 MB Worker RAM proxy ceiling (direct R2 presign unlocks multi-GB)

function hexEncodeBytes(bytes) {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256HexBytes(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return hexEncodeBytes(buf);
}

async function hmacSha256Raw(keyBytes, message) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message)));
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// POST /api/nc/v1/admin/edtech/r2-presign -> AWS SigV4 presigned PUT URL for direct-to-R2 multi-GB uploads.
export async function handleAdminEdtechR2Presign(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const missing = r2DirectUploadMissingEnv(env);
  if (missing.length > 0) {
    return json({
      ok: false,
      configured: false,
      error: 'r2_direct_upload_not_configured',
      missing_env: missing,
      worker_proxy_max_bytes: EDTECH_VIDEO_MAX_BYTES,
      message: `Direct-to-R2 multi-GB upload requires env secrets: ${missing.join(', ')}. Until configured, private R2 uploads use the Worker proxy (100 MB limit); use Adaptive Streaming (Cloudflare Stream Direct Upload) for multi-GB videos.`,
    }, 503, request, env);
  }
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id);
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const lessonId = normalizeCourseId(body.lesson_id) || `lesson-${crypto.randomUUID().slice(0, 8)}`;
  const rawMime = String(body.content_type || '').split(';')[0].trim().toLowerCase();
  const ext = EDTECH_VIDEO_TYPES[rawMime] || (String(body.filename || '').toLowerCase().endsWith('.webm') ? 'webm' : 'mp4');
  const contentType = rawMime === 'video/webm' ? 'video/webm' : 'video/mp4';
  const fileSize = Math.max(0, Math.floor(Number(body.file_size || body.size_bytes) || 0));
  if (fileSize <= 0) return json({ message: 'file_size (bytes) is required.' }, 400, request, env);

  const quota = await readEdtechQuota(env, check.brandCode, check.site);
  const packages = await readEdtechTopupPackages(env);
  if (quota.r2_bytes_used + fileSize > quota.r2_bytes_total) {
    const view = quotaView(quota, packages);
    return json({
      ok: false,
      error: 'r2_quota_exhausted',
      code: 'r2_quota_exhausted',
      message: `Private storage limit reached (${view.r2_gb_used.toFixed(2)} GB / ${view.r2_gb_total.toFixed(2)} GB). Upgrade your EdTech storage plan in Billing to upload this file.`,
      quota: view,
    }, 402, request, env);
  }

  const clientSegment = normalizeEdtechClientSegment(check.site, check.brandCode);
  const objectKey = `${clientSegment}/${check.brandCode}/${courseId}/videos/${lessonId}/${crypto.randomUUID()}.${ext}`;
  const accountId = String(env.R2_ACCOUNT_ID).trim();
  const accessKeyId = String(env.R2_ACCESS_KEY_ID).trim();
  const secretAccessKey = String(env.R2_SECRET_ACCESS_KEY).trim();
  const bucket = String(env.R2_BUCKET_NAME).trim();
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(bucket)}/${objectKey.split('/').map(encodeRfc3986).join('/')}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const expiresSec = 3600;
  const queryParams = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', 'content-type;host'],
  ].sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = queryParams.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const canonicalRequest = ['PUT', canonicalUri, canonicalQuery, canonicalHeaders, 'content-type;host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, await sha256HexBytes(canonicalRequest)].join('\n');
  const kDate = await hmacSha256Raw(new TextEncoder().encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256Raw(kDate, region);
  const kService = await hmacSha256Raw(kRegion, service);
  const kSigning = await hmacSha256Raw(kService, 'aws4_request');
  const signature = hexEncodeBytes(await hmacSha256Raw(kSigning, stringToSign));
  const uploadUrl = `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;

  // Reserve quota optimistically on presign issuance (same pattern as Stream direct upload).
  const updatedQuota = await writeEdtechQuota(env, check.brandCode, addR2Bytes(quota, fileSize));
  return json({
    ok: true,
    key: objectKey,
    upload_url: uploadUrl,
    content_type: contentType,
    expires_in: expiresSec,
    quota: quotaView(updatedQuota, packages),
  }, 200, request, env);
}
const EDTECH_NOTES_TYPES = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const EDTECH_NOTES_MAX_BYTES = 25 * 1024 * 1024; // 25 MB private lesson PDF/notes ceiling
const EDTECH_MEDIA_MIME_BY_EXT = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function normalizeEdtechClientSegment(site, fallbackBrand = '') {
  const raw = String(site?.client_id || site?.owner_email || fallbackBrand || '').trim().toLowerCase();
  const safe = raw.replace(/[^a-z0-9_-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return safe || 'default';
}

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || !Number.isFinite(totalSize) || totalSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };
  let start;
  let end;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(totalSize - suffix, 0);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= totalSize) {
      return { invalid: true };
    }
    end = Math.min(end, totalSize - 1);
  }
  return { offset: start, end, length: end - start + 1 };
}

function inferEdtechMime(objectKey, fallback = 'application/octet-stream') {
  const match = /\.([a-z0-9]+)$/i.exec(String(objectKey || ''));
  return (match && EDTECH_MEDIA_MIME_BY_EXT[match[1].toLowerCase()]) || fallback;
}

// POST /api/nc/v1/admin/edtech/media-upload -> optional video + thumbnail + private PDF/notes in private R2.
export async function handleAdminEdtechMediaUpload(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  if (!env.EDTECH_MEDIA) return json({ message: 'Private EdTech media storage is not configured.' }, 503, request, env);

  let form;
  try { form = await request.formData(); } catch { return json({ message: 'Invalid multipart upload.' }, 400, request, env); }
  const courseId = normalizeCourseId(form.get('course_id'));
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const lessonId = normalizeCourseId(form.get('lesson_id')) || `lesson-${crypto.randomUUID().slice(0, 8)}`;
  const videoFile = form.get('video');
  const thumbFile = form.get('thumbnail');
  const notesFile = form.get('notes');
  const hasVideo = videoFile && typeof videoFile.arrayBuffer === 'function';
  const hasThumb = thumbFile && typeof thumbFile.arrayBuffer === 'function';
  const hasNotes = notesFile && typeof notesFile.arrayBuffer === 'function';
  if (!hasVideo && !hasThumb && !hasNotes) {
    return json({ message: 'At least one video, thumbnail, or PDF/notes file is required.' }, 400, request, env);
  }

  const clientSegment = normalizeEdtechClientSegment(check.site, check.brandCode);
  let videoKey = '';
  let thumbKey = '';
  let notesKey = '';
  let notesName = '';

  // Validate per-file types and size ceilings before checking R2 quota or writing objects.
  let videoBytes = 0;
  let videoExt = '';
  let videoType = '';
  if (hasVideo) {
    videoType = String(videoFile.type || '').toLowerCase();
    videoExt = EDTECH_VIDEO_TYPES[videoType];
    if (!videoExt) return json({ message: 'Only MP4 and WebM videos are allowed.' }, 415, request, env);
    if (videoFile.size <= 0 || videoFile.size > EDTECH_VIDEO_MAX_BYTES) {
      return json({ message: 'Videos must be 100 MB or smaller.' }, 413, request, env);
    }
    videoBytes = Number(videoFile.size) || 0;
  }

  let thumbBytes = 0;
  let thumbExt = '';
  let thumbType = '';
  if (hasThumb) {
    thumbType = String(thumbFile.type || '').toLowerCase();
    thumbExt = ALLOWED_UPLOAD_TYPES[thumbType];
    if (!thumbExt) return json({ message: 'Only JPG, PNG, and WebP thumbnails are allowed.' }, 415, request, env);
    if (thumbFile.size <= 0 || thumbFile.size > UPLOAD_MAX_BYTES) {
      return json({ message: 'Thumbnails must be 3 MB or smaller.' }, 413, request, env);
    }
    thumbBytes = Number(thumbFile.size) || 0;
  }

  let notesBytes = 0;
  let notesExt = '';
  let notesType = '';
  if (hasNotes) {
    const rawType = String(notesFile.type || '').split(';')[0].trim().toLowerCase();
    const rawName = String(notesFile.name || 'notes.pdf').trim();
    const extFromName = (/\.([a-z0-9]+)$/i.exec(rawName)?.[1] || '').toLowerCase();
    notesExt = EDTECH_NOTES_TYPES[rawType]
      || (['pdf', 'txt', 'md', 'doc', 'docx'].includes(extFromName) ? extFromName : '');
    if (!notesExt) return json({ message: 'Only PDF, TXT, MD, DOC, and DOCX notes files are allowed.' }, 415, request, env);
    if (notesFile.size <= 0 || notesFile.size > EDTECH_NOTES_MAX_BYTES) {
      return json({ message: 'Notes files must be 25 MB or smaller.' }, 413, request, env);
    }
    notesType = EDTECH_NOTES_TYPES[rawType] ? rawType : (EDTECH_MEDIA_MIME_BY_EXT[notesExt] || 'application/octet-stream');
    notesName = rawName.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120) || `notes.${notesExt}`;
    notesBytes = Number(notesFile.size) || 0;
  }

  const incomingBytes = videoBytes + thumbBytes + notesBytes;
  const quota = await readEdtechQuota(env, check.brandCode, check.site);
  const packages = await readEdtechTopupPackages(env);
  if (quota.r2_bytes_used + incomingBytes > quota.r2_bytes_total) {
    const view = quotaView(quota, packages);
    return json({
      ok: false,
      error: 'r2_quota_exhausted',
      code: 'r2_quota_exhausted',
      message: `Private storage limit reached (${view.r2_gb_used.toFixed(2)} GB / ${view.r2_gb_total.toFixed(2)} GB). Upgrade your EdTech storage plan in Billing (10 GB / 50 GB / 100 GB) to upload more files.`,
      quota: view,
    }, 402, request, env);
  }

  let uploadedBytes = 0;

  if (hasVideo) {
    const buffer = await videoFile.arrayBuffer();
    videoKey = `${clientSegment}/${check.brandCode}/${courseId}/videos/${lessonId}/${crypto.randomUUID()}.${videoExt}`;
    await env.EDTECH_MEDIA.put(videoKey, buffer, {
      httpMetadata: { contentType: videoType, cacheControl: 'private, no-store' },
    });
    uploadedBytes += buffer.byteLength;
  }

  if (hasThumb) {
    const buffer = await thumbFile.arrayBuffer();
    thumbKey = `${clientSegment}/${check.brandCode}/${courseId}/thumbnails/${lessonId}/${crypto.randomUUID()}.${thumbExt}`;
    await env.EDTECH_MEDIA.put(thumbKey, buffer, {
      httpMetadata: { contentType: thumbType, cacheControl: 'private, no-store' },
    });
    uploadedBytes += buffer.byteLength;
  }

  if (hasNotes) {
    const buffer = await notesFile.arrayBuffer();
    notesKey = `${clientSegment}/${check.brandCode}/${courseId}/notes/${lessonId}/${crypto.randomUUID()}.${notesExt}`;
    await env.EDTECH_MEDIA.put(notesKey, buffer, {
      httpMetadata: { contentType: notesType, cacheControl: 'private, no-store' },
      customMetadata: { filename: notesName },
    });
    uploadedBytes += buffer.byteLength;
  }

  const updatedQuota = await writeEdtechQuota(env, check.brandCode, addR2Bytes(quota, uploadedBytes));
  await maybeSendEdtechQuotaAlert(env, {
    brandCode: check.brandCode,
    site: check.site,
    kind: 'r2',
    quota: updatedQuota,
    packages,
  }).catch(() => {});

  const playbackBase = `/api/nc/v1/account/course/${encodeURIComponent(courseId)}/media?key=`;
  return json({
    ok: true,
    client_id: clientSegment,
    brand_unique_code: check.brandCode,
    course_id: courseId,
    lesson_id: lessonId,
    video_r2_key: videoKey,
    thumb_r2_key: thumbKey,
    notes_key: notesKey,
    notes_r2_key: notesKey,
    notes_name: notesName,
    bytes_uploaded: uploadedBytes,
    video_playback_url: videoKey ? `${playbackBase}${encodeURIComponent(videoKey)}` : '',
    thumb_playback_url: thumbKey ? `${playbackBase}${encodeURIComponent(thumbKey)}` : '',
    notes_download_url: notesKey ? `${playbackBase}${encodeURIComponent(notesKey)}` : '',
    quota: quotaView(updatedQuota, packages),
  }, 201, request, env);
}

function collectCourseMediaKeys(course) {
  const keys = new Set();
  if (!course || typeof course !== 'object') return [];
  const subjects = Array.isArray(course.subjects) ? course.subjects : [];
  for (const subject of subjects) {
    const lessons = Array.isArray(subject?.lessons) ? subject.lessons : [];
    for (const lesson of lessons) {
      if (!lesson || typeof lesson !== 'object') continue;
      if (lesson.video_r2_key) keys.add(String(lesson.video_r2_key).trim());
      if (lesson.thumb_r2_key) keys.add(String(lesson.thumb_r2_key).trim());
      if (lesson.notes_key) keys.add(String(lesson.notes_key).trim());
    }
  }
  return Array.from(keys).filter(Boolean);
}

function isSafeOwnedEdtechMediaKey(key, clientSegment, brandCode) {
  const value = String(key || '').trim();
  if (!value || value.length > 400 || value.startsWith('/') || value.includes('..') || value.includes('\\') || value.includes('%') || value.includes('//') || /[\u0000-\u001f\u007f]/.test(value)) {
    return false;
  }
  const brandPrefix = `${clientSegment}/${brandCode}/`;
  if (!value.startsWith(brandPrefix)) return false;
  const rest = value.slice(brandPrefix.length).split('/');
  if (rest.length !== 4) return false;
  if (rest[1] !== 'videos' && rest[1] !== 'thumbnails' && rest[1] !== 'notes') return false;
  return rest.every((seg) => Boolean(seg && seg !== '.' && seg !== '..' && SAFE_MEDIA_SEGMENT_RE.test(seg)));
}

async function deleteEdtechMediaKeys(env, brandCode, site, rawKeys) {
  const clientSegment = normalizeEdtechClientSegment(site, brandCode);
  const uniqueKeys = Array.from(new Set((Array.isArray(rawKeys) ? rawKeys : [])
    .map((k) => String(k || '').trim())
    .filter((k) => isSafeOwnedEdtechMediaKey(k, clientSegment, brandCode))));

  let freedBytes = 0;
  let deletedCount = 0;
  if (env?.EDTECH_MEDIA && uniqueKeys.length > 0) {
    for (const key of uniqueKeys) {
      try {
        let size = 0;
        if (typeof env.EDTECH_MEDIA.head === 'function') {
          const meta = await env.EDTECH_MEDIA.head(key);
          if (!meta) continue;
          size = Math.max(0, Number(meta.size) || 0);
        }
        if (typeof env.EDTECH_MEDIA.delete === 'function') {
          await env.EDTECH_MEDIA.delete(key);
          freedBytes += size;
          deletedCount += 1;
        }
      } catch {
        // Ignore individual R2 delete failures so course deletion stays resilient.
      }
    }
  }
  const quota = await readEdtechQuota(env, brandCode, site);
  const nextQuota = freedBytes > 0
    ? await writeEdtechQuota(env, brandCode, subtractR2Bytes(quota, freedBytes))
    : quota;
  return { freed_bytes: freedBytes, deleted_count: deletedCount, quota: nextQuota };
}

// DELETE /api/nc/v1/admin/edtech/media?key=... -> removes one brand-owned private R2 file and frees bytes.
export async function handleAdminEdtechMediaDelete(request, env, url) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  if (!env.EDTECH_MEDIA) return json({ message: 'Private EdTech media storage is not configured.' }, 503, request, env);

  const key = String(url?.searchParams?.get('key') || '').trim();
  const clientSegment = normalizeEdtechClientSegment(check.site, check.brandCode);
  if (!isSafeOwnedEdtechMediaKey(key, clientSegment, check.brandCode)) {
    return json({ message: 'Invalid or unauthorized media key.', code: 'INVALID_KEY' }, 403, request, env);
  }

  // Never delete a key that is still referenced by another course in the same brand.
  const index = await readBrandKv(env, courseKeys.index(check.brandCode), []);
  const courseIds = Array.isArray(index) ? index : [];
  const skipCourseId = normalizeCourseId(url?.searchParams?.get('skip_course_id') || '');
  for (const id of courseIds) {
    if (skipCourseId && id === skipCourseId) continue;
    const course = await readBrandKv(env, courseKeys.course(check.brandCode, id), null);
    if (courseReferencesMediaKey(course, key)) {
      const quota = await readEdtechQuota(env, check.brandCode, check.site);
      const packages = await readEdtechTopupPackages(env);
      return json({
        ok: true,
        skipped: true,
        reason: 'still_referenced',
        freed_bytes: 0,
        quota: quotaView(quota, packages),
      }, 200, request, env);
    }
  }

  const result = await deleteEdtechMediaKeys(env, check.brandCode, check.site, [key]);
  const packages = await readEdtechTopupPackages(env);
  return json({
    ok: true,
    deleted: result.deleted_count > 0,
    freed_bytes: result.freed_bytes,
    quota: quotaView(result.quota, packages),
  }, 200, request, env);
}

// GET /api/nc/v1/account/course/:course_id/media?key=... -> auth-gated private R2 playback / PDF notes download.
export async function handleAccountCourseMedia(request, env, courseIdParam, url) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  if (!env.EDTECH_MEDIA) return json({ message: 'Private EdTech media storage is not configured.' }, 503, request, env);

  const key = String(url?.searchParams?.get('key') || '').trim();
  if (!key || key.length > 400 || key.startsWith('/') || key.includes('..') || key.includes('\\') || key.includes('%') || key.includes('//') || /[\u0000-\u001f\u007f]/.test(key)) {
    return json({ message: 'Invalid media key.', code: 'INVALID_KEY' }, 403, request, env);
  }
  const site = await readPool(env, poolKeys.site(access.brandCode), null);
  const clientSegment = normalizeEdtechClientSegment(site, access.brandCode);
  const brandPrefix = `${clientSegment}/${access.brandCode}/`;
  const coursePrefix = `${brandPrefix}${courseId}/`;
  if (!key.startsWith(brandPrefix)) {
    return json({ message: 'Access denied for this media key.', code: 'CROSS_SCOPE_DENIED' }, 403, request, env);
  }
  let rest;
  if (key.startsWith(coursePrefix)) {
    rest = key.slice(coursePrefix.length).split('/');
  } else {
    // Allow cross-course linked lessons ONLY when this exact key is explicitly referenced
    // in the requesting course's curriculum AND still scoped to the same client+brand.
    const brandRest = key.slice(brandPrefix.length).split('/');
    if (brandRest.length !== 4) {
      return json({ message: 'Access denied for this media key.', code: 'CROSS_SCOPE_DENIED' }, 403, request, env);
    }
    const targetCourse = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
    if (!courseReferencesMediaKey(targetCourse, key)) {
      return json({ message: 'Access denied for this media key.', code: 'CROSS_SCOPE_DENIED' }, 403, request, env);
    }
    rest = brandRest.slice(1);
  }
  if (
    rest.length !== 3
    || (rest[0] !== 'videos' && rest[0] !== 'thumbnails' && rest[0] !== 'notes')
    || rest.some((seg) => !seg || seg === '.' || seg === '..' || !SAFE_MEDIA_SEGMENT_RE.test(seg))
  ) {
    return json({ message: 'Invalid media key.', code: 'INVALID_KEY' }, 403, request, env);
  }
  const isNotes = rest[0] === 'notes';
  const wantsDownload = url?.searchParams?.get('download') === '1';
  const isHead = request.method.toUpperCase() === 'HEAD';
  const cors = getCorsHeaders(request, env);
  const baseHeaders = {
    'accept-ranges': 'bytes',
    'access-control-expose-headers': 'content-length,content-range,accept-ranges',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    ...cors,
  };

  if (isHead) {
    const meta = typeof env.EDTECH_MEDIA.head === 'function'
      ? await env.EDTECH_MEDIA.head(key)
      : await env.EDTECH_MEDIA.get(key);
    if (!meta) return json({ message: 'Media not found.' }, 404, request, env);
    const totalSize = Number(meta.size) || 0;
    const headers = new Headers({
      ...baseHeaders,
      'content-length': String(totalSize),
      'content-type': meta.httpMetadata?.contentType || inferEdtechMime(key),
    });
    return new Response(null, { status: 200, headers });
  }

  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const meta = typeof env.EDTECH_MEDIA.head === 'function'
      ? await env.EDTECH_MEDIA.head(key)
      : await env.EDTECH_MEDIA.get(key);
    if (!meta) return json({ message: 'Media not found.' }, 404, request, env);
    const totalSize = Number(meta.size) || 0;
    const parsed = parseByteRange(rangeHeader, totalSize);
    if (!parsed || parsed.invalid) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'content-range': `bytes */${totalSize}`,
        },
      });
    }
    const object = await env.EDTECH_MEDIA.get(key, { range: { offset: parsed.offset, length: parsed.length } });
    if (!object) return json({ message: 'Media not found.' }, 404, request, env);
    let bodyOut = object.body;
    // Fallback for stores/mocks that ignore the `range` option and return the full byte buffer.
    if (!object.range && bodyOut && (bodyOut instanceof Uint8Array || bodyOut instanceof ArrayBuffer)) {
      const bytes = bodyOut instanceof Uint8Array ? bodyOut : new Uint8Array(bodyOut);
      if (bytes.byteLength !== parsed.length) {
        bodyOut = bytes.slice(parsed.offset, parsed.end + 1);
      }
    }
    const headers = new Headers({
      ...baseHeaders,
      'content-range': `bytes ${parsed.offset}-${parsed.end}/${totalSize}`,
      'content-length': String(parsed.length),
      'content-type': object.httpMetadata?.contentType || meta.httpMetadata?.contentType || inferEdtechMime(key),
    });
    if (typeof object.writeHttpMetadata === 'function') object.writeHttpMetadata(headers);
    const resolvedRangeType = (headers.get('content-type') || '').toLowerCase();
    if (!resolvedRangeType || resolvedRangeType === 'application/octet-stream') {
      headers.set('content-type', inferEdtechMime(key));
    }
    headers.set('cache-control', 'private, no-store');
    headers.set('accept-ranges', 'bytes');
    headers.set('content-range', `bytes ${parsed.offset}-${parsed.end}/${totalSize}`);
    headers.set('content-length', String(parsed.length));
    headers.set('access-control-expose-headers', 'content-length,content-range,accept-ranges');
    return new Response(bodyOut, { status: 206, headers });
  }

  const object = await env.EDTECH_MEDIA.get(key);
  if (!object) return json({ message: 'Media not found.' }, 404, request, env);
  const headers = new Headers({
    ...baseHeaders,
    'content-length': String(Number(object.size) || 0),
    'content-type': object.httpMetadata?.contentType || inferEdtechMime(key),
  });
  if (typeof object.writeHttpMetadata === 'function') object.writeHttpMetadata(headers);
  const resolvedFullType = (headers.get('content-type') || '').toLowerCase();
  if (!resolvedFullType || resolvedFullType === 'application/octet-stream') {
    headers.set('content-type', inferEdtechMime(key));
  }
  headers.set('cache-control', 'private, no-store');
  headers.set('accept-ranges', 'bytes');
  headers.set('access-control-expose-headers', 'content-length,content-range,accept-ranges');
  if (isNotes) {
    const safeName = String(object.customMetadata?.filename || rest[2] || 'notes.pdf')
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .slice(0, 120);
    const disposition = wantsDownload ? 'attachment' : 'inline';
    headers.set('content-disposition', `${disposition}; filename="${safeName}"`);
  }
  return new Response(object.body, { status: 200, headers });
}

// ---------- F2. Cloudflare for SaaS Custom Hostname (Worker, no Supabase edge) ----------

async function readServiceHostRecord(env, hostname) {
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const host = normalizeCustomHostname(hostname);
  if (!kv || !host) return null;
  const raw = await kv.get(host);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function deleteCloudflareCustomHostnameBestEffort({ zoneId, token, hostname, hostnameId }) {
  if (!zoneId || !token) return { attempted: false, deleted: false };
  let resolvedId = String(hostnameId || '').trim();
  if (!resolvedId && hostname) {
    const lookupSpec = buildLookupCustomHostnameRequest({ zoneId, token, hostname });
    if (lookupSpec.ok) {
      try {
        const lookupRes = await fetch(lookupSpec.url, lookupSpec.init);
        const lookupData = await lookupRes.json().catch(() => ({}));
        if (lookupRes.ok && lookupData?.success === true) {
          resolvedId = summarizeCustomHostname(lookupData).hostname_id;
        }
      } catch (err) {
        console.warn('custom hostname lookup before delete failed', hostname, err?.message || err);
      }
    }
  }
  if (!resolvedId) return { attempted: false, deleted: false, hostname_id: '' };
  const deleteSpec = buildDeleteCustomHostnameRequest({ zoneId, token, hostnameId: resolvedId });
  if (!deleteSpec.ok) return { attempted: false, deleted: false, hostname_id: resolvedId };
  try {
    const delRes = await fetch(deleteSpec.url, deleteSpec.init);
    if (delRes.status === 404) return { attempted: true, deleted: true, hostname_id: resolvedId };
    const delData = await delRes.json().catch(() => ({}));
    return { attempted: true, deleted: delRes.ok && delData?.success !== false, hostname_id: resolvedId };
  } catch (err) {
    console.warn('custom hostname delete failed', hostname, resolvedId, err?.message || err);
    return { attempted: true, deleted: false, hostname_id: resolvedId };
  }
}

function stripWwwHost(hostname) {
  const clean = normalizeCustomHostname(hostname);
  if (clean.startsWith('www.') && clean.slice(4).includes('.')) return clean.slice(4);
  return clean;
}

function isPrivateOrReservedIpv4Host(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map((n) => Number(n));
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isUnsafeOriginHostname(hostname) {
  const raw = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (
    raw === 'localhost'
    || raw.endsWith('.localhost')
    || raw.endsWith('.local')
    || raw.endsWith('.internal')
  ) {
    return true;
  }
  if (isPrivateOrReservedIpv4Host(raw)) return true;
  if (raw.includes(':')) {
    if (raw === '::' || raw === '::1' || raw === '0:0:0:0:0:0:0:1') return true;
    if (raw.startsWith('fe8') || raw.startsWith('fe9') || raw.startsWith('fea') || raw.startsWith('feb')) return true;
    if (raw.startsWith('fc') || raw.startsWith('fd') || raw.startsWith('ff')) return true;
    const v4Mapped = raw.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (v4Mapped && isPrivateOrReservedIpv4Host(v4Mapped[1])) return true;
  }
  return false;
}

export function validateExternalOriginUrl(rawOrigin, customHostname = '') {
  const trimmed = String(rawOrigin || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'origin_url_required',
      message: 'An Origin URL (https://...) is required for external websites.',
    };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'origin_url_invalid',
      message: 'Origin URL must be a valid https:// URL.',
    };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'origin_url_https_required',
      message: 'Origin URL must use https://.',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'origin_url_unsafe',
      message: 'Origin URL must not include embedded credentials.',
    };
  }
  if (isUnsafeOriginHostname(parsed.hostname)) {
    return {
      ok: false,
      error: 'origin_url_unsafe',
      message: 'Origin URL cannot point to localhost or a private/internal network address.',
    };
  }
  const targetHost = normalizeCustomHostname(parsed.hostname);
  if (!targetHost) {
    return {
      ok: false,
      error: 'origin_url_invalid',
      message: 'Origin URL hostname is invalid.',
    };
  }
  const customApex = stripWwwHost(customHostname);
  const targetApex = stripWwwHost(targetHost);
  if (customApex && targetApex && customApex === targetApex) {
    return {
      ok: false,
      error: 'origin_url_self_loop',
      message: 'Origin URL must point to your hosting server, not the same custom domain.',
    };
  }
  return { ok: true, origin: parsed.origin };
}

function detectBrandHasNoCodeSite(existing, site, safeSiteWorkerUrl = '', customHostname = '') {
  const rawMode = String(site?.routing_mode || site?.site_mode || site?.mode || '').trim().toLowerCase();
  const rawAppType = String(site?.app_type || '').trim().toLowerCase();
  const rawSiteType = String(site?.site_type || '').trim().toLowerCase();
  const existingMode = String(existing?.mode || existing?.site_mode || '').trim().toLowerCase();
  const siteSubdomain = normalizeCustomHostname(site?.subdomain || '');
  const isExternalDeclared = rawMode === 'external_site' || rawAppType === 'wordpress' || rawAppType === 'laravel';

  if (safeSiteWorkerUrl && !isExternalDeclared) return true;
  if (rawMode === 'nocode' || rawMode === 'no_code') return true;
  if (rawSiteType === 'nocode' || rawSiteType === 'no_code') return true;
  if (rawAppType === 'nocode' || rawAppType === 'no_code') return true;
  if ((rawSiteType === 'edtech' || rawSiteType === 'ecommerce') && siteSubdomain && !isExternalDeclared) return true;
  if (siteSubdomain.endsWith('.socialagent.site') && !isExternalDeclared) return true;
  if (existingMode === 'nocode' && !isExternalDeclared) return true;
  return false;
}

function resolveRoutingHints(existing, site, originUrlInput = '', env = null, customHostname = '') {
  const siteSubdomain = normalizeCustomHostname(site?.subdomain || '');
  const hostsToAvoid = [siteSubdomain, normalizeCustomHostname(customHostname)].filter(Boolean);
  const candidateExistingUrl = String(existing?.client_worker_url || '').trim();
  const safeExistingUrl = !isSelfLoopWorkerUrl(candidateExistingUrl, hostsToAvoid) ? candidateExistingUrl : '';
  const safeSiteWorkerUrl = env
    ? resolveNoCodeClientWorkerUrl(env, findAccountBySlot(env, site?.account_slot), site, customHostname)
    : (!isSelfLoopWorkerUrl(site?.client_worker_url, hostsToAvoid) ? String(site.client_worker_url).trim() : '');
  const workerUrl = safeSiteWorkerUrl || safeExistingUrl;
  const hasNoCodeSite = detectBrandHasNoCodeSite(existing, site, safeSiteWorkerUrl, customHostname);

  if (hasNoCodeSite) {
    const siteWorkerName = String(site?.worker_name || existing?.worker_name || '').trim();
    const siteRecordId = String(site?.site_id || site?.id || existing?.site_id || '').trim();
    return {
      hasNoCodeSite: true,
      mode: 'nocode',
      siteMode: 'nocode',
      originUrl: '',
      ...(siteSubdomain ? { subdomain: siteSubdomain } : {}),
      ...(customHostname ? { customDomain: normalizeCustomHostname(customHostname) } : {}),
      ...(siteWorkerName ? { workerName: siteWorkerName } : {}),
      ...(siteRecordId ? { siteId: siteRecordId } : {}),
      ...(workerUrl ? { clientWorkerUrl: workerUrl } : {}),
    };
  }

  const cleanOrigin = String(originUrlInput || '').trim();
  return {
    hasNoCodeSite: false,
    mode: 'external_site',
    siteMode: 'external_site',
    ...(cleanOrigin ? { originUrl: cleanOrigin } : {}),
    clientWorkerUrl: workerUrl || undefined,
  };
}

export async function handleCustomHostname(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const allowedActions = ['create', 'verify', 'sync_brand', 'delete', 'purge_cache'];
  const action = allowedActions.includes(body.action) ? body.action : 'create';
  const origin = customHostnameOrigin(env);
  const firstDomain = Array.isArray(check.site.custom_domains) ? check.site.custom_domains[0] : '';
  const hostname = normalizeCustomHostname(body.hostname || body.domain || firstDomain || '');
  if (!hostname) return json({ message: 'A valid custom hostname is required.' }, 400, request, env);
  if (hostname === normalizeCustomHostname(check.site.subdomain || '')) {
    return json({ message: 'This is the free subdomain; a custom hostname is not needed.' }, 400, request, env);
  }

  const zoneId = String(env.CF_CUSTOM_HOSTNAME_ZONE_ID || env.MAIN_ZONE_ID || '').trim();
  const token = String(env.CF_CUSTOM_HOSTNAME_TOKEN || env.CF_ACCOUNT_1_TOKEN || '').trim();

  if (action === 'purge_cache') {
    const existingRecord = await readServiceHostRecord(env, hostname);
    if (existingRecord?.brand_unique_code && existingRecord.brand_unique_code !== check.brandCode) {
      return json({ ok: false, message: 'This hostname belongs to another brand.' }, 403, request, env);
    }
    const result = await bumpServiceHostCacheVersion(env, hostname);
    if (!result.bumped && existingRecord) {
      const nextVersion = Math.max(0, Number(existingRecord.cache_version) || 0) + 1;
      await upsertServiceHost(env, {
        hostname,
        brandCode: check.brandCode,
        status: existingRecord.status || check.site.status,
        siteUrl: existingRecord.site_url || `https://${hostname}`,
        cacheVersion: nextVersion,
      });
      return json({ ok: true, purged: true, hostname, cache_version: nextVersion }, 200, request, env);
    }
    return json({
      ok: true,
      purged: true,
      hostname,
      cache_version: result.cache_version,
    }, 200, request, env);
  }

  if (action === 'delete') {
    const existingRecord = await readServiceHostRecord(env, hostname);
    if (existingRecord?.brand_unique_code && existingRecord.brand_unique_code !== check.brandCode) {
      return json({ ok: false, message: 'This hostname belongs to another brand.' }, 403, request, env);
    }
    const hostnameId = String(body.hostname_id || existingRecord?.custom_hostname_id || '').trim();
    const cfResult = await deleteCloudflareCustomHostnameBestEffort({ zoneId, token, hostname, hostnameId });
    if (existingRecord) {
      await removeServiceHost(env, hostname).catch(() => {});
    }
    const routeCleanup = await removeCustomDomainZoneRoutes({ env, site: check.site, hostname }).catch(() => ({ routes: check.site.domain_routes || {}, deleted: [] }));
    const currentDomains = Array.isArray(check.site.custom_domains) ? check.site.custom_domains : [];
    const hasRouteEntry = Boolean(
      check.site.domain_routes && (
        Object.prototype.hasOwnProperty.call(check.site.domain_routes, hostname)
        || Object.prototype.hasOwnProperty.call(check.site.domain_routes, stripWwwHost(hostname))
        || Object.prototype.hasOwnProperty.call(check.site.domain_routes, `www.${stripWwwHost(hostname)}`)
      ),
    );
    if (currentDomains.some((item) => normalizeCustomHostname(item) === hostname) || hasRouteEntry) {
      const nextDomains = currentDomains.filter((item) => normalizeCustomHostname(item) !== hostname);
      await writePool(env, poolKeys.site(check.brandCode), {
        ...check.site,
        custom_domains: nextDomains,
        domain_routes: routeCleanup.routes,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
    return json({
      ok: true,
      deleted: true,
      hostname,
      hostname_id: cfResult.hostname_id || hostnameId,
      cf_deleted: cfResult.deleted,
      cf_attempted: cfResult.attempted,
      routes_deleted: routeCleanup.deleted,
    }, 200, request, env);
  }

  const existingRecord = await readServiceHostRecord(env, hostname);
  const rawOriginInput = body.origin_url !== undefined ? body.origin_url : '';
  const routingHintsFull = resolveRoutingHints(existingRecord, check.site, rawOriginInput, env, hostname);
  // If pool record lacks client_worker_url, also recover the live distinct URL from the
  // brand's subdomain or brand registry entries in SERVICE_KV / BRAND_KV.
  if (routingHintsFull.hasNoCodeSite && !routingHintsFull.clientWorkerUrl) {
    const svcKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
    const bKv = brandKv(env) || null;
    const siteSub = normalizeCustomHostname(routingHintsFull.subdomain || check.site?.subdomain || '');
    const avoidHosts = [hostname, siteSub].filter(Boolean);
    const lookupTargets = [
      ...(svcKv && siteSub ? [
        { kv: svcKv, key: siteSub },
        { kv: svcKv, key: `host:${siteSub}` },
        { kv: svcKv, key: `section:site:subdomain:${siteSub}` },
      ] : []),
      ...(svcKv ? [{ kv: svcKv, key: `section:site:brand:${check.brandCode}` }] : []),
      ...(bKv ? [
        { kv: bKv, key: `brand:${check.brandCode}` },
        { kv: bKv, key: `site:${check.brandCode}` },
      ] : []),
    ];
    for (const { kv: targetKv, key: lookupKey } of lookupTargets) {
      const rawLookup = await targetKv.get(lookupKey).catch(() => null);
      if (!rawLookup) continue;
      let parsedLookup = null;
      try { parsedLookup = JSON.parse(rawLookup); } catch { parsedLookup = null; }
      if (!parsedLookup || typeof parsedLookup !== 'object') continue;
      const candidateUrl = String(
        parsedLookup.client_worker_url || parsedLookup.clientWorkerUrl || parsedLookup.worker_url || parsedLookup.workerUrl || parsedLookup.target_url || parsedLookup.service_url || '',
      ).trim();
      if (candidateUrl && !isSelfLoopWorkerUrl(candidateUrl, avoidHosts)) {
        try {
          routingHintsFull.clientWorkerUrl = new URL(candidateUrl).origin;
        } catch {
          // ignore malformed URL
        }
      }
      if (!routingHintsFull.subdomain && parsedLookup.subdomain) {
        const foundSub = normalizeCustomHostname(parsedLookup.subdomain);
        if (foundSub) {
          routingHintsFull.subdomain = foundSub;
          if (svcKv && !routingHintsFull.clientWorkerUrl) {
            for (const subKey of [foundSub, `host:${foundSub}`, `section:site:subdomain:${foundSub}`]) {
              const rawSub = await svcKv.get(subKey).catch(() => null);
              if (!rawSub) continue;
              let parsedSub = null;
              try { parsedSub = JSON.parse(rawSub); } catch { parsedSub = null; }
              const subUrl = String(
                parsedSub?.client_worker_url || parsedSub?.clientWorkerUrl || parsedSub?.worker_url || parsedSub?.workerUrl || parsedSub?.target_url || parsedSub?.service_url || '',
              ).trim();
              if (subUrl && !isSelfLoopWorkerUrl(subUrl, [hostname, foundSub].filter(Boolean))) {
                try {
                  routingHintsFull.clientWorkerUrl = new URL(subUrl).origin;
                  break;
                } catch {
                  // ignore malformed URL
                }
              }
            }
          }
        }
      }
      if (routingHintsFull.clientWorkerUrl) break;
    }
  }
  const { hasNoCodeSite, ...routingHints } = routingHintsFull;

  const mirrorBrandAndPool = async (targetHost) => {
    const cleanHost = normalizeCustomHostname(targetHost);
    if (!cleanHost || !check.brandCode) return;
    const nowIso = new Date().toISOString();
    const resolvedSub = normalizeCustomHostname(routingHints.subdomain || check.site?.subdomain || '');
    const resolvedUrl = String(routingHints.clientWorkerUrl || '').trim();
    const resolvedWorker = String(routingHints.workerName || check.site?.worker_name || '').trim();
    const resolvedSiteId = String(routingHints.siteId || check.site?.site_id || '').trim();
    const writes = [];
    const bKv = brandKv(env);
    if (bKv) {
      for (const bKey of [`brand:${check.brandCode}`, `site:${check.brandCode}`]) {
        const rawB = await bKv.get(bKey).catch(() => null);
        if (!rawB && bKey.startsWith('site:')) continue;
        let baseB = {};
        if (rawB) {
          try {
            const parsedB = JSON.parse(rawB);
            if (parsedB && typeof parsedB === 'object') baseB = parsedB;
          } catch {
            baseB = {};
          }
        }
        const nextB = {
          ...baseB,
          brand_unique_code: check.brandCode,
          custom_domain: cleanHost,
          ...(resolvedSub ? { subdomain: resolvedSub } : {}),
          ...(hasNoCodeSite ? { mode: 'nocode', site_mode: 'nocode' } : {}),
          ...(resolvedUrl ? { client_worker_url: resolvedUrl } : {}),
          ...(resolvedWorker ? { worker_name: resolvedWorker } : {}),
          ...(resolvedSiteId ? { site_id: resolvedSiteId } : {}),
          updated_at: nowIso,
        };
        writes.push(bKv.put(bKey, JSON.stringify(nextB)).catch(() => {}));
      }
    }
    if (env?.NC_POOL_STATE_KV) {
      const currentDomains = Array.isArray(check.site?.custom_domains)
        ? check.site.custom_domains.map((item) => normalizeCustomHostname(item)).filter(Boolean)
        : [];
      const nextDomains = currentDomains.includes(cleanHost)
        ? currentDomains
        : [cleanHost, ...currentDomains];
      writes.push(writePool(env, poolKeys.site(check.brandCode), {
        ...check.site,
        custom_domains: nextDomains,
        ...(resolvedUrl && !check.site?.client_worker_url ? { client_worker_url: resolvedUrl } : {}),
        ...(resolvedSub && !check.site?.subdomain ? { subdomain: resolvedSub } : {}),
        updated_at: nowIso,
      }).catch(() => {}));
    }
    await Promise.all(writes);
  };

  if (!hasNoCodeSite && (action === 'create' || action === 'sync_brand')) {
    const candidateOrigin = body.origin_url !== undefined
      ? String(body.origin_url || '').trim()
      : String(existingRecord?.origin_url || '').trim();
    const checkOrigin = validateExternalOriginUrl(candidateOrigin, hostname);
    if (!checkOrigin.ok) {
      return json({
        ok: false,
        error: checkOrigin.error,
        message: checkOrigin.message,
      }, 400, request, env);
    }
    routingHints.originUrl = checkOrigin.origin;
  }

  if (action === 'sync_brand') {
    const saved = await upsertServiceHost(env, {
      hostname,
      brandCode: check.brandCode,
      status: check.site.status,
      siteUrl: `https://${hostname}`,
      customHostnameId: body.hostname_id || existingRecord?.custom_hostname_id || '',
      hostnameStatus: body.status || existingRecord?.hostname_status || 'pending',
      sslStatus: body.ssl_status || existingRecord?.ssl_status || 'pending',
      origin,
      ...routingHints,
    });
    await mirrorBrandAndPool(hostname);
    return json({ ok: saved === true, synced: saved === true, hostname, origin, has_nocode_site: hasNoCodeSite }, saved ? 200 : 503, request, env);
  }

  const spec = action === 'create'
    ? buildCreateCustomHostnameRequest({ zoneId, token, hostname, origin })
    : buildLookupCustomHostnameRequest({ zoneId, token, hostname, hostnameId: body.hostname_id });
  if (!spec.ok) {
    return json({
      ok: false,
      configured: false,
      state: 'clean_setup',
      message: 'Add CF_CUSTOM_HOSTNAME_ZONE_ID and CF_CUSTOM_HOSTNAME_TOKEN (or CF_ACCOUNT_1_TOKEN) to enable Custom Hostnames.',
      required_env: ['CF_CUSTOM_HOSTNAME_ZONE_ID', 'CF_CUSTOM_HOSTNAME_TOKEN'],
      origin,
    }, 200, request, env);
  }
  try {
    let response = await fetch(spec.url, spec.init);
    let data = await response.json().catch(() => ({}));
    let adoptedExisting = false;

    if (!response.ok || data.success !== true) {
      const firstErr = data.errors?.[0] || {};
      const rawMsg = String(firstErr.message || '').trim();
      const isDuplicate = action === 'create' && (
        response.status === 409
        || Number(firstErr.code) === 1406
        || /duplicate\s+custom\s+hostname|already\s+exists/i.test(rawMsg)
      );
      if (isDuplicate) {
        const lookupSpec = buildLookupCustomHostnameRequest({ zoneId, token, hostname });
        if (lookupSpec.ok) {
          const lookupRes = await fetch(lookupSpec.url, lookupSpec.init).catch(() => null);
          const lookupData = lookupRes ? await lookupRes.json().catch(() => ({})) : {};
          const existingList = Array.isArray(lookupData?.result)
            ? lookupData.result
            : (lookupData?.result ? [lookupData.result] : []);
          if (lookupRes?.ok && lookupData?.success === true && existingList.length > 0) {
            response = lookupRes;
            data = lookupData;
            adoptedExisting = true;
          } else {
            // Even if lookup returns empty, keep the live hostname record synced rather than aborting.
            adoptedExisting = true;
            data = {
              success: true,
              result: {
                id: String(existingRecord?.custom_hostname_id || body.hostname_id || ''),
                hostname,
                status: String(existingRecord?.hostname_status || 'active'),
                ssl: { status: String(existingRecord?.ssl_status || 'active') },
              },
            };
          }
        }
      } else {
        const isUpstreamAuth = response.status === 401 || response.status === 403;
        const errCode = isUpstreamAuth ? 'upstream_permission_denied' : 'upstream_hostname_error';
        const safeMsg = isUpstreamAuth
          ? `Domain provider rejected the request (HTTP ${response.status})${rawMsg ? `: ${rawMsg}` : '. Check provider permissions.'}`
          : (rawMsg || `Domain provider request failed (HTTP ${response.status}).`);
        return json({
          ok: false,
          error: errCode,
          upstream_status: response.status,
          message: safeMsg.replace(/\bauthentication required\.?\b/gi, 'provider authorization denied'),
        }, 502, request, env);
      }
    }
    const summary = summarizeCustomHostname(data);
    const resolvedHost = summary.hostname || hostname;

    // Best-effort cleanup when replacing a previously stored custom hostname for this same brand.
    if (action === 'create') {
      const previousDomains = (Array.isArray(check.site.custom_domains) ? check.site.custom_domains : [])
        .map((item) => normalizeCustomHostname(item))
        .filter((oldHost) => oldHost && oldHost !== resolvedHost);
      for (const oldHost of previousDomains) {
        const oldRecord = await readServiceHostRecord(env, oldHost);
        if (oldRecord?.brand_unique_code && oldRecord.brand_unique_code !== check.brandCode) continue;
        await deleteCloudflareCustomHostnameBestEffort({
          zoneId,
          token,
          hostname: oldHost,
          hostnameId: oldRecord?.custom_hostname_id || '',
        }).catch((err) => console.warn('old custom hostname cleanup error', oldHost, err?.message || err));
        if (oldRecord) {
          await removeServiceHost(env, oldHost).catch((err) => console.warn('old KV host cleanup error', oldHost, err?.message || err));
        }
      }
      await writePool(env, poolKeys.site(check.brandCode), {
        ...check.site,
        custom_domains: [resolvedHost],
        ...(routingHints.clientWorkerUrl && !check.site?.client_worker_url ? { client_worker_url: routingHints.clientWorkerUrl } : {}),
        ...(routingHints.subdomain && !check.site?.subdomain ? { subdomain: routingHints.subdomain } : {}),
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }

    const saved = await upsertServiceHost(env, {
      hostname: resolvedHost,
      brandCode: check.brandCode,
      status: check.site.status,
      siteUrl: `https://${resolvedHost}`,
      customHostnameId: summary.hostname_id,
      hostnameStatus: summary.status,
      sslStatus: summary.ssl_status,
      origin,
      ...routingHints,
    });
    // Official zero-hop architecture for No-Code custom hostnames: attach direct
    // Cloudflare Zone Routes (<apex>/* and www.<apex>/*) straight to the brand's
    // Client Worker script so requests bypass gatewayworker (no 1042, no loop).
    let directRoutes = { attached: [], errors: [], skipped: true };
    if (hasNoCodeSite && (action === 'create' || action === 'verify' || adoptedExisting)) {
      const targetWorkerName = String(routingHints.workerName || check.site?.worker_name || '').trim();
      if (targetWorkerName) {
        directRoutes = await ensureCustomDomainZoneRoutes({
          env,
          site: check.site,
          hostname: resolvedHost,
          workerName: targetWorkerName,
        }).catch((err) => ({ attached: [], errors: [String(err?.message || 'route_error')], skipped: false, routes: check.site?.domain_routes || {} }));
        if (directRoutes.routes && (directRoutes.attached.length > 0)) {
          check.site = {
            ...check.site,
            domain_routes: directRoutes.routes,
          };
          await writePool(env, poolKeys.site(check.brandCode), {
            ...check.site,
            custom_domains: Array.isArray(check.site?.custom_domains) && check.site.custom_domains.includes(resolvedHost)
              ? check.site.custom_domains
              : [resolvedHost, ...(Array.isArray(check.site?.custom_domains) ? check.site.custom_domains : [])],
            domain_routes: directRoutes.routes,
            updated_at: new Date().toISOString(),
          }).catch(() => {});
        }
      }
    }
    await mirrorBrandAndPool(resolvedHost);
    return json({
      ok: true,
      configured: true,
      ...(adoptedExisting ? { adopted_existing: true } : {}),
      direct_routes_attached: directRoutes.attached.length,
      ...(directRoutes.errors.length ? { direct_route_warnings: directRoutes.errors.length } : {}),
      ...summary,
      origin,
      saved,
      record: {
        hostname: resolvedHost,
        brand_unique_code: check.brandCode,
        custom_hostname_id: summary.hostname_id,
        hostname_status: summary.status,
        ssl_status: summary.ssl_status,
        origin,
      },
    }, (action === 'create' && !adoptedExisting) ? 201 : 200, request, env);
  } catch (error) {
    return json({ ok: false, message: String(error?.message || 'Cloudflare API is unreachable.') }, 502, request, env);
  }
}

// ---------- G. EdTech courses (hidden access pages + admin connect fields) ----------

export async function handleAdminListCourses(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const ids = await readBrandKv(env, courseKeys.index(check.brandCode), []);
  const list = Array.isArray(ids) ? ids : [];
  const records = (await Promise.all(list.map((courseId) => readBrandKv(env, courseKeys.course(check.brandCode, courseId), null)))).filter(Boolean);
  const enriched = await Promise.all(records.map(async (course) => {
    const [enrolledCount, analyticsDoc, liveAttendance] = await Promise.all([
      readCourseEnrolledCount(env, check.brandCode, course.course_id),
      readBrandKv(env, edtechKeys.courseAnalytics(check.brandCode, course.course_id), null),
      readCourseLiveAttendanceMap(env, check.brandCode, course),
    ]);
    return {
      ...course,
      enrolled_students: enrolledCount,
      analytics: buildCourseAnalyticsSummary(analyticsDoc, enrolledCount),
      live_attendance: liveAttendance,
    };
  }));
  return json({ ok: true, courses: enriched }, 200, request, env);
}

// POST /api/nc/v1/admin/courses -> create or patch the course access page record.
// Independent from posts: auto-generates a clean course_id from title when omitted.
export async function handleAdminSaveCourse(request, env, courseIdParam) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const courseId = normalizeCourseId(courseIdParam || body.course_id || body.title);
  if (!courseId) return json({ message: 'A valid course_id or title is required.' }, 400, request, env);
  if (body.deliverables !== undefined) {
    const existing = await readBrandKv(env, courseKeys.course(check.brandCode, courseId), null);
    const validated = sanitizeCourseDeliverables(body.deliverables, existing?.deliverables, { strict: true });
    if (!validated.ok) {
      return json({ ok: false, error: validated.error, message: validated.message }, 400, request, env);
    }
    body.deliverables = validated.deliverables;
  }
  const record = await ensureCourseRecord(env, check.brandCode, courseId, body);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, id: record.course_id, course_id: record.course_id, course: record }, 200, request, env);
}

// POST /api/nc/v1/admin/courses/:course_id/import -> link/import a module or lesson
// from another course/archive inside the same brand (zero duplicate large media files).
export async function handleAdminImportCourseContent(request, env, courseIdParam) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const targetCourseId = normalizeCourseId(courseIdParam);
  if (!targetCourseId) return json({ message: 'A valid target course_id is required.' }, 400, request, env);
  const body = await readJson(request);
  const sourceCourseId = normalizeCourseId(body.source_course_id);
  if (!sourceCourseId) return json({ message: 'A valid source_course_id is required.' }, 400, request, env);
  if (sourceCourseId === targetCourseId) {
    return json({ message: 'Cannot import from the same course.' }, 400, request, env);
  }
  const [targetCourse, sourceCourse] = await Promise.all([
    readBrandKv(env, courseKeys.course(check.brandCode, targetCourseId), null),
    readBrandKv(env, courseKeys.course(check.brandCode, sourceCourseId), null),
  ]);
  if (!targetCourse) return json({ message: 'Target course not found.' }, 404, request, env);
  if (!sourceCourse) return json({ message: 'Source course not found.' }, 404, request, env);
  const imported = importCurriculumFromCourse(targetCourse, sourceCourse, {
    mode: body.mode,
    source_subject_id: body.source_subject_id,
    source_lesson_id: body.source_lesson_id,
    target_subject_id: body.target_subject_id,
    target_subject_name: body.target_subject_name,
  });
  if (!imported.ok) {
    const status = imported.error.includes('not_found') ? 404 : 400;
    return json({ message: `Import failed: ${imported.error}`, code: imported.error }, status, request, env);
  }
  const saved = await ensureCourseRecord(env, check.brandCode, targetCourseId, {
    subjects: imported.curriculum.subjects,
  });
  await purgeClientWorkerCache(check.site, env);
  return json({
    ok: true,
    course: saved,
    imported_count: imported.imported_count,
    source_course_id: sourceCourseId,
  }, 200, request, env);
}

export async function handleAdminDeleteCourse(request, env, courseIdParam) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);

  const [courseToDelete, ids] = await Promise.all([
    readBrandKv(env, courseKeys.course(check.brandCode, courseId), null),
    readBrandKv(env, courseKeys.index(check.brandCode), []),
  ]);
  const next = (Array.isArray(ids) ? ids : []).filter((id) => id !== courseId);

  // Free R2 media belonging to this course ONLY when no other course links to the same key.
  const candidateKeys = collectCourseMediaKeys(courseToDelete);
  let deletableKeys = candidateKeys;
  if (candidateKeys.length > 0 && next.length > 0) {
    const remaining = await Promise.all(next.map((id) => readBrandKv(env, courseKeys.course(check.brandCode, id), null)));
    deletableKeys = candidateKeys.filter((k) => !remaining.some((other) => courseReferencesMediaKey(other, k)));
  }

  await Promise.all([
    brandKv(env).delete(courseKeys.course(check.brandCode, courseId)).catch(() => {}),
    writeBrandKv(env, courseKeys.index(check.brandCode), next),
  ]);

  const cleanup = deletableKeys.length > 0
    ? await deleteEdtechMediaKeys(env, check.brandCode, check.site, deletableKeys)
    : { freed_bytes: 0, deleted_count: 0, quota: await readEdtechQuota(env, check.brandCode, check.site) };
  const packages = await readEdtechTopupPackages(env);

  await purgeClientWorkerCache(check.site, env);
  return json({
    ok: true,
    deleted: courseId,
    freed_bytes: cleanup.freed_bytes,
    quota: quotaView(cleanup.quota, packages),
  }, 200, request, env);
}
// Owner-granted course access (manual payment / invoice): written to BRAND_KV so the
// /account/course/:course_id page can open without the marketplace flow. status: "revoked"
// closes it again. The authworker DO access_list stays the independent marketplace source.
export async function handleAdminGrantAccess(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const courseId = normalizeCourseId(body.course_id);
  if (!EMAIL_RE.test(email) || !courseId) {
    return json({ message: 'A valid customer email and course_id are required.' }, 400, request, env);
  }
  const status = body.status === 'revoked' ? 'revoked' : 'active';
  const record = {
    email,
    course_id: courseId,
    item_type: 'course',
    status,
    expires_at: typeof body.expires_at === 'string' && body.expires_at.trim() ? body.expires_at.trim().slice(0, 40) : null,
    invoice_id: typeof body.invoice_id === 'string' ? body.invoice_id.trim().slice(0, 80) : '',
    tg_used: false,
    granted_at: new Date().toISOString(),
  };
  await writeBrandKv(env, accessKeys.grant(check.brandCode, email, courseId), record);
  if (status === 'active') {
    await recordCourseEnrollment(env, check.brandCode, courseId, email);
  } else {
    await removeCourseEnrollment(env, check.brandCode, courseId, email);
  }
  return json({ ok: true, access: record }, 200, request, env);
}



// ---------- H. Customer account / course access (JWT, proxied to the authworker DO) ----------

function bearerFromRequest(request) {
  const auth = request.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

// The access_list lives in the authworker's NoCodeAuthObject DO. The customer's own JWT is
// forwarded (no new shared secret) so the authworker can verify it with JWT_Secret and read
// the DO entry `${brand_unique_code}:${email}`.
async function callAuthworkerAccess(request, env, brandCode, courseId, action) {
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  if (!base) return null;
  let origin = '';
  try { origin = new URL(base).origin; } catch { return null; }
  const token = bearerFromRequest(request);
  if (!token) return null;
  const target = action === 'telegram'
    ? `${origin}/api/auth/nc/access/telegram`
    : `${origin}/api/auth/nc/access?brand=${encodeURIComponent(brandCode)}&course_id=${encodeURIComponent(courseId)}`;
  try {
    const res = await fetch(target, {
      method: action === 'telegram' ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: action === 'telegram' ? JSON.stringify({ brand_unique_code: brandCode, course_id: courseId }) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data: data || {} };
  } catch {
    return null;
  }
}

// GET /api/nc/v1/account/course/:course_id -> owner (admin view) or an "active" access entry.
export async function handleAccountCourse(request, env, courseIdParam) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);

  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);

  const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
  if (!course) return json({ message: 'Course not found.' }, 404, request, env);

  // Course STATE is never a delete:
  //   hidden   -> existing students keep access unless their email is in `revoked_access`
  //   archived -> readable (old recordings + results), new live classes / exams are closed
  const courseState = normalizeCourseState(course.state, 'active');
  const revoked = Array.isArray(course.revoked_access) ? course.revoked_access : [];
  const stateView = {
    state: courseState,
    archived: courseState === 'archived',
    can_join_live: courseState === 'active',
    can_start_exam: courseState === 'active',
  };

  // Hydrate subject-wise live_classes[] (legacy live_class fallback) and published exams summary.
  const examDoc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(brandCode, courseId), null));
  const normalizedLiveList = Array.isArray(course.live_classes) && course.live_classes.length > 0
    ? course.live_classes
    : (course.live_class && (course.live_class.title || course.live_class.schedule_at || course.live_class.join_url || course.live_class.replay_url)
        ? [{ id: 'live-1', subject_id: '', ...course.live_class }]
        : []);
  const buildCoursePayload = (isAdmin) => ({
    ...course,
    live_classes: isAdmin
      ? normalizedLiveList
      : normalizedLiveList.map((entry) => ({
          id: entry.id || 'live-1',
          subject_id: entry.subject_id || '',
          title: entry.title || '',
          schedule_at: entry.schedule_at || '',
          has_join: Boolean(entry.join_url),
          replay_url: entry.replay_url || '',
          placeholder: entry.placeholder || '',
        })),
    exams: examDoc.groups
      .filter((group) => isAdmin || group.status !== 'draft')
      .map((group) => ({
        id: group.id,
        title: group.title,
        mode: group.mode,
        status: group.status || 'published',
        pass_marks: Number(group.pass_marks) || 0,
        duration_mins: group.duration_mins,
        upload_grace_min: Number(group.upload_grace_min ?? 10),
        has_pdf: Boolean(group.pdf_key || group.pdf_url),
        questions_count: Array.isArray(group.questions) ? group.questions.length : 0,
      })),
    deliverables: (() => {
      const cleanDel = sanitizeCourseDeliverables(course.deliverables, null, { strict: false }).deliverables;
      const safeFiles = cleanDel.study_files.map((f) => ({
        id: f.id,
        label: f.label,
        content_type: f.content_type || 'application/pdf',
        ...(f.key
          ? { download_url: `/account/api/course/${encodeURIComponent(courseId)}/deliverable-file?key=${encodeURIComponent(f.key)}` }
          : {}),
        ...(f.url && isStrictHttpsUrl(f.url) ? { url: f.url } : {}),
        ...(isAdmin ? { key: f.key || '' } : {}),
      }));
      const safeLinks = cleanDel.resource_links.filter((l) => isStrictHttpsUrl(l.url));
      return {
        has_telegram_group: Boolean(cleanDel.telegram_group_id || course.telegram?.invite_link),
        ...(isAdmin ? { telegram_group_id: cleanDel.telegram_group_id } : {}),
        study_files: safeFiles,
        resource_links: safeLinks,
      };
    })(),
  });

  // Attach short-lived RS256 Cloudflare Stream playback tokens only when signing secrets
  // are configured and the video was uploaded with requireSignedURLs: true. Legacy unsigned
  // lessons stay backwards-compatible (empty token -> fallback to video_uid).
  const attachStreamPlaybackTokens = async (payload) => {
    const [signingConfigured, streamEnabled] = await Promise.all([
      Promise.resolve(isStreamSigningConfigured(env)),
      readEdtechStreamEnabled(env),
    ]);
    if (!signingConfigured || !payload) {
      return {
        ...payload,
        edtech_stream_enabled: streamEnabled,
        stream_signing_configured: signingConfigured,
      };
    }
    const mintFor = async (uid, signed) => {
      if (!uid || !signed) return { token: '', exp: 0 };
      const res = await mintStreamPlaybackToken({
        uid,
        keyId: env.STREAM_SIGNING_KEY_ID,
        jwkJson: env.STREAM_SIGNING_JWK,
      });
      return res.ok ? { token: res.token, exp: res.expires_at } : { token: '', exp: 0 };
    };
    const topToken = await mintFor(payload.video_uid, payload.video_signed === true);
    const subjects = Array.isArray(payload.subjects)
      ? await Promise.all(payload.subjects.map(async (subject) => ({
          ...subject,
          lessons: Array.isArray(subject.lessons)
            ? await Promise.all(subject.lessons.map(async (lesson) => {
                const lTok = await mintFor(lesson.video_uid, lesson.video_signed === true);
                if (!lTok.token) return lesson;
                return {
                  ...lesson,
                  video_playback_token: lTok.token,
                  video_playback_expires_at: lTok.exp,
                };
              }))
            : [],
        })))
      : [];
    return {
      ...payload,
      edtech_stream_enabled: streamEnabled,
      stream_signing_configured: true,
      ...(topToken.token
        ? { video_playback_token: topToken.token, video_playback_expires_at: topToken.exp }
        : {}),
      subjects,
    };
  };

  // Helper to attach the signed-in student's per-lesson watch-time progress.
  const studentId = normalizeStudentId(auth.email || auth.telegramChatId || '');
  const loadStudentProgressView = async () => {
    if (!studentId) return { progress: {}, progress_summary: { total_watched_seconds: 0, completed_count: 0 } };
    const doc = await readBrandKv(env, edtechKeys.studentProgress(brandCode, courseId, studentId), null);
    const normalized = doc && typeof doc === 'object' ? doc : emptyStudentCourseProgress(studentId, courseId);
    return {
      progress: normalized.lessons && typeof normalized.lessons === 'object' ? normalized.lessons : {},
      progress_summary: {
        total_watched_seconds: Math.max(0, Math.floor(Number(normalized.total_watched_seconds) || 0)),
        completed_count: Math.max(0, Math.floor(Number(normalized.completed_count) || 0)),
      },
    };
  };

  const loadCourseChatSummary = async () => {
    const stub = getCourseChatStub(env, brandCode, courseId);
    if (!stub) return { enabled: false, students_can_chat: true, group_name: String(course?.title || 'Course Group'), post_count: 0, pinned_notice: '' };
    try {
      const res = await stub.fetch(new Request('https://course-chat.internal/state', {
        method: 'GET',
        headers: buildChatDoHeaders({ role: 'student', userKey: '', courseId, courseTitle: course?.title || '' }),
      }));
      if (!res.ok) return { enabled: false, students_can_chat: true, group_name: String(course?.title || 'Course Group'), post_count: 0, pinned_notice: '' };
      const data = await res.json().catch(() => null);
      const s = data?.settings || {};
      const msgs = Array.isArray(data?.messages) ? data.messages : [];
      return {
        enabled: s.enabled === true,
        students_can_chat: s.students_can_chat !== false,
        group_name: String(s.group_name || course?.title || 'Course Group'),
        post_count: msgs.length,
        pinned_notice: String(s.pinned_notice || '').slice(0, 280),
      };
    } catch {
      return { enabled: false, students_can_chat: true, group_name: String(course?.title || 'Course Group'), post_count: 0, pinned_notice: '' };
    }
  };

  // Site owner = admin view: always allowed, never needs an access_list row.
  if (site.owner_email === auth.email) {
    const [hydrated, progressView, courseChat] = await Promise.all([
      attachStreamPlaybackTokens(buildCoursePayload(true)),
      loadStudentProgressView(),
      loadCourseChatSummary(),
    ]);
    return json({ ok: true, admin: true, course: hydrated, access: { course_id: courseId, status: 'owner' }, course_chat: courseChat, ...stateView, ...progressView }, 200, request, env);
  }

  // Per-student revoke (hidden course) — the row stays, only this student is blocked.
  if (revoked.includes(String(auth.email || '').trim().toLowerCase())) {
    return json({
      message: 'Your access to this course was revoked by the teacher.',
      code: 'REVOKED',
    }, 403, request, env);
  }

  // Owner-granted KV access (manual payment) is checked before the DO access_list.
  const kvGrant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, courseId), null);
  if (kvGrant && kvGrant.status === 'active') {
    await recordCourseEnrollment(env, brandCode, courseId, studentId);
    const [hydrated, progressView, courseChat] = await Promise.all([
      attachStreamPlaybackTokens(buildCoursePayload(false)),
      loadStudentProgressView(),
      loadCourseChatSummary(),
    ]);
    return json({ ok: true, admin: false, course: hydrated, access: kvGrant, source: 'kv_grant', course_chat: courseChat, ...stateView, ...progressView }, 200, request, env);
  }

  const access = await callAuthworkerAccess(request, env, brandCode, courseId, 'status');
  if (!access) return json({ message: 'Access service unavailable.' }, 503, request, env);
  if (access.status === 401) return json({ message: 'Please sign in again.' }, 401, request, env);
  if (!access.ok) {
    if (access.status === 403) {
      return json({
        message: access.data.message || 'Locked — this course is not active for your account.',
        code: 'LOCKED',
      }, 403, request, env);
    }
    return json({ message: access.data.message || 'Access denied.' }, access.status || 403, request, env);
  }
  const entry = access.data.access || null;
  if (!entry || entry.status !== 'active') {
    return json({ message: 'Locked — this course is not active for your account.', code: 'LOCKED' }, 403, request, env);
  }
  await recordCourseEnrollment(env, brandCode, courseId, studentId);
  const [hydrated, progressView, courseChat] = await Promise.all([
    attachStreamPlaybackTokens(buildCoursePayload(false)),
    loadStudentProgressView(),
    loadCourseChatSummary(),
  ]);
  return json({ ok: true, admin: false, course: hydrated, access: entry, course_chat: courseChat, ...stateView, ...progressView }, 200, request, env);
}

// POST /api/nc/v1/account/course/:course_id/telegram -> one-time invite (member_limit: 1).
export async function handleAccountCourseTelegram(request, env, courseIdParam) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);

  const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
  if (!course) return json({ message: 'Course not found.' }, 404, request, env);

  // Preferred path: Course Access Deliverables Telegram Group ID -> idempotent 1-use (`member_limit: 1`) invite link.
  const delGroupId = sanitizeCourseDeliverables(course.deliverables, null, { strict: false }).deliverables.telegram_group_id;
  if (delGroupId) {
    const access = await requireCourseAccess(request, env, courseId);
    if (access.error) return access.error;
    const studentId = String(access.auth.email || access.auth.telegramChatId || '').trim();
    const invited = await issueCourseTelegramInvite(env, {
      brandCode: access.brandCode,
      courseId,
      studentId,
      chatId: delGroupId,
    });
    if (!invited.ok) {
      return json({ ok: false, error: invited.error, message: 'Personal invite link is temporarily unavailable.' }, invited.http_status || 502, request, env);
    }
    return json({
      ok: true,
      invite_link: invited.invite_link,
      member_limit: 1,
      reused: invited.reused,
      tg_used: true,
    }, 200, request, env);
  }

  const claim = await callAuthworkerAccess(request, env, brandCode, courseId, 'telegram');
  if (!claim) return json({ message: 'Access service unavailable.' }, 503, request, env);
  if (!claim.ok) return json({ message: claim.data.message || 'Invite unavailable.' }, claim.status || 403, request, env);
  return json({
    ok: true,
    invite_link: course.telegram?.invite_link || '',
    member_limit: 1,
    tg_used: true,
  }, 200, request, env);
}

// GET /api/nc/v1/account/course/:course_id/deliverable-file?key= -> enrollment-gated private PDF/study file download.
export async function handleAccountCourseDeliverableFile(request, env, courseIdParam, url) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const rawKey = String(url?.searchParams?.get('key') || '').trim();
  const expectedPrefix = `${access.brandCode}/${courseId}/deliverables/`;
  if (!rawKey || !rawKey.startsWith(expectedPrefix) || rawKey.includes('..')) {
    return json({ message: 'Invalid file reference.' }, 400, request, env);
  }
  const course = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
  const cleanDel = sanitizeCourseDeliverables(course?.deliverables, null, { strict: false }).deliverables;
  const entry = cleanDel.study_files.find((f) => f.key === rawKey);
  if (!entry && !access.admin) {
    return json({ message: 'Study file not found.' }, 404, request, env);
  }
  if (!env?.EXAM_FILES || typeof env.EXAM_FILES.get !== 'function') {
    return json({ message: 'File storage is unavailable.' }, 503, request, env);
  }
  const obj = await env.EXAM_FILES.get(rawKey);
  if (!obj) return json({ message: 'Study file not found.' }, 404, request, env);
  const filename = String(entry?.label || rawKey.split('/').pop() || 'study-file.pdf').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 100);
  const headers = new Headers();
  headers.set('content-type', obj.httpMetadata?.contentType || entry?.content_type || 'application/pdf');
  headers.set('content-disposition', `attachment; filename="${filename}"`);
  headers.set('cache-control', 'private, no-store');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(obj.body, { status: 200, headers });
}

// ---------- H2. Per-course Group Chat (1 SQLite DO per brand_code + course_id) ----------

function getCourseChatStub(env, brandCode, courseId) {
  if (!env?.COURSE_CHAT || typeof env.COURSE_CHAT.idFromName !== 'function' || typeof env.COURSE_CHAT.get !== 'function') {
    return null;
  }
  const doName = courseChatDoName(brandCode, courseId);
  if (!doName) return null;
  return env.COURSE_CHAT.get(env.COURSE_CHAT.idFromName(doName));
}

function withWsQueryAuth(request, url) {
  const token = String(url?.searchParams?.get('token') || '').trim();
  const brand = String(url?.searchParams?.get('brand') || '').trim();
  if (!token && !brand) return request;
  const headers = new Headers(request.headers);
  if (token && !headers.get('authorization')) {
    headers.set('authorization', `Bearer ${token}`);
  }
  if (brand && !headers.get('x-brand-code') && BRAND_CODE_RE.test(brand)) {
    headers.set('x-brand-code', brand);
  }
  return new Request(request.url, { method: request.method, headers });
}

async function copyChatCorsResponse(upstream, request, env) {
  if (upstream.status === 101 && upstream.webSocket) {
    return upstream;
  }
  const text = await upstream.text();
  const headers = new Headers(request && env ? getCorsHeaders(request, env) : {});
  headers.set('content-type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(text, { status: upstream.status, headers });
}

function buildChatDoHeaders({ role, userKey, courseId, courseTitle, displayName, avatarUrl, upgrade }) {
  const headers = new Headers();
  headers.set('content-type', 'application/json');
  headers.set('x-chat-role', role === 'teacher' ? 'teacher' : 'student');
  if (userKey) headers.set('x-chat-user-key', userKey);
  if (courseId) headers.set('x-chat-course-id', courseId);
  if (courseTitle) headers.set('x-chat-course-title', String(courseTitle).slice(0, 80));
  if (displayName) headers.set('x-chat-display-name', String(displayName).slice(0, 80));
  if (avatarUrl) headers.set('x-chat-avatar-url', String(avatarUrl).slice(0, 500));
  if (upgrade) headers.set('upgrade', 'websocket');
  return headers;
}

// GET / POST / WS  /api/nc/v1/account/course/:course_id/chat[/ws]
export async function handleAccountCourseChat(request, env, courseIdParam, url, { forceWs = false } = {}) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const wantsWs = forceWs || (request.headers.get('upgrade') || '').toLowerCase() === 'websocket';
  const authReq = wantsWs ? withWsQueryAuth(request, url) : request;
  const access = await requireCourseAccess(authReq, env, courseId);
  if (access.error) return access.error;

  const stub = getCourseChatStub(env, access.brandCode, courseId);
  if (!stub) return json({ message: 'Group service is temporarily unavailable.' }, 503, request, env);

  const course = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
  const courseTitle = String(course?.title || `Course ${courseId}`).trim();
  const role = access.admin ? 'teacher' : 'student';
  const userKey = await hashCourseChatUserKey(access.auth.email || access.auth.telegramChatId || '');

  if (wantsWs) {
    const displayName = String(url?.searchParams?.get('display_name') || '').trim();
    const avatarUrl = String(url?.searchParams?.get('avatar_url') || '').trim();
    const doReq = new Request('https://course-chat.internal/ws', {
      method: 'GET',
      headers: buildChatDoHeaders({ role, userKey, courseId, courseTitle, displayName, avatarUrl, upgrade: true }),
    });
    const upstream = await stub.fetch(doReq);
    return copyChatCorsResponse(upstream, request, env);
  }

  if (request.method === 'GET') {
    const doReq = new Request('https://course-chat.internal/state', {
      method: 'GET',
      headers: buildChatDoHeaders({ role, userKey, courseId, courseTitle }),
    });
    const upstream = await stub.fetch(doReq);
    if (role !== 'teacher' && upstream.ok) {
      const data = await upstream.json().catch(() => null);
      if (!data?.settings?.enabled) {
        return json({
          ok: false,
          code: 'chat_disabled',
          message: COURSE_CHAT_DISABLED_MESSAGE,
        }, 403, request, env);
      }
      return json(data, 200, request, env);
    }
    return copyChatCorsResponse(upstream, request, env);
  }

  if (request.method === 'POST') {
    const body = await readJson(request);
    const action = String(body.action || 'send_message').trim().toLowerCase();
    let endpoint = '/message';
    let payload = {
      text: body.text,
      display_name: body.display_name || '',
      avatar_url: body.avatar_url || '',
      is_notice: role === 'teacher' && body.is_notice === true,
    };
    if (action === 'update_profile' || action === 'profile') {
      endpoint = '/profile';
      payload = {
        display_name: body.display_name,
        avatar_url: body.avatar_url,
      };
    } else if (action === 'react' || action === 'reaction') {
      endpoint = '/react';
      payload = {
        post_id: body.post_id || body.message_id || '',
        reaction: body.reaction || '',
      };
    } else if (action === 'add_comment' || action === 'comment') {
      endpoint = '/comment';
      payload = {
        post_id: body.post_id || body.message_id || '',
        text: body.text,
        display_name: body.display_name || '',
        avatar_url: body.avatar_url || '',
      };
    }
    const doReq = new Request(`https://course-chat.internal${endpoint}`, {
      method: 'POST',
      headers: buildChatDoHeaders({
        role,
        userKey,
        courseId,
        courseTitle,
        displayName: body.display_name || '',
        avatarUrl: body.avatar_url || '',
      }),
      body: JSON.stringify(payload),
    });
    const upstream = await stub.fetch(doReq);
    return copyChatCorsResponse(upstream, request, env);
  }

  return json({ message: 'Method not allowed.' }, 405, request, env);
}

// GET / POST / WS  /api/nc/v1/admin/courses/:course_id/chat[/ws]
export async function handleAdminCourseChat(request, env, courseIdParam, url, { forceWs = false } = {}) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const wantsWs = forceWs || (request.headers.get('upgrade') || '').toLowerCase() === 'websocket';
  const authReq = wantsWs ? withWsQueryAuth(request, url) : request;
  const check = await requireOwnedSite(authReq, env);
  if (check.error) return check.error;

  const stub = getCourseChatStub(env, check.brandCode, courseId);
  if (!stub) return json({ message: 'Group service is temporarily unavailable.' }, 503, request, env);

  const course = await readBrandKv(env, courseKeys.course(check.brandCode, courseId), null);
  const courseTitle = String(course?.title || `Course ${courseId}`).trim();
  const userKey = await hashCourseChatUserKey(check.auth.email || 'teacher');

  if (wantsWs) {
    const displayName = String(url?.searchParams?.get('display_name') || '').trim();
    const avatarUrl = String(url?.searchParams?.get('avatar_url') || '').trim();
    const doReq = new Request('https://course-chat.internal/ws', {
      method: 'GET',
      headers: buildChatDoHeaders({ role: 'teacher', userKey, courseId, courseTitle, displayName, avatarUrl, upgrade: true }),
    });
    const upstream = await stub.fetch(doReq);
    return copyChatCorsResponse(upstream, request, env);
  }

  if (request.method === 'GET') {
    const doReq = new Request('https://course-chat.internal/state', {
      method: 'GET',
      headers: buildChatDoHeaders({ role: 'teacher', userKey, courseId, courseTitle }),
    });
    const upstream = await stub.fetch(doReq);
    return copyChatCorsResponse(upstream, request, env);
  }

  if (request.method === 'POST') {
    const body = await readJson(request);
    const action = String(body.action || 'settings').trim().toLowerCase();
    let endpoint = '/settings';
    let payload = body;
    if (action === 'send_message' || action === 'message') {
      endpoint = '/message';
      payload = {
        text: body.text,
        display_name: body.display_name || 'Instructor',
        avatar_url: body.avatar_url || '',
        is_notice: body.is_notice === true,
      };
    } else if (action === 'update_profile' || action === 'profile') {
      endpoint = '/profile';
      payload = {
        display_name: body.display_name || 'Instructor',
        avatar_url: body.avatar_url,
      };
    } else if (action === 'react' || action === 'reaction') {
      endpoint = '/react';
      payload = {
        post_id: body.post_id || body.message_id || '',
        reaction: body.reaction || '',
      };
    } else if (action === 'add_comment' || action === 'comment') {
      endpoint = '/comment';
      payload = {
        post_id: body.post_id || body.message_id || '',
        text: body.text,
        display_name: body.display_name || 'Instructor',
        avatar_url: body.avatar_url || '',
      };
    } else if (action === 'delete_comment') {
      endpoint = '/comment/delete';
      payload = {
        post_id: body.post_id || body.message_id || '',
        comment_id: body.comment_id || '',
      };
    } else if (action === 'delete_message' || action === 'delete') {
      endpoint = '/delete';
      payload = { message_id: body.message_id || body.post_id };
    } else if (action === 'mute_user' || action === 'mute') {
      endpoint = '/mute';
      payload = { user_key: body.user_key, display_name: body.display_name || 'Student' };
    } else if (action === 'unmute_user' || action === 'unmute') {
      endpoint = '/unmute';
      payload = { user_key: body.user_key };
    } else {
      endpoint = '/settings';
      payload = {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.students_can_chat === 'boolean' ? { students_can_chat: body.students_can_chat } : {}),
        ...(body.pinned_notice !== undefined ? { pinned_notice: body.pinned_notice } : {}),
        ...(body.group_name !== undefined ? { group_name: body.group_name } : {}),
      };
    }
    const doReq = new Request(`https://course-chat.internal${endpoint}`, {
      method: 'POST',
      headers: buildChatDoHeaders({
        role: 'teacher',
        userKey,
        courseId,
        courseTitle,
        displayName: body.display_name || '',
        avatarUrl: body.avatar_url || '',
      }),
      body: JSON.stringify(payload),
    });
    const upstream = await stub.fetch(doReq);
    return copyChatCorsResponse(upstream, request, env);
  }

  return json({ message: 'Method not allowed.' }, 405, request, env);
}

// ---------- I. EdTech media: signed Teacher Join Link, 30s room ping, Auto-Record ----------

const edtechRoomKeys = {
  room: (brand, courseId) => `edtech_room:${brand}:${courseId}`,
};

function freshEdtechTimestamp(ts, maxAgeSeconds = 900) {
  const stamp = Number(ts);
  if (!Number.isInteger(stamp) || stamp <= 0) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - stamp) <= maxAgeSeconds;
}

// POST /api/nc/v1/admin/live/teacher-link -> host / speaker (max 20) / listener link.
export async function handleAdminTeacherJoinLink(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id);
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const requestedRole = normalizeTeacherJoinRole(body.role) || 'listener';
  const state = await readBrandKv(env, edtechRoomKeys.room(check.brandCode, courseId), emptyRoomState());
  const presence = roomPresenceView(state);
  const role = requestedRole === 'speaker' && presence.speaker_full ? 'listener' : requestedRole;
  const requestedMeetingId = String(body.meeting_id || '').trim();
  const requestedLiveClassId = String(body.live_class_id || '').trim();
  let resolvedMeetingId = requestedMeetingId;
  if (!resolvedMeetingId && requestedLiveClassId) {
    const course = await readBrandKv(env, courseKeys.course(check.brandCode, courseId), null);
    const roomCtx = resolveLiveRoomContext(course, requestedLiveClassId);
    resolvedMeetingId = roomCtx.meetingId || '';
  }
  const built = buildTeacherJoinClaims({
    brand: check.brandCode,
    courseId,
    role,
    name: sanitizeLiveDisplayName(body.display_name || body.name, ''),
    email: body.email || '',
    ttlMinutes: body.ttl_minutes,
    meetingId: resolvedMeetingId,
    liveClassId: requestedLiveClassId,
  });
  if (!built.ok) return json({ message: 'The join link could not be created.' }, 400, request, env);
  const secret = String(env?.HMAC_SECRET || env?.hmac_secret || '');
  if (!secret) {
    return json({
      ok: false,
      configured: false,
      state: 'clean_setup',
      message: 'Signing secret is not configured.',
    }, 503, request, env);
  }
  const token = await signTeacherJoinToken(built.claims, secret);
  if (!token) return json({ message: 'The join link could not be signed.' }, 503, request, env);
  const base = String(env.MIDDLE_WORKER_URL || new URL(request.url).origin);
  return json({
    ok: true,
    role,
    requested_role: requestedRole,
    downgraded: role !== requestedRole,
    participant_id: built.claims.participant_id,
    token,
    join_url: teacherJoinUrl(base, token),
    expires_at: new Date(built.claims.exp * 1000).toISOString(),
    speaker_max: presence.speaker_max,
    speaker_full: presence.speaker_full,
    media: EDTECH_MEDIA_PRESET,
    retry: CALL_RETRY_POLICY,
  }, 201, request, env);
}

function wantsLiveHtmlResponse(request, url) {
  if (String(url?.searchParams?.get('format') || '').trim().toLowerCase() === 'json') return false;
  const accept = String(request?.headers?.get('accept') || '').toLowerCase();
  if (accept.includes('application/json') && !accept.includes('text/html')) return false;
  return true;
}

function resolveLiveRoomContext(course, liveClassId = '') {
  const safeCourse = course && typeof course === 'object' ? course : null;
  if (!safeCourse) return { meetingId: '', liveTitle: '', courseTitle: '', liveClassId: '' };
  const list = Array.isArray(safeCourse.live_classes) ? safeCourse.live_classes : [];
  const targetId = String(liveClassId || '').trim();
  const matched = targetId
    ? list.find((item) => String(item?.id || '') === targetId)
    : null;
  const fallbackWithMeeting = list.find((item) => String(item?.meeting_id || '').trim());
  const legacy = safeCourse.live_class && typeof safeCourse.live_class === 'object' ? safeCourse.live_class : {};
  const meetingId = String(
    matched?.meeting_id
    || legacy.meeting_id
    || fallbackWithMeeting?.meeting_id
    || ''
  ).trim();
  const liveTitle = String(
    matched?.title
    || legacy.title
    || fallbackWithMeeting?.title
    || safeCourse.title
    || 'Live Classroom'
  ).trim();
  const resolvedId = String(matched?.id || targetId || fallbackWithMeeting?.id || 'live-1').trim();
  return {
    meetingId,
    liveTitle,
    courseTitle: String(safeCourse.title || '').trim(),
    liveClassId: resolvedId,
  };
}

async function mintLiveParticipantToken(env, { meetingId, name, role, participantId }) {
  const initialPreset = resolveRealtimeKitPreset(role, env);
  const attemptMint = async (presetName) => {
    const spec = buildRealtimeKitParticipantRequest({
      accountId: env?.REALTIMEKIT_ACCOUNT_ID || env?.STREAM_ACCOUNT_ID || '',
      appId: env?.REALTIMEKIT_APP_ID || '',
      token: env?.REALTIMEKIT_API_TOKEN || '',
      meetingId,
      name,
      presetName,
      customParticipantId: participantId,
    });
    if (!spec.ok) {
      return {
        ok: false,
        configured: false,
        code: 'classroom_unavailable',
        message: 'Live classroom video is not configured yet.',
      };
    }
    const retried = await withCallRetry(async () => {
      const response = await fetch(spec.url, {
        method: 'POST',
        headers: spec.headers,
        body: JSON.stringify(spec.body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.success === false) {
        const err = new Error(String(data?.errors?.[0]?.message || data?.message || 'participant_failed'));
        err.status = response.status;
        err.data = data;
        throw err;
      }
      const result = data?.result || data?.data || data || {};
      const authToken = String(result.token || result.authToken || result.auth_token || '').trim();
      if (!authToken) {
        const err = new Error('missing_auth_token');
        err.status = 502;
        err.data = data;
        throw err;
      }
      return { authToken, presetName };
    }, { attempts: 2, delayMs: 600 });

    if (!retried.ok) {
      const upstreamStatus = Number(retried.error?.status) || 0;
      const upstreamMsg = String(retried.error?.message || '').toLowerCase();
      return {
        ok: false,
        configured: true,
        status: upstreamStatus,
        presetMissing: (upstreamStatus === 400 || upstreamStatus === 404) && upstreamMsg.includes('preset'),
        ...sanitizeClassroomJoinError({ status: upstreamStatus }),
      };
    }
    return {
      ok: true,
      configured: true,
      authToken: retried.value.authToken,
      presetName: retried.value.presetName,
    };
  };

  let minted = await attemptMint(initialPreset);
  if (!minted.ok && minted.presetMissing && role === 'listener' && initialPreset !== 'group_call_participant') {
    minted = await attemptMint('group_call_participant');
  }
  return minted;
}

// GET /api/nc/v1/live/join?token=...
// - Browser navigation (Accept: text/html or default) -> white-labeled Live Classroom HTML page.
// - API request (?format=json or Accept: application/json) -> JSON payload.
export async function handleLiveJoin(request, env, url) {
  const isHtml = wantsLiveHtmlResponse(request, url);
  const token = url.searchParams.get('token') || '';
  const verified = await verifyTeacherJoinToken(token, String(env?.HMAC_SECRET || env?.hmac_secret || ''));
  if (!verified.ok) {
    if (isHtml) {
      return classroomHtmlResponse(renderLiveClassroomErrorPage({
        title: 'Live Classroom Link Expired',
        message: 'This live classroom link is not valid or has expired. Please request a fresh link from your course dashboard.',
      }), 403);
    }
    return json({ ok: false, error: verified.error, message: 'This join link is not valid or has expired.' }, 403, request, env);
  }
  const claims = verified.claims;
  const state = await readBrandKv(env, edtechRoomKeys.room(claims.brand, claims.course_id), emptyRoomState());
  const existing = Array.isArray(state?.participants)
    ? state.participants.find((item) => item && item.participant_id === claims.participant_id)
    : null;
  if (existing?.removed_by_host) {
    if (isHtml) {
      return classroomHtmlResponse(renderLiveClassroomErrorPage({
        title: 'Removed From Class',
        message: 'You have been removed from this live class by the teacher.',
      }), 403);
    }
    return json({ ok: false, error: 'removed_by_host', message: 'You have been removed from this live class by the teacher.' }, 403, request, env);
  }

  const othersState = {
    ...state,
    participants: Array.isArray(state?.participants)
      ? state.participants.filter((item) => item && item.participant_id !== claims.participant_id)
      : [],
  };
  const otherPresence = roomPresenceView(othersState);
  const presence = roomPresenceView(state);
  const wantedRole = existing?.role === 'speaker' && claims.role === 'listener'
    ? 'speaker'
    : (existing?.role === 'listener' && existing?.demoted_by_host ? 'listener' : claims.role);
  const downgraded = wantedRole === 'speaker' && otherPresence.speaker_full;
  const role = downgraded ? 'listener' : wantedRole;
  const queuePosition = role === 'listener'
    ? (listenerQueuePosition(state, claims.participant_id) || presence.listeners + 1)
    : 0;
  const queueMessage = downgraded ? speakerQueueFullMessage(queuePosition) : '';
  const permissions = normalizeRoomPermissions(state?.permissions);
  const layout = normalizeRoomLayout(state?.layout);
  const chat = sanitizeLiveChatList(state?.chat);

  const [course, brandRecord, siteRecord] = await Promise.all([
    readBrandKv(env, courseKeys.course(claims.brand, claims.course_id), null).catch(() => null),
    readBrandKv(env, `brand:${claims.brand}`, null).catch(() => null),
    readPool(env, poolKeys.site(claims.brand), null).catch(() => null),
  ]);
  const siteDesign = siteRecord?.design_config && typeof siteRecord.design_config === 'object'
    ? siteRecord.design_config
    : {};
  const brandName = String(
    siteDesign.siteName
      || brandRecord?.brand_name
      || brandRecord?.name
      || brandRecord?.site_name
      || '',
  ).trim();
  const brandFaviconUrl = String(
    siteDesign.faviconUrl
      || siteDesign.logoUrl
      || brandRecord?.favicon_url
      || brandRecord?.logo_url
      || '',
  ).trim();
  const hostEntry = Array.isArray(state?.participants)
    ? state.participants.find((item) => item && item.role === 'host' && item.participant_id)
    : null;
  const hostParticipantId = hostEntry ? String(hostEntry.participant_id) : (role === 'host' ? claims.participant_id : '');
  const roomCtx = resolveLiveRoomContext(course, claims.live_class_id || '');
  const meetingId = String(claims.meeting_id || roomCtx.meetingId || '').trim();
  const roomTitle = roomCtx.liveTitle || 'Live Classroom';
  // Never auto-fill display name with email or numeric Telegram chat ID.
  const participantName = sanitizeLiveDisplayName(
    existing?.display_name || existing?.name || claims.display_name || claims.name,
    '',
  );
  const tokenDisplayName = participantName || (role === 'host' ? 'Host' : 'Participant');

  let participantResult = null;
  if (meetingId) {
    participantResult = await mintLiveParticipantToken(env, {
      meetingId,
      name: tokenDisplayName,
      role,
      participantId: claims.participant_id,
    });
  }

  const roomReady = Boolean(participantResult?.ok && participantResult?.authToken);
  const mediaError = roomReady
    ? ''
    : (meetingId
      ? (participantResult?.message || 'Could not connect to the live classroom right now. Please try again shortly.')
      : 'The live classroom room is not ready yet. Please reopen it from your course dashboard.');

  if (isHtml) {
    const pingUrl = `/api/nc/v1/live/ping?token=${encodeURIComponent(token)}`;
    const actionUrl = `/api/nc/v1/live/action?token=${encodeURIComponent(token)}`;
    return classroomHtmlResponse(renderLiveClassroomPage({
      title: roomTitle,
      courseTitle: roomCtx.courseTitle,
      brandName,
      brandFaviconUrl,
      participantName,
      role,
      downgraded,
      queuePosition,
      queueMessage,
      presence,
      permissions,
      layout,
      chat,
      authToken: roomReady ? participantResult.authToken : '',
      participantId: claims.participant_id,
      hostParticipantId,
      pingUrl,
      actionUrl,
      mediaError,
      roomReady,
    }), 200);
  }

  return json({
    ok: true,
    brand_unique_code: claims.brand,
    brand_name: brandName,
    brand_favicon_url: brandFaviconUrl,
    course_id: claims.course_id,
    role,
    requested_role: claims.role,
    downgraded,
    participant_id: claims.participant_id,
    host_participant_id: hostParticipantId,
    display_name: participantName,
    name: participantName,
    queue_position: queuePosition,
    queue_message: queueMessage,
    presence,
    permissions,
    layout,
    chat,
    media: EDTECH_MEDIA_PRESET,
    retry: CALL_RETRY_POLICY,
    expires_at: new Date(claims.exp * 1000).toISOString(),
    meeting_available: Boolean(meetingId),
    participant_ready: roomReady,
    ...(roomReady ? { auth_token: participantResult.authToken } : {}),
    ...(!roomReady && mediaError ? { media_error: mediaError } : {}),
  }, 200, request, env);
}

async function readLiveBody(request) {
  try {
    const raw = await request.text();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function buildLiveYourState(state, claims, presence) {
  const rec = Array.isArray(state?.participants)
    ? state.participants.find((item) => item && item.participant_id === claims.participant_id)
    : null;
  const effectiveRole = rec?.role || claims.role || 'listener';
  const queuePos = effectiveRole === 'listener'
    ? (listenerQueuePosition(state, claims.participant_id) || 0)
    : 0;
  return {
    participant_id: claims.participant_id,
    role: effectiveRole,
    queue_position: queuePos,
    hand_raised: Boolean(rec?.hand_raised),
    muted_by_host: Boolean(rec?.muted_by_host),
    removed_by_host: Boolean(rec?.removed_by_host),
    queued: Boolean(rec?.queued),
    speaker_full: Boolean(presence?.speaker_full),
  };
}

// POST /api/nc/v1/live/action?token=... -> live classroom permissions, layout, hand raise, moderation & chat.
export async function handleLiveAction(request, env, url, preParsedBody = null) {
  const body = preParsedBody && typeof preParsedBody === 'object' ? preParsedBody : await readLiveBody(request);
  const token = String(url?.searchParams?.get('token') || body.token || '').trim();
  const verified = await verifyTeacherJoinToken(token, String(env?.HMAC_SECRET || env?.hmac_secret || ''));
  if (!verified.ok) {
    return json({ ok: false, error: verified.error, message: 'This join link is not valid or has expired.' }, 403, request, env);
  }
  const claims = verified.claims;
  const action = String(body.action || '').trim().toLowerCase();
  const roomKey = edtechRoomKeys.room(claims.brand, claims.course_id);
  const state = await readBrandKv(env, roomKey, emptyRoomState());
  const isHost = claims.role === 'host';

  const selfRec = Array.isArray(state?.participants)
    ? state.participants.find((item) => item && item.participant_id === claims.participant_id)
    : null;
  if (!isHost && selfRec?.removed_by_host) {
    return json({ ok: false, error: 'removed_by_host', message: 'You have been removed from this live class.' }, 403, request, env);
  }

  const hostActions = new Set([
    'toggle_permissions',
    'update_layout',
    'allow_speaker',
    'move_to_listener',
    'mute_participant',
    'remove_participant',
  ]);
  if (hostActions.has(action) && !isHost) {
    return json({ ok: false, error: 'host_only', message: 'Only the teacher can perform this action.' }, 403, request, env);
  }

  let nextState = state;
  let extra = {};

  if (action === 'toggle_permissions') {
    const patch = body.permissions && typeof body.permissions === 'object' ? body.permissions : body;
    const res = applyRoomPermissions(state, patch);
    nextState = res.state;
    extra = { permissions: res.permissions };
  } else if (action === 'update_layout') {
    const patch = body.layout && typeof body.layout === 'object' ? body.layout : body;
    const res = applyRoomLayout(state, patch);
    nextState = res.state;
    extra = { layout: res.layout };
  } else if (['allow_speaker', 'move_to_listener', 'mute_participant', 'remove_participant'].includes(action)) {
    const targetParticipantId = String(body.target_participant_id || body.participant_id || '').trim();
    const res = applyRoomHostModeration(state, { action, targetParticipantId });
    if (!res.ok) {
      const status = res.error === 'speaker_cap_reached' ? 409 : (res.error === 'unknown_participant' ? 404 : 400);
      return json({
        ok: false,
        error: res.error,
        message: res.message || 'Action could not be completed.',
        ...(res.queue_position ? { queue_position: res.queue_position } : {}),
        ...(res.presence ? { presence: res.presence } : {}),
      }, status, request, env);
    }
    nextState = res.state;
    extra = { participant: res.participant };
  } else if (action === 'set_display_name') {
    const validated = validateLiveDisplayName(body.display_name ?? body.name);
    if (!validated.ok) {
      return json({ ok: false, error: validated.error, message: validated.message }, 400, request, env);
    }
    const existingList = Array.isArray(state?.participants) ? state.participants.slice() : [];
    const idx = existingList.findIndex((item) => item && item.participant_id === claims.participant_id);
    if (idx >= 0) {
      existingList[idx] = {
        ...existingList[idx],
        display_name: validated.display_name,
        name: validated.display_name,
      };
      nextState = { ...state, participants: existingList };
    } else {
      const joined = applyRoomEvent(state, {
        type: 'joined',
        participantId: claims.participant_id,
        role: claims.role,
        name: validated.display_name,
      });
      nextState = joined.ok ? joined.state : state;
    }
    extra = { display_name: validated.display_name };
  } else if (action === 'request_speaker' || action === 'raise_hand' || action === 'lower_hand') {
    let handDisplayName = sanitizeLiveDisplayName(selfRec?.display_name || selfRec?.name || claims.display_name || claims.name, '');
    if (body.display_name !== undefined && String(body.display_name).trim() !== '') {
      const checkedName = validateLiveDisplayName(body.display_name);
      if (!checkedName.ok) {
        return json({ ok: false, error: checkedName.error, message: checkedName.message }, 400, request, env);
      }
      handDisplayName = checkedName.display_name;
    }
    const res = applyRoomHandEvent(state, {
      participantId: claims.participant_id,
      raised: action !== 'lower_hand',
      requestSpeaker: action === 'request_speaker',
      name: handDisplayName,
    });
    if (!res.ok) {
      const status = res.error === 'hand_raise_disabled' ? 403 : 400;
      return json({ ok: false, error: res.error, message: res.message || 'Hand raise is not available.' }, status, request, env);
    }
    nextState = res.state;
    extra = {
      queued: Boolean(res.queued),
      speaker_full: Boolean(res.speaker_full),
      ...(res.queue_position ? { queue_position: res.queue_position } : {}),
      ...(res.message ? { message: res.message } : {}),
    };
  } else if (action === 'send_chat') {
    const messageText = String(body.text || body.message || '').trim();
    const effectiveRole = isHost ? 'host' : (selfRec?.role || claims.role || 'listener');
    let chatDisplayName = sanitizeLiveDisplayName(selfRec?.display_name || selfRec?.name || claims.display_name || claims.name, '');
    if (body.display_name !== undefined && String(body.display_name).trim() !== '') {
      const checkedName = validateLiveDisplayName(body.display_name);
      if (!checkedName.ok) {
        return json({ ok: false, error: checkedName.error, message: checkedName.message }, 400, request, env);
      }
      chatDisplayName = checkedName.display_name;
    }
    if (!chatDisplayName) {
      return json({
        ok: false,
        error: 'display_name_required',
        message: 'Please enter a valid display name before sending messages.',
      }, 400, request, env);
    }
    const res = applyRoomChatMessage(state, {
      participantId: claims.participant_id,
      name: chatDisplayName,
      role: effectiveRole,
      messageText,
    });
    if (!res.ok) {
      const status = res.error === 'chat_disabled' ? 403 : (res.error === 'rate_limited' ? 429 : 400);
      return json({ ok: false, error: res.error, message: res.message || 'Message could not be sent.' }, status, request, env);
    }
    nextState = res.state;
    extra = { chat_message: res.message };
  } else {
    return json({ ok: false, error: 'invalid_action', message: 'Invalid live classroom action.' }, 400, request, env);
  }

  await writeBrandKv(env, roomKey, nextState);
  const presence = roomPresenceView(nextState);
  const permissions = normalizeRoomPermissions(nextState?.permissions);
  const layout = normalizeRoomLayout(nextState?.layout);
  const chat = sanitizeLiveChatList(nextState?.chat);
  const yourState = buildLiveYourState(nextState, claims, presence);

  return json({
    ok: true,
    action,
    presence,
    permissions,
    layout,
    chat,
    your_state: yourState,
    ...extra,
  }, 200, request, env);
}

// POST /api/nc/v1/live/ping?token=... -> signed heartbeat & room presence ping (no JWT needed).
export async function handleLivePing(request, env, url) {
  const body = await readLiveBody(request);
  if (body.action && typeof body.action === 'string') {
    return handleLiveAction(request, env, url, body);
  }
  const token = String(url?.searchParams?.get('token') || body.token || '').trim();
  const verified = await verifyTeacherJoinToken(token, String(env?.HMAC_SECRET || env?.hmac_secret || ''));
  if (!verified.ok) {
    return json({ ok: false, error: verified.error, message: 'This join link is not valid or has expired.' }, 403, request, env);
  }
  const claims = verified.claims;
  const rawEvent = String(body.event || 'ping').trim().toLowerCase();
  const roomEvent = rawEvent === 'join' ? 'joined'
    : (rawEvent === 'heartbeat' ? 'ping'
      : (rawEvent === 'leave' ? 'left' : rawEvent));
  if (!['joined', 'ping', 'left'].includes(roomEvent)) {
    return json({ ok: false, error: 'invalid_event', message: 'Invalid live event.' }, 400, request, env);
  }

  const roomKey = edtechRoomKeys.room(claims.brand, claims.course_id);
  const state = await readBrandKv(env, roomKey, emptyRoomState());
  let safePingName = sanitizeLiveDisplayName(claims.display_name || claims.name, '');
  if (body.display_name !== undefined && String(body.display_name).trim() !== '') {
    const checkedName = validateLiveDisplayName(body.display_name);
    if (!checkedName.ok) {
      return json({ ok: false, error: checkedName.error, message: checkedName.message }, 400, request, env);
    }
    safePingName = checkedName.display_name;
  }
  let result = applyRoomEvent(state, {
    type: roomEvent,
    participantId: claims.participant_id,
    role: claims.role,
    name: safePingName,
  });
  if (!result.ok && result.error === 'unknown_participant' && roomEvent === 'ping') {
    result = applyRoomEvent(state, {
      type: 'joined',
      participantId: claims.participant_id,
      role: claims.role,
      name: safePingName,
    });
  }
  if (result.ok) {
    await writeBrandKv(env, roomKey, result.state);
  }

  const activeState = result.ok ? result.state : state;

  // Record student live attendance & actual minute billing from the same signed heartbeat.
  let attendanceSummary = null;
  if (claims.role !== 'host') {
    const liveClassId = normalizeLiveClassId(claims.live_class_id || 'live-1');
    const studentId = normalizeStudentId(claims.email || claims.participant_id || '');
    if (studentId) {
      const attEvent = roomEvent === 'joined' ? 'join' : (roomEvent === 'left' ? 'leave' : 'heartbeat');
      const attKey = edtechKeys.liveAttendance(claims.brand, claims.course_id, liveClassId);
      const existingAtt = await readBrandKv(env, attKey, null);
      const attResult = applyLiveAttendanceEvent(existingAtt, {
        courseId: claims.course_id,
        liveClassId,
        studentId,
        event: attEvent,
        nowMs: Date.now(),
      });
      if (attResult.ok && !attResult.rate_limited) {
        await writeBrandKv(env, attKey, attResult.state);
        if (attResult.billable_minutes_delta > 0) {
          const quota = await readEdtechQuota(env, claims.brand);
          await writeEdtechQuota(env, claims.brand, addQuotaUsage(quota, { live_minutes: attResult.billable_minutes_delta }));
        }
        attendanceSummary = attResult.summary;
      }
    }
  }

  const presence = result.ok ? result.presence : roomPresenceView(activeState);
  const permissions = normalizeRoomPermissions(activeState?.permissions);
  const layout = normalizeRoomLayout(activeState?.layout);
  const chat = sanitizeLiveChatList(activeState?.chat);
  const yourState = buildLiveYourState(activeState, claims, presence);

  // If the teacher promoted this listener to a speaker, mint a fresh speaker media token.
  let freshAuthToken = '';
  if (roomEvent === 'ping' && claims.role === 'listener' && yourState.role === 'speaker' && !yourState.removed_by_host) {
    const course = await readBrandKv(env, courseKeys.course(claims.brand, claims.course_id), null);
    const roomCtx = resolveLiveRoomContext(course, claims.live_class_id || '');
    const meetingId = String(claims.meeting_id || roomCtx.meetingId || '').trim();
    if (meetingId) {
      const promoted = await mintLiveParticipantToken(env, {
        meetingId,
        name: sanitizeLiveDisplayName(safePingName || claims.display_name || claims.name, 'Speaker'),
        role: 'speaker',
        participantId: claims.participant_id,
      });
      if (promoted?.ok && promoted?.authToken) {
        freshAuthToken = promoted.authToken;
      }
    }
  }

  return json({
    ok: true,
    event: roomEvent,
    presence,
    permissions,
    layout,
    chat,
    your_state: yourState,
    ping_window_seconds: presence.ping_window_seconds,
    ...(freshAuthToken ? { fresh_auth_token: freshAuthToken } : {}),
    ...(attendanceSummary ? { attendance: attendanceSummary } : {}),
  }, 200, request, env);
}

// POST /api/nc/v1/internal/edtech/room-event (RealtimeKit webhook, HMAC).
export async function handleInternalRoomEvent(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const courseId = normalizeCourseId(body.course_id);
  const event = String(body.event || '').toLowerCase();
  const participantId = String(body.participant_id || '').trim();
  const role = normalizeTeacherJoinRole(body.role) || 'listener';
  const ts = String(body.ts || '');
  const signature = String(body.signature || '').trim().toLowerCase();
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !courseId || !participantId || !secret) {
    return json({ message: 'brand_unique_code, course_id, participant_id and HMAC_SECRET are required.' }, 400, request, env);
  }
  if (!freshEdtechTimestamp(ts)) return json({ message: 'The room event signature has expired.' }, 401, request, env);
  const expected = await hmacSha256Hex(secret, roomEventSignatureText({ brand, courseId, event, participantId, role, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return json({ message: 'The room event signature is not valid.' }, 401, request, env);
  }
  const key = edtechRoomKeys.room(brand, courseId);
  const state = await readBrandKv(env, key, emptyRoomState());
  const result = applyRoomEvent(state, { type: event, participantId, role, name: body.name || '' });
  if (!result.ok) return json({ message: 'The room event could not be applied.', error: result.error }, 400, request, env);
  await writeBrandKv(env, key, result.state);
  return json({ ok: true, participant: result.participant, presence: result.presence }, 200, request, env);
}

// POST /api/nc/v1/internal/edtech/recording (RealtimeKit recording.statusUpdate, HMAC).
export async function handleInternalRecording(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const courseId = normalizeCourseId(body.course_id);
  const status = String(body.status || '').toLowerCase();
  const recordingUrl = String(body.recording_url || body.r2_key || '').trim().slice(0, 500);
  const ts = String(body.ts || '');
  const signature = String(body.signature || '').trim().toLowerCase();
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !courseId || !recordingUrl || !secret) {
    return json({ message: 'brand_unique_code, course_id, recording_url and HMAC_SECRET are required.' }, 400, request, env);
  }
  if (!freshEdtechTimestamp(ts)) return json({ message: 'The recording signature has expired.' }, 401, request, env);
  const expected = await hmacSha256Hex(secret, recordingSignatureText({ brand, courseId, status, recordingUrl, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return json({ message: 'The recording signature is not valid.' }, 401, request, env);
  }
  if (!recordingIsReady(status)) {
    return json({ ok: true, ignored: true, status }, 200, request, env);
  }
  const course = await readBrandKv(env, courseKeys.course(brand, courseId), null);
  if (!course) return json({ message: 'Course not found.' }, 404, request, env);
  const url = /^https?:\/\//i.test(recordingUrl)
    ? recordingUrl
    : `${String(env.SITE_ASSETS_PUBLIC_BASE_URL || '').replace(/\/+$/, '')}/${recordingUrl.replace(/^\/+/, '')}`;
  const result = applyRecordingToCourse(course, {
    recordingUrl: url,
    title: body.title,
    durationMins: body.duration_mins,
    lessonId: body.lesson_id,
    subjectId: body.subject_id,
  });
  if (!result.ok) return json({ message: 'The recording could not be attached.', error: result.error }, 400, request, env);
  await writeBrandKv(env, courseKeys.course(brand, courseId), result.course);
  return json({ ok: true, lesson: result.lesson, updated: result.updated, course_id: courseId }, 200, request, env);
}

// ---------- J. Inventory automation (manual stock click + order-paid hook) ----------

// Low-stock / order warning with the strict 3-tier alert priority
// (worker/shared/alertTarget.js):
//   1. `alert_telegram_chat_id` (Profile -> Brand "Connect Telegram for Service Alert")
//   2. the client's login `telegram_chat_id`
//   3. the client's email
// `ALERT_TELEGRAM_CHAT_ID` is only the optional platform-owner fallback. This Worker has
// no EMAIL binding, so the email tier leaves the always-on dashboard flag as the warning.
// Never throws — a failed alert must not fail the order.
export async function sendLowStockAlert(env, { brand, item, low }) {
  if (!low?.low) return { skipped: true, reason: 'not_low' };
  let contact = null;
  try {
    const site = await readBrandKv(env, poolKeys.site(brand), null);
    const clientId = String(site?.client_id || '').trim();
    if (clientId) contact = await readBrandKv(env, `client:${clientId}:contact`, null);
  } catch {
    contact = null;
  }
  const target = resolveAlertTarget(contact || {}, env);
  if (target.channel !== 'telegram') {
    return { skipped: true, reason: 'no_telegram_target', tier: target.tier, channel: target.channel };
  }
  const text = `Low stock warning: ${item?.title || item?.slug || 'product'} `
    + `(${item?.slug || ''}) has ${low.stock} unit(s) left (threshold ${low.threshold}).`;
  const sent = await sendTelegramAlert(env, { chatId: target.chat_id, text });
  return { ...sent, via: 'telegram', tier: target.tier };
}

// POST /api/nc/v1/admin/inventory/stock -> the manual stock click.
export async function handleAdminInventoryStock(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const slug = String(body.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'A valid slug is required.' }, 400, request, env);
  const location = body.category
    ? { category: normalizeCategorySlug(body.category) }
    : await findPostLocation(env, check.brandCode, slug);
  if (!location) return json({ message: 'Post not found.' }, 404, request, env);
  const key = postKeys.post(check.brandCode, location.category, slug);
  const record = await readBrandKv(env, key, null);
  if (!record) return json({ message: 'Post not found.' }, 404, request, env);
  const stock = normalizeStock(body.stock);
  const lowAlertInput = body.low_stock_alert;
  const lowThresholdInput = body.low_stock_threshold;
  const next = {
    ...record,
    stock,
    stock_auto_decrement: body.stock_auto_decrement !== false,
    stock_block_when_zero: body.stock_block_when_zero !== false,
    low_stock_alert: lowAlertInput !== undefined ? flagOn(lowAlertInput) : flagOn(record.low_stock_alert),
    low_stock_threshold: lowThresholdInput !== undefined
      ? normalizeLowStockThreshold(lowThresholdInput)
      : normalizeLowStockThreshold(record.low_stock_threshold),
    stock_blocked: stock === 0 && body.stock_block_when_zero !== false,
    stock_updated_at: new Date().toISOString(),
  };
  await writeBrandKv(env, key, next);
  return json({
    ok: true,
    post: { slug, category: location.category, title: next.title, ...stockView(next) },
  }, 200, request, env);
}

// POST /api/nc/v1/internal/inventory/order-paid (HMAC from checkoutworker/fulfillment).
// Body: { brand_unique_code, order_id, items:[{slug, category?, qty}], ts, signature }
export async function handleInternalInventoryOrderPaid(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const orderId = String(body.order_id || body.invoice_no || '').trim();
  const items = inventoryItems(body.items);
  const ts = String(body.ts || '');
  const signature = String(body.signature || '').trim().toLowerCase();
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !orderId || !items.length || !secret) {
    return json({ message: 'brand_unique_code, order_id, items and HMAC_SECRET are required.' }, 400, request, env);
  }
  if (!freshEdtechTimestamp(ts)) return json({ message: 'The inventory signature has expired.' }, 401, request, env);
  const expected = await hmacSha256Hex(secret, inventorySignatureText({ brand, orderId, items, ts }));
  if (!timingSafeEqualHex(expected, signature)) {
    return json({ message: 'The inventory signature is not valid.' }, 401, request, env);
  }
  const updated = [];
  const skipped = [];
  const alerts = [];
  for (const item of items) {
    const location = item.category
      ? { category: normalizeCategorySlug(item.category) }
      : await findPostLocation(env, brand, item.slug);
    if (!location) { skipped.push({ ...item, reason: 'post_not_found' }); continue; }
    const key = postKeys.post(brand, location.category, item.slug);
    const record = await readBrandKv(env, key, null);
    if (!record) { skipped.push({ ...item, reason: 'post_not_found' }); continue; }
    const result = applyStockDecrement(record, item.qty);
    if (result.changed) await writeBrandKv(env, key, result.record);
    if (result.changed && result.low_stock?.low) {
      // Third inventory control: dashboard flag (returned below) + optional Telegram alert.
      alerts.push(await sendLowStockAlert(env, {
        brand,
        item: { slug: item.slug, title: record.title },
        low: result.low_stock,
      }));
    }
    updated.push({
      slug: item.slug,
      category: location.category,
      qty: item.qty,
      changed: result.changed,
      reason: result.reason,
      ...stockView(result.record),
    });
  }
  return json({ ok: true, order_id: orderId, updated, skipped, low_stock_alerts: alerts }, 200, request, env);
}

// ---------- K. Auto courier (SEPARATE from inventory) ----------

async function readCourierConfig(env, brand) {
  return normalizeCourierConfig(await readBrandKv(env, courierKey(brand), null));
}

// GET /api/nc/v1/admin/courier/status -> { configured, ready, missing, provider }
export async function handleAdminCourierStatus(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const config = await readCourierConfig(env, check.brandCode);
  return json({ ok: true, courier: courierStatusView(config) }, 200, request, env);
}

// POST /api/nc/v1/admin/courier/config -> store the real provider credentials (KV only).
export async function handleAdminCourierConfig(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const current = await readCourierConfig(env, check.brandCode);
  const merged = normalizeCourierConfig({
    ...current,
    ...(body.provider !== undefined ? { provider: body.provider } : {}),
    ...(body.api_key !== undefined ? { api_key: body.api_key } : {}),
    ...(body.secret_key !== undefined ? { secret_key: body.secret_key } : {}),
    ...(body.store_id !== undefined ? { store_id: body.store_id } : {}),
    ...(body.access_token !== undefined ? { access_token: body.access_token } : {}),
    ...(body.delivery_area_id !== undefined ? { delivery_area_id: body.delivery_area_id } : {}),
    ...(body.paperfly_key !== undefined ? { paperfly_key: body.paperfly_key } : {}),
    ...(body.merchant_username !== undefined ? { merchant_username: body.merchant_username } : {}),
    ...(body.merchant_password !== undefined ? { merchant_password: body.merchant_password } : {}),
    updated_at: new Date().toISOString(),
  });
  if (!merged.provider) {
    return json({ message: 'provider must be steadfast, pathao, redx, paperfly or ecourier.' }, 400, request, env);
  }
  await writeBrandKv(env, courierKey(check.brandCode), merged);
  return json({ ok: true, courier: courierStatusView(merged) }, 200, request, env);
}

// POST /api/nc/v1/admin/courier/send -> the 1-click "Send to Courier" button.
export async function handleAdminCourierSend(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const config = await readCourierConfig(env, check.brandCode);
  const status = courierStatusView(config);
  if (!status.ready) {
    return json({
      ok: false,
      error: 'courier_credentials_missing',
      missing: status.missing,
      status: 'pending_courier',
      message: 'Add the real courier API credentials in Courier Service first.',
    }, 400, request, env);
  }
  const booking = await bookCourier(config, body.parcel || body);
  if (!booking.ok) {
    return json({ ok: false, status: 'pending_courier', ...booking }, 400, request, env);
  }
  return json({ ok: true, status: 'courier_booked', ...booking }, 200, request, env);
}

// POST /api/nc/v1/internal/courier/auto-book (HMAC) — called by checkoutworker when an
// order is created (full_cod) or paid (partial_cod / prepaid) and the per-type switch is ON.
export async function handleInternalCourierAutoBook(request, env) {
  const body = await readJson(request);
  const brand = String(body.brand_unique_code || '').trim();
  const orderId = String(body.order_id || body.invoice_no || '').trim();
  const productType = String(body.product_type || '').trim().toLowerCase();
  const ts = String(body.ts || '');
  const signature = String(body.signature || '').trim().toLowerCase();
  const secret = String(env?.HMAC_SECRET || '');
  if (!BRAND_CODE_RE.test(brand) || !orderId || !secret) {
    return json({ message: 'brand_unique_code, order_id and HMAC_SECRET are required.' }, 400, request, env);
  }
  if (!freshEdtechTimestamp(ts)) return json({ message: 'The courier signature has expired.' }, 401, request, env);
  const valid = await verifyCourierAuto(secret, { brand, orderId, productType, ts }, signature);
  if (!valid) return json({ message: 'The courier signature is not valid.' }, 401, request, env);

  if (!isStrictPhysicalOrder({ ...body, product_type: productType })) {
    return json({ ok: true, status: 'skipped', skipped: true, reason: 'product_type_not_shippable', switch: '' }, 200, request, env);
  }

  const decision = shouldAutoBook(productType, body.courier_auto);
  if (!decision.auto) {
    return json({ ok: true, status: 'pending_courier', reason: decision.reason, switch: decision.switch }, 200, request, env);
  }

  const access = await checkServiceActive(env, {
    serviceId: 'courier',
    clientId: String(body.client_id || '').trim(),
  });
  if (!access.allowed) {
    return json({
      ok: false,
      status: 'pending_courier',
      reason: access.reason,
      error: access.reason,
      state: access.state,
      switch: decision.switch,
      message: access.reason === 'service_disabled'
        ? 'Courier automation is currently paused globally. Physical orders stay in the manual booking queue.'
        : 'Courier automation subscription is inactive or expired. Renew monthly to resume auto-booking.',
    }, access.http_status, request, env);
  }
  const config = await readCourierConfig(env, brand);
  const status = courierStatusView(config);
  if (!status.ready) {
    return json({
      ok: false,
      status: 'pending_courier',
      error: 'courier_credentials_missing',
      missing: status.missing,
    }, 200, request, env);
  }
  const rawParcel = body.parcel && typeof body.parcel === 'object' ? { ...body.parcel } : {};
  const orderItems = sanitizeStoredOrderItems(rawParcel.order_items || body.order_items);
  if (orderItems.length > 0) {
    rawParcel.order_items = orderItems;
    if (!rawParcel.note) rawParcel.note = formatOrderItemsNote(orderItems, 200);
  }
  const booking = await bookCourier(config, rawParcel);
  return json({
    ok: booking.ok,
    status: booking.ok ? 'courier_booked' : 'pending_courier',
    switch: decision.switch,
    ...booking,
  }, 200, request, env);
}

// GET /api/nc/v1/account/course/:course_id/live-join -> gated redirect to the live
// room. Students never receive the raw join_url in page HTML; this endpoint checks
// course access + can_join_live (state === 'active') and only then redirects.
export async function handleAccountCourseLiveJoin(request, env, courseIdParam) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const course = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
  if (!course) return json({ message: 'Course not found.' }, 404, request, env);
  const courseState = normalizeCourseState(course.state, 'active');
  if (courseState !== 'active') {
    return json({ message: 'Live classes are closed for this course.', code: 'ARCHIVED' }, 403, request, env);
  }
  const liveId = String(new URL(request.url).searchParams.get('live_id') || '').trim();
  const matchedEntry = liveId && Array.isArray(course.live_classes)
    ? course.live_classes.find((item) => String(item?.id || '') === liveId)
    : null;
  let joinUrl = matchedEntry?.join_url || '';
  let meetingId = String(matchedEntry?.meeting_id || '').trim();
  if (!joinUrl) {
    joinUrl = course.live_class?.join_url || (Array.isArray(course.live_classes) ? (course.live_classes.find((i) => i?.join_url)?.join_url || '') : '');
  }
  if (!meetingId) {
    meetingId = String(course.live_class?.meeting_id || (Array.isArray(course.live_classes) ? (course.live_classes.find((i) => i?.meeting_id)?.meeting_id || '') : '')).trim();
  }
  if (!joinUrl && !meetingId) return json({ message: 'Live class link is not published yet.' }, 404, request, env);
  const resolvedLiveId = normalizeLiveClassId(liveId || matchedEntry?.id || 'live-1');

  // If the stored URL is a signed internal classroom URL (or we have a meeting_id),
  // mint a student-scoped signed join URL so students never inherit host privileges
  // and always land on the real Live Classroom HTML page.
  const isInternalLiveJoin = Boolean(joinUrl && /\/api\/nc\/v1\/live\/join(?:\?|$)/.test(joinUrl));
  let targetUrl = joinUrl;
  if (isInternalLiveJoin && !meetingId && env?.HMAC_SECRET) {
    try {
      const parsedJoin = new URL(joinUrl);
      const existingToken = parsedJoin.searchParams.get('token') || '';
      const verifiedExisting = await verifyTeacherJoinToken(existingToken, String(env.HMAC_SECRET));
      if (verifiedExisting.ok && verifiedExisting.claims?.meeting_id) {
        meetingId = String(verifiedExisting.claims.meeting_id).trim();
      }
    } catch {
      // ignore malformed URL
    }
  }
  if ((isInternalLiveJoin || meetingId) && env?.HMAC_SECRET) {
    const roomState = await readBrandKv(env, edtechRoomKeys.room(access.brandCode, courseId), emptyRoomState());
    const presence = roomPresenceView(roomState);
    const studentRole = access.admin ? 'host' : (presence.speaker_full ? 'listener' : 'speaker');
    const studentEmail = String(access.auth?.email || '').trim();
    const studentName = String(access.auth?.name || studentEmail.split('@')[0] || (access.admin ? 'Host' : 'Student')).trim();
    const built = buildTeacherJoinClaims({
      brand: access.brandCode,
      courseId,
      role: studentRole,
      name: studentName,
      email: studentEmail,
      meetingId,
      liveClassId: resolvedLiveId,
    });
    if (built.ok) {
      const studentToken = await signTeacherJoinToken(built.claims, String(env.HMAC_SECRET));
      if (studentToken) {
        const base = String(env.MIDDLE_WORKER_URL || new URL(request.url).origin);
        targetUrl = teacherJoinUrl(base, studentToken);
      }
    }
  }
  if (!targetUrl) return json({ message: 'Live class link is not published yet.' }, 404, request, env);

  if (!access.admin) {
    const studentId = normalizeStudentId(access.auth?.email || access.auth?.telegramChatId || '');
    if (studentId) {
      await recordCourseEnrollment(env, access.brandCode, courseId, studentId);
      const attKey = edtechKeys.liveAttendance(access.brandCode, courseId, resolvedLiveId);
      const existingAtt = await readBrandKv(env, attKey, null);
      const joined = applyLiveAttendanceEvent(existingAtt, {
        courseId,
        liveClassId: resolvedLiveId,
        studentId,
        event: 'join',
      });
      if (joined.ok) await writeBrandKv(env, attKey, joined.state);
    }
  }
  return new Response(null, {
    status: 302,
    headers: { location: targetUrl, 'cache-control': 'no-store', referrerPolicy: 'no-referrer' },
  });
}

// POST /api/nc/v1/account/course/:course_id/live-attendance -> real attendance & bounded heartbeat minutes.
export async function handleAccountCourseLiveAttendance(request, env, courseIdParam) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const body = await readJson(request);
  const liveClassId = normalizeLiveClassId(body.live_class_id || 'live-1');
  const event = String(body.event || 'heartbeat').trim().toLowerCase();
  const studentId = normalizeStudentId(access.auth?.email || access.auth?.telegramChatId || '');
  if (!studentId) return json({ message: 'Student identity required.' }, 400, request, env);
  if (!access.admin) {
    await recordCourseEnrollment(env, access.brandCode, courseId, studentId);
  }
  const attKey = edtechKeys.liveAttendance(access.brandCode, courseId, liveClassId);
  const existingAtt = await readBrandKv(env, attKey, null);
  const result = applyLiveAttendanceEvent(existingAtt, {
    courseId,
    liveClassId,
    studentId,
    event,
    nowMs: Date.now(),
  });
  if (!result.ok) {
    return json({ ok: false, error: result.error, message: 'Could not record attendance.' }, 400, request, env);
  }
  if (!result.rate_limited) {
    await writeBrandKv(env, attKey, result.state);
    if (result.billable_minutes_delta > 0) {
      const quota = await readEdtechQuota(env, access.brandCode);
      await writeEdtechQuota(env, access.brandCode, addQuotaUsage(quota, { live_minutes: result.billable_minutes_delta }));
    }
  }
  return json({
    ok: true,
    course_id: courseId,
    live_class_id: liveClassId,
    rate_limited: result.rate_limited === true,
    delta_seconds: result.delta_seconds || 0,
    billable_minutes_delta: result.billable_minutes_delta || 0,
    attendance: result.summary,
  }, 200, request, env);
}

// POST /api/nc/v1/account/course/:course_id/progress -> monotonically clamped per-student video watch-time.
export async function handleAccountCourseProgress(request, env, courseIdParam) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const body = await readJson(request);
  const lessonId = normalizeLessonId(body.lesson_id || 'course-video');
  if (!lessonId) return json({ message: 'Valid lesson_id is required.' }, 400, request, env);
  const studentId = normalizeStudentId(access.auth?.email || access.auth?.telegramChatId || '');
  if (!studentId) return json({ message: 'Student identity required.' }, 400, request, env);

  const progressKey = edtechKeys.studentProgress(access.brandCode, courseId, studentId);
  const existingDoc = await readBrandKv(env, progressKey, null);
  const updated = applyLessonProgressUpdate(existingDoc, {
    studentId,
    courseId,
    lessonId,
    watchedSeconds: body.watched_seconds,
    durationSeconds: body.duration_seconds,
    positionSeconds: body.position_seconds,
    ended: body.ended === true,
    nowMs: Date.now(),
  });
  if (!updated.ok) {
    return json({ ok: false, error: updated.error, message: 'Could not update progress.' }, 400, request, env);
  }
  if (!updated.rate_limited) {
    await writeBrandKv(env, progressKey, updated.state);
    if (!access.admin) {
      await recordCourseEnrollment(env, access.brandCode, courseId, studentId);
    }
    const analyticsKey = edtechKeys.courseAnalytics(access.brandCode, courseId);
    const analyticsDoc = await readBrandKv(env, analyticsKey, null);
    const students = analyticsDoc?.students && typeof analyticsDoc.students === 'object'
      ? { ...analyticsDoc.students }
      : {};
    students[studentId] = {
      watched_seconds: updated.state.total_watched_seconds,
      completed_lessons: updated.state.completed_count,
    };
    await writeBrandKv(env, analyticsKey, {
      course_id: courseId,
      students,
      updated_at: updated.state.updated_at,
    });
  }
  return json({
    ok: true,
    course_id: courseId,
    lesson_id: lessonId,
    rate_limited: updated.rate_limited === true,
    progress: updated.lesson,
    course_summary: {
      total_watched_seconds: updated.state.total_watched_seconds,
      completed_count: updated.state.completed_count,
    },
  }, 200, request, env);
}

// GET /api/nc/v1/account/courses -> the signed-in student's accessible courses for the
// 4-tab My Courses UI (Recorded Classes / Live Classes / Exams / Archive). Access is
// the SAME gate as the single-course page: owner, an active KV grant, or an active DO
// access_list entry. Every row carries the backend flags the UI is driven by:
// state, archived, can_join_live, can_start_exam.
export async function handleAccountCourses(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  const ownerEmail = String(site.owner_email || '').trim().toLowerCase();
  const authEmail = String(auth.email || '').trim().toLowerCase();
  const isOwner = ownerEmail !== '' && ownerEmail === authEmail;
  const ids = await readBrandKv(env, courseKeys.index(brandCode), []);
  const list = Array.isArray(ids) ? ids : [];
  const courses = [];
  for (const rawId of list.slice(0, 200)) {
    const courseId = normalizeCourseId(rawId);
    if (!courseId) continue;
    const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
    if (!course) continue;
    const courseState = normalizeCourseState(course.state, 'active');
    const email = authEmail;
    const revoked = Array.isArray(course.revoked_access) ? course.revoked_access : [];
    if (!isOwner && revoked.includes(email)) continue;
    if (!isOwner) {
      const kvGrant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, courseId), null);
      if (!kvGrant || kvGrant.status !== 'active') {
        const access = await callAuthworkerAccess(request, env, brandCode, courseId, 'status').catch(() => null);
        const entry = access?.data?.access || null;
        if (!access || !access.ok || !entry || entry.status !== 'active') continue;
      }
    }
    const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(brandCode, courseId), null));
    const subjectLessonCount = Array.isArray(course.subjects)
      ? course.subjects.reduce((sum, s) => sum + (Array.isArray(s?.lessons) ? s.lessons.length : 0), 0)
      : 0;
    const flatLessons = Array.isArray(course.lessons) ? course.lessons : (Array.isArray(course.curriculum) ? course.curriculum : []);
    const lessonsCount = subjectLessonCount || flatLessons.length;
    const live = course.live_class && typeof course.live_class === 'object' ? course.live_class : {};
    const liveList = Array.isArray(course.live_classes) && course.live_classes.length > 0
      ? course.live_classes
      : ((live.title || live.schedule_at || live.join_url || live.replay_url) ? [{ id: 'live-1', subject_id: '', ...live }] : []);
    const visibleExams = doc.groups.filter((group) => isOwner || group.status !== 'draft');
    courses.push({
      course_id: courseId,
      title: course.title || `Course ${courseId}`,
      state: courseState,
      status: courseState,
      archived: courseState === 'archived',
      can_join_live: courseState === 'active',
      can_start_exam: courseState === 'active',
      admin: isOwner,
      lessons_count: lessonsCount,
      live: {
        scheduled: Boolean(live.schedule_at || liveList.some((l) => l.schedule_at)),
        schedule_at: live.schedule_at || liveList[0]?.schedule_at || '',
        title: live.title || liveList[0]?.title || '',
      },
      live_classes: liveList.map((entry) => ({
        id: entry.id || 'live-1',
        subject_id: entry.subject_id || '',
        title: entry.title || '',
        schedule_at: entry.schedule_at || '',
        has_join: Boolean(entry.join_url),
        replay_url: entry.replay_url || '',
      })),
      exams: visibleExams.map((group) => ({
        id: group.id,
        title: group.title,
        mode: group.mode,
        status: group.status || 'published',
        pass_marks: Number(group.pass_marks) || 0,
        duration_mins: group.duration_mins,
        upload_grace_min: Number(group.upload_grace_min ?? 10),
        has_pdf: Boolean(group.pdf_key || group.pdf_url),
        questions_count: Array.isArray(group.questions) ? group.questions.length : 0,
      })),
    });
  }
  return json({ ok: true, admin: isOwner, courses }, 200, request, env);
}

// GET /api/nc/v1/account/groups -> lists every enrolled course's community group separately.
export async function handleAccountGroups(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  const ownerEmail = String(site.owner_email || '').trim().toLowerCase();
  const authEmail = String(auth.email || '').trim().toLowerCase();
  const isOwner = ownerEmail !== '' && ownerEmail === authEmail;
  const userKey = await hashCourseChatUserKey(auth.email || auth.telegramChatId || '');
  const ids = await readBrandKv(env, courseKeys.index(brandCode), []);
  const list = Array.isArray(ids) ? ids : [];
  const groups = [];
  for (const rawId of list.slice(0, 200)) {
    const courseId = normalizeCourseId(rawId);
    if (!courseId) continue;
    const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
    if (!course) continue;
    const revoked = Array.isArray(course.revoked_access) ? course.revoked_access : [];
    if (!isOwner && revoked.includes(authEmail)) continue;
    if (!isOwner) {
      const kvGrant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, courseId), null);
      if (!kvGrant || kvGrant.status !== 'active') {
        const access = await callAuthworkerAccess(request, env, brandCode, courseId, 'status').catch(() => null);
        const entry = access?.data?.access || null;
        if (!access || !access.ok || !entry || entry.status !== 'active') continue;
      }
    }
    const courseTitle = String(course.title || `Course ${courseId}`).trim();
    const stub = getCourseChatStub(env, brandCode, courseId);
    let summary = {
      course_id: courseId,
      course_title: courseTitle,
      group_name: `${courseTitle} Group`,
      enabled: false,
      students_can_chat: true,
      post_count: 0,
      pinned_notice: '',
      updated_at: '',
      is_muted: false,
      admin: isOwner,
    };
    if (stub) {
      try {
        const res = await stub.fetch(new Request('https://course-chat.internal/state', {
          method: 'GET',
          headers: buildChatDoHeaders({
            role: isOwner ? 'teacher' : 'student',
            userKey,
            courseId,
            courseTitle,
          }),
        }));
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const s = data?.settings || {};
          const msgs = Array.isArray(data?.messages) ? data.messages : [];
          summary = {
            course_id: courseId,
            course_title: courseTitle,
            group_name: String(s.group_name || `${courseTitle} Group`),
            enabled: s.enabled === true,
            students_can_chat: s.students_can_chat !== false,
            post_count: msgs.length,
            pinned_notice: String(s.pinned_notice || '').slice(0, 280),
            updated_at: String(s.updated_at || msgs[msgs.length - 1]?.created_at || ''),
            is_muted: data?.is_muted === true,
            admin: isOwner,
          };
        }
      } catch {
        // Leave default summary if group state is temporarily unavailable.
      }
    }
    groups.push(summary);
  }
  return json({ ok: true, admin: isOwner, groups }, 200, request, env);
}

// GET /api/nc/v1/account/course/:course_id/exam-pdf?exam_id= -> protected in-page PDF.
// Access-gated exactly like the course page; the PDF is streamed same-origin with
// no-store so the raw teacher URL is never handed to the browser.
export async function handleAccountCourseExamPdf(request, env, courseIdParam, url) {
  const courseId = normalizeCourseId(courseIdParam);
  if (!courseId) return json({ message: 'Invalid course_id.' }, 400, request, env);
  const examId = String(url?.searchParams?.get('exam_id') || '').trim();
  if (!examId) return json({ message: 'exam_id is required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  if (!exam || (!access.admin && exam.status === 'draft')) {
    return json({ message: 'Exam PDF not found.' }, 404, request, env);
  }
  // Enforce server-side timer auto-hide for students once now >= deadline_at.
  if (!access.admin) {
    const studentId = String(access.auth.email || '').trim();
    const stub = examStub(env, { brand: access.brandCode, courseId, examId, studentId });
    if (stub && typeof stub.getSession === 'function') {
      const sessionData = await stub.getSession().catch(() => null);
      const guard = canAccessOfflineExamPdf(sessionData?.session || null, Date.now());
      if (!guard.allowed) {
        return json({
          ok: false,
          code: guard.code,
          message: guard.message,
          time_state: guard.time_state,
        }, guard.status, request, env);
      }
    }
  }
  const pdfKey = String(exam.pdf_key || '').trim();
  const expectedPrefix = `${access.brandCode}/${courseId}/exams/`;
  if (pdfKey) {
    if (pdfKey.includes('..') || !pdfKey.startsWith(expectedPrefix)) {
      return json({ message: 'Invalid exam PDF key.' }, 403, request, env);
    }
    if (!env?.EXAM_FILES || typeof env.EXAM_FILES.get !== 'function') {
      return json({ message: 'Private exam file storage (EXAM_FILES) is not configured.' }, 503, request, env);
    }
    const obj = await env.EXAM_FILES.get(pdfKey);
    if (!obj || !obj.body) return json({ message: 'Exam PDF not found in private storage.' }, 404, request, env);
    return new Response(obj.body, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'cache-control': 'private, no-store, max-age=0',
        'content-disposition': 'inline',
        'x-content-type-options': 'nosniff',
        'x-student-id': String(access.auth.email || ''),
      },
    });
  }
  const pdfUrl = exam?.pdf_url || '';
  if (!pdfUrl) return json({ message: 'Exam PDF not found.' }, 404, request, env);
  let upstream;
  try {
    upstream = await fetch(pdfUrl, { redirect: 'follow' });
  } catch {
    return json({ message: 'Exam PDF could not be loaded.' }, 502, request, env);
  }
  if (!upstream.ok || !upstream.body) return json({ message: 'Exam PDF could not be loaded.' }, 502, request, env);
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'cache-control': 'private, no-store, max-age=0',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'x-student-id': String(access.auth.email || ''),
    },
  });
}

const EXAM_PDF_MAX_BYTES = 25 * 1024 * 1024;

// POST /api/nc/v1/admin/exams/pdf-upload -> uploads an offline exam question PDF privately into EXAM_FILES R2.
export async function handleAdminUploadExamPdf(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  if (!env?.EXAM_FILES || typeof env.EXAM_FILES.put !== 'function') {
    return json({
      ok: false,
      code: 'exam_files_not_configured',
      message: 'Private exam file storage (EXAM_FILES R2) is not configured on this worker.',
    }, 503, request, env);
  }
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    return json({ ok: false, message: 'Send a multipart/form-data request with a PDF file field named "file".' }, 400, request, env);
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, message: 'Could not parse uploaded PDF form data.' }, 400, request, env);
  }
  const courseId = normalizeCourseId(String(form.get('course_id') || ''));
  const rawExamId = String(form.get('exam_id') || 'exam').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'exam';
  if (!courseId) {
    return json({ ok: false, message: 'A valid course_id is required.' }, 400, request, env);
  }
  const rawDocType = String(form.get('doc_type') || 'question').trim().toLowerCase();
  const docType = rawDocType === 'ideal_answer' || rawDocType === 'answer_sheet' ? 'ideal_answer' : 'question';
  const examType = normalizeExamType(String(form.get('exam_type') || 'offline_cq'), 'offline');
  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function') {
    return json({ ok: false, message: docType === 'ideal_answer' ? 'Choose an ideal answer sheet PDF file to upload.' : 'Choose a question paper PDF file to upload.' }, 400, request, env);
  }
  const defaultName = docType === 'ideal_answer' ? 'ideal-answer-sheet.pdf' : 'question-paper.pdf';
  const fileName = String(file.name || defaultName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const declaredType = String(file.type || '').toLowerCase();
  if (declaredType && declaredType !== 'application/pdf' && !fileName.toLowerCase().endsWith('.pdf')) {
    return json({ ok: false, message: 'Only PDF files (.pdf) are allowed.' }, 415, request, env);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) return json({ ok: false, message: 'Uploaded PDF file is empty.' }, 400, request, env);
  if (bytes.length > EXAM_PDF_MAX_BYTES) {
    return json({ ok: false, message: 'PDF file must be 25 MB or smaller.' }, 413, request, env);
  }
  // Check PDF magic header (%PDF-) to reject spoofed non-PDF files.
  const isPdfMagic = bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  if (!isPdfMagic) {
    return json({ ok: false, message: 'The uploaded file is not a valid PDF document.' }, 415, request, env);
  }
  const prefix = docType === 'ideal_answer' ? 'ideal-answer' : 'question';
  const pdfKey = `${check.brandCode}/${courseId}/exams/${rawExamId}/${prefix}-${Date.now()}.pdf`;
  try {
    await env.EXAM_FILES.put(pdfKey, bytes, {
      httpMetadata: { contentType: 'application/pdf' },
      customMetadata: {
        brand_code: check.brandCode,
        course_id: courseId,
        exam_id: rawExamId,
        doc_type: docType,
        exam_type: examType,
        original_name: fileName,
        uploaded_by: String(check.auth?.email || ''),
        uploaded_at: new Date().toISOString(),
      },
    });
  } catch (error) {
    return json({ ok: false, message: `Private R2 upload failed: ${String(error?.message || error).slice(0, 160)}` }, 502, request, env);
  }
  return json({
    ok: true,
    doc_type: docType,
    exam_type: examType,
    pdf_key: docType === 'question' ? pdfKey : '',
    ideal_answer_key: docType === 'ideal_answer' ? pdfKey : '',
    filename: fileName,
    size_bytes: bytes.length,
    storage: 'EXAM_FILES',
  }, 201, request, env);
}

// ---------- EdTech exam routes (MCQ + offline Vision queue + ranking) ----------

const examKeys = {
  doc: (brand, courseId) => `course_exam:${brand}:${courseId}`,
};

// One DO per `${brand}|${course}|${exam}|${student}` — the server timer + attempts.
function examStub(env, { brand, courseId, examId, studentId }) {
  if (!env?.EXAM_SESSION || typeof env.EXAM_SESSION.idFromName !== 'function') return null;
  const name = `${brand}|${courseId}|${examId}|${studentId}`;
  return env.EXAM_SESSION.get(env.EXAM_SESSION.idFromName(name));
}

// Student access = site owner OR an active KV grant OR an active DO access_list entry.
// An `archived` course stays readable but no new exam can be started / submitted, and a
// `hidden` course blocks the students listed in its `revoked_access`.
async function requireCourseAccess(request, env, courseId, { forExam = false } = {}) {
  const auth = await authenticateUser(request, env);
  if (!auth) return { error: json({ message: 'Authentication required.' }, 401, request, env) };
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return { error: json({ message: 'Valid x-brand-code header is required.' }, 400, request, env) };
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return { error: json({ message: 'Site not found.' }, 404, request, env) };
  const isOwner = site.owner_email === auth.email;
  if (!isOwner) {
    const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
    const state = normalizeCourseState(course?.state, 'active');
    const revoked = Array.isArray(course?.revoked_access) ? course.revoked_access : [];
    if (revoked.includes(String(auth.email || '').trim().toLowerCase())) {
      return { error: json({ message: 'Your access to this course was revoked by the teacher.', code: 'REVOKED' }, 403, request, env) };
    }
    if (forExam && state === 'archived') {
      return { error: json({ message: 'This course is archived — new exams are closed. Old results stay in your Archive tab.', code: 'ARCHIVED' }, 403, request, env) };
    }
  }
  if (isOwner) return { ok: true, auth, brandCode, admin: true };
  const kvGrant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, courseId), null);
  if (kvGrant && kvGrant.status === 'active') return { ok: true, auth, brandCode, admin: false };
  const access = await callAuthworkerAccess(request, env, brandCode, courseId, 'status');
  if (!access) return { error: json({ message: 'Access service unavailable.' }, 503, request, env) };
  if (!access.ok || !access.data?.access || access.data.access.status !== 'active') {
    return { error: json({ message: 'Locked — this course is not active for your account.', code: 'LOCKED' }, 403, request, env) };
  }
  return { ok: true, auth, brandCode, admin: false };
}

// GET    /api/nc/v1/admin/exams?course_id=            -> every subject/chapter exam group of a course
// POST   /api/nc/v1/admin/exams                       -> add/update one exam group (teacher edit)
// DELETE /api/nc/v1/admin/exams?course_id=&exam_id=   -> remove one exam group
export async function handleAdminExams(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const reqUrl = new URL(request.url);
  const body = request.method === 'POST' ? await readJson(request) : {};
  const courseId = normalizeCourseId(body.course_id || reqUrl.searchParams.get('course_id') || '');
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const key = examKeys.doc(check.brandCode, courseId);
  if (request.method === 'GET') {
    const doc = normalizeCourseExams(await readBrandKv(env, key, null));
    return json({ ok: true, course_id: courseId, ...doc }, 200, request, env);
  }
  if (request.method === 'DELETE') {
    const examId = String(reqUrl.searchParams.get('exam_id') || '').trim().toLowerCase();
    if (!examId) return json({ message: 'exam_id is required.' }, 400, request, env);
    const current = normalizeCourseExams(await readBrandKv(env, key, null));
    const nextGroups = current.groups.filter((item) => item.id !== examId);
    if (nextGroups.length === current.groups.length) {
      return json({ message: 'Exam not found.' }, 404, request, env);
    }
    current.course_id = courseId;
    current.groups = nextGroups;
    current.updated_at = new Date().toISOString();
    const saved = await writeBrandKv(env, key, current);
    if (!saved) return json({ message: 'The exam could not be deleted.' }, 503, request, env);
    return json({ ok: true, course_id: courseId, deleted: examId, groups: current.groups }, 200, request, env);
  }
  const current = normalizeCourseExams(await readBrandKv(env, key, null));
  const incoming = normalizeCourseExams({ course_id: courseId, groups: [body.exam || body] });
  const group = incoming.groups[0];
  if (!group) return json({ message: 'A valid exam group is required.' }, 400, request, env);
  const index = current.groups.findIndex((item) => item.id === group.id);
  const isNewExam = index < 0;
  let examCharge = null;
  if (isNewExam && String(group.exam_type || '').toLowerCase() === 'online_mcq') {
    examCharge = await chargeOnlineMcqCreation(env, {
      brandCode: check.brandCode,
      courseId,
      examId: group.id,
      isUpdate: false,
    });
    if (!examCharge.ok) {
      return json({
        ok: false,
        error: examCharge.error,
        message: examCharge.message || 'Exam Wallet balance is insufficient for extra online MCQ exams.',
        free_used: examCharge.free_used,
        free_quota: examCharge.free_quota,
        rate_usd: examCharge.rate_usd,
        required_usd: examCharge.required_usd,
        balance_usd: examCharge.balance_usd,
      }, examCharge.http_status || 402, request, env);
    }
  }
  if (index >= 0) current.groups[index] = { ...group, updated_at: new Date().toISOString() };
  else current.groups.push({ ...group, updated_at: new Date().toISOString() });
  current.course_id = courseId;
  current.updated_at = new Date().toISOString();
  const saved = await writeBrandKv(env, key, current);
  if (!saved) return json({ message: 'The exam could not be saved.' }, 503, request, env);
  const examWallet = await readExamWalletState(env, check.brandCode);
  return json({ ok: true, course_id: courseId, exam: group, groups: current.groups, exam_charge: examCharge, exam_wallet: examWallet }, 200, request, env);
}

// POST /api/nc/v1/admin/exams/override -> teacher Manual Override / Recheck of one attempt.
export async function handleAdminExamOverride(request, env) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id || '');
  const examId = String(body.exam_id || '').trim();
  const studentId = String(body.student_id || '').trim();
  if (!courseId || !examId || !studentId) {
    return json({ message: 'course_id, exam_id and student_id are required.' }, 400, request, env);
  }
  const stub = examStub(env, { brand: check.brandCode, courseId, examId, studentId });
  if (!stub) return json({ message: 'The exam store is not configured.' }, 503, request, env);
  const attemptId = `${examId}|${studentId}|${Number(body.attempt) || 1}`;
  const result = await stub.overrideAttempt({
    attempt_id: attemptId,
    totalMarks: Number(body.total_marks) || 0,
    maxMarks: Number(body.max_marks) || 0,
    perQuestion: Array.isArray(body.per_question) ? body.per_question : [],
    feedback: String(body.feedback || ''),
    by: String(check.auth?.email || ''),
  });
  if (!result?.ok) return json({ message: 'The attempt could not be overridden.' }, 404, request, env);
  await upsertExamResult(env, { brand: check.brandCode, courseId, examId, attempt: result.attempt });
  return json({ ok: true, attempt: result.attempt }, 200, request, env);
}

function parseAnswerImage(dataUrl) {
  const match = /^data:(image\/(?:png|jpe?g|webp)|application\/pdf);base64,(.+)$/i.exec(String(dataUrl || '').trim());
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const mime = match[1].toLowerCase();
    const maxBytes = mime === 'application/pdf' ? 15 * 1024 * 1024 : 5 * 1024 * 1024;
    if (!bytes.length || bytes.length > maxBytes) return null;
    const extension = mime === 'application/pdf' ? 'pdf' : (mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg'));
    return { contentType: mime, extension, bytes };
  } catch {
    return null;
  }
}

// POST /api/nc/v1/exams/start -> locks the server timer (official first attempt).
export async function handleExamStart(request, env) {
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id || '');
  const examId = String(body.exam_id || '').trim();
  if (!courseId || !examId) return json({ message: 'course_id and exam_id are required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId, { forExam: true });
  if (access.error) return access.error;
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  if (!exam || (!access.admin && exam.status === 'draft')) return json({ message: 'Exam not found.' }, 404, request, env);
  const studentId = String(access.auth.email || '').trim();
  const stub = examStub(env, { brand: access.brandCode, courseId, examId, studentId });
  if (!stub) return json({ message: 'The exam store is not configured.' }, 503, request, env);
  const started = await stub.startSession({
    brand: access.brandCode,
    course_id: courseId,
    exam_id: examId,
    student_id: studentId,
    student_name: String(access.auth.name || access.auth.email || ''),
    student_email: studentId,
    mode: exam.mode,
    exam_type: exam.exam_type,
    duration_mins: exam.duration_mins,
    grace_mins: exam.grace_mins,
    upload_grace_min: exam.upload_grace_min,
    live_window_start: exam.live_window_start,
    live_window_end: exam.live_window_end,
  });
  const canViewPdfNow = started.time_state?.phase === 'live' && Boolean(exam.pdf_key || exam.pdf_url);
  return json({
    ok: true,
    exam: {
      id: exam.id,
      title: exam.title,
      mode: exam.mode,
      exam_type: exam.exam_type,
      exam_type_label: exam.exam_type_label,
      duration_mins: exam.duration_mins,
      grace_mins: exam.grace_mins,
      upload_grace_min: exam.upload_grace_min,
      negative_enabled: exam.negative_enabled,
      negative_rule: exam.negative_rule,
      negative_rule_label: exam.negative_rule_label,
      negative_mark: exam.negative_mark,
      negative_wrong_count: exam.negative_wrong_count,
      negative_penalty_marks: exam.negative_penalty_marks,
      pass_marks: exam.pass_marks,
      max_marks: exam.max_marks,
      has_pdf: Boolean(exam.pdf_key || exam.pdf_url),
      questions: isMcqExam(exam) ? exam.questions.map(({ correct_index, explanation, ...rest }) => rest) : [],
    },
    student_email: studentId,
    official: started.official,
    attempt: started.attempt,
    reused: started.reused,
    time_state: started.time_state,
    pdf_available: canViewPdfNow,
    pdf_url: canViewPdfNow ? (exam.pdf_url || `/account/api/course/${encodeURIComponent(courseId)}/exam-pdf?exam_id=${encodeURIComponent(exam.id)}`) : '',
    warnings: exam.warnings,
  }, 200, request, env);
}

// POST /api/nc/v1/exams/submit -> instant MCQ grade OR enqueue the offline Vision eval.
export async function handleExamSubmit(request, env) {
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id || '');
  const examId = String(body.exam_id || '').trim();
  if (!courseId || !examId) return json({ message: 'course_id and exam_id are required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId, { forExam: true });
  if (access.error) return access.error;
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  if (!exam || (!access.admin && exam.status === 'draft')) return json({ message: 'Exam not found.' }, 404, request, env);
  const studentId = String(access.auth.email || '').trim();
  const stub = examStub(env, { brand: access.brandCode, courseId, examId, studentId });
  if (!stub) return json({ message: 'The exam store is not configured.' }, 503, request, env);

  if (isMcqExam(exam)) {
    const result = await stub.submitMcq({
      answers: Array.isArray(body.answers) ? body.answers : [],
      questions: exam.questions,
      negative_mark: exam.negative_mark,
      negative_enabled: exam.negative_enabled,
      negative_rule: exam.negative_rule,
      negative_wrong_count: exam.negative_wrong_count,
      negative_penalty_marks: exam.negative_penalty_marks,
      pass_marks: exam.pass_marks,
      exam_type: exam.exam_type,
    });
    if (!result.ok) return json({ message: result.error }, 400, request, env);
    await upsertExamResult(env, {
      brand: access.brandCode, courseId, examId,
      attempt: {
        ...result.attempt,
        subject_id: exam.subject_id,
        exam_type: exam.exam_type,
        pass_marks: exam.pass_marks,
      },
    });
    const answersReleased = access.admin === true || isExamFieldReleased(exam.release_answers, {
      liveWindowEnd: exam.live_window_end,
      manualReleased: exam.answers_released_manual === true,
    });
    const scoresReleased = access.admin === true || isExamFieldReleased(exam.release_scores, {
      liveWindowEnd: exam.live_window_end,
      manualReleased: exam.scores_released_manual === true,
    });
    const courseDoc = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
    const view = sanitizeMcqGradeForRelease(result.grade, result.attempt, { answersReleased, scoresReleased });
    const answerSheet = buildAnswerSheetJson({
      exam,
      courseTitle: courseDoc?.title || courseId,
      subjectTitle: exam.subject_name || '',
      attempt: view.attempt,
      grade: view.grade,
      studentName: String(access.auth.name || ''),
      answersReleased,
      scoresReleased,
    });
    return json({
      ok: true,
      mode: 'mcq',
      exam_type: exam.exam_type,
      grade: view.grade,
      attempt: view.attempt,
      answer_sheet: answerSheet,
      answers_released: view.answers_released,
      scores_released: view.scores_released,
    }, 200, request, env);
  }

  // Offline PDF + OMR / CQ written: parse & count REAL pages first, deduct Exam Credits atomically
  // (fail-closed HTTP 402), THEN store files & enqueue automated evaluation.
  const images = Array.isArray(body.image_base64) ? body.image_base64 : [];
  if (images.length === 0) {
    return json({ ok: false, error: 'no_files_submitted', message: 'Submit at least one image or PDF page.' }, 400, request, env);
  }
  const parsedFiles = [];
  for (let i = 0; i < images.length && i < 10; i += 1) {
    const parsed = parseAnswerImage(images[i]);
    if (!parsed) {
      return json({
        ok: false,
        error: 'invalid_submission_file',
        failed_file: i + 1,
        message: `Submitted file #${i + 1} is invalid, unsupported, or exceeds the upload size limit.`,
      }, 400, request, env);
    }
    parsedFiles.push(parsed);
  }
  const pageCount = countSubmissionPages(parsedFiles);
  if (!pageCount.ok) {
    return json({
      ok: false,
      error: pageCount.error,
      message: pageCount.message,
    }, pageCount.http_status || 400, request, env);
  }
  const chargeRef = `offline:${courseId}:${examId}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const offlineCharge = await chargeOfflineSubmission(env, {
    brandCode: access.brandCode,
    courseId,
    examId,
    examType: exam.exam_type,
    pages: pageCount.pages,
    studentId,
  });
  if (!offlineCharge.ok) {
    return json({
      ok: false,
      error: offlineCharge.error,
      message: offlineCharge.message,
      pages: offlineCharge.pages,
      rate: offlineCharge.rate,
      required: offlineCharge.required,
      balance: offlineCharge.balance,
    }, offlineCharge.http_status || 402, request, env);
  }
  const imageKeys = [];
  if (env?.EXAM_FILES && typeof env.EXAM_FILES.put === 'function') {
    for (let i = 0; i < parsedFiles.length; i += 1) {
      const parsed = parsedFiles[i];
      const key = `${access.brandCode}/${courseId}/exams/${examId}/${encodeURIComponent(studentId)}/${Date.now()}-${i}.${parsed.extension}`;
      try {
        await env.EXAM_FILES.put(key, parsed.bytes, { httpMetadata: { contentType: parsed.contentType } });
        imageKeys.push(key);
      } catch (err) {
        const refund = await refundExamWallet(env, {
          brandCode: access.brandCode,
          amountUsd: offlineCharge.charged_usd,
          reference: chargeRef,
          courseId,
          examId,
          examType: exam.exam_type,
          pages: pageCount.pages,
          note: `Auto-refund: failed to store answer file #${i + 1}`,
        });
        return json({
          ok: false,
          error: 'upload_failed',
          failed_file: i + 1,
          refunded_usd: refund.ok ? refund.refunded_usd : 0,
          wallet_balance_usd: refund.ok ? refund.balance_usd : offlineCharge.balance_usd,
          message: `Failed to store answer image file #${i + 1}. Your Exam Credits were refunded. Please try submitting again.`,
        }, 502, request, env);
      }
    }
  }
  const queued = await stub.submitOffline({ image_keys: imageKeys });
  if (!queued.ok) {
    await refundExamWallet(env, {
      brandCode: access.brandCode,
      amountUsd: offlineCharge.charged_usd,
      reference: chargeRef,
      courseId,
      examId,
      examType: exam.exam_type,
      pages: pageCount.pages,
      note: 'Auto-refund: offline submission rejected',
    });
    return json({ message: queued.error }, 400, request, env);
  }
  const job = buildExamEvalJob({
    brand: access.brandCode,
    courseId,
    examId,
    subjectId: exam.subject_id,
    examType: exam.exam_type,
    official: Boolean(queued.attempt?.official),
    studentId,
    submissionId: queued.attempt_id,
    imageKeys,
    idealAnswerKey: exam.ideal_answer_key || '',
    maxMarks: Number(body.max_marks) || Number(exam.max_marks) || exam.questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0) || 0,
    rubric: exam.rubric,
    examTitle: exam.title,
    questionPdfUrl: exam.pdf_url,
    attempt: queued.attempt?.attempt || 1,
    negativeEnabled: exam.negative_enabled,
    negativeRule: exam.negative_rule,
    negativeMark: exam.negative_mark,
    negativeWrongCount: exam.negative_wrong_count,
    negativePenaltyMarks: exam.negative_penalty_marks,
  });
  const examQueue = examQueueFor(env, job);
  const queuedForEval = Boolean(examQueue && typeof examQueue.send === 'function');
  if (queuedForEval) {
    await examQueue.send(job);
  }
  await upsertExamResult(env, {
    brand: access.brandCode, courseId, examId,
    attempt: {
      ...queued.attempt,
      subject_id: exam.subject_id,
      exam_type: exam.exam_type,
      pass_marks: exam.pass_marks,
    },
  });
  return json({
    ok: true,
    mode: 'offline',
    exam_type: exam.exam_type,
    status: 'queued',
    ai_eval_queued: queuedForEval,
    attempt_id: queued.attempt_id,
    images: imageKeys.length,
    pages: pageCount.pages,
    wallet_charged_usd: offlineCharge.charged_usd,
    wallet_balance_usd: offlineCharge.balance_usd,
  }, 200, request, env);
}

// GET /api/nc/v1/exams/result?course_id=&exam_id= -> this student's latest attempt.
export async function handleExamResult(request, env, url) {
  const courseId = normalizeCourseId(url.searchParams.get('course_id') || '');
  const examId = String(url.searchParams.get('exam_id') || '').trim();
  if (!courseId || !examId) return json({ message: 'course_id and exam_id are required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const studentId = String(access.auth.email || '').trim();
  const stub = examStub(env, { brand: access.brandCode, courseId, examId, studentId });
  if (!stub) return json({ message: 'The exam store is not configured.' }, 503, request, env);
  const attempts = await stub.listAttempts();
  const current = attempts[0] || null;
  // The student's own mark reports for this exam (with teacher review status).
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  const subjectId = exam?.subject_id || '';
  const reportDoc = await readBrandKv(env, examReportIndexKey(access.brandCode, courseId, subjectId), null);
  const allReports = Array.isArray(reportDoc?.reports) ? reportDoc.reports : [];
  const reports = allReports
    .filter((entry) => entry.exam_id === examId && entry.student_id === studentId)
    .map((entry) => ({ ...entry, final_mark: finalExamMark(entry) }));

  const answersReleased = access.admin === true || !exam || isExamFieldReleased(exam.release_answers, {
    liveWindowEnd: exam.live_window_end,
    manualReleased: exam.answers_released_manual === true,
  });
  const scoresReleased = access.admin === true || !exam || isExamFieldReleased(exam.release_scores, {
    liveWindowEnd: exam.live_window_end,
    manualReleased: exam.scores_released_manual === true,
  });
  const courseDoc = await readBrandKv(env, courseKeys.course(access.brandCode, courseId), null);
  const sanitized = current
    ? sanitizeMcqGradeForRelease(current, current, { answersReleased, scoresReleased }).attempt
    : null;
  const answerSheet = current && exam
    ? buildAnswerSheetJson({
      exam,
      courseTitle: courseDoc?.title || courseId,
      subjectTitle: exam.subject_name || '',
      attempt: sanitized,
      grade: sanitized,
      studentName: String(access.auth.name || ''),
      answersReleased,
      scoresReleased,
    })
    : null;
  const resultStatus = scoresReleased ? evaluatePassStatus(current, exam) : 'pending';
  return json({
    ok: true,
    attempt: sanitized,
    answer_sheet: answerSheet,
    answers_released: answersReleased,
    scores_released: scoresReleased,
    exam_type: exam?.exam_type || 'online_mcq',
    exam_type_label: exam?.exam_type_label || examTypeLabel('online_mcq'),
    negative_rule_label: exam?.negative_rule_label || 'None',
    pass_marks: Number(exam?.pass_marks) || 0,
    result_status: resultStatus,
    attempts: attempts.map((row) => ({
      attempt_id: row.attempt_id,
      attempt: row.attempt,
      official: row.official,
      status: scoresReleased ? row.status : 'pending',
      total_marks: scoresReleased ? row.total_marks : null,
      max_marks: row.max_marks,
      submitted_at: row.submitted_at,
    })),
    reports,
  }, 200, request, env);
}

// GET /api/nc/v1/account/results -> signed-in student's score, pass_marks, negative deductions, & course/subject filter list.
export async function handleAccountResults(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  const ownerEmail = String(site.owner_email || '').trim().toLowerCase();
  const studentId = String(auth.email || '').trim().toLowerCase();
  const isOwner = ownerEmail !== '' && ownerEmail === studentId;
  const ids = await readBrandKv(env, courseKeys.index(brandCode), []);
  const results = [];
  const courses = [];
  for (const rawId of (Array.isArray(ids) ? ids : []).slice(0, 100)) {
    const courseId = normalizeCourseId(rawId);
    if (!courseId) continue;
    const course = await readBrandKv(env, courseKeys.course(brandCode, courseId), null);
    if (!course) continue;
    if (!isOwner) {
      const revoked = Array.isArray(course.revoked_access) ? course.revoked_access : [];
      if (revoked.includes(studentId)) continue;
      const kvGrant = await readBrandKv(env, accessKeys.grant(brandCode, auth.email, courseId), null);
      if (!kvGrant || kvGrant.status !== 'active') continue;
    }
    const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(brandCode, courseId), null));
    const subjectMap = new Map();
    for (const s of (Array.isArray(course.subjects) ? course.subjects : [])) {
      if (s && s.id) subjectMap.set(String(s.id), String(s.name || s.id));
    }
    for (const exam of doc.groups) {
      if (!isOwner && exam.status === 'draft') continue;
      if (exam.subject_id && !subjectMap.has(exam.subject_id)) {
        subjectMap.set(exam.subject_id, exam.subject_name || exam.subject_id);
      }
      const storedRows = await readExamResults(env, { brand: brandCode, courseId, examId: exam.id }).catch(() => []);
      const mine = (Array.isArray(storedRows) ? storedRows : [])
        .filter((row) => String(row?.student_id || '').toLowerCase() === studentId)
        .sort((a, b) => String(b?.submitted_at || '').localeCompare(String(a?.submitted_at || '')));
      const latest = mine[0] || null;
      const answersReleased = isOwner || isExamFieldReleased(exam.release_answers, {
        liveWindowEnd: exam.live_window_end,
        manualReleased: exam.answers_released_manual === true,
      });
      const scoresReleased = isOwner || isExamFieldReleased(exam.release_scores, {
        liveWindowEnd: exam.live_window_end,
        manualReleased: exam.scores_released_manual === true,
      });
      const rawScore = latest ? Number(latest.total_marks) || 0 : null;
      const maxMarks = latest ? (Number(latest.max_marks) || Number(exam.max_marks) || 0) : (Number(exam.max_marks) || null);
      const percentage = latest && scoresReleased && maxMarks > 0
        ? Math.round((Math.max(rawScore, 0) / maxMarks) * 100)
        : null;
      results.push({
        course_id: courseId,
        course_title: course.title || courseId,
        subject_id: exam.subject_id || '',
        subject_name: exam.subject_name || subjectMap.get(exam.subject_id) || '',
        exam_id: exam.id,
        exam_title: exam.title,
        mode: exam.mode,
        exam_type: exam.exam_type,
        exam_type_label: exam.exam_type_label,
        pass_marks: Number(exam.pass_marks) || 0,
        score: latest && scoresReleased ? rawScore : null,
        max_marks: maxMarks,
        percentage,
        correct_count: latest && scoresReleased ? (Number(latest.correct_count) || 0) : null,
        wrong_count: latest && scoresReleased ? (Number(latest.wrong_count) || 0) : null,
        skipped_count: latest ? (Number(latest.skipped_count) || 0) : null,
        negative_deducted: latest && scoresReleased ? Math.abs(Number(latest.negative_deducted) || 0) : null,
        negative_rule_label: exam.negative_rule_label || latest?.negative_rule_label || 'None',
        result_status: latest ? (scoresReleased ? evaluatePassStatus(latest, exam) : 'pending') : 'not_attempted',
        answers_released: answersReleased,
        scores_released: scoresReleased,
        has_answer_sheet: Boolean(latest),
        submitted_at: latest?.submitted_at || '',
      });
    }
    courses.push({
      course_id: courseId,
      title: course.title || courseId,
      subjects: [...subjectMap.entries()].map(([id, name]) => ({ id, name })),
    });
  }
  return json({ ok: true, results, courses }, 200, request, env);
}

// ---------- Student AI Exam "Report" (Prompt 6) ----------

async function readExamReportIndex(env, brandCode, courseId, subjectId) {
  const doc = await readBrandKv(env, examReportIndexKey(brandCode, courseId, subjectId), null);
  return Array.isArray(doc?.reports) ? doc.reports : [];
}

async function saveExamReport(env, report) {
  const current = await readExamReportIndex(env, report.brand_code, report.course_id, report.subject_id);
  const next = [...current.filter((entry) => entry.report_id !== report.report_id), report].slice(-500);
  const keyOk = await writeBrandKv(env, examReportKey(report.brand_code, report.course_id, report.subject_id, report.exam_id, report.report_id), report);
  const indexOk = await writeBrandKv(env, examReportIndexKey(report.brand_code, report.course_id, report.subject_id), { reports: next, updated_at: new Date().toISOString() });
  return keyOk && indexOk;
}

// Teachers assigned to one exact course + subject, from the KV scope index
// written by accessmaintainworker (`teacher:scope:{brand}:{course}:{subject}`).
async function teachersForCourseSubject(env, brandCode, courseId, subjectId) {
  const emails = new Set();
  for (const key of teacherScopeLookupKeys(brandCode, courseId, subjectId)) {
    const hit = await readBrandKv(env, key, null);
    const email = String(hit?.teacher_email || '').trim().toLowerCase();
    if (email) emails.add(email);
  }
  return [...emails];
}

// POST /api/nc/v1/exams/report -> student reports an AI mark (reason required).
export async function handleExamReportCreate(request, env) {
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id || '');
  const examId = String(body.exam_id || '').trim();
  if (!courseId || !examId) return json({ message: 'course_id and exam_id are required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  if (!exam) return json({ message: 'Exam not found.' }, 404, request, env);
  const studentId = String(access.auth.email || '').trim();
  const stub = examStub(env, { brand: access.brandCode, courseId, examId, studentId });
  if (!stub) return json({ message: 'The exam store is not configured.' }, 503, request, env);
  const attempts = await stub.listAttempts();
  const current = attempts[0] || null;
  const report = normalizeExamReport({
    brand_code: access.brandCode,
    course_id: courseId,
    subject_id: body.subject_id || exam.subject_id || '',
    exam_id: examId,
    student_id: studentId,
    ai_mark: body.ai_mark !== undefined && body.ai_mark !== null ? body.ai_mark : (current?.total_marks ?? null),
    reason: body.reason,
    status: 'pending',
  }, { studentId });
  if (!report) return json({ message: 'Write why this AI mark should be rechecked.' }, 400, request, env);
  const saved = await saveExamReport(env, report);
  if (!saved) return json({ message: 'The mark report could not be saved.' }, 503, request, env);
  const routedTo = await teachersForCourseSubject(env, access.brandCode, courseId, report.subject_id);
  return json({ ok: true, report, routed_to: routedTo }, 201, request, env);
}

// GET /api/nc/v1/exams/reports?course_id=&exam_id= -> this student's reports.
export async function handleExamReportMine(request, env, url) {
  const courseId = normalizeCourseId(url.searchParams.get('course_id') || '');
  const examId = String(url.searchParams.get('exam_id') || '').trim();
  if (!courseId || !examId) return json({ message: 'course_id and exam_id are required.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const exam = findExamGroup(doc, examId);
  const subjectId = exam?.subject_id || '';
  const reports = await readExamReportIndex(env, access.brandCode, courseId, subjectId);
  const mine = reports
    .filter((entry) => entry.exam_id === examId && entry.student_id === String(access.auth.email || '').trim())
    .map((entry) => ({ ...entry, final_mark: finalExamMark(entry) }));
  return json({ ok: true, reports: mine }, 200, request, env);
}

// GET /api/nc/v1/admin/exams/reports?course_id=&subject_id= -> site owner or an
// assigned teacher (teacher:scope index) sees ONLY their course+subject reports.
export async function handleAdminExamReports(request, env, url) {
  const courseId = normalizeCourseId(url.searchParams.get('course_id') || '');
  const subjectId = String(url.searchParams.get('subject_id') || '').trim();
  if (!courseId) return json({ message: 'course_id is required.' }, 400, request, env);
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  const isOwner = site.owner_email === auth.email;
  if (!isOwner) {
    const assigned = await teachersForCourseSubject(env, brandCode, courseId, subjectId);
    if (!assigned.includes(String(auth.email || '').trim().toLowerCase())) {
      return json({ message: 'This course/subject is not assigned to you.', code: 'TEACHER_SCOPE_DENIED' }, 403, request, env);
    }
  }
  const reports = await readExamReportIndex(env, brandCode, courseId, subjectId);
  return json({ ok: true, reports, pending_count: reports.filter((entry) => entry.status === 'pending').length }, 200, request, env);
}

// POST /api/nc/v1/admin/exams/reports/review -> assigned teacher feedback +
// optional mark override (the student then sees status + final mark).
export async function handleAdminExamReportReview(request, env) {
  const body = await readJson(request);
  const courseId = normalizeCourseId(body.course_id || '');
  const examId = String(body.exam_id || '').trim();
  const reportId = String(body.report_id || '').trim();
  const subjectId = String(body.subject_id || body.subject || '').trim();
  if (!courseId || !examId || !reportId) return json({ message: 'course_id, exam_id and report_id are required.' }, 400, request, env);
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(body.brand_code || request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid x-brand-code header is required.' }, 400, request, env);
  const site = await readPool(env, poolKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  const isOwner = site.owner_email === auth.email;
  if (!isOwner) {
    const assigned = await teachersForCourseSubject(env, brandCode, courseId, subjectId);
    if (!assigned.includes(String(auth.email || '').trim().toLowerCase())) {
      return json({ message: 'This course/subject is not assigned to you.', code: 'TEACHER_SCOPE_DENIED' }, 403, request, env);
    }
  }
  const reports = await readExamReportIndex(env, brandCode, courseId, subjectId);
  const current = reports.find((entry) => entry.report_id === reportId && entry.exam_id === examId);
  if (!current) return json({ message: 'This mark report does not exist.' }, 404, request, env);
  const next = applyExamReportReview(current, {
    feedback: body.teacher_feedback || body.feedback || '',
    reviewedMark: body.reviewed_mark,
    status: body.status === 'resolved' ? 'resolved' : 'reviewed',
    by: String(auth.email || ''),
  });
  const saved = await saveExamReport(env, next);
  if (!saved) return json({ message: 'The review could not be saved.' }, 503, request, env);
  return json({ ok: true, report: { ...next, final_mark: finalExamMark(next) } }, 200, request, env);
}

// GET /api/nc/v1/exams/leaderboard?course_id=&mode=exam|course|subject&exam_id=&subject_id=
// Returns privacy-safe ranked rows (NEVER leaks other students' emails, phones, or private IDs).
export async function handleExamLeaderboard(request, env, url) {
  const courseId = normalizeCourseId(url.searchParams.get('course_id') || '');
  const examId = String(url.searchParams.get('exam_id') || '').trim();
  const subjectId = String(url.searchParams.get('subject_id') || '').trim();
  const rawMode = String(url.searchParams.get('mode') || '').trim().toLowerCase();
  const mode = rawMode === 'subject' || rawMode === 'course' || rawMode === 'exam'
    ? rawMode
    : (examId ? 'exam' : (subjectId ? 'subject' : 'course'));
  if (!courseId) return json({ message: 'course_id is required.' }, 400, request, env);
  if (mode === 'exam' && !examId) return json({ message: 'exam_id is required for exam leaderboard.' }, 400, request, env);
  const access = await requireCourseAccess(request, env, courseId);
  if (access.error) return access.error;
  const viewerId = String(access.auth?.email || '').trim().toLowerCase();

  if (mode === 'exam') {
    const rows = await readExamResults(env, { brand: access.brandCode, courseId, examId });
    const rawRanking = buildRanking(rows, { limit: 200 });
    const safeRanking = sanitizeLeaderboardForStudent(rawRanking, viewerId);
    return json({ ok: true, mode: 'exam', course_id: courseId, exam_id: examId, ...safeRanking }, 200, request, env);
  }

  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(access.brandCode, courseId), null));
  const allRows = [];
  const subjectMap = new Map();
  for (const group of doc.groups) {
    if (!access.admin && group.status === 'draft') continue;
    if (group.subject_id) subjectMap.set(group.subject_id, group.subject_name || group.subject_id);
    const rows = await readExamResults(env, { brand: access.brandCode, courseId, examId: group.id });
    for (const row of rows) {
      allRows.push({ ...row, exam_id: row.exam_id || group.id, subject_id: row.subject_id || group.subject_id });
    }
  }
  const safeRanking = buildCourseLeaderboard(allRows, {
    subjectId: mode === 'subject' ? subjectId : '',
    viewerId,
    limit: 200,
  });
  return json({
    ok: true,
    mode,
    course_id: courseId,
    subject_id: mode === 'subject' ? subjectId : '',
    subjects: [...subjectMap.entries()].map(([id, name]) => ({ id, name })),
    ...safeRanking,
  }, 200, request, env);
}

// GET /api/nc/v1/admin/exams/analytics?course_id= -> participation, average %, pass rate, subject-wise + exam-wise analytics.
export async function handleAdminExamAnalytics(request, env, url) {
  const check = await requireOwnedSite(request, env);
  if (check.error) return check.error;
  const courseId = normalizeCourseId(url.searchParams.get('course_id') || '');
  if (!courseId) return json({ message: 'A valid course_id is required.' }, 400, request, env);
  const doc = normalizeCourseExams(await readBrandKv(env, examKeys.doc(check.brandCode, courseId), null));
  const allRows = [];
  for (const group of doc.groups) {
    const rows = await readExamResults(env, { brand: check.brandCode, courseId, examId: group.id });
    for (const row of rows) allRows.push({ ...row, exam_id: row.exam_id || group.id, subject_id: row.subject_id || group.subject_id });
  }
  return json({ ok: true, course_id: courseId, ...buildAnalytics(allRows, doc.groups) }, 200, request, env);
}

// ---------- Router ----------

export default {
  async fetch(request, env) {
    // Secret-name compatibility: the shared signing key is documented as `HMAC_SECRET`,
    // but a deployment may have stored it as `hmac_secret` (lowercase). Worker secret
    // names are case-sensitive, so both spellings are accepted (same shim as
    // checkoutworker / apiworker / billingworker).
    env = withSecretCompat(env);
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request, env) });
    }
    if (method === 'GET' && pathname === '/api/nc/health') {
      return json({
        ok: true,
        service: 'nocode-middle-worker',
        storage: 'kv+r2',
        first_serial: FIRST_SITE_SERIAL,
      }, 200, request, env);
    }

    try {
      // A. Site lifecycle
      if (method === 'POST' && pathname === '/api/nc/sites/create') return await handleCreateSite(request, env);
      if (method === 'GET' && pathname === '/api/nc/sites') return await handleListSites(request, env);
      const siteMatch = pathname.match(/^\/api\/nc\/sites\/([^/]+)$/);
      if (siteMatch && method === 'GET') return await handleGetSite(request, env, decodeURIComponent(siteMatch[1]));
      if (siteMatch && method === 'DELETE') return await handleDeleteSite(request, env, decodeURIComponent(siteMatch[1]));
      const redeployMatch = pathname.match(/^\/api\/nc\/sites\/([^/]+)\/redeploy$/);
      if (redeployMatch && method === 'POST') return await handleRedeploySite(request, env, decodeURIComponent(redeployMatch[1]));

      // B. Domains & direct routes
      if (method === 'POST' && pathname === '/api/nc/domains/attach') return await handleAttachDomain(request, env);
      if (method === 'POST' && pathname === '/api/nc/domains/detach') return await handleDetachDomain(request, env);
      if (method === 'GET' && pathname === '/api/nc/domains/status') return await handleDomainStatus(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/custom-hostname') return await handleCustomHostname(request, env);

      // C. Multi-account pool stats
      if (method === 'GET' && pathname === '/api/nc/accounts/stats') return await handleAccountsStats(request, env);

      // D. Live site data API (Client Worker -> Middle Worker)
      if (method === 'GET' && pathname === '/api/nc/v1/posts') return await handleWorkerGetPosts(request, env, url);
      const categoryPostMatch = pathname.match(/^\/api\/nc\/v1\/posts\/([^/]+)\/([^/]+)$/);
      if (categoryPostMatch && method === 'GET') {
        return await handleWorkerGetPost(
          request,
          env,
          decodeURIComponent(categoryPostMatch[2]),
          decodeURIComponent(categoryPostMatch[1]),
        );
      }
      const postGetMatch = pathname.match(/^\/api\/nc\/v1\/posts\/([^/]+)$/);
      if (postGetMatch && method === 'GET') return await handleWorkerGetPost(request, env, decodeURIComponent(postGetMatch[1]));
      if (method === 'GET' && pathname === '/api/nc/v1/sitemap') return await handleWorkerGetSitemap(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/brand') return await handleWorkerGetBrand(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/auth/verify-host') return await handleVerifyAllowedHost(request, env, url);
      if (method === 'GET' && pathname.startsWith('/api/nc/v1/media/')) {
        let mediaKey = '';
        try {
          mediaKey = decodeURIComponent(pathname.slice('/api/nc/v1/media/'.length));
        } catch {
          return new Response('Not found', { status: 404 });
        }
        return await handleGetPublicMedia(env, mediaKey, request);
      }

      // D2. Customer account (JWT; course access is verified by the authworker DO access_list)
      const accountCourseTelegramMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/telegram$/);
      if (accountCourseTelegramMatch && method === 'POST') {
        return await handleAccountCourseTelegram(request, env, decodeURIComponent(accountCourseTelegramMatch[1]));
      }
      if (method === 'GET' && pathname === '/api/nc/v1/account/courses') return await handleAccountCourses(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/account/groups') return await handleAccountGroups(request, env);
      const accountCourseLiveJoinMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/live-join$/);
      if (accountCourseLiveJoinMatch && method === 'GET') {
        return await handleAccountCourseLiveJoin(request, env, decodeURIComponent(accountCourseLiveJoinMatch[1]));
      }
      const accountCourseLiveAttendanceMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/live-attendance$/);
      if (accountCourseLiveAttendanceMatch && method === 'POST') {
        return await handleAccountCourseLiveAttendance(request, env, decodeURIComponent(accountCourseLiveAttendanceMatch[1]));
      }
      const accountCourseProgressMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/progress$/);
      if (accountCourseProgressMatch && method === 'POST') {
        return await handleAccountCourseProgress(request, env, decodeURIComponent(accountCourseProgressMatch[1]));
      }
      const accountCourseExamPdfMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/exam-pdf$/);
      if (accountCourseExamPdfMatch && method === 'GET') {
        return await handleAccountCourseExamPdf(request, env, decodeURIComponent(accountCourseExamPdfMatch[1]), url);
      }
      const accountCourseDeliverableMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/deliverable-file$/);
      if (accountCourseDeliverableMatch && method === 'GET') {
        return await handleAccountCourseDeliverableFile(request, env, decodeURIComponent(accountCourseDeliverableMatch[1]), url);
      }
      const accountCourseMediaMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/media$/);
      if (accountCourseMediaMatch && (method === 'GET' || method === 'HEAD')) {
        return await handleAccountCourseMedia(request, env, decodeURIComponent(accountCourseMediaMatch[1]), url);
      }
      const accountCourseChatWsMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/chat\/ws$/);
      if (accountCourseChatWsMatch && method === 'GET') {
        return await handleAccountCourseChat(request, env, decodeURIComponent(accountCourseChatWsMatch[1]), url, { forceWs: true });
      }
      const accountCourseChatMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)\/chat$/);
      if (accountCourseChatMatch && (method === 'GET' || method === 'POST')) {
        return await handleAccountCourseChat(request, env, decodeURIComponent(accountCourseChatMatch[1]), url);
      }
      const accountCourseMatch = pathname.match(/^\/api\/nc\/v1\/account\/course\/([^/]+)$/);
      if (accountCourseMatch && method === 'GET') {
        return await handleAccountCourse(request, env, decodeURIComponent(accountCourseMatch[1]));
      }

      // E. Admin panel updates (JWT + ownership)
      if (method === 'GET' && pathname === '/api/nc/v1/admin/session') return await handleAdminSession(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/design') return await handleAdminUpdateDesign(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/categories') return await handleAdminSaveCategories(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/social') return await handleAdminSaveSocial(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/order') return await handleAdminSaveOrderAccess(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/status') return await handleAdminSiteStatus(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/purge') return await handleAdminPurge(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/posts') return await handleAdminListPosts(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/posts') return await handleAdminCreatePost(request, env);
      if (method === 'PATCH' && pathname === '/api/nc/v1/admin/posts/reorder') return await handleAdminReorderPosts(request, env);
      const adminPostMatch = pathname.match(/^\/api\/nc\/v1\/admin\/posts\/([^/]+)$/);
      if (adminPostMatch && method === 'PUT') return await handleAdminUpdatePost(request, env, decodeURIComponent(adminPostMatch[1]));
      if (adminPostMatch && method === 'DELETE') return await handleAdminDeletePost(request, env, decodeURIComponent(adminPostMatch[1]));
      const adminPostCategoryMatch = pathname.match(/^\/api\/nc\/v1\/admin\/posts\/([^/]+)\/([^/]+)$/);
      if (adminPostCategoryMatch && method === 'PUT') {
        return await handleAdminUpdatePost(
          request,
          env,
          decodeURIComponent(adminPostCategoryMatch[2]),
          decodeURIComponent(adminPostCategoryMatch[1]),
        );
      }
      if (adminPostCategoryMatch && method === 'DELETE') {
        return await handleAdminDeletePost(
          request,
          env,
          decodeURIComponent(adminPostCategoryMatch[2]),
          decodeURIComponent(adminPostCategoryMatch[1]),
        );
      }
      if (method === 'POST' && pathname === '/api/nc/v1/admin/upload') return await handleAdminUpload(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/courses') return await handleAdminListCourses(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/courses') return await handleAdminSaveCourse(request, env);
      const adminCourseMatch = pathname.match(/^\/api\/nc\/v1\/admin\/courses\/([^/]+)$/);
      if (adminCourseMatch && method === 'POST') return await handleAdminSaveCourse(request, env, decodeURIComponent(adminCourseMatch[1]));
      if (adminCourseMatch && method === 'DELETE') return await handleAdminDeleteCourse(request, env, decodeURIComponent(adminCourseMatch[1]));
      if (method === 'POST' && pathname === '/api/nc/v1/admin/access') return await handleAdminGrantAccess(request, env);
      // EdTech: quota wallet, top-up, Stream, RealtimeKit and curriculum reorder.
      if (method === 'GET' && pathname === '/api/nc/v1/admin/edtech/quota') return await handleAdminEdtechQuota(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/edtech/exam-wallet') return await handleAdminExamWallet(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/coupons') return await handleAdminListCoupons(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/coupons') return await handleAdminSaveCoupon(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/edtech/topup') return await handleAdminEdtechTopup(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/edtech/media-upload') return await handleAdminEdtechMediaUpload(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/edtech/r2-presign') return await handleAdminEdtechR2Presign(request, env);
      if (method === 'DELETE' && pathname === '/api/nc/v1/admin/edtech/media') return await handleAdminEdtechMediaDelete(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/stream/direct-upload') return await handleAdminStreamDirectUpload(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/live/room') return await handleAdminLiveRoom(request, env);
      const curriculumMatch = pathname.match(/^\/api\/nc\/v1\/admin\/courses\/([^/]+)\/reorder$/);
      if (curriculumMatch && method === 'POST') {
        return await handleAdminReorderCurriculum(request, env, decodeURIComponent(curriculumMatch[1]));
      }
      const courseImportMatch = pathname.match(/^\/api\/nc\/v1\/admin\/courses\/([^/]+)\/import$/);
      if (courseImportMatch && method === 'POST') {
        return await handleAdminImportCourseContent(request, env, decodeURIComponent(courseImportMatch[1]));
      }
      const adminCourseChatWsMatch = pathname.match(/^\/api\/nc\/v1\/admin\/courses\/([^/]+)\/chat\/ws$/);
      if (adminCourseChatWsMatch && method === 'GET') {
        return await handleAdminCourseChat(request, env, decodeURIComponent(adminCourseChatWsMatch[1]), url, { forceWs: true });
      }
      const adminCourseChatMatch = pathname.match(/^\/api\/nc\/v1\/admin\/courses\/([^/]+)\/chat$/);
      if (adminCourseChatMatch && (method === 'GET' || method === 'POST')) {
        return await handleAdminCourseChat(request, env, decodeURIComponent(adminCourseChatMatch[1]), url);
      }
      if (method === 'POST' && pathname === '/api/nc/v1/internal/edtech/topup/credit') {
        return await handleInternalEdtechTopupCredit(request, env);
      }
      if (method === 'POST' && pathname === '/api/nc/v1/internal/edtech/exam-wallet/credit') {
        return await handleInternalExamWalletCredit(request, env);
      }
      // EdTech media: signed Teacher Join Link, room presence and Auto-Record.
      if (method === 'POST' && pathname === '/api/nc/v1/admin/live/teacher-link') return await handleAdminTeacherJoinLink(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/live/join') return await handleLiveJoin(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/live/ping') return await handleLivePing(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/live/action') return await handleLiveAction(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/internal/edtech/room-event') return await handleInternalRoomEvent(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/internal/edtech/recording') return await handleInternalRecording(request, env);
      // Inventory automation (manual stock click + order-paid hook).
      if (method === 'POST' && pathname === '/api/nc/v1/admin/inventory/stock') return await handleAdminInventoryStock(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/internal/inventory/order-paid') return await handleInternalInventoryOrderPaid(request, env);
      // Auto courier (separate from inventory).
      if (method === 'GET' && pathname === '/api/nc/v1/admin/courier/status') return await handleAdminCourierStatus(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/courier/config') return await handleAdminCourierConfig(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/courier/send') return await handleAdminCourierSend(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/internal/courier/auto-book') return await handleInternalCourierAutoBook(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/views') return await handleWorkerRecordView(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/reviews') return await handleGetReviews(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/reviews') return await handleSubmitReview(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/reviews') return await handleAdminListReviews(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/reviews/moderate') return await handleAdminModerateReview(request, env);
      const adminReviewDeleteMatch = pathname.match(/^\/api\/nc\/v1\/admin\/reviews\/([^/]+)$/);
      if (adminReviewDeleteMatch && method === 'DELETE') {
        return await handleAdminDeleteReview(request, env, decodeURIComponent(adminReviewDeleteMatch[1]));
      }
      if (method === 'GET' && pathname === '/api/nc/v1/account/orders') return await handleAccountOrders(request, env);
      if ((method === 'GET' || method === 'POST' || method === 'DELETE') && pathname === '/api/nc/v1/account/wishlist') {
        return await handleAccountWishlist(request, env);
      }
      // EdTech exam engine: teacher exam groups, student start/submit, ranking + analytics.
      if (method === 'GET' && pathname === '/api/nc/v1/admin/exams') return await handleAdminExams(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/exams') return await handleAdminExams(request, env);
      if (method === 'DELETE' && pathname === '/api/nc/v1/admin/exams') return await handleAdminExams(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/exams/pdf-upload') return await handleAdminUploadExamPdf(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/account/results') return await handleAccountResults(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/exams/override') return await handleAdminExamOverride(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/exams/analytics') return await handleAdminExamAnalytics(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/exams/start') return await handleExamStart(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/exams/submit') return await handleExamSubmit(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/exams/result') return await handleExamResult(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/exams/report') return await handleExamReportCreate(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/exams/reports') return await handleExamReportMine(request, env, url);
      if (method === 'GET' && pathname === '/api/nc/v1/admin/exams/reports') return await handleAdminExamReports(request, env, url);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/exams/reports/review') return await handleAdminExamReportReview(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/exams/leaderboard') return await handleExamLeaderboard(request, env, url);

      return json({ message: 'Not found.' }, 404, request, env);
    } catch (error) {
      console.error('middle-worker error', error);
      return json({ message: 'Internal server error.' }, 500, request, env);
    }
  },

  // `edtech-exam-eval-queue` consumer (Vision AI evaluation + DLQ on failure).
  async queue(batch, env) {
    return handleExamEvalQueue(batch, withSecretCompat(env));
  },
};








