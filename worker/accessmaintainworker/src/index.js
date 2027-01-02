// accessmaintainworker — platform roles, Email-only TeleSales access, influencer
// coupons, Teacher live-class access, Super Admin pricing/QR config.
//
// Security model:
//   * Every /api/access/* route verifies the caller's authworker JWT (`JWT_Secret`)
//     and reads the role from the EXISTING Neon tables through Hyperdrive
//     (`env.accessmaintain`): `profiles.is_super_admin` / `is_sub_admin` +
//     `profiles.permissions`, `brand_memberships` (teacher) and
//     `influencer_profiles`. No duplicate role table, no hardcoded admin email,
//     no INTERNAL_AUTH_SECRET.
//   * /internal/coupons/* is HMAC-signed with the shared `HMAC_SECRET` and is only
//     called by billingworker through a service binding.
//   * TeleSales call history is proxied to the client's permanent Durable Object
//     (checkoutworker) — zero Neon queries on call-log reads/writes.

import { withSecretCompat } from '../../shared/secretCompat.js';
import {
  SMS_RULES_KV_KEY,
  mergeSmsRules,
  publicSmsRules,
  readSmsRules,
  saveSmsRules,
} from '../../shared/smsRules.js';
import { couponRedeemText, couponValidateText, signCouponRequest, verifyCouponRequest } from '../../shared/couponSignature.js';
import { currentTimestamp, hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { clientIdFromPayload, extractToken, verifyJwt } from './jwt.js';
import { dbConfigured } from './db.js';
import {
  INVOICE_ACTIONS,
  INVOICE_FIELDS,
  INFLUENCER_ADMIN_ONLY_FIELDS,
  PERMISSION_KEYS,
  TEACHER_ALL_COURSES,
  TEACHER_FEATURES,
  TEACHER_ROLE,
  canSeePayments,
  canTelesalesAction,
  filterInvoiceFields,
  hasPermission,
  influencerAdminOnlyFieldsPresent,
  isInfluencer,
  isSuperAdmin,
  isTeacher,
  normalizeEmail,
  normalizeRoleInput,
  normalizeTelesalesGrant,
  normalizeTeacherFeatures,
  normalizeTeacherScope,
  roleView,
  telesalesAccessView,
  teacherAccessView,
  teacherHasFeature,
  teacherScopeAllows,
} from './rbac.js';
import {
  DEFAULT_COMMISSION_PCT,
  DEFAULT_DISCOUNT_PCT,
  clampPercent,
  commissionAmount,
  couponRecordView,
  normalizeCouponCode,
  roundMoney,
  validateCouponCode,
  validateCouponRecord,
  normalizeAdminCouponInput,
} from './coupons.js';
import { readPricing, savePricing, setServiceGlobalEnabled, setServicePrice, setServiceVisibility, signPricingCatalog } from './pricing.js';
import { paymentEmailSecurityStatus } from '../../billing-worker/src/payment-core.js';
import { classifyServiceExpiry, serviceStateKey } from '../../shared/serviceAccess.js';
import {
  ADMIN_COUPONS_INDEX_KEY,
  BILLING_SETTINGS_KV_KEY,
  FREE_GRANTS_INDEX_KEY,
  deleteAdminCoupon,
  incrementCouponMirrorUsage,
  listAdminCoupons,
  listFreeGrants,
  readBillingSettings,
  readCouponMirror,
  revokeFreeGrant,
  saveBillingSettings,
  saveFreeGrant,
  validateCouponTerms,
  writeAdminCoupon,
  writeCouponMirror,
} from '../../shared/influencerCoupons.js';
import {
  buildSubscriptionsOverview,
  isValidMonthKey,
} from '../../shared/subscriptionAnalytics.js';
import {
  PAY_METHODS_KV_KEY,
  mergePayMethod,
  normalizePayMethods,
  parseImageDataUrl,
  publicPayMethods,
  qrAssetKey,
  siteAssetsBase,
} from './paymethods.js';
import { normalizeBanglaQrGuide } from '../../shared/supportGuides.js';
import {
  MFS_PROVIDERS_KV_KEY,
  mergeMfsProviders,
  normalizeMfsProviders,
  publicMfsProviders,
} from '../../shared/mfsProviders.js';
import {
  applyInvoiceAction,
  brandOwner,
  deleteRole,
  findCoupon,
  findRole,
  getTelesalesAccess,
  getTeacherAccessByEmail,
  influencerDashboard,
  listInfluencers,
  listInvoices,
  listRoles,
  listTeachers,
  listTelesales,
  redeemCoupon,
  renameCoupon,
  revokeTeacher,
  revokeTelesales,
  setCouponQuota,
  teacherBrands,
  updateCouponTerms,
  upsertInfluencer,
  upsertRole,
  upsertTeacher,
  upsertTelesales,
} from './store.js';
import {
  buildTeacherJoinClaims,
  creditQuota,
  EDTECH_STREAM_FLAG_KV_KEY,
  normalizeEdtechQuota,
  quotaView,
  readEdtechStreamEnabled,
  saveEdtechStreamEnabled,
  signTeacherJoinToken,
  teacherJoinUrl,
  TEACHER_JOIN_ROLES,
} from '../../middle-worker/src/edtech.js';
import { payoutSummaryText } from './influencer-chat-core.js';
import { diagnoseServiceHost, normalizeHostname } from '../../gateway-worker/src/registry.js';

function jsonResponse(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with,x-access-signature,x-access-ts',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

async function readJson(request) {
  try {
    const value = await request.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Never leak SQL text / driver messages to the browser.
function dbFailure(error) {
  const code = String(error?.code || '');
  if (code === 'db_not_configured') {
    return jsonError(503, 'db_not_configured', 'The accessmaintain Hyperdrive binding is not configured.');
  }
  if (code === '42P01' || code === '42703' || code === '42P10') {
    return jsonError(503, 'migration_required', 'Run worker/migrations/0004_access_maintain_roles_coupons.sql.');
  }
  if (code === 'invalid_brand_id') return jsonError(400, 'invalid_brand_id', 'Choose a valid brand.');
  if (code === 'brand_required') return jsonError(400, 'brand_required', 'Choose the brand this teacher belongs to.');
  if (code === 'invalid_email') return jsonError(400, 'invalid_email', 'Enter a valid email.');
  return jsonError(503, 'db_error', 'The database request failed.');
}

async function safeFindRole(env, email) {
  try {
    return await findRole(env, email);
  } catch {
    return null;
  }
}

// ---------- KV mirrors (Neon write first, KV mirror immediately after) ----------
//
// Daily login / permission checks read ONLY from these KV mirrors (zero hot-path
// Neon reads). Existing namespaces only: SOCIAL_AGENT_WEBSITE_SERVICE_KV holds
// the per-email mirrors, BRAND_KV holds the per-course/subject teacher index
// (the same namespace the Middle Worker already reads teacher scope from).
// Keys never contain a raw email — only a SHA-256 email hash.

async function emailHash(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function accessKv(env) {
  return env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || env?.BRAND_KV || null;
}

function brandKvForMirror(env) {
  return env?.BRAND_KV || env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
}

async function kvGetJson(kv, key) {
  if (!kv || typeof kv.get !== 'function') return null;
  try {
    const value = await kv.get(key, 'json');
    if (value && typeof value === 'object') return value;
  } catch { /* fall through to raw read */ }
  try {
    const raw = await kv.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function kvPutJson(kv, key, value) {
  if (!kv || typeof kv.put !== 'function') return false;
  try {
    await kv.put(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

async function kvDelete(kv, key) {
  if (!kv || typeof kv.delete !== 'function') return false;
  try {
    await kv.delete(key);
    return true;
  } catch {
    return false;
  }
}

function roleMirrorKey(hash) {
  return `role:access:${hash}`;
}

function telesalesMirrorKey(brandId, hash) {
  return `telesales:access:${String(brandId || '').trim()}:${hash}`;
}

function teacherMirrorKey(hash) {
  return `teacher:access:${hash}`;
}

function teacherScopeKey(brandCode, courseId, subject) {
  const part = (value) => String(value || '').trim().replace(/\s+/g, '_').slice(0, 120);
  return `teacher:scope:${part(brandCode)}:${part(courseId)}:${part(subject) || '*'}`;
}

function examReportKey(brandCode, courseId, subjectId, examId, reportId) {
  const part = (value) => String(value || '').trim().replace(/\s+/g, '_').slice(0, 120);
  return `exam_report:${part(brandCode)}:${part(courseId)}:${part(subjectId) || '*'}:${part(examId)}:${part(reportId)}`;
}

function examReportIndexKey(brandCode, courseId, subjectId) {
  const part = (value) => String(value || '').trim().replace(/\s+/g, '_').slice(0, 120);
  return `exam_reports:${part(brandCode)}:${part(courseId)}:${part(subjectId) || '*'}`;
}

function nextAccessVersion(...candidates) {
  let max = 0;
  for (const value of candidates) {
    const num = Number(value);
    if (Number.isFinite(num) && num > max) max = Math.trunc(num);
  }
  return max + 1;
}

function kvMirrorFailure(target = 'access') {
  return jsonError(
    503,
    'kv_mirror_failed',
    `The database change succeeded, but updating live ${target} access failed. Retry now.`,
    { retryable: true },
  );
}

function sameStringArray(a, b) {
  const left = [...(Array.isArray(a) ? a : [])].map(String).sort();
  const right = [...(Array.isArray(b) ? b : [])].map(String).sort();
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
}

function teacherScopeEntriesForMirror(brands = [], scope = []) {
  const keys = [];
  const cleanScope = normalizeTeacherScope(scope);
  for (const brand of Array.isArray(brands) ? brands : []) {
    const code = String(brand?.brand_unique_code || '').trim();
    if (!code) continue;
    if (!cleanScope.length) {
      keys.push({
        key: teacherScopeKey(code, '*', '*'),
        code,
        course_id: '*',
        subject: '*',
      });
      continue;
    }
    for (const entry of cleanScope) {
      if (entry.course_id === TEACHER_ALL_COURSES) {
        keys.push({
          key: teacherScopeKey(code, '*', entry.subjects[0] || '*'),
          code,
          course_id: '*',
          subject: entry.subjects[0] || '*',
        });
        continue;
      }
      if (!entry.subjects.length) {
        keys.push({
          key: teacherScopeKey(code, entry.course_id, '*'),
          code,
          course_id: entry.course_id,
          subject: '*',
        });
      } else {
        for (const subject of entry.subjects) {
          keys.push({
            key: teacherScopeKey(code, entry.course_id, subject),
            code,
            course_id: entry.course_id,
            subject,
          });
        }
      }
    }
  }
  return keys;
}

// ---------- Platform role KV mirror (`role:access:{email_hash}`) ----------

async function readRoleMirrorRaw(env, email) {
  const hash = await emailHash(email);
  if (!hash) return null;
  return kvGetJson(accessKv(env), roleMirrorKey(hash));
}

async function writeRoleMirror(env, row, { statusOverride = '', grantedByEmail = '' } = {}) {
  const email = normalizeEmail(row?.email);
  if (!email) return { ok: false, access_version: 0, role: null };
  const hash = await emailHash(email);
  if (!hash) return { ok: false, access_version: 0, role: null };
  const prev = await kvGetJson(accessKv(env), roleMirrorKey(hash));
  const version = nextAccessVersion(prev?.access_version, row?.access_version);
  const now = new Date().toISOString();
  const baseView = roleView({
    ...row,
    email,
    status: statusOverride || row?.status || 'active',
    granted_by_email: grantedByEmail || row?.granted_by_email || '',
    updated_at: now,
    access_version: version,
  });
  if (!baseView) return { ok: false, access_version: 0, role: null };
  const mirror = {
    ...baseView,
    access_version: version,
    updated_at: now,
    mirrored_at: now,
  };
  const ok = await kvPutJson(accessKv(env), roleMirrorKey(hash), mirror);
  return { ok, access_version: version, role: mirror };
}

async function revokeRoleMirror(env, email, { role = '', grantedByEmail = '' } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, access_version: 0, role: null };
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, role: null };
  const prev = await kvGetJson(accessKv(env), roleMirrorKey(hash));
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    email: normalized,
    role: role || prev?.role || null,
    status: 'revoked',
    permissions: [],
    granted_by_email: normalizeEmail(grantedByEmail || prev?.granted_by_email || ''),
    access_version: version,
    created_at: prev?.created_at || '',
    updated_at: now,
    mirrored_at: now,
    revoked_at: now,
  };
  const ok = await kvPutJson(accessKv(env), roleMirrorKey(hash), mirror);
  return { ok, access_version: version, role: mirror };
}

async function ensureRoleMirror(env, row) {
  const view = roleView(row);
  if (!view) return { ok: true, skipped: true };
  const prev = await readRoleMirrorRaw(env, view.email);
  const matches = prev
    && prev.role === view.role
    && prev.status === view.status
    && sameStringArray(prev.permissions, view.permissions);
  if (matches) return { ok: true, access_version: Number(prev.access_version) || 1, role: prev };
  return writeRoleMirror(env, view);
}

// Writes a persistent "no role" sentinel when Neon confirms an email has no
// platform role yet, so repeat /api/access/me calls stay KV-only.
async function writeNoRoleSentinel(env, email, { status = 'none', grantedByEmail = '' } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, access_version: 0, role: null };
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, role: null };
  const prev = await kvGetJson(accessKv(env), roleMirrorKey(hash));
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    email: normalized,
    role: null,
    status,
    permissions: [],
    granted_by_email: normalizeEmail(grantedByEmail || prev?.granted_by_email || ''),
    access_version: version,
    created_at: prev?.created_at || '',
    updated_at: now,
    mirrored_at: now,
    ...(status === 'revoked' ? { revoked_at: now } : {}),
  };
  const ok = await kvPutJson(accessKv(env), roleMirrorKey(hash), mirror);
  return { ok, access_version: version, role: mirror };
}

// One-time cold-miss backfill for missing `role:access:{email_hash}` keys ONLY.
// Never hits Neon if ANY KV record exists (active, revoked tombstone, or none).
async function readOrBackfillRoleMirror(env, email, { checkTeacherMembership = false } = {}) {
  const existing = await readRoleMirrorRaw(env, email);
  if (existing) {
    return { mirror: existing, source: 'kv', error: null };
  }
  const normalized = normalizeEmail(email);
  if (!normalized) return { mirror: null, source: 'kv', error: null };

  // Avoid hitting Neon if a revoked teacher mirror already exists.
  const existingTeacher = checkTeacherMembership ? await readTeacherMirrorRaw(env, normalized) : null;
  if (existingTeacher && existingTeacher.role === TEACHER_ROLE) {
    return { mirror: null, teacherMirror: existingTeacher, source: 'kv', error: null };
  }

  let row;
  try {
    row = await findRole(env, normalized);
  } catch (err) {
    return { mirror: null, source: 'error', error: err };
  }
  if (row) {
    if (String(row.status || '').toLowerCase() === 'revoked') {
      const tombstoned = await revokeRoleMirror(env, normalized, {
        role: row.role || '',
        grantedByEmail: row.granted_by_email || '',
      });
      return { mirror: tombstoned.role, source: 'neon_backfill', error: null };
    }
    const mirrored = await writeRoleMirror(env, row);
    return { mirror: mirrored.role || { ...row, access_version: mirrored.access_version || 1 }, source: 'neon_backfill', error: null };
  }

  if (checkTeacherMembership) {
    try {
      const teacherAccess = await getTeacherAccessByEmail(env, normalized);
      if (teacherAccess?.brands?.length) {
        const tm = await writeTeacherMirror(env, {
          email: normalized,
          brands: teacherAccess.brands,
          scope: teacherAccess.scope,
          features: teacherAccess.features,
        });
        const rm = await writeRoleMirror(env, {
          email: normalized,
          role: TEACHER_ROLE,
          status: 'active',
          permissions: [],
        });
        return { mirror: rm.role, teacherMirror: tm.mirror, source: 'neon_backfill', error: null };
      }
    } catch (err) {
      return { mirror: null, source: 'error', error: err };
    }
  }

  const sentinel = await writeNoRoleSentinel(env, normalized, { status: 'none' });
  return { mirror: sentinel.role, source: 'neon_backfill', error: null };
}

async function writeNoTelesalesSentinel(env, brandId, email, { clientId = '' } = {}) {
  const normalized = normalizeEmail(email);
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, mirror: null };
  const key = telesalesMirrorKey(brandId, hash);
  const prev = await kvGetJson(accessKv(env), key);
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    id: '',
    brand_id: String(brandId || '').trim(),
    client_id: String(clientId || prev?.client_id || '').trim(),
    member_email: normalized,
    page_access: 'none',
    allowed_fields: [],
    allowed_actions: [],
    capabilities: [],
    call_log: false,
    status: 'none',
    granted_by_email: '',
    access_version: version,
    updated_at: now,
    mirrored_at: now,
  };
  const ok = await kvPutJson(accessKv(env), key, mirror);
  return { ok, access_version: version, mirror };
}

async function writeNoTeacherSentinel(env, email) {
  const normalized = normalizeEmail(email);
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, mirror: null };
  const key = teacherMirrorKey(hash);
  const prev = await kvGetJson(accessKv(env), key);
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    email: normalized,
    role: TEACHER_ROLE,
    status: 'none',
    brands: [],
    scope: [],
    features: [],
    access_version: version,
    updated_at: now,
    mirrored_at: now,
  };
  const ok = await kvPutJson(accessKv(env), key, mirror);
  return { ok, access_version: version, mirror };
}

// ---------- TeleSales KV mirror (`telesales:access:{brand_id}:{email_hash}`) ----------

async function readTelesalesMirrorRaw(env, brandId, email) {
  const hash = await emailHash(email);
  if (!hash) return null;
  return kvGetJson(accessKv(env), telesalesMirrorKey(brandId, hash));
}

async function writeTelesalesMirror(env, access, { clientId = '' } = {}) {
  if (!access || access.status === 'revoked') return { ok: false, access_version: 0, access: null };
  const hash = await emailHash(access.member_email);
  if (!hash) return { ok: false, access_version: 0, access: null };
  const key = telesalesMirrorKey(access.brand_id, hash);
  const prev = await kvGetJson(accessKv(env), key);
  const version = nextAccessVersion(prev?.access_version, access.access_version);
  const now = new Date().toISOString();
  const cleanView = telesalesAccessView({
    ...access,
    updated_at: now,
    access_version: version,
  });
  const resolvedClientId = String(clientId || access.client_id || prev?.client_id || '').trim();
  const mirror = {
    ...cleanView,
    client_id: resolvedClientId,
    access_version: version,
    updated_at: now,
    mirrored_at: now,
  };
  const ok = await kvPutJson(accessKv(env), key, mirror);
  return { ok, access_version: version, access: cleanView, mirror };
}

async function revokeTelesalesMirror(env, brandId, email, { clientId = '', grantedByEmail = '' } = {}) {
  const normalized = normalizeEmail(email);
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, access: null };
  const key = telesalesMirrorKey(brandId, hash);
  const prev = await kvGetJson(accessKv(env), key);
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    id: prev?.id || '',
    brand_id: String(brandId || '').trim(),
    client_id: String(clientId || prev?.client_id || '').trim(),
    member_email: normalized,
    page_access: 'none',
    allowed_fields: [],
    allowed_actions: [],
    capabilities: [],
    call_log: false,
    status: 'revoked',
    granted_by_email: normalizeEmail(grantedByEmail || prev?.granted_by_email || ''),
    access_version: version,
    updated_at: now,
    mirrored_at: now,
    revoked_at: now,
  };
  const ok = await kvPutJson(accessKv(env), key, mirror);
  return { ok, access_version: version, access: telesalesAccessView(mirror), mirror };
}

async function ensureTelesalesMirror(env, access, { clientId = '' } = {}) {
  const view = telesalesAccessView(access);
  if (!view || !view.member_email || !view.brand_id) return { ok: true, skipped: true };
  if (view.status === 'revoked') {
    const prev = await readTelesalesMirrorRaw(env, view.brand_id, view.member_email);
    if (prev && prev.status === 'revoked') return { ok: true, access_version: Number(prev.access_version) || 1 };
    return revokeTelesalesMirror(env, view.brand_id, view.member_email, { clientId });
  }
  const prev = await readTelesalesMirrorRaw(env, view.brand_id, view.member_email);
  const resolvedClientId = String(clientId || access.client_id || '').trim();
  const matches = prev
    && prev.status === view.status
    && prev.page_access === view.page_access
    && prev.call_log === view.call_log
    && (!resolvedClientId || prev.client_id === resolvedClientId)
    && sameStringArray(prev.allowed_fields, view.allowed_fields)
    && sameStringArray(prev.allowed_actions, view.allowed_actions)
    && sameStringArray(prev.capabilities, view.capabilities);
  if (matches) return { ok: true, access_version: Number(prev.access_version) || 1, access: telesalesAccessView(prev) };
  return writeTelesalesMirror(env, view, { clientId: resolvedClientId });
}

async function readTelesalesMirror(env, brandId, email) {
  const mirror = await readTelesalesMirrorRaw(env, brandId, email);
  if (!mirror || mirror.status !== 'active') return null;
  return telesalesAccessView(mirror);
}

// ---------- Teacher KV mirror (`teacher:access:{email_hash}` + `BRAND_KV` scope index) ----------

async function readTeacherMirrorRaw(env, email) {
  const hash = await emailHash(email);
  if (!hash) return null;
  return kvGetJson(accessKv(env), teacherMirrorKey(hash));
}

async function readTeacherMirror(env, email) {
  const mirror = await readTeacherMirrorRaw(env, email);
  if (!mirror || mirror.role !== TEACHER_ROLE || mirror.status !== 'active') return null;
  return mirror;
}

// Writes `teacher:access:{email_hash}` plus one `teacher:scope:{brand}:{course}:{subject}`
// index entry per granted course/subject. Removes stale scope entries and fails closed.
async function writeTeacherMirror(env, { email, brands = [], scope = [], features = [] } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, access_version: 0, mirror: null };
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, mirror: null };
  const kv = accessKv(env);
  const brandKv = brandKvForMirror(env);
  const prev = await kvGetJson(kv, teacherMirrorKey(hash));
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const cleanBrands = (Array.isArray(brands) ? brands : []).map((row) => ({
    brand_id: row.brand_id || '',
    brand_unique_code: row.brand_unique_code || '',
    brand_name: row.brand_name || '',
  }));
  const cleanScope = normalizeTeacherScope(scope);
  const cleanFeatures = normalizeTeacherFeatures(features);
  const mirror = {
    email: normalized,
    role: TEACHER_ROLE,
    status: 'active',
    brands: cleanBrands,
    scope: cleanScope,
    features: cleanFeatures,
    access_version: version,
    updated_at: now,
    mirrored_at: now,
  };
  const ok = await kvPutJson(kv, teacherMirrorKey(hash), mirror);
  if (!ok) return { ok: false, access_version: version, mirror: null };

  const prevEntries = prev && Array.isArray(prev.brands)
    ? teacherScopeEntriesForMirror(prev.brands, prev.scope || [])
    : [];
  const nextEntries = teacherScopeEntriesForMirror(cleanBrands, cleanScope);
  const nextKeySet = new Set(nextEntries.map((entry) => entry.key));

  for (const entry of nextEntries) {
    const scopeOk = await kvPutJson(brandKv, entry.key, {
      brand_unique_code: entry.code,
      course_id: entry.course_id,
      subject: entry.subject,
      teacher_email: normalized,
      scope: cleanScope,
      features: cleanFeatures,
      status: 'active',
      access_version: version,
      updated_at: now,
    });
    if (!scopeOk) return { ok: false, access_version: version, mirror: null };
  }
  for (const old of prevEntries) {
    if (nextKeySet.has(old.key)) continue;
    const existing = await kvGetJson(brandKv, old.key);
    if (existing && normalizeEmail(existing.teacher_email) === normalized) {
      await kvDelete(brandKv, old.key);
    }
  }
  return { ok: true, access_version: version, mirror };
}

async function revokeTeacherMirror(env, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, access_version: 0, mirror: null };
  const hash = await emailHash(normalized);
  if (!hash) return { ok: false, access_version: 0, mirror: null };
  const kv = accessKv(env);
  const brandKv = brandKvForMirror(env);
  const prev = await kvGetJson(kv, teacherMirrorKey(hash));
  const version = nextAccessVersion(prev?.access_version);
  const now = new Date().toISOString();
  const mirror = {
    email: normalized,
    role: TEACHER_ROLE,
    status: 'revoked',
    brands: [],
    scope: [],
    features: [],
    access_version: version,
    updated_at: now,
    mirrored_at: now,
    revoked_at: now,
  };
  const ok = await kvPutJson(kv, teacherMirrorKey(hash), mirror);
  if (!ok) return { ok: false, access_version: version, mirror: null };
  const prevEntries = prev && Array.isArray(prev.brands)
    ? teacherScopeEntriesForMirror(prev.brands, prev.scope || [])
    : [];
  for (const old of prevEntries) {
    const existing = await kvGetJson(brandKv, old.key);
    if (existing && normalizeEmail(existing.teacher_email) === normalized) {
      await kvDelete(brandKv, old.key);
    }
  }
  return { ok: true, access_version: version, mirror };
}

async function ensureTeacherMirror(env, { email, brands = [], scope = [], features = [] } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: true, skipped: true };
  const prev = await readTeacherMirrorRaw(env, normalized);
  const nextBrands = (Array.isArray(brands) ? brands : []).map((b) => String(b?.brand_id || '')).sort();
  const prevBrands = (Array.isArray(prev?.brands) ? prev.brands : []).map((b) => String(b?.brand_id || '')).sort();
  const nextScope = JSON.stringify(normalizeTeacherScope(scope));
  const prevScope = JSON.stringify(normalizeTeacherScope(prev?.scope));
  const nextFeatures = normalizeTeacherFeatures(features);
  const prevFeatures = normalizeTeacherFeatures(prev?.features);
  if (
    prev
    && prev.role === TEACHER_ROLE
    && prev.status === 'active'
    && sameStringArray(prevBrands, nextBrands)
    && prevScope === nextScope
    && sameStringArray(prevFeatures, nextFeatures)
  ) {
    return { ok: true, access_version: Number(prev.access_version) || 1, mirror: prev };
  }
  return writeTeacherMirror(env, { email: normalized, brands, scope, features });
}

// Teachers assigned to one exact course + subject (KV index only, zero Neon).
async function teachersForCourseSubject(env, brandCode, courseId, subjectId) {
  const brandKv = brandKvForMirror(env);
  if (!brandKv || typeof brandKv.get !== 'function') return [];
  const candidates = [
    teacherScopeKey(brandCode, courseId, subjectId),
    teacherScopeKey(brandCode, courseId, '*'),
    teacherScopeKey(brandCode, '*', subjectId),
    teacherScopeKey(brandCode, '*', '*'),
  ];
  const emails = new Set();
  for (const key of [...new Set(candidates)]) {
    const hit = await kvGetJson(brandKv, key);
    if (hit && hit.status === 'revoked') continue;
    const email = normalizeEmail(hit?.teacher_email || '');
    if (email) emails.add(email);
  }
  return [...emails];
}

async function readExamReportIndex(env, brandCode, courseId, subjectId) {
  const kv = brandKvForMirror(env);
  const doc = await kvGetJson(kv, examReportIndexKey(brandCode, courseId, subjectId));
  return Array.isArray(doc?.reports) ? doc.reports : [];
}

async function saveExamReport(env, report) {
  const kv = brandKvForMirror(env);
  if (!kv) return false;
  const key = examReportKey(report.brand_code, report.course_id, report.subject_id, report.exam_id, report.report_id);
  const indexKey = examReportIndexKey(report.brand_code, report.course_id, report.subject_id);
  const current = await readExamReportIndex(env, report.brand_code, report.course_id, report.subject_id);
  const next = [...current.filter((entry) => entry.report_id !== report.report_id), report].slice(-500);
  const stored = await kvPutJson(kv, key, report);
  const indexed = await kvPutJson(kv, indexKey, { reports: next, updated_at: new Date().toISOString() });
  return stored && indexed;
}

async function requireSession(request, env) {
  const token = extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  if (!env.JWT_Secret) return { error: jsonError(503, 'auth_not_configured', 'JWT_Secret is not configured.') };
  const payload = await verifyJwt(token, env.JWT_Secret);
  if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
  return { email: normalizeEmail(payload.sub), clientId: clientIdFromPayload(payload), payload };
}

async function requireAnyPermission(request, env, keys) {
  const session = await requireSession(request, env);
  if (session.error) return session;
  const role = await findRole(env, session.email);
  if (!role) return { error: jsonError(403, 'role_required', 'No platform role is assigned to this email.') };
  const allowed = keys.some((key) => hasPermission(role, key));
  if (!allowed) {
    return { error: jsonError(403, 'permission_denied', 'Your role does not include this permission.', { permission: keys }) };
  }
  return { ...session, role };
}

function requirePermission(request, env, key) {
  return requireAnyPermission(request, env, [key]);
}

async function requireSuperAdmin(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session;
  const role = await findRole(env, session.email);
  if (!role || !isSuperAdmin(role)) {
    return { error: jsonError(403, 'super_admin_required', 'Only a Super Admin can use this tool.') };
  }
  return { ...session, role };
}

// Brand access: the brand owner (Neon `brands.user_id` -> `profiles.email`) or a
// platform Super Admin. A TeleSales member is only accepted when `allowMember`,
// and `denyTeacher` blocks the money paths for a teacher even if a TeleSales row
// exists for the same email.
async function authorizeBrand(request, env, brandId, { allowMember = false, denyTeacher = false } = {}) {
  const session = await requireSession(request, env);
  if (session.error) return session;
  if (!brandId) return { error: jsonError(400, 'invalid_brand_id', 'Choose a valid brand.') };

  if (allowMember) {
    // KV-first for TeleSales & Teacher member self-access.
    // Existing KV records (active, revoked tombstone, or none sentinel) NEVER fall back to Neon.
    // Only completely missing keys (`null`) perform a one-time Neon read and backfill KV.
    const [initialRoleMirror, teacherMirror, initialTelesalesMirror] = await Promise.all([
      readRoleMirrorRaw(env, session.email),
      readTeacherMirrorRaw(env, session.email),
      readTelesalesMirrorRaw(env, brandId, session.email),
    ]);

    let roleMirror = initialRoleMirror;
    if (!roleMirror) {
      const resolved = await readOrBackfillRoleMirror(env, session.email);
      if (resolved.mirror) roleMirror = resolved.mirror;
    }

    const activeRole = roleMirror && roleMirror.status === 'active' ? roleView(roleMirror) : null;
    const isActiveTeacherKv = isTeacher(activeRole)
      || (teacherMirror && teacherMirror.role === TEACHER_ROLE && teacherMirror.status === 'active');

    if (denyTeacher && isActiveTeacherKv && !isSuperAdmin(activeRole)) {
      return {
        error: jsonError(403, 'teacher_payment_denied', 'A teacher can only access live classes and the syllabus.'),
      };
    }

    let telesalesMirror = initialTelesalesMirror;
    if (!telesalesMirror && !isSuperAdmin(activeRole)) {
      // Cold-miss backfill for missing `telesales:access:{brand_id}:{email_hash}` only.
      try {
        const owner = await brandOwner(env, brandId);
        if (owner && normalizeEmail(owner.email) === session.email) {
          return { ...session, owner, isOwner: true, role: activeRole };
        }
        const dbGrant = await getTelesalesAccess(env, brandId, session.email);
        if (dbGrant) {
          if (String(dbGrant.status || '').toLowerCase() === 'active') {
            const backfilled = await writeTelesalesMirror(env, dbGrant, { clientId: owner?.client_id || '' });
            telesalesMirror = backfilled.mirror || { ...dbGrant, client_id: owner?.client_id || '', access_version: backfilled.access_version || 1 };
          } else {
            const tombstoned = await revokeTelesalesMirror(env, brandId, session.email, {
              clientId: owner?.client_id || '',
              grantedByEmail: dbGrant.granted_by_email || '',
            });
            telesalesMirror = tombstoned.mirror || { ...dbGrant, status: 'revoked', access_version: tombstoned.access_version || 1 };
          }
        } else {
          const sentinel = await writeNoTelesalesSentinel(env, brandId, session.email, { clientId: owner?.client_id || '' });
          telesalesMirror = sentinel.mirror;
        }
      } catch {
        // On transient Neon error, never write a sentinel; fail closed.
        return {
          error: jsonError(403, 'permission_denied', 'Your TeleSales access is no longer active.', {
            revoked: false,
            access_version: 0,
          }),
        };
      }
    }

    if (telesalesMirror && telesalesMirror.status !== 'none') {
      if (telesalesMirror.status === 'active') {
        const cleanAccess = telesalesAccessView(telesalesMirror);
        return {
          ...session,
          owner: {
            brand_id: brandId,
            client_id: String(telesalesMirror.client_id || ''),
            email: normalizeEmail(telesalesMirror.granted_by_email || ''),
          },
          isOwner: false,
          role: activeRole,
          access: cleanAccess,
          access_version: Number(telesalesMirror.access_version) || 1,
          fromKv: Boolean(initialTelesalesMirror),
        };
      }
      return {
        error: jsonError(403, 'permission_denied', 'Your TeleSales access is no longer active.', {
          revoked: telesalesMirror.status === 'revoked',
          access_version: Number(telesalesMirror.access_version) || 0,
        }),
      };
    }

    if (isSuperAdmin(activeRole)) {
      const owner = await brandOwner(env, brandId);
      if (!owner) return { error: jsonError(404, 'brand_not_found', 'This brand does not exist.') };
      return {
        ...session,
        owner,
        isOwner: normalizeEmail(owner.email) === session.email,
        role: activeRole,
        access_version: Number(roleMirror?.access_version) || 1,
      };
    }

    // If `telesalesMirror` is a `none` sentinel, check brand owner only when not explicitly revoked.
    const owner = await brandOwner(env, brandId);
    if (owner && normalizeEmail(owner.email) === session.email) {
      return { ...session, owner, isOwner: true, role: activeRole };
    }
    return {
      error: jsonError(403, 'permission_denied', 'Your TeleSales access is no longer active.', {
        revoked: false,
        access_version: 0,
      }),
    };
  }

  // Management routes remain authoritative against Neon (owner / super_admin).
  const owner = await brandOwner(env, brandId);
  if (!owner) return { error: jsonError(404, 'brand_not_found', 'This brand does not exist.') };
  const role = await safeFindRole(env, session.email);
  const isOwner = normalizeEmail(owner.email) === session.email;
  if (isOwner || isSuperAdmin(role)) {
    return { ...session, owner, isOwner, role };
  }
  if (denyTeacher && isTeacher(role)) {
    return {
      error: jsonError(403, 'teacher_payment_denied', 'A teacher can only access live classes and the syllabus.'),
    };
  }
  return { error: jsonError(403, 'permission_denied', 'You do not have access to this brand.') };
}

const ALL_FIELDS = [...INVOICE_FIELDS];
const ALL_ACTIONS = [...INVOICE_ACTIONS];

function ownerAccessView(brandId, email) {
  return {
    id: '',
    brand_id: brandId,
    member_email: email,
    page_access: 'edit',
    allowed_fields: ALL_FIELDS,
    allowed_actions: ALL_ACTIONS,
    capabilities: ['call_log', ...ALL_ACTIONS],
    call_log: true,
    status: 'active',
    granted_by_email: email,
    updated_at: '',
  };
}


// ---------- session / platform roles ----------

async function handleMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  // KV-first: any existing KV record (active, revoked tombstone, or none sentinel)
  // returns immediately with zero Neon queries. Only a completely missing key
  // triggers a one-time Neon read and immediate KV backfill.
  const resolved = await readOrBackfillRoleMirror(env, session.email, { checkTeacherMembership: true });
  const roleMirror = resolved.mirror;
  const source = resolved.source === 'neon_backfill' ? 'neon_backfill' : 'kv';
  if (roleMirror) {
    const version = Number(roleMirror.access_version) || 0;
    if (roleMirror.status === 'active' && roleMirror.role) {
      const view = roleView({ ...roleMirror, access_version: version || 1 });
      return jsonResponse({
        ok: true,
        email: session.email,
        client_id: session.clientId,
        role: view,
        permissions: view ? view.permissions : [],
        permission_keys: PERMISSION_KEYS,
        access_version: version || 1,
        revoked: false,
        source,
      });
    }
    return jsonResponse({
      ok: true,
      email: session.email,
      client_id: session.clientId,
      role: null,
      permissions: [],
      permission_keys: PERMISSION_KEYS,
      access_version: version,
      revoked: roleMirror.status === 'revoked',
      source,
    });
  }
  const teacherMirror = resolved.teacherMirror || await readTeacherMirrorRaw(env, session.email);
  if (teacherMirror && teacherMirror.role === TEACHER_ROLE) {
    const version = Number(teacherMirror.access_version) || 0;
    if (teacherMirror.status === 'active') {
      const view = roleView({
        email: session.email,
        role: TEACHER_ROLE,
        status: 'active',
        permissions: [],
        updated_at: teacherMirror.updated_at || '',
        access_version: version || 1,
      });
      return jsonResponse({
        ok: true,
        email: session.email,
        client_id: session.clientId,
        role: view,
        permissions: [],
        permission_keys: PERMISSION_KEYS,
        access_version: version || 1,
        revoked: false,
        source,
      });
    }
    return jsonResponse({
      ok: true,
      email: session.email,
      client_id: session.clientId,
      role: null,
      permissions: [],
      permission_keys: PERMISSION_KEYS,
      access_version: version,
      revoked: teacherMirror.status === 'revoked',
      source,
    });
  }
  return jsonResponse({
    ok: true,
    email: session.email,
    client_id: session.clientId,
    role: null,
    permissions: [],
    permission_keys: PERMISSION_KEYS,
    access_version: 0,
    revoked: false,
    source,
  });
}

async function handleListRoles(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const rows = await listRoles(env);
  for (const row of rows) {
    const synced = await ensureRoleMirror(env, row);
    if (!synced.ok) return kvMirrorFailure('role');
  }
  return jsonResponse({
    ok: true,
    roles: rows,
    permission_keys: PERMISSION_KEYS,
  });
}

async function handleUpsertRole(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const normalized = normalizeRoleInput({
    email: body.email,
    role: body.role,
    status: body.status,
    permissions: body.permissions,
  });
  if (!normalized.ok) return jsonError(400, normalized.error, 'Choose a valid email, role and status.');
  if (normalized.value.role === 'super_admin' && !isSuperAdmin(auth.role)) {
    return jsonError(403, 'permission_denied', 'Only a Super Admin can grant the Super Admin role.');
  }
  // A teacher is always brand scoped (live class + syllabus only).
  const brandId = String(body.brand_id || '').trim();
  if (normalized.value.role === TEACHER_ROLE && !brandId) {
    return jsonError(400, 'brand_required', 'Choose the brand this teacher belongs to.');
  }
  const row = await upsertRole(env, { ...normalized.value, grantedByEmail: auth.email, brandId });
  const mirrored = await writeRoleMirror(env, row || { ...normalized.value, granted_by_email: auth.email });
  if (!mirrored.ok) return kvMirrorFailure('role');
  if (normalized.value.role === TEACHER_ROLE && normalized.value.status === 'active') {
    const current = await getTeacherAccessByEmail(env, normalized.value.email).catch(() => ({ brands: [], scope: [], features: [] }));
    const teacherSynced = await writeTeacherMirror(env, {
      email: normalized.value.email,
      brands: current.brands,
      scope: current.scope,
      features: current.features,
    });
    if (!teacherSynced.ok) return kvMirrorFailure('teacher');
  } else if (normalized.value.role === TEACHER_ROLE && normalized.value.status !== 'active') {
    const revokedTeacher = await revokeTeacherMirror(env, normalized.value.email);
    if (!revokedTeacher.ok) return kvMirrorFailure('teacher');
  }
  return jsonResponse({
    ok: true,
    role: mirrored.role,
    access_version: mirrored.access_version,
    mirror: 'kv',
  });
}

async function handleRevokeRole(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const email = normalizeEmail(body.email);
  if (!email) return jsonError(400, 'invalid_email', 'A valid email is required.');
  if (email === auth.email) return jsonError(400, 'cannot_revoke_self', 'You cannot revoke your own role.');
  const requestedRole = String(body.role || '').trim().toLowerCase();
  const removed = await deleteRole(env, email, {
    role: requestedRole,
    brandId: String(body.brand_id || '').trim(),
  });
  const revoked = await revokeRoleMirror(env, email, { role: requestedRole, grantedByEmail: auth.email });
  if (!revoked.ok) return kvMirrorFailure('role');
  if (requestedRole === TEACHER_ROLE || !requestedRole) {
    const existingTeacher = await readTeacherMirrorRaw(env, email);
    if (existingTeacher && existingTeacher.status === 'active') {
      const remaining = await getTeacherAccessByEmail(env, email).catch(() => ({ brands: [], scope: [], features: [] }));
      const teacherMirrored = remaining.brands.length
        ? await writeTeacherMirror(env, { email, ...remaining })
        : await revokeTeacherMirror(env, email);
      if (!teacherMirrored.ok) return kvMirrorFailure('teacher');
    }
  }
  return jsonResponse({
    ok: true,
    removed,
    status: 'revoked',
    access_version: revoked.access_version,
    mirror: 'kv',
  });
}

// ---------- TeleSales access (EMAIL ONLY) ----------

async function handleTelesalesList(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const members = await listTelesales(env, brandId);
  for (const member of members) {
    const synced = await ensureTelesalesMirror(env, member, { clientId: auth.owner?.client_id || auth.clientId });
    if (!synced.ok) return kvMirrorFailure('telesales');
  }
  return jsonResponse({
    ok: true,
    brand_id: brandId,
    members,
    field_keys: INVOICE_FIELDS,
    action_keys: INVOICE_ACTIONS,
  });
}

async function handleTelesalesGrant(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body.brand_id || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const memberEmail = normalizeEmail(body.member_email);
  if (!memberEmail) return jsonError(400, 'invalid_email', 'Enter the teammate account email.');
  const grant = normalizeTelesalesGrant({
    pageAccess: body.page_access || 'none',
    allowedFields: body.allowed_fields,
    allowedActions: body.allowed_actions,
    capabilities: Array.isArray(body.capabilities) ? body.capabilities : null,
    fullInvoice: body.full_invoice === true,
  });
  if (!grant.ok) return jsonError(400, grant.error, 'Select a page access level and at least one field for actions.');
  const ownerClientId = auth.owner?.client_id || auth.clientId;
  const access = await upsertTelesales(env, {
    clientId: ownerClientId,
    brandId,
    memberEmail,
    pageAccess: grant.value.page_access,
    allowedFields: grant.value.allowed_fields,
    allowedActions: grant.value.allowed_actions,
    capabilities: grant.value.capabilities,
    callLog: grant.value.call_log,
    grantedByEmail: auth.email,
  });
  // Neon first (above), then synchronous fail-closed KV mirror write.
  const mirrored = access ? await writeTelesalesMirror(env, access, { clientId: ownerClientId }) : { ok: false, access_version: 0, access: null };
  if (!mirrored.ok) return kvMirrorFailure('telesales');
  return jsonResponse({
    ok: true,
    access: mirrored.access,
    access_version: mirrored.access_version,
    mirror: 'kv',
  }, 201);
}

async function handleTelesalesRevoke(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body.brand_id || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const memberEmail = normalizeEmail(body.member_email);
  if (!memberEmail) return jsonError(400, 'invalid_email', 'A valid teammate email is required.');
  const removed = await revokeTelesales(env, brandId, memberEmail);
  const revoked = await revokeTelesalesMirror(env, brandId, memberEmail, {
    clientId: auth.owner?.client_id || auth.clientId,
    grantedByEmail: auth.email,
  });
  if (!revoked.ok) return kvMirrorFailure('telesales');
  return jsonResponse({
    ok: true,
    removed,
    status: 'revoked',
    access_version: revoked.access_version,
    mirror: 'kv',
  });
}

async function handleTelesalesMyAccess(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId, { allowMember: true, denyTeacher: true });
  if (auth.error) return auth.error;
  const access = auth.isOwner || isSuperAdmin(auth.role)
    ? ownerAccessView(brandId, auth.email)
    : telesalesAccessView(auth.access);
  const accessVersion = Number(access?.access_version || auth.access_version || 0);
  return jsonResponse({
    ok: true,
    brand_id: brandId,
    access,
    access_version: accessVersion,
    field_keys: INVOICE_FIELDS,
    action_keys: access ? access.allowed_actions : [],
    capability_keys: access ? access.capabilities : [],
  });
}

// ---------- TeleSales invoices (field filtering + 4 action buttons) ----------

async function handleTelesalesInvoices(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId, { allowMember: true, denyTeacher: true });
  if (auth.error) return auth.error;
  const limit = url.searchParams.get('limit') || 100;
  // Invoice path: the client's sharded Durable Object store first (zero Neon).
  // Neon is only read as a fallback for invoices created before the store existed.
  const clientId = auth.owner?.client_id || auth.clientId || '';
  const store = env.CHECKOUT_WORKER
    ? await proxyInvoiceStore(env, { clientId, brandId, limit })
    : { ok: false, rows: [] };
  const rows = store.ok && store.rows.length
    ? store.rows
    : await listInvoices(env, brandId, limit);
  if (auth.isOwner || isSuperAdmin(auth.role)) {
    return jsonResponse({
      ok: true,
      brand_id: brandId,
      invoices: rows,
      access: ownerAccessView(brandId, auth.email),
      action_keys: ALL_ACTIONS,
      source: store.ok && store.rows.length ? 'do_store' : 'neon',
    });
  }
  const access = auth.access;
  if (!access || (access.page_access === 'none' && !access.allowed_fields.length)) {
    return jsonError(403, 'permission_denied', 'No invoice field is granted to this email.');
  }
  return jsonResponse({
    ok: true,
    brand_id: brandId,
    invoices: rows.map((invoice) => filterInvoiceFields(invoice, access)),
    access,
    access_version: Number(access?.access_version || auth.access_version || 0),
    action_keys: access.allowed_actions,
    source: store.ok && store.rows.length ? 'do_store' : 'neon',
  });
}

async function handleTelesalesAction(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body.brand_id || '').trim();
  const actionKey = String(body.action || body.action_key || '').trim().toLowerCase();
  const invoiceId = String(body.invoice_id || '').trim();
  if (!invoiceId) return jsonError(400, 'missing_invoice', 'invoice_id is required.');
  const auth = await authorizeBrand(request, env, brandId, { allowMember: true, denyTeacher: true });
  if (auth.error) return auth.error;
  if (!auth.isOwner && !isSuperAdmin(auth.role) && !canTelesalesAction(auth.access, actionKey)) {
    return jsonError(403, 'permission_denied', 'This invoice action is not granted to you.', { action: actionKey });
  }
  const result = await applyInvoiceAction(env, {
    brandId,
    invoiceId,
    actionKey,
    memberEmail: auth.email,
    actionNote: String(body.note || '').slice(0, 500),
    trxId: String(body.trx_id || '').slice(0, 80),
  });
  if (!result.ok) {
    const status = result.error === 'invoice_not_found'
      ? 404
      : (['invoice_closed', 'already_paid', 'not_full_cod'].includes(result.error) ? 409 : 400);
    return jsonError(status, result.error, 'The invoice action could not be applied.');
  }
  return jsonResponse({ ok: true, result });
}

// ---------- TeleSales call history (client's permanent DO) ----------

async function proxyCallLogs(env, { method, clientId, brandId, invoiceNo, body = null }) {
  const secret = env.HMAC_SECRET;
  if (!secret) return { ok: false, status: 503, error: 'hmac_secret_not_configured', data: {} };
  if (!clientId) return { ok: false, status: 400, error: 'missing_client_id', data: {} };
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(
    secret,
    `telesales-calls|${method}|${clientId}|${brandId}|${invoiceNo}|${ts}`,
  );
  const query = new URLSearchParams({ client_id: clientId, brand_id: brandId, invoice_no: invoiceNo }).toString();
  const target = `https://checkoutworker/internal/telesales/call-logs${method === 'GET' ? `?${query}` : ''}`;
  const headers = {
    'content-type': 'application/json',
    'x-access-signature': signature,
    'x-access-ts': ts,
  };
  const init = method === 'GET'
    ? { method, headers }
    : {
      method,
      headers,
      body: JSON.stringify({ ...body, client_id: clientId, brand_id: brandId, invoice_no: invoiceNo }),
    };
  try {
    const request = new Request(target, init);
    const response = env.CHECKOUT_WORKER && typeof env.CHECKOUT_WORKER.fetch === 'function'
      ? await env.CHECKOUT_WORKER.fetch(request)
      : await fetch(`https://checkout.socialagent.site/internal/telesales/call-logs${method === 'GET' ? `?${query}` : ''}`, init);
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data.ok === true, status: response.status, error: data.error || '', data };
  } catch {
    return { ok: false, status: 502, error: 'call_log_unavailable', data: {} };
  }
}

// Invoice store proxy (checkoutworker `/internal/store/invoice`). The TeleSales
// invoice panel therefore reads the client's sharded Durable Objects, not Neon.
async function proxyInvoiceStore(env, { clientId, brandId, limit = 100 }) {
  const secret = env.HMAC_SECRET;
  if (!secret) return { ok: false, status: 503, error: 'hmac_secret_not_configured', rows: [] };
  if (!clientId) return { ok: false, status: 400, error: 'missing_client_id', rows: [] };
  const ts = currentTimestamp();
  const signature = await hmacSha256Hex(secret, `store|GET|${clientId}|invoice|${ts}`);
  const query = new URLSearchParams({
    client_id: clientId,
    brand_id: brandId,
    limit: String(Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 500)),
  }).toString();
  const target = `https://checkoutworker/internal/store/invoice?${query}`;
  const headers = { 'x-access-signature': signature, 'x-access-ts': ts };
  try {
    const request = new Request(target, { method: 'GET', headers });
    const response = env.CHECKOUT_WORKER && typeof env.CHECKOUT_WORKER.fetch === 'function'
      ? await env.CHECKOUT_WORKER.fetch(request)
      : await fetch(`https://checkout.socialagent.site/internal/store/invoice?${query}`, { headers });
    const data = await response.json().catch(() => ({}));
    return {
      ok: response.ok && data.ok === true,
      status: response.status,
      error: data.error || '',
      rows: Array.isArray(data.records) ? data.records : [],
      manifest: data.manifest || null,
    };
  } catch {
    return { ok: false, status: 502, error: 'store_unavailable', rows: [] };
  }
}

async function handleTelesalesCallLogs(request, env) {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const body = method === 'POST' ? await readJson(request) : null;
  if (method === 'POST' && !body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body?.brand_id || url.searchParams.get('brand_id') || '').trim();
  const invoiceNo = String(body?.invoice_no || url.searchParams.get('invoice_no') || '').trim();
  if (!invoiceNo) return jsonError(400, 'missing_invoice', 'invoice_no is required.');
  const auth = await authorizeBrand(request, env, brandId, { allowMember: true, denyTeacher: true });
  if (auth.error) return auth.error;
  const memberAccess = auth.isOwner || isSuperAdmin(auth.role) ? ownerAccessView(brandId, auth.email) : auth.access;
  if (!memberAccess || (!canTelesalesAction(memberAccess, 'call_log') && memberAccess.page_access === 'none' && !memberAccess.allowed_fields.length)) {
    return jsonError(403, 'permission_denied', 'No invoice field is granted to this email.');
  }
  const clientId = auth.owner?.client_id || '';
  if (method === 'GET') {
    const result = await proxyCallLogs(env, { method: 'GET', clientId, brandId, invoiceNo });
    if (!result.ok) return jsonError(result.status || 502, result.error || 'call_log_unavailable', 'The call history could not be loaded.');
    return jsonResponse({ ok: true, logs: Array.isArray(result.data.logs) ? result.data.logs : [] });
  }
  const result = await proxyCallLogs(env, {
    method: 'POST',
    clientId,
    brandId,
    invoiceNo,
    body: {
      call_status: String(body.call_status || 'called').slice(0, 40),
      called_phone: String(body.called_phone || '').slice(0, 32),
      call_note: String(body.call_note || '').slice(0, 1000),
      follow_up_at: String(body.follow_up_at || '').slice(0, 40),
      called_at: String(body.called_at || '').slice(0, 40),
      member_email: auth.email,
      member_name: String(body.member_name || auth.email).slice(0, 120),
    },
  });
  if (!result.ok) return jsonError(result.status || 502, result.error || 'call_log_unavailable', 'The call history could not be saved.');
  return jsonResponse({ ok: true, log: result.data.log || null }, 201);
}

// ---------- platform pricing (PDF prices + visibility ON/OFF) ----------

async function handlePricingGet(request, env) {
  const auth = await requireAnyPermission(request, env, ['pricing.edit', 'pricing.visibility']);
  if (auth.error) return auth.error;
  const { pricing, source } = await readPricing(env);
  const signature = await signPricingCatalog(pricing, env.HMAC_SECRET);
  return jsonResponse({
    ok: true,
    source,
    pricing,
    pricing_signature: signature,
    permission_keys: PERMISSION_KEYS,
  });
}

async function handlePricingUpdate(request, env) {
  const auth = await requirePermission(request, env, 'pricing.edit');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const { pricing } = await readPricing(env);
  const result = setServicePrice(pricing, body.service_id, body.price, body.price_usd);
  if (!result.ok) return jsonError(400, result.error, 'This service does not exist.');
  const saved = await savePricing(env, result.pricing, env.HMAC_SECRET);
  if (!saved.ok) return jsonError(503, saved.error, 'The pricing catalogue could not be saved.');
  return jsonResponse({ ok: true, pricing: saved.pricing, pricing_signature: saved.pricing.pricing_signature });
}

async function handlePricingVisibility(request, env) {
  const auth = await requirePermission(request, env, 'pricing.visibility');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const { pricing } = await readPricing(env);
  const result = setServiceVisibility(pricing, body.service_id, body.visible);
  if (!result.ok) return jsonError(400, result.error, 'This service does not exist.');
  const saved = await savePricing(env, result.pricing, env.HMAC_SECRET);
  if (!saved.ok) return jsonError(503, saved.error, 'The pricing catalogue could not be saved.');
  return jsonResponse({ ok: true, pricing: saved.pricing, pricing_signature: saved.pricing.pricing_signature });
}

// Logical Global Service ON/OFF (strictly separate from `visible` and per-brand grants).
async function handlePricingToggle(request, env) {
  const auth = await requirePermission(request, env, 'pricing.edit');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const { pricing } = await readPricing(env);
  const enabled = body.global_enabled !== undefined ? body.global_enabled !== false : body.enabled !== false;
  const result = setServiceGlobalEnabled(pricing, body.service_id, enabled);
  if (!result.ok) return jsonError(400, result.error, 'This service does not exist.');
  const saved = await savePricing(env, result.pricing, env.HMAC_SECRET);
  if (!saved.ok) return jsonError(503, saved.error, 'The pricing catalogue could not be saved.');
  return jsonResponse({
    ok: true,
    service_id: String(body.service_id || '').trim().toLowerCase(),
    global_enabled: enabled,
    pricing: saved.pricing,
    pricing_signature: saved.pricing.pricing_signature,
  });
}

// Safe read-only Payment Email Security Status badge (booleans/modes ONLY, zero secrets/raw emails).
async function handleAdminPaymentEmailStatus(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  if (env?.BILLING_WORKER && typeof env.BILLING_WORKER.fetch === 'function') {
    try {
      const res = await env.BILLING_WORKER.fetch(new Request('https://billingworker/internal/payment-email-status', { method: 'GET' }));
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        return jsonResponse({
          ok: true,
          admin_payment_test_email_active: Boolean(data.admin_payment_test_email_active),
          admin_payment_test_email_mode: data.admin_payment_test_email_active ? 'active' : 'off',
          require_email_auth: Boolean(data.require_email_auth),
          require_email_auth_mode: data.require_email_auth ? 'enabled' : 'disabled',
        });
      }
    } catch {
      // Fall through to local env check
    }
  }
  return jsonResponse({ ok: true, ...paymentEmailSecurityStatus(env) });
}

// Active / Expiring Soon (<=7d) / Expired / Lifetime / Disabled summary across client:{id}:services.
async function handleAdminServicesSummary(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const brandKv = env?.BRAND_KV || null;
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
  const filterClientId = String(url.searchParams.get('client_id') || '').trim();
  const { pricing } = await readPricing(env);
  const globalMap = new Map(pricing.services.map((s) => [s.id, s.global_enabled !== false]));
  const clientIds = new Set();
  if (filterClientId) {
    clientIds.add(filterClientId);
  } else {
    for (const kv of [brandKv, serviceKv]) {
      if (!kv || typeof kv.list !== 'function') continue;
      try {
        const listed = await kv.list({ prefix: 'client:', limit: 200 });
        for (const entry of listed?.keys || []) {
          const m = String(entry?.name || '').match(/^client:([^:]+):services$/);
          if (m && m[1]) clientIds.add(m[1]);
        }
      } catch {
        // ignore list errors
      }
    }
  }
  const summary = { active: 0, expiring_soon: 0, expired: 0, lifetime: 0, disabled: 0, total: 0 };
  const rows = [];
  const now = Date.now();
  for (const cid of [...clientIds].slice(0, 100)) {
    const key = serviceStateKey(cid);
    const [bDoc, sDoc] = await Promise.all([
      brandKv ? kvGetJson(brandKv, key) : Promise.resolve(null),
      serviceKv && serviceKv !== brandKv ? kvGetJson(serviceKv, key) : Promise.resolve(null),
    ]);
    const merged = { ...(sDoc?.services || {}), ...(bDoc?.services || {}) };
    for (const [serviceId, entry] of Object.entries(merged)) {
      const globalEnabled = globalMap.has(serviceId) ? globalMap.get(serviceId) : true;
      const exp = classifyServiceExpiry(entry, { globalEnabled, now });
      summary.total += 1;
      if (summary[exp.state] !== undefined) summary[exp.state] += 1;
      rows.push({
        client_id: cid,
        service_id: serviceId,
        state: exp.state,
        status: exp.active ? 'on' : 'off',
        lifetime: exp.lifetime,
        days_left: exp.days_left,
        expires_at: exp.expires_at,
        global_enabled: globalEnabled,
      });
    }
  }
  return jsonResponse({ ok: true, summary, services: rows.slice(0, 300) });
}

// Read-only SuperAdmin Brand Running Subscriptions overview (4 mutually-exclusive categories
// + Month-over-Month analytics computed strictly from persisted KV records — ZERO secrets/mock data).
async function handleAdminSubscriptionsOverview(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;

  const rawMonth = String(url.searchParams.get('month') || '').trim();
  if (rawMonth && !isValidMonthKey(rawMonth)) {
    return jsonError(400, 'invalid_month', 'Use YYYY-MM format for month filter.');
  }

  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
  const brandKv = env?.BRAND_KV || null;

  // 1. Read persisted billing invoice snapshots (90-day TTL covers current & previous month).
  const invoices = [];
  if (serviceKv && typeof serviceKv.list === 'function') {
    try {
      const listed = await serviceKv.list({ prefix: 'billing_invoice:', limit: 1000 });
      const keys = (listed?.keys || []).map((k) => k?.name).filter(Boolean).slice(0, 500);
      for (const key of keys) {
        const doc = await kvGetJson(serviceKv, key);
        if (!doc || typeof doc !== 'object') continue;
        // Strict allow-list copy: never expose tokens, TrxIDs, sender numbers, PINs, or secrets.
        invoices.push({
          invoice_no: String(doc.invoice_no || key.slice('billing_invoice:'.length)),
          client_id: String(doc.client_id || ''),
          brand_unique_code: String(doc.brand_unique_code || doc.meta?.brand_unique_code || ''),
          kind: String(doc.kind || 'services'),
          status: String(doc.status || 'pending'),
          currency: String(doc.currency || 'BDT').toUpperCase(),
          amount: Number(doc.amount) || 0,
          gross_amount: Number(doc.gross_amount ?? doc.meta?.coupon?.gross_amount ?? doc.meta?.free_grant?.gross_amount ?? doc.amount) || 0,
          discount_pct: Number(doc.discount_pct ?? doc.meta?.coupon?.discount_pct ?? 0) || 0,
          coupon_code: String(doc.coupon_code || doc.meta?.coupon?.code || '').trim().toUpperCase(),
          coupon_kind: String(doc.coupon_kind || doc.meta?.coupon?.kind || '').trim().toLowerCase(),
          coupon_duration_type: String(doc.coupon_duration_type || doc.meta?.coupon?.duration_type || '1_month'),
          coupon_duration_months: doc.coupon_duration_months ?? doc.meta?.coupon?.duration_months ?? null,
          free_grant: doc.free_grant?.active === true
            ? {
              active: true,
              discount_pct: Number(doc.free_grant.discount_pct ?? 100) || 100,
              duration_type: String(doc.free_grant.duration_type || 'lifetime'),
              duration_months: doc.free_grant.duration_months ?? null,
            }
            : null,
          paid_via: String(doc.paid_via || ''),
          cycle_number: Number(doc.cycle_number || doc.meta?.cycle_number) || 1,
          is_renewal: Boolean(doc.is_renewal || doc.meta?.is_renewal),
          services: Array.isArray(doc.services) ? doc.services.slice(0, 20) : [],
          created_at: String(doc.created_at || ''),
          paid_at: String(doc.paid_at || ''),
        });
      }
    } catch {
      // Return empty real snapshot if KV list fails
    }
  }

  // 2. Read active Admin Brand/Account grants (100% Free or partial 1%–99%).
  const grants = await listFreeGrants(env).catch(() => []);

  // 3. Resolve safe brand display names from BRAND_KV (code + name only, zero secrets).
  const brands = {};
  if (brandKv && typeof brandKv.list === 'function') {
    try {
      const listed = await brandKv.list({ prefix: 'brand:', limit: 300 });
      const keys = (listed?.keys || []).map((k) => k?.name).filter(Boolean).slice(0, 200);
      for (const key of keys) {
        const doc = await kvGetJson(brandKv, key);
        if (!doc || typeof doc !== 'object') continue;
        const code = String(doc.brand_unique_code || '').trim();
        const name = String(doc.brand_name || doc.name || code).trim();
        const cid = String(doc.client_id || '').trim();
        if (code) {
          const safeMeta = { brand_unique_code: code, name: name || code };
          brands[code.toLowerCase()] = safeMeta;
          brands[code] = safeMeta;
          if (cid && !brands[cid]) brands[cid] = safeMeta;
        }
      }
    } catch {
      // keep empty lookup
    }
  }

  const { pricing } = await readPricing(env);
  const overview = buildSubscriptionsOverview({
    invoices,
    grants,
    brands,
    month: rawMonth,
    currency: pricing?.currency || 'BDT',
  });
  return jsonResponse(overview);
}

// Manual SuperAdmin Renew / Extend / Expire / Lifetime override for a client service.
async function handleAdminServiceOverride(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const clientId = String(body.client_id || '').trim();
  const serviceId = String(body.service_id || '').trim().toLowerCase();
  const action = String(body.action || 'extend').trim().toLowerCase();
  const days = Math.min(Math.max(Math.trunc(Number(body.days) || 30), 1), 3650);
  if (!clientId || !serviceId || !['renew', 'extend', 'expire', 'off', 'lifetime'].includes(action)) {
    return jsonError(400, 'invalid_override', 'Provide client_id, service_id, and action (renew|extend|expire|lifetime).');
  }
  if (env?.BILLING_WORKER && typeof env.BILLING_WORKER.fetch === 'function' && env?.HMAC_SECRET) {
    try {
      const ts = currentTimestamp();
      const signature = await hmacSha256Hex(env.HMAC_SECRET, `service-override|${clientId}|${serviceId}|${action}|${days}|${ts}`);
      const res = await env.BILLING_WORKER.fetch(new Request('https://billingworker/internal/services/override', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, service_id: serviceId, action, days, ts, signature }),
      }));
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) return jsonResponse(data);
    } catch {
      // fall through to direct KV update
    }
  }
  const key = serviceStateKey(clientId);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const targetKv = ['nocode_website', 'no-code-website', 'custom-domain', 'capi', 'site_capi', 'extra_capi_events_100k', 'cname_edge_cache', 'web_ai_agent_widget', 'business-email', 'edtech_r2_storage_10gb', 'edtech_r2_storage_50gb', 'edtech_r2_storage_100gb'].includes(serviceId)
    ? (env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || env?.BRAND_KV)
    : (env?.BRAND_KV || env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV);
  if (!targetKv) return jsonError(503, 'kv_not_configured', 'Service KV is not configured.');
  const doc = (await kvGetJson(targetKv, key)) || { client_id: clientId, services: {} };
  const services = { ...(doc.services || {}) };
  const existing = services[serviceId] || null;
  let nextEntry;
  if (action === 'expire' || action === 'off') {
    nextEntry = { status: 'off', expires_at: nowIso, invoice_no: existing?.invoice_no || 'admin_override', updated_at: nowIso };
  } else if (action === 'lifetime') {
    nextEntry = { status: 'on', expires_at: new Date(now + 36500 * 24 * 60 * 60 * 1000).toISOString(), invoice_no: existing?.invoice_no || 'admin_lifetime', updated_at: nowIso };
  } else {
    const existingMs = Date.parse(existing?.expires_at || '');
    const base = existing?.status === 'on' && Number.isFinite(existingMs) && existingMs > now ? existingMs : now;
    nextEntry = { status: 'on', expires_at: new Date(base + days * 24 * 60 * 60 * 1000).toISOString(), invoice_no: existing?.invoice_no || 'admin_extend', updated_at: nowIso };
  }
  services[serviceId] = nextEntry;
  const saved = await kvPutJson(targetKv, key, { client_id: clientId, services, updated_at: nowIso });
  if (!saved) return jsonError(503, 'kv_write_failed', 'Could not persist service override.');
  return jsonResponse({ ok: true, client_id: clientId, service_id: serviceId, action, entry: { service_id: serviceId, ...nextEntry } });
}

// SuperAdmin-only single-invoice revocation for cleaning up erroneous/test service activations.
// Requires exact `brand_code`, explicit `invoice_id`, and `confirm: true`.
// Never deletes brand records, posts, pages, courses, logos, custom domains, or other invoices.
async function handleAdminRevokeInvoice(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;

  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');

  const brandCode = String(body.brand_code || '').trim();
  const invoiceId = String(body.invoice_id || '').trim();
  const confirm = body.confirm === true;

  if (!confirm) {
    return jsonError(400, 'confirm_required', 'Explicit confirmation is required before revoking an invoice.');
  }
  if (!/^[a-z0-9]+-[a-z0-9]+$/i.test(brandCode) || brandCode.length > 40) {
    return jsonError(400, 'invalid_brand_code', 'Provide an exact brand code (for example, 2-000002).');
  }
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(invoiceId)) {
    return jsonError(400, 'invalid_invoice_id', 'Provide an exact invoice ID (for example, BIL-20270101-88A6705C).');
  }

  if (env?.BILLING_WORKER && typeof env.BILLING_WORKER.fetch === 'function' && env?.HMAC_SECRET) {
    try {
      const ts = currentTimestamp();
      const signature = await hmacSha256Hex(env.HMAC_SECRET, `invoice-revoke|${brandCode}|${invoiceId}|${ts}`);
      const res = await env.BILLING_WORKER.fetch(new Request('https://billingworker/internal/services/revoke-invoice', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brand_code: brandCode, invoice_id: invoiceId, confirm: true, ts, signature }),
      }));
      const data = await res.json().catch(() => ({}));
      return jsonResponse(data, res.status);
    } catch {
      // fall through to direct KV revocation only if internal service binding throws
    }
  }

  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || null;
  if (!serviceKv) return jsonError(503, 'kv_not_configured', 'Service KV is not configured.');

  const indexKey = `billing_invoice:${invoiceId}`;
  const doc = await kvGetJson(serviceKv, indexKey);
  if (!doc || typeof doc !== 'object' || !doc.client_id) {
    return jsonError(404, 'invoice_not_found', 'Invoice not found.');
  }
  const invoiceBrand = String(doc.brand_unique_code || doc.meta?.brand_unique_code || '').trim();
  if (!invoiceBrand || invoiceBrand.toLowerCase() !== brandCode.toLowerCase()) {
    return jsonError(403, 'brand_mismatch', 'This invoice does not belong to the specified brand code.');
  }

  const clientId = String(doc.client_id).trim();
  const nowIso = new Date().toISOString();
  const already = String(doc.status || '').toLowerCase() === 'revoked';
  const revokedServices = new Set();
  const serviceKey = serviceStateKey(clientId);
  const kvResults = {};

  for (const [label, kv] of [
    ['service', env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV],
    ['brand', env?.BRAND_KV],
  ]) {
    if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') continue;
    const stateDoc = await kvGetJson(kv, serviceKey);
    if (!stateDoc || typeof stateDoc !== 'object' || !stateDoc.services || typeof stateDoc.services !== 'object') {
      kvResults[label] = { ok: true, changed: false, removed: [] };
      continue;
    }
    const nextServices = { ...stateDoc.services };
    const localRemoved = [];
    for (const [serviceId, entry] of Object.entries(nextServices)) {
      if (String(entry?.invoice_no || '').trim() === invoiceId) {
        delete nextServices[serviceId];
        localRemoved.push(serviceId);
        revokedServices.add(serviceId);
      }
    }
    if (localRemoved.length > 0) {
      const saved = await kvPutJson(kv, serviceKey, { client_id: clientId, services: nextServices, updated_at: nowIso });
      kvResults[label] = { ok: saved, changed: true, removed: localRemoved };
    } else {
      kvResults[label] = { ok: true, changed: false, removed: [] };
    }
  }

  try {
    await serviceKv.put(indexKey, JSON.stringify({
      ...doc,
      status: 'revoked',
      paid_at: '',
      revoked_at: already && doc.revoked_at ? doc.revoked_at : nowIso,
    }), { expirationTtl: 90 * 24 * 60 * 60 });
  } catch {
    return jsonError(503, 'kv_write_failed', 'Could not update invoice status.');
  }

  return jsonResponse({
    ok: true,
    already,
    brand_code: brandCode,
    invoice_id: invoiceId,
    client_id: clientId,
    status: 'revoked',
    revoked_services: [...revokedServices],
    kv: kvResults,
  });
}

// ---------- payment methods (real QR upload + address config) ----------

async function readKvJson(env, key) {
  try {
    const raw = await env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV?.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeKvJson(env, key, value) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return false;
  try {
    await kv.put(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

async function handlePayMethodsGet(request, env) {
  const auth = await requirePermission(request, env, 'qr.manage');
  if (auth.error) return auth.error;
  const config = normalizePayMethods(await readKvJson(env, PAY_METHODS_KV_KEY));
  return jsonResponse({
    ok: true,
    kv_key: PAY_METHODS_KV_KEY,
    methods: config.methods,
    platform_billing_brand_id: config.platform_billing_brand_id || '',
    bangla_qr_guide_text: config.bangla_qr_guide_text,
    public: publicPayMethods(config),
  });
}

async function handlePayMethodsUpdate(request, env) {
  const auth = await requirePermission(request, env, 'qr.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const current = await readKvJson(env, PAY_METHODS_KV_KEY);
  // The editable Bangla QR guide can be saved on its own (no method patch).
  if (!body.method && body.bangla_qr_guide_text !== undefined && body.platform_billing_brand_id === undefined) {
    const config = normalizePayMethods(current);
    config.bangla_qr_guide_text = normalizeBanglaQrGuide(body.bangla_qr_guide_text);
    config.updated_at = new Date().toISOString();
    if (!(await writeKvJson(env, PAY_METHODS_KV_KEY, config))) {
      return jsonError(503, 'kv_not_configured', 'The payment method store is not configured.');
    }
    return jsonResponse({
      ok: true,
      methods: config.methods,
      platform_billing_brand_id: config.platform_billing_brand_id || '',
      bangla_qr_guide_text: config.bangla_qr_guide_text,
      public: publicPayMethods(config),
    });
  }
  // The Super Admin's own billing brand can be saved on its own (no method patch).
  if (!body.method && body.platform_billing_brand_id !== undefined) {
    const config = normalizePayMethods(current);
    config.platform_billing_brand_id = String(body.platform_billing_brand_id || '').trim().slice(0, 80);
    if (body.bangla_qr_guide_text !== undefined) {
      config.bangla_qr_guide_text = normalizeBanglaQrGuide(body.bangla_qr_guide_text);
    }
    config.updated_at = new Date().toISOString();
    if (!(await writeKvJson(env, PAY_METHODS_KV_KEY, config))) {
      return jsonError(503, 'kv_not_configured', 'The payment method store is not configured.');
    }
    return jsonResponse({
      ok: true,
      methods: config.methods,
      platform_billing_brand_id: config.platform_billing_brand_id,
      bangla_qr_guide_text: config.bangla_qr_guide_text,
      public: publicPayMethods(config),
    });
  }
  const merged = mergePayMethod(current, body.method, {
    label: body.label,
    enabled: body.enabled,
    address: body.address,
    account_id: body.account_id,
    platform_billing_brand_id: body.platform_billing_brand_id,
    bangla_qr_guide_text: body.bangla_qr_guide_text,
  });
  if (!merged.ok) return jsonError(400, merged.error, 'Choose a valid payment method.');
  if (!(await writeKvJson(env, PAY_METHODS_KV_KEY, merged.config))) {
    return jsonError(503, 'kv_not_configured', 'The payment method store is not configured.');
  }
  return jsonResponse({
    ok: true,
    methods: merged.config.methods,
    platform_billing_brand_id: merged.config.platform_billing_brand_id || '',
    bangla_qr_guide_text: merged.config.bangla_qr_guide_text,
    public: publicPayMethods(merged.config),
  });
}

async function handlePayMethodQrUpload(request, env) {
  const auth = await requirePermission(request, env, 'qr.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const bucket = env?.SITE_ASSETS;
  if (!bucket || typeof bucket.put !== 'function') {
    return jsonError(503, 'r2_not_configured', 'The SITE_ASSETS R2 binding is not configured.');
  }
  const parsed = parseImageDataUrl(body.image_base64 || body.image_data_url || body.image);
  if (!parsed.ok) {
    return jsonError(400, parsed.error, 'Upload a PNG, JPEG or WebP QR image under 300 KB.');
  }
  const key = qrAssetKey(body.method, parsed.extension);
  try {
    await bucket.put(key, parsed.bytes, {
      httpMetadata: { contentType: parsed.contentType, cacheControl: 'public, max-age=300' },
    });
  } catch {
    return jsonError(503, 'r2_upload_failed', 'The QR image could not be stored.');
  }
  const qrUrl = `${siteAssetsBase(env)}/${key}?v=${Date.now()}`;
  const merged = mergePayMethod(await readKvJson(env, PAY_METHODS_KV_KEY), body.method, {
    label: body.label,
    enabled: body.enabled,
    qr_image_url: qrUrl,
  });
  if (!merged.ok) return jsonError(400, merged.error, 'Choose a valid payment method.');
  if (!(await writeKvJson(env, PAY_METHODS_KV_KEY, merged.config))) {
    return jsonError(503, 'kv_not_configured', 'The payment method store is not configured.');
  }
  return jsonResponse({ ok: true, method: body.method, qr_image_url: qrUrl, methods: merged.config.methods }, 201);
}


// ---------- country-wise SMS forwarder rules (`platform:sms-rules`) ----------
//
// Super Admin always passes; a Sub-Admin needs `pricing.edit` (write) or
// `pricing.edit` / `pricing.visibility` (read). Validation lives in
// worker/shared/smsRules.js: a broken regex / headers JSON / payload template, a non-https
// webhook or a Supabase anon_key is rejected and KV is left untouched.

async function handleSmsRulesGet(request, env) {
  const auth = await requireAnyPermission(request, env, ['pricing.edit', 'pricing.visibility']);
  if (auth.error) return auth.error;
  const { rules, source } = await readSmsRules(env);
  return jsonResponse({
    ok: true,
    kv_key: SMS_RULES_KV_KEY,
    source,
    sms_rules: publicSmsRules(rules),
    permission_keys: PERMISSION_KEYS,
  });
}

async function handleSmsRulesUpdate(request, env) {
  const auth = await requirePermission(request, env, 'pricing.edit');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const { rules } = await readSmsRules(env);
  const merged = mergeSmsRules(rules, body);
  if (!merged.ok) {
    return jsonError(400, merged.error, 'This SMS rule is not valid.', { field: merged.field });
  }
  const saved = await saveSmsRules(env, merged.rules);
  if (!saved.ok) {
    return jsonError(503, saved.error === 'kv_not_configured' ? 'kv_not_configured' : 'kv_write_failed', 'The SMS rules could not be saved.');
  }
  return jsonResponse({
    ok: true,
    kv_key: SMS_RULES_KV_KEY,
    sms_rules: publicSmsRules(saved.rules),
  });
}

// ---------- platform MFS providers (`platform:mfs-providers`) ----------
//
// Super Admin (or a Sub-Admin holding `qr.manage`) decides which of the 10 Bangladesh
// wallets are offered and the four limits of each one. ClientMfsObject reads this same
// KV key directly, so an ON/OFF or a limit change is live within 60 seconds without a
// deploy — and a disabled provider can never receive a payment.

async function handleMfsProvidersGet(request, env) {
  const auth = await requirePermission(request, env, 'qr.manage');
  if (auth.error) return auth.error;
  const stored = await readKvJson(env, MFS_PROVIDERS_KV_KEY);
  return jsonResponse({
    ok: true,
    kv_key: MFS_PROVIDERS_KV_KEY,
    source: stored ? 'kv' : 'fallback',
    providers: publicMfsProviders(normalizeMfsProviders(stored)),
  });
}

async function handleMfsProvidersUpdate(request, env) {
  const auth = await requirePermission(request, env, 'qr.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const merged = mergeMfsProviders(await readKvJson(env, MFS_PROVIDERS_KV_KEY), body, {
    updatedBy: auth.email,
  });
  if (!merged.ok) return jsonError(400, merged.error, 'Choose a valid MFS provider.');
  if (!(await writeKvJson(env, MFS_PROVIDERS_KV_KEY, merged.providers))) {
    return jsonError(503, 'kv_not_configured', 'The MFS provider store is not configured.');
  }
  return jsonResponse({
    ok: true,
    kv_key: MFS_PROVIDERS_KV_KEY,
    providers: publicMfsProviders(merged.providers),
  });
}

// ---------- influencers (email only) ----------

async function handleInfluencersGet(request, env) {
  const auth = await requirePermission(request, env, 'influencers.manage');
  if (auth.error) return auth.error;
  const data = await listInfluencers(env);
  for (const row of data.roles || []) {
    const synced = await ensureRoleMirror(env, row);
    if (!synced.ok) return kvMirrorFailure('influencer');
  }
  return jsonResponse({
    ok: true,
    influencers: data.coupons.map((row) => ({
      ...couponRecordView(row),
      conversions: Number(row.conversions) || 0,
      commission_earned: Number(row.commission_earned) || 0,
    })),
    roles: data.roles,
    permission_keys: PERMISSION_KEYS,
  });
}

async function handleInfluencerUpsert(request, env) {
  const auth = await requirePermission(request, env, 'influencers.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const email = normalizeEmail(body.email);
  if (!email) return jsonError(400, 'invalid_email', 'Enter the influencer account email.');
  const status = String(body.status || 'active').toLowerCase() === 'suspended' ? 'suspended' : 'active';
  // The coupon row follows the influencer status. Defined here so the KV mirror below never
  // references an out-of-scope identifier when a RETURNING clause omits `status`.
  const couponStatus = status === 'suspended' ? 'paused' : 'active';
  let code = '';
  if (body.code) {
    const check = validateCouponCode(body.code);
    if (!check.ok) return jsonError(400, 'invalid_code', 'Use 3-32 uppercase letters, digits or hyphens.');
    code = check.code;
  }
  // Same rule as the Super Admin edit route: discount_pct + commission_pct <= 100.
  const terms = validateCouponTerms({
    discount_pct: body.discount_pct === undefined || body.discount_pct === null
      ? DEFAULT_DISCOUNT_PCT
      : body.discount_pct,
    commission_pct: body.commission_pct === undefined || body.commission_pct === null
      ? DEFAULT_COMMISSION_PCT
      : body.commission_pct,
  });
  if (!terms.ok) {
    const message = terms.error === 'pct_total_exceeds_100'
      ? 'discount_pct + commission_pct must be 100 or less.'
      : 'Discount and commission must be numbers between 0 and 100.';
    return jsonError(400, terms.error, message, {
      discount_pct: terms.discount_pct,
      commission_pct: terms.commission_pct,
    });
  }
  const discountPct = terms.discount_pct;
  const commissionPct = terms.commission_pct;
  const hasQuota = Object.prototype.hasOwnProperty.call(body, 'max_uses');
  const maxUses = hasQuota
    ? (body.max_uses === null ? null : Math.max(Math.trunc(Number(body.max_uses)) || 0, 0))
    : undefined;
  const result = await upsertInfluencer(env, {
    email,
    status,
    code,
    discountPct,
    commissionPct,
    maxUses,
    grantedByEmail: auth.email,
  });
  if (!result.ok) {
    if (result.error === 'code_taken') return jsonError(409, 'code_taken', 'This coupon code is already used.');
    if (result.error === 'invalid_email') return jsonError(400, 'invalid_email', 'Enter a valid email.');
    return jsonError(503, result.error, 'The influencer could not be saved.');
  }
  const roleRow = await upsertRole(env, {
    email,
    role: 'influencer',
    status,
    permissions: [],
    grantedByEmail: auth.email,
  });
  const roleMirrored = await writeRoleMirror(env, roleRow || {
    email,
    role: 'influencer',
    status,
    permissions: [],
    granted_by_email: auth.email,
  });
  if (!roleMirrored.ok) return kvMirrorFailure('influencer');
  // KV mirror (`coupon:{CODE}`): billingworker then validates the coupon with ONE KV
  // read (< 5 ms) instead of a Neon round-trip. Neon stays the source of truth.
  const mirror = result.coupon
    ? await writeCouponMirror(env, {
      ...result.coupon,
      code: result.coupon.code || code,
      influencer_email: email,
      discount_pct: discountPct,
      commission_pct: commissionPct,
      max_uses: result.coupon.max_uses,
      used_count: result.coupon.used_count,
      status: result.coupon.status || couponStatus,
    })
    : { ok: false, error: 'no_coupon' };
  if (result.coupon && !mirror.ok) return kvMirrorFailure('coupon');
  return jsonResponse({
    ok: true,
    influencer: {
      email,
      status,
      influencer_profile_id: result.influencer_profile_id,
      coupon: result.coupon,
    },
    coupon_kv: mirror.ok ? mirror.coupon : null,
    role: roleMirrored.role,
    access_version: roleMirrored.access_version,
    mirror: 'kv',
  }, 201);
}

async function handleCouponQuota(request, env) {
  const auth = await requirePermission(request, env, 'coupons.quota');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const check = validateCouponCode(body.code);
  if (!check.ok) return jsonError(400, 'invalid_code', 'A valid coupon code is required.');
  const hasQuota = Object.prototype.hasOwnProperty.call(body, 'max_uses');
  if (!hasQuota) return jsonError(400, 'missing_quota', 'max_uses is required (null blocks the coupon).');
  const result = await setCouponQuota(env, check.code, body.max_uses);
  if (!result.ok) return jsonError(404, result.error, 'This coupon does not exist.');
  const view = couponRecordView(result.coupon);
  const mirror = await writeCouponMirror(env, view);
  return jsonResponse({ ok: true, coupon: view, coupon_kv: mirror.ok ? mirror.coupon : null });
}

// Super Admin only: edit `discount_pct`, `commission_pct`, `max_uses` (and the ON/OFF
// status) of ONE coupon. `discount_pct + commission_pct <= 100` is enforced server-side
// and every accepted edit re-writes the KV mirror `coupon:{CODE}`.
async function handleInfluencerCouponEdit(request, env) {
  const auth = await requirePermission(request, env, 'influencers.manage');
  if (auth.error) return auth.error;
  if (!isSuperAdmin(auth.role)) {
    return jsonError(403, 'super_admin_required', 'Only a Super Admin can change coupon terms.');
  }
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const check = validateCouponCode(body.code);
  if (!check.ok) return jsonError(400, 'invalid_code', 'Use 3-32 uppercase letters, digits or hyphens.');
  const terms = validateCouponTerms({
    discount_pct: body.discount_pct,
    commission_pct: body.commission_pct,
    max_uses: Object.prototype.hasOwnProperty.call(body, 'max_uses') ? body.max_uses : undefined,
  });
  if (!terms.ok) {
    const message = terms.error === 'pct_total_exceeds_100'
      ? 'discount_pct + commission_pct must be 100 or less.'
      : 'Discount and commission must be numbers between 0 and 100.';
    return jsonError(400, terms.error, message, {
      discount_pct: terms.discount_pct,
      commission_pct: terms.commission_pct,
    });
  }
  const status = body.status === undefined ? undefined : String(body.status || '').toLowerCase();
  const result = await updateCouponTerms(env, check.code, {
    discountPct: terms.discount_pct,
    commissionPct: terms.commission_pct,
    maxUses: Object.prototype.hasOwnProperty.call(body, 'max_uses') ? terms.max_uses : undefined,
    status: status === 'active' || status === 'paused' || status === 'expired' ? status : undefined,
  });
  if (!result.ok) return jsonError(404, result.error, 'This coupon does not exist.');
  const view = couponRecordView(result.coupon);
  const mirror = await writeCouponMirror(env, view);
  return jsonResponse({ ok: true, coupon: view, coupon_kv: mirror.ok ? mirror.coupon : null });
}

// Global coupon-box ON/OFF (`platform:billing-settings`). OFF hides the coupon input on
// the Billing page AND makes billingworker reject any coupon code sent by a browser.
async function handleBillingSettingsGet(request, env) {
  const auth = await requireAnyPermission(request, env, ['pricing.edit', 'pricing.visibility', 'influencers.manage']);
  if (auth.error) return auth.error;
  const [{ settings, source }, edtechStreamEnabled] = await Promise.all([
    readBillingSettings(env),
    readEdtechStreamEnabled(env),
  ]);
  return jsonResponse({
    ok: true,
    kv_key: BILLING_SETTINGS_KV_KEY,
    edtech_stream_kv_key: EDTECH_STREAM_FLAG_KV_KEY,
    source,
    billing_settings: { ...settings, edtech_stream_enabled: edtechStreamEnabled },
    edtech_stream_enabled: edtechStreamEnabled,
  });
}

async function handleBillingSettingsUpdate(request, env) {
  const auth = await requirePermission(request, env, 'pricing.edit');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const hasCoupon = Object.prototype.hasOwnProperty.call(body, 'show_coupon_box');
  const hasInfluencer = Object.prototype.hasOwnProperty.call(body, 'show_influencer_coupons');
  const hasAdmin = Object.prototype.hasOwnProperty.call(body, 'show_admin_coupons');
  const hasStream = Object.prototype.hasOwnProperty.call(body, 'edtech_stream_enabled');
  if (!hasCoupon && !hasInfluencer && !hasAdmin && !hasStream) {
    return jsonError(400, 'missing_setting', 'Provide show_influencer_coupons, show_admin_coupons, show_coupon_box, or edtech_stream_enabled (true/false).');
  }
  let billingSettings = (await readBillingSettings(env)).settings;
  if (hasCoupon || hasInfluencer || hasAdmin) {
    const patch = {};
    if (hasCoupon) patch.show_coupon_box = body.show_coupon_box;
    if (hasInfluencer) patch.show_influencer_coupons = body.show_influencer_coupons;
    if (hasAdmin) patch.show_admin_coupons = body.show_admin_coupons;
    const saved = await saveBillingSettings(env, patch);
    if (!saved.ok) {
      return jsonError(503, saved.error === 'kv_not_configured' ? 'kv_not_configured' : 'kv_write_failed', 'The billing settings could not be saved.');
    }
    billingSettings = saved.settings;
  }
  let edtechStreamEnabled = await readEdtechStreamEnabled(env);
  if (hasStream) {
    const savedFlag = await saveEdtechStreamEnabled(env, body.edtech_stream_enabled);
    if (!savedFlag.ok) {
      return jsonError(503, savedFlag.error === 'kv_not_configured' ? 'kv_not_configured' : 'kv_write_failed', 'The Adaptive Streaming flag could not be saved.');
    }
    edtechStreamEnabled = savedFlag.enabled;
  }
  return jsonResponse({
    ok: true,
    kv_key: BILLING_SETTINGS_KV_KEY,
    edtech_stream_kv_key: EDTECH_STREAM_FLAG_KV_KEY,
    billing_settings: { ...billingSettings, edtech_stream_enabled: edtechStreamEnabled },
    edtech_stream_enabled: edtechStreamEnabled,
  });
}

// ---------- Super Admin: Standalone Custom Text Coupons (NO QR codes) ----------

async function handleAdminCouponsGet(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const coupons = await listAdminCoupons(env);
  return jsonResponse({ ok: true, index_key: ADMIN_COUPONS_INDEX_KEY, coupons });
}

async function handleAdminCouponUpsert(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const check = normalizeAdminCouponInput(body);
  if (!check.ok) {
    return jsonError(400, check.error, 'Check coupon code, discount (1-100%), duration, and optional quota/expiry.');
  }
  const saved = await writeAdminCoupon(env, {
    ...check.coupon,
    created_by: auth.email || auth.sub || '',
  });
  if (!saved.ok) {
    return jsonError(503, saved.error === 'kv_not_configured' ? 'kv_not_configured' : 'kv_write_failed', 'The admin coupon could not be saved.');
  }
  return jsonResponse({ ok: true, coupon: saved.coupon }, 201);
}

async function handleAdminCouponDelete(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  let code = String(url.searchParams.get('code') || '').trim();
  if (!code) {
    const body = await readJson(request);
    code = String(body?.code || '').trim();
  }
  const check = validateCouponCode(code);
  if (!check.ok) return jsonError(400, 'invalid_code', 'Provide a valid coupon code.');
  const removed = await deleteAdminCoupon(env, check.code);
  if (!removed.ok) return jsonError(503, removed.error || 'kv_delete_failed', 'The admin coupon could not be deleted.');
  return jsonResponse({ ok: true, code: removed.code });
}

// ---------- Super Admin: Free Grant (৳0 / lifetime) by brand or account ----------

async function handleFreeGrantsGet(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const grants = await listFreeGrants(env);
  return jsonResponse({ ok: true, index_key: FREE_GRANTS_INDEX_KEY, grants });
}

async function handleFreeGrantSave(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const targetType = String(body.target_type || '').trim().toLowerCase();
  const targetId = String(body.target_id || '').trim();
  if (!['brand', 'account'].includes(targetType) || !targetId) {
    return jsonError(400, 'invalid_grant_target', 'Select brand or account and provide its identifier.');
  }
  const saved = await saveFreeGrant(env, {
    target_type: targetType,
    target_id: targetId,
    discount_pct: body.discount_pct ?? 100,
    duration_type: body.duration_type || 'lifetime',
    duration_months: body.duration_months,
    note: body.note || '',
    granted_by: auth.email || auth.sub || '',
  });
  if (!saved.ok) {
    const status = saved.error === 'invalid_discount_pct' ? 400 : 503;
    const msg = saved.error === 'invalid_discount_pct'
      ? 'Discount percentage must be between 1 and 100.'
      : 'The grant could not be saved.';
    return jsonError(status, saved.error || 'kv_write_failed', msg);
  }
  return jsonResponse({ ok: true, grant: saved.grant }, 201);
}

async function handleFreeGrantDelete(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  let targetType = String(url.searchParams.get('target_type') || '').trim().toLowerCase();
  let targetId = String(url.searchParams.get('target_id') || '').trim();
  if (!targetType || !targetId) {
    const body = await readJson(request);
    targetType = targetType || String(body?.target_type || '').trim().toLowerCase();
    targetId = targetId || String(body?.target_id || '').trim();
  }
  const removed = await revokeFreeGrant(env, { target_type: targetType, target_id: targetId });
  if (!removed.ok) return jsonError(400, removed.error || 'invalid_grant_target', 'Could not revoke this free grant.');
  return jsonResponse({ ok: true, target_type: removed.target_type, target_id: removed.target_id });
}

// ---------- Super Admin: EdTech live/video quota inspection & adjustment ----------
// Reads/writes `edtech_quota:{brand}` in BRAND_KV (strictly safe numeric/boolean fields).

const EDTECH_BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;

// Strictly use BRAND_KV (id eb698fbd3df04952beb3b36fd34164b3) — NEVER silently fall back
// to SOCIAL_AGENT_WEBSITE_SERVICE_KV, because middle-worker reads edtech_quota:{brand} only from BRAND_KV.
function edtechQuotaKv(env) {
  return env?.BRAND_KV || null;
}

function safeEdtechQuotaSummary(brand, rawQuota) {
  const view = quotaView(rawQuota);
  return {
    brand,
    kv_key: `edtech_quota:${brand}`,
    kv_binding: 'BRAND_KV',
    video_total: view.video_total,
    video_used: view.video_used,
    video_remaining: view.video_left,
    live_total: view.live_total,
    live_used: view.live_used,
    live_remaining: view.live_remaining,
    live_trial_granted: view.live_trial_granted === true,
    live_trial_total: view.live_trial_total,
    live_trial_active: view.live_trial_active === true,
  };
}

// Read-only SuperAdmin diagnostic showing which KV keys exist for a custom domain
// vs its brand subdomain (no secrets, tokens, or raw KV values ever returned).
export async function handleAdminDomainDiagnostic(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const hostname = normalizeHostname(url.searchParams.get('hostname') || url.searchParams.get('domain') || '');
  if (!hostname) {
    return jsonError(400, 'invalid_hostname', 'Provide a valid hostname query parameter.');
  }
  const probe = url.searchParams.get('probe') === '1';
  const diagnostic = await diagnoseServiceHost(env, hostname, { probe });
  return jsonResponse({
    ok: true,
    ...diagnostic,
  });
}

export async function handleAdminEdtechQuotaGet(request, env, url) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const kv = edtechQuotaKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'BRAND_KV is not configured on accessmaintainworker.');
  if (url.searchParams.get('list') === '1') {
    let brands = [];
    if (typeof kv.list === 'function') {
      try {
        const listed = await kv.list({ prefix: 'edtech_quota:', limit: 200 });
        brands = (listed?.keys || [])
          .map((entry) => String(entry?.name || ''))
          .filter((name) => name.startsWith('edtech_quota:'))
          .map((name) => name.slice('edtech_quota:'.length))
          .filter((code) => EDTECH_BRAND_CODE_RE.test(code))
          .sort((a, b) => a.localeCompare(b));
      } catch {
        return jsonError(503, 'kv_list_failed', 'Could not list edtech_quota keys in BRAND_KV.');
      }
    }
    return jsonResponse({
      ok: true,
      kv_binding: 'BRAND_KV',
      brands,
    });
  }
  const brand = String(url.searchParams.get('brand') || '').trim();
  if (!EDTECH_BRAND_CODE_RE.test(brand)) {
    return jsonError(400, 'invalid_brand_code', 'Enter a valid brand_unique_code.');
  }
  const kvKey = `edtech_quota:${brand}`;
  const raw = await kvGetJson(kv, kvKey);
  const summary = safeEdtechQuotaSummary(brand, raw || {});
  return jsonResponse({
    ok: true,
    exists: Boolean(raw),
    brand,
    kv_key: kvKey,
    kv_binding: 'BRAND_KV',
    live_total: summary.live_total,
    live_used: summary.live_used,
    live_remaining: summary.live_remaining,
    live_trial_granted: summary.live_trial_granted,
    live_trial_total: summary.live_trial_total,
    quota: summary,
  });
}

export async function handleAdminEdtechQuotaAdjust(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brand = String(body.brand_unique_code || body.brand || '').trim();
  if (!EDTECH_BRAND_CODE_RE.test(brand)) {
    return jsonError(400, 'invalid_brand_code', 'Enter a valid brand_unique_code.');
  }
  const action = String(body.action || '').trim().toLowerCase();
  const allowedActions = ['add_live', 'reset_live_used', 'reset_trial', 'add_video'];
  if (!allowedActions.includes(action)) {
    return jsonError(400, 'invalid_action', 'Action must be add_live, reset_live_used, reset_trial, or add_video.');
  }
  const kv = edtechQuotaKv(env);
  if (!kv) return jsonError(503, 'kv_not_configured', 'BRAND_KV is not configured on accessmaintainworker.');
  const kvKey = `edtech_quota:${brand}`;
  const current = normalizeEdtechQuota((await kvGetJson(kv, kvKey)) || {});
  let next = current;

  if (action === 'add_live' || action === 'add_video') {
    const minutes = Number(body.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 100000) {
      return jsonError(400, 'invalid_minutes', 'Minutes must be a whole number between 1 and 100000.');
    }
    next = creditQuota(current, { kind: action === 'add_live' ? 'live' : 'video', minutes });
  } else if (action === 'reset_live_used') {
    next = { ...current, live_used: 0 };
  } else if (action === 'reset_trial') {
    next = { ...current, live_trial_granted: false, live_trial_total: 0 };
  }

  const saved = await kvPutJson(kv, kvKey, next);
  if (!saved) return jsonError(503, 'kv_write_failed', `Could not write ${kvKey} in BRAND_KV.`);
  // Immediately re-read from BRAND_KV so the response confirms what was actually persisted.
  const verifiedRaw = await kvGetJson(kv, kvKey);
  if (!verifiedRaw) {
    return jsonError(503, 'kv_verify_failed', `Wrote ${kvKey} to BRAND_KV, but immediate re-read returned empty.`);
  }
  const summary = safeEdtechQuotaSummary(brand, verifiedRaw);
  return jsonResponse({
    ok: true,
    action,
    brand,
    kv_key: kvKey,
    kv_binding: 'BRAND_KV',
    live_total: summary.live_total,
    live_used: summary.live_used,
    live_remaining: summary.live_remaining,
    live_trial_granted: summary.live_trial_granted,
    live_trial_total: summary.live_trial_total,
    quota: summary,
  });
}

// ---------- sub-admins (exact button permissions) ----------

async function handleSubAdminsGet(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const rows = await listRoles(env, 'sub_admin');
  for (const row of rows) {
    const synced = await ensureRoleMirror(env, row);
    if (!synced.ok) return kvMirrorFailure('sub_admin');
  }
  return jsonResponse({
    ok: true,
    sub_admins: rows,
    permission_keys: PERMISSION_KEYS,
  });
}

async function handleSubAdminUpsert(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const normalized = normalizeRoleInput({
    email: body.email,
    role: 'sub_admin',
    status: body.status,
    permissions: body.permissions,
  });
  if (!normalized.ok) return jsonError(400, normalized.error, 'Choose a valid email, status and permission list.');
  const row = await upsertRole(env, { ...normalized.value, grantedByEmail: auth.email });
  const mirrored = await writeRoleMirror(env, row || { ...normalized.value, granted_by_email: auth.email });
  if (!mirrored.ok) return kvMirrorFailure('sub_admin');
  return jsonResponse({
    ok: true,
    sub_admin: mirrored.role,
    access_version: mirrored.access_version,
    mirror: 'kv',
  }, 201);
}

// ---------- teachers (EMAIL ONLY: live class + syllabus, never payments) ----------

const COURSE_KEY_PREFIX = 'course:';
const MAX_TEACHER_COURSES = 60;

function courseView(brand, record) {
  if (!record || typeof record !== 'object') return null;
  const courseId = String(record.course_id || '').trim().slice(0, 120);
  if (!courseId) return null;
  const live = record.live_class && typeof record.live_class === 'object' ? record.live_class : {};
  const joinUrl = typeof live.join_url === 'string' && /^https:\/\//i.test(live.join_url) ? live.join_url : '';
  const syllabus = Array.isArray(record.subjects)
    ? record.subjects.slice(0, 40).map((subject) => ({
      name: String(subject?.name || subject?.subject || subject?.title || '').slice(0, 120),
      lessons: Array.isArray(subject?.lessons) ? subject.lessons.length : 0,
    })).filter((subject) => subject.name)
    : [];
  return {
    brand_id: brand.brand_id,
    brand_unique_code: brand.brand_unique_code,
    brand_name: brand.brand_name,
    course_id: courseId,
    title: String(record.title || courseId).slice(0, 140),
    class_name: String(record.class_name || '').slice(0, 120),
    subject: String(record.subject || '').slice(0, 120),
    live_class: {
      title: String(live.title || '').slice(0, 120),
      schedule_at: String(live.schedule_at || '').slice(0, 40),
      join_url: joinUrl,
    },
    syllabus,
    updated_at: String(record.updated_at || ''),
  };
}

// Reads `course:{brand_unique_code}:{course_id}` from the same KV the Middle Worker
// writes (BRAND_KV). Zero Neon calls and zero invoice/payment data.
async function readTeacherClasses(env, brands) {
  const kv = env?.BRAND_KV || env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.list !== 'function' || typeof kv.get !== 'function') return [];
  const out = [];
  for (const brand of Array.isArray(brands) ? brands : []) {
    const code = String(brand?.brand_unique_code || '').trim();
    if (!code) continue;
    let listing = null;
    try {
      listing = await kv.list({ prefix: `${COURSE_KEY_PREFIX}${code}:`, limit: MAX_TEACHER_COURSES });
    } catch {
      listing = null;
    }
    const keys = Array.isArray(listing?.keys) ? listing.keys : [];
    for (const entry of keys.slice(0, MAX_TEACHER_COURSES)) {
      const key = String(entry?.name || entry || '');
      if (!key) continue;
      let record = null;
      try {
        record = await kv.get(key, 'json');
      } catch {
        record = null;
      }
      if (!record) {
        try {
          const raw = await kv.get(key);
          record = raw ? JSON.parse(raw) : null;
        } catch {
          record = null;
        }
      }
      const view = courseView(brand, record);
      if (view) out.push(view);
    }
  }
  return out;
}

async function handleTeachersList(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const teachers = await listTeachers(env, brandId);
  for (const row of teachers) {
    if (row.status !== 'active' || !row.teacher_email) continue;
    const current = await getTeacherAccessByEmail(env, row.teacher_email).catch(() => ({
      brands: [{ brand_id: brandId, brand_unique_code: row.brand_unique_code || '', brand_name: row.brand_name || '' }],
      scope: row.scope || [],
      features: row.features || [],
    }));
    const synced = await ensureTeacherMirror(env, {
      email: row.teacher_email,
      brands: current.brands,
      scope: current.scope,
      features: current.features,
    });
    if (!synced.ok) return kvMirrorFailure('teacher');
  }
  return jsonResponse({
    ok: true,
    brand_id: brandId,
    teachers,
    join_roles: TEACHER_JOIN_ROLES,
  });
}

async function handleTeacherGrant(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body.brand_id || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const teacherEmail = normalizeEmail(body.teacher_email || body.email);
  if (!teacherEmail) return jsonError(400, 'invalid_email', 'Enter the teacher account email.');
  const status = String(body.status || 'active').trim().toLowerCase() === 'ended' ? 'ended' : 'active';
  const scope = normalizeTeacherScope(body.scope);
  const features = normalizeTeacherFeatures(body.features);
  const teacher = await upsertTeacher(env, {
    clientId: auth.owner?.client_id || auth.clientId,
    brandId,
    teacherEmail,
    status,
    scope,
    features,
    grantedByEmail: auth.email,
  });
  // Neon first (above), then synchronous fail-closed KV mirror write.
  let mirrorResult = { ok: false, access_version: 0 };
  if (status === 'active') {
    const current = await getTeacherAccessByEmail(env, teacherEmail).catch(() => ({ brands: [], scope, features }));
    mirrorResult = await writeTeacherMirror(env, {
      email: teacherEmail,
      brands: current.brands.length ? current.brands : [{ brand_id: brandId, brand_unique_code: teacher?.brand_unique_code || '', brand_name: teacher?.brand_name || '' }],
      scope: current.scope.length ? current.scope : scope,
      features: current.features.length ? current.features : features,
    });
    if (!mirrorResult.ok) return kvMirrorFailure('teacher');
    const roleMirrored = await writeRoleMirror(env, {
      email: teacherEmail,
      role: TEACHER_ROLE,
      status: 'active',
      permissions: [],
      granted_by_email: auth.email,
    });
    if (!roleMirrored.ok) return kvMirrorFailure('teacher');
  } else {
    const remaining = await getTeacherAccessByEmail(env, teacherEmail).catch(() => ({ brands: [], scope: [], features: [] }));
    if (remaining.brands.length) {
      mirrorResult = await writeTeacherMirror(env, {
        email: teacherEmail,
        brands: remaining.brands,
        scope: remaining.scope,
        features: remaining.features,
      });
    } else {
      mirrorResult = await revokeTeacherMirror(env, teacherEmail);
      if (mirrorResult.ok) {
        const roleRevoked = await revokeRoleMirror(env, teacherEmail, { role: TEACHER_ROLE, grantedByEmail: auth.email });
        if (!roleRevoked.ok) return kvMirrorFailure('teacher');
      }
    }
    if (!mirrorResult.ok) return kvMirrorFailure('teacher');
  }
  return jsonResponse({
    ok: true,
    teacher,
    access_version: mirrorResult.access_version,
    mirror: 'kv',
  }, 201);
}

async function handleTeacherRevoke(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const brandId = String(body.brand_id || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const teacherEmail = normalizeEmail(body.teacher_email || body.email);
  if (!teacherEmail) return jsonError(400, 'invalid_email', 'A valid teacher email is required.');
  const removed = await revokeTeacher(env, brandId, teacherEmail);
  const remaining = await getTeacherAccessByEmail(env, teacherEmail).catch(() => ({ brands: [], scope: [], features: [] }));
  let mirrorResult;
  if (remaining.brands.length) {
    mirrorResult = await writeTeacherMirror(env, {
      email: teacherEmail,
      brands: remaining.brands,
      scope: remaining.scope,
      features: remaining.features,
    });
  } else {
    mirrorResult = await revokeTeacherMirror(env, teacherEmail);
    if (mirrorResult.ok) {
      const roleRevoked = await revokeRoleMirror(env, teacherEmail, { role: TEACHER_ROLE, grantedByEmail: auth.email });
      if (!roleRevoked.ok) return kvMirrorFailure('teacher');
    }
  }
  if (!mirrorResult.ok) return kvMirrorFailure('teacher');
  return jsonResponse({
    ok: true,
    removed,
    status: remaining.brands.length ? 'active' : 'revoked',
    access_version: mirrorResult.access_version,
    mirror: 'kv',
  });
}

// GET /api/access/teacher/me — the teacher's own live classes and syllabus ONLY.
// KV-first: any existing KV record (active, revoked tombstone, or none sentinel)
// returns with zero Neon queries; only a missing key performs a one-time backfill.
async function handleTeacherMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  let mirror = await readTeacherMirrorRaw(env, session.email);
  if (!mirror) {
    try {
      const teacherAccess = await getTeacherAccessByEmail(env, session.email);
      if (teacherAccess?.brands?.length) {
        const backfilled = await writeTeacherMirror(env, {
          email: session.email,
          brands: teacherAccess.brands,
          scope: teacherAccess.scope,
          features: teacherAccess.features,
        });
        mirror = backfilled.mirror;
        const existingRole = await readRoleMirrorRaw(env, session.email);
        if (!existingRole) {
          await writeRoleMirror(env, {
            email: session.email,
            role: TEACHER_ROLE,
            status: 'active',
            permissions: [],
          });
        }
      } else {
        const sentinel = await writeNoTeacherSentinel(env, session.email);
        mirror = sentinel.mirror;
      }
    } catch {
      mirror = null;
    }
  }
  if (!mirror || mirror.role !== TEACHER_ROLE || mirror.status !== 'active') {
    return jsonError(403, 'role_required', 'Your Teacher access is no longer active.', {
      revoked: mirror?.status === 'revoked',
      access_version: Number(mirror?.access_version) || 0,
    });
  }
  const brands = Array.isArray(mirror.brands) ? mirror.brands : [];
  const scope = normalizeTeacherScope(mirror.scope);
  const features = normalizeTeacherFeatures(mirror.features);
  const classes = await readTeacherClasses(env, brands);
  const scopedClasses = scope.length
    ? classes.filter((entry) => teacherScopeAllows(scope, entry.course_id, entry.subject || ''))
    : classes;
  return jsonResponse({
    ok: true,
    teacher: teacherAccessView({ email: session.email, brands, classes, scope, features }),
    role: { role: TEACHER_ROLE, status: 'active', permissions: [], access_version: Number(mirror.access_version) || 1 },
    access_version: Number(mirror.access_version) || 1,
    class_count: scopedClasses.length,
    join_roles: TEACHER_JOIN_ROLES,
    feature_keys: TEACHER_FEATURES,
  });
}

// POST /api/access/teacher/join-link — a logged-in teacher signs their OWN host
// link. Strictly KV-only role/scope verification (zero Neon fallback).
async function handleTeacherJoinLink(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const mirror = await readTeacherMirrorRaw(env, session.email);
  if (!mirror || mirror.role !== TEACHER_ROLE || mirror.status !== 'active') {
    return jsonError(403, 'role_required', 'Your Teacher access is no longer active.', {
      revoked: mirror?.status === 'revoked',
      access_version: Number(mirror?.access_version) || 0,
    });
  }
  const brands = Array.isArray(mirror.brands) ? mirror.brands : [];
  const scope = normalizeTeacherScope(mirror.scope);
  const features = normalizeTeacherFeatures(mirror.features);
  const secret = String(env.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const body = (await readJson(request)) || {};
  const wantedBrandId = String(body.brand_id || '').trim();
  const brand = wantedBrandId
    ? brands.find((row) => String(row.brand_id) === wantedBrandId)
    : brands[0];
  if (!brand) return jsonError(403, 'brand_not_found', 'No live class brand is assigned to this email.');
  const courseId = String(body.course_id || '').trim();
  if (!courseId) return jsonError(400, 'missing_course', 'course_id is required.');
  const subject = String(body.subject || body.subject_id || '').trim();
  if (scope.length && !teacherScopeAllows(scope, courseId, subject)) {
    return jsonError(403, 'teacher_scope_denied', 'This course/subject is not assigned to you.');
  }
  const requestedRole = String(body.role || 'host').trim().toLowerCase();
  const wantsCreate = requestedRole === 'host' || requestedRole === 'create';
  if (wantsCreate && features.length && !teacherHasFeature(features, 'live_class_create')) {
    return jsonError(403, 'teacher_feature_denied', 'Live class creation is not granted to you. Join-only access applies.');
  }
  const joinRole = TEACHER_JOIN_ROLES.includes(requestedRole) ? requestedRole : 'host';
  const built = buildTeacherJoinClaims({
    brand: brand.brand_unique_code,
    courseId,
    role: joinRole,
    name: String(body.name || session.email).slice(0, 120),
    email: session.email,
    ttlMinutes: body.ttl_minutes,
  });
  if (!built.ok) return jsonError(400, 'invalid_join_claims', 'This live class link could not be created.');
  const token = await signTeacherJoinToken(built.claims, secret);
  if (!token) return jsonError(503, 'join_link_failed', 'The join link could not be signed.');
  const base = String(env.MIDDLE_WORKER_URL || 'https://nc-middle.socialagent.site').replace(/\/+$/, '');
  return jsonResponse({
    ok: true,
    brand_id: brand.brand_id,
    brand_unique_code: brand.brand_unique_code,
    course_id: courseId,
    role: joinRole,
    token,
    join_url: teacherJoinUrl(base, token),
    expires_at: new Date(built.claims.exp * 1000).toISOString(),
  }, 201);
}

// ---------- Student AI Exam Mark Reports (pending -> teacher review) ----------

// POST /api/access/exam-reports — a student reports an AI mark. Stored scoped by
// {brand_code, course_id, subject_id, exam_id, student_id, ai_mark} and routed
// ONLY to teachers assigned to that exact course + subject (KV index).
async function handleExamReportCreate(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const body = (await readJson(request)) || {};
  const brandCode = String(body.brand_code || body.brand_unique_code || '').trim();
  const courseId = String(body.course_id || '').trim();
  const examId = String(body.exam_id || '').trim();
  const subjectId = String(body.subject_id || body.subject || '').trim();
  const reason = String(body.reason || '').trim().slice(0, 1000);
  if (!brandCode || !courseId || !examId) return jsonError(400, 'missing_scope', 'brand_code, course_id and exam_id are required.');
  if (!reason) return jsonError(400, 'missing_reason', 'Write why this AI mark should be rechecked.');
  const aiMark = body.ai_mark === undefined || body.ai_mark === null ? null : Number(body.ai_mark);
  const report = {
    report_id: `rpt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`,
    brand_code: brandCode.slice(0, 80),
    course_id: courseId.slice(0, 120),
    subject_id: subjectId.slice(0, 120),
    exam_id: examId.slice(0, 120),
    student_id: session.email,
    ai_mark: aiMark !== null && Number.isFinite(aiMark) ? aiMark : null,
    reason,
    status: 'pending',
    teacher_feedback: '',
    reviewed_mark: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const saved = await saveExamReport(env, report);
  if (!saved) return jsonError(503, 'report_store_unavailable', 'The mark report could not be saved.');
  const teachers = await teachersForCourseSubject(env, brandCode, courseId, subjectId);
  return jsonResponse({ ok: true, report, routed_to: teachers }, 201);
}

// GET /api/access/exam-reports/mine — the student's own reports + review status.
async function handleExamReportMine(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const url = new URL(request.url);
  const brandCode = String(url.searchParams.get('brand_code') || '').trim();
  const courseId = String(url.searchParams.get('course_id') || '').trim();
  const subjectId = String(url.searchParams.get('subject_id') || '').trim();
  if (!brandCode || !courseId) return jsonError(400, 'missing_scope', 'brand_code and course_id are required.');
  const reports = await readExamReportIndex(env, brandCode, courseId, subjectId);
  return jsonResponse({
    ok: true,
    reports: reports.filter((entry) => entry.student_id === session.email),
  });
}

// GET /api/access/teacher/exam-reports — pending AI mark reports for THIS
// teacher's exact course + subject scope only (KV index, zero Neon).
async function handleTeacherExamReports(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const mirror = await readTeacherMirrorRaw(env, session.email);
  if (!mirror || mirror.role !== TEACHER_ROLE || mirror.status !== 'active') {
    return jsonError(403, 'role_required', 'Your Teacher access is no longer active.', {
      revoked: mirror?.status === 'revoked',
      access_version: Number(mirror?.access_version) || 0,
    });
  }
  const scope = normalizeTeacherScope(mirror.scope);
  const url = new URL(request.url);
  const brandCode = String(url.searchParams.get('brand_code') || '').trim();
  const courseId = String(url.searchParams.get('course_id') || '').trim();
  const subjectId = String(url.searchParams.get('subject_id') || '').trim();
  if (!brandCode || !courseId) return jsonError(400, 'missing_scope', 'brand_code and course_id are required.');
  if (scope.length && !teacherScopeAllows(scope, courseId, subjectId)) {
    return jsonError(403, 'teacher_scope_denied', 'This course/subject is not assigned to you.');
  }
  const reports = await readExamReportIndex(env, brandCode, courseId, subjectId);
  return jsonResponse({ ok: true, reports, pending_count: reports.filter((entry) => entry.status === 'pending').length });
}

// POST /api/access/teacher/exam-reports/review — feedback + optional mark override.
async function handleTeacherExamReportReview(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const body = (await readJson(request)) || {};
  const brandCode = String(body.brand_code || '').trim();
  const courseId = String(body.course_id || '').trim();
  const subjectId = String(body.subject_id || body.subject || '').trim();
  const examId = String(body.exam_id || '').trim();
  const reportId = String(body.report_id || '').trim();
  if (!brandCode || !courseId || !examId || !reportId) return jsonError(400, 'missing_scope', 'brand_code, course_id, exam_id and report_id are required.');
  const mirror = await readTeacherMirrorRaw(env, session.email);
  if (!mirror || mirror.role !== TEACHER_ROLE || mirror.status !== 'active') {
    return jsonError(403, 'role_required', 'Your Teacher access is no longer active.', {
      revoked: mirror?.status === 'revoked',
      access_version: Number(mirror?.access_version) || 0,
    });
  }
  const scope = normalizeTeacherScope(mirror.scope);
  if (scope.length && !teacherScopeAllows(scope, courseId, subjectId)) {
    return jsonError(403, 'teacher_scope_denied', 'This course/subject is not assigned to you.');
  }
  const reports = await readExamReportIndex(env, brandCode, courseId, subjectId);
  const current = reports.find((entry) => entry.report_id === reportId && entry.exam_id === examId);
  if (!current) return jsonError(404, 'report_not_found', 'This mark report does not exist.');
  const reviewedMark = body.reviewed_mark === undefined || body.reviewed_mark === null || body.reviewed_mark === ''
    ? null
    : Number(body.reviewed_mark);
  const next = {
    ...current,
    teacher_feedback: String(body.teacher_feedback || body.feedback || '').trim().slice(0, 1000),
    reviewed_mark: reviewedMark !== null && Number.isFinite(reviewedMark) ? reviewedMark : current.reviewed_mark,
    status: body.status === 'resolved' ? 'resolved' : 'reviewed',
    reviewed_by: session.email,
    reviewed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const saved = await saveExamReport(env, next);
  if (!saved) return jsonError(503, 'report_store_unavailable', 'The review could not be saved.');
  return jsonResponse({ ok: true, report: next });
}

// ---------- influencer self-service ----------

async function handleInfluencerMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  // KV-first: existing KV record (active, revoked tombstone, or none sentinel)
  // never hits Neon for role lookup; only a missing key performs a one-time backfill.
  const resolved = await readOrBackfillRoleMirror(env, session.email);
  const roleMirror = resolved.mirror;
  if (!roleMirror || roleMirror.status !== 'active' || !isInfluencer(roleMirror)) {
    return jsonError(403, 'role_required', 'Your Influencer access is no longer active.', {
      revoked: roleMirror?.status === 'revoked',
      access_version: Number(roleMirror?.access_version) || 0,
    });
  }
  const rows = await influencerDashboard(env, session.email);
  const coupons = rows.map((row) => ({
    ...couponRecordView(row),
    conversions: Number(row.conversions) || 0,
    gross_sales: roundMoney(row.gross_sales),
    net_sales: roundMoney(row.net_sales),
    commission_earned: roundMoney(row.commission_earned),
  }));
  const totals = { buyers: 0, gross_sales: 0, net_sales: 0, commission_earned: 0, used_count: 0, remaining_uses: 0 };
  for (const coupon of coupons) {
    totals.buyers += coupon.conversions;
    totals.gross_sales += coupon.gross_sales;
    totals.net_sales += coupon.net_sales;
    totals.commission_earned += coupon.commission_earned;
    totals.used_count += coupon.used_count;
    totals.remaining_uses += coupon.remaining_uses;
  }
  totals.gross_sales = roundMoney(totals.gross_sales);
  totals.net_sales = roundMoney(totals.net_sales);
  totals.commission_earned = roundMoney(totals.commission_earned);
  return jsonResponse({
    ok: true,
    email: session.email,
    access_version: Number(roleMirror.access_version) || 1,
    coupons,
    stats: totals,
    admin_only_fields: INFLUENCER_ADMIN_ONLY_FIELDS,
  });
}

// ---------- influencer payout messaging (single InfluencerChatObject) ----------

function influencerChatStub(env) {
  return env.INFLUENCER_CHAT.get(env.INFLUENCER_CHAT.idFromName('influencer-chat'));
}

async function requireInfluencerSession(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session;
  const resolved = await readOrBackfillRoleMirror(env, session.email);
  const roleMirror = resolved.mirror;
  if (!roleMirror || roleMirror.status !== 'active' || !isInfluencer(roleMirror)) {
    return {
      error: jsonError(403, 'role_required', 'Your Influencer access is no longer active.', {
        revoked: roleMirror?.status === 'revoked',
        access_version: Number(roleMirror?.access_version) || 0,
      }),
    };
  }
  return { ...session, role: roleView(roleMirror) };
}

// GET /api/access/influencer/chat — ONLY the caller's own thread (JWT `sub`).
async function handleInfluencerChatGet(request, env) {
  const session = await requireInfluencerSession(request, env);
  if (session.error) return session.error;
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const result = await influencerChatStub(env).thread({ influencerId: session.email });
  return jsonResponse({ ok: true, influencer_id: session.email, thread: result?.thread || null });
}

// POST /api/access/influencer/chat — 2-way message (influencer side).
async function handleInfluencerChatSend(request, env) {
  const session = await requireInfluencerSession(request, env);
  if (session.error) return session.error;
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const message = String(body.text || '').trim();
  if (!message) return jsonError(400, 'empty_message', 'Type a message first.');
  const result = await influencerChatStub(env).send({
    influencerId: session.email,
    from: 'influencer',
    body: message,
  });
  if (!result?.ok) return jsonError(400, result?.error || 'message_failed', 'The message could not be sent.');
  return jsonResponse({ ok: true, thread: result.thread, message: result.message }, 201);
}

// POST /api/access/influencer/payout/request — `Request Payout` button. Sends the
// influencer's own earnings summary + nSave / USDT / MFS address into the live chat.
async function handleInfluencerPayoutRequest(request, env) {
  const session = await requireInfluencerSession(request, env);
  if (session.error) return session.error;
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const body = (await readJson(request)) || {};
  const rows = await influencerDashboard(env, session.email);
  const totals = { buyers: 0, net_sales: 0, commission_earned: 0 };
  for (const row of rows) {
    totals.buyers += Number(row.conversions) || 0;
    totals.net_sales += Number(row.net_sales) || 0;
    totals.commission_earned += Number(row.commission_earned) || 0;
  }
  const summary = {
    currency: String(rows[0]?.currency || 'BDT').slice(0, 8),
    commission_earned: roundMoney(totals.commission_earned),
    net_sales: roundMoney(totals.net_sales),
    buyers: totals.buyers,
    nsave: String(body.nsave || '').trim().slice(0, 200),
    usdt: String(body.usdt || '').trim().slice(0, 200),
    mfs: String(body.mfs || '').trim().slice(0, 200),
  };
  const result = await influencerChatStub(env).send({
    influencerId: session.email,
    from: 'influencer',
    kind: 'payout_request',
    body: payoutSummaryText(summary),
    summary,
  });
  if (!result?.ok) return jsonError(400, result?.error || 'payout_request_failed', 'The payout request could not be sent.');
  return jsonResponse({ ok: true, summary, thread: result.thread, message: result.message }, 201);
}

// GET /api/access/influencer/chat/ws?token= — live thread for the influencer only.
async function handleInfluencerChatSocket(request, env, url) {
  const token = String(url.searchParams.get('token') || '').trim();
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const fake = new Request(request.url, { headers: { authorization: `Bearer ${token}` } });
  const session = await requireInfluencerSession(fake, env);
  if (session.error) return session.error;
  const target = new URL(request.url);
  target.searchParams.set('role', 'influencer');
  target.searchParams.delete('token');
  const headers = new Headers(request.headers);
  headers.set('x-chat-influencer', session.email);
  return influencerChatStub(env).fetch(new Request(target.toString(), { headers, method: 'GET' }));
}

// GET /api/access/influencer-payouts — admin list (influencers.manage or support_calls.manage).
async function handleInfluencerPayoutThreads(request, env) {
  const auth = await requireAnyPermission(request, env, ['influencers.manage', 'support_calls.manage']);
  if (auth.error) return auth.error;
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const result = await influencerChatStub(env).threads({ limit: 100 });
  return jsonResponse({ ok: true, threads: result?.threads || [], is_super_admin: isSuperAdmin(auth.role) });
}

// POST /api/access/influencer-payouts/message — admin reply in one thread.
async function handleInfluencerPayoutMessage(request, env) {
  const auth = await requireAnyPermission(request, env, ['influencers.manage', 'support_calls.manage']);
  if (auth.error) return auth.error;
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const influencerId = normalizeEmail(body.influencer_id);
  const message = String(body.text || '').trim();
  if (!influencerId) return jsonError(400, 'invalid_email', 'Choose a valid influencer.');
  if (!message) return jsonError(400, 'empty_message', 'Type a message first.');
  const result = await influencerChatStub(env).send({
    influencerId,
    from: 'admin',
    body: message,
    byEmail: auth.email,
  });
  if (!result?.ok) return jsonError(400, result?.error || 'message_failed', 'The message could not be sent.');
  return jsonResponse({ ok: true, thread: result.thread, message: result.message }, 201);
}

// POST /api/access/influencer-payouts/payment-done — SUPER ADMIN ONLY.
// Saves paid_at + amount + notes into the DO's payout_history and pushes the status.
async function handleInfluencerPayoutDone(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const role = await safeFindRole(env, session.email);
  if (!isSuperAdmin(role)) {
    return jsonError(403, 'super_admin_required', 'Only a Super Admin can mark a payout as paid.');
  }
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const influencerId = normalizeEmail(body.influencer_id);
  const amount = Number(body.amount);
  if (!influencerId) return jsonError(400, 'invalid_email', 'Choose a valid influencer.');
  if (!Number.isFinite(amount) || amount <= 0) return jsonError(400, 'invalid_amount', 'Enter the paid amount.');
  const result = await influencerChatStub(env).paymentDone({
    influencerId,
    amount,
    currency: String(body.currency || 'BDT'),
    notes: String(body.notes || ''),
    byEmail: session.email,
  });
  if (!result?.ok) return jsonError(400, result?.error || 'payment_failed', 'The payout could not be saved.');
  return jsonResponse({ ok: true, payout: result.payout, thread: result.thread }, 201);
}

// GET /api/access/influencer-payouts/ws?token= — live admin chat.
async function handleInfluencerPayoutSocket(request, env, url) {
  const token = String(url.searchParams.get('token') || '').trim();
  if (!env.INFLUENCER_CHAT) return jsonError(503, 'chat_not_configured', 'The payout chat is not configured.');
  const fake = new Request(request.url, { headers: { authorization: `Bearer ${token}` } });
  const auth = await requireAnyPermission(fake, env, ['influencers.manage', 'support_calls.manage']);
  if (auth.error) return auth.error;
  const target = new URL(request.url);
  target.searchParams.set('role', 'admin');
  target.searchParams.delete('token');
  return influencerChatStub(env).fetch(new Request(target.toString(), { headers: request.headers, method: 'GET' }));
}

// ---------- internal: support RBAC (support-report-worker / support-call-worker) ----------

async function handleSupportAuthorize(request, env) {
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const permission = String(body.permission || '').trim();
  const email = normalizeEmail(body.email);
  const ts = String(body.ts || '');
  const signature = String(body.signature || '').trim().toLowerCase();
  const stamp = Number(ts);
  if (!permission) return jsonError(400, 'invalid_request', 'permission is required.');

  // Path 1: HMAC-signed hop (support-report-worker / support-call-worker with HMAC_SECRET).
  const secret = String(env.HMAC_SECRET || '');
  if (secret && email && signature && Number.isInteger(stamp)
    && Math.abs(Math.floor(Date.now() / 1000) - stamp) <= 300) {
    const expected = await hmacSha256Hex(secret, `support-authorize|${email}|${permission}|${ts}`);
    if (timingSafeEqualHex(expected, signature)) {
      const signedRole = await safeFindRole(env, email);
      return jsonResponse({
        ok: true,
        allowed: hasPermission(signedRole, permission),
        role: signedRole?.role || null,
        permission,
        email,
      });
    }
  }

  // Path 2: the caller forwards the raw session JWT (service-binding only route, so
  // `/internal/*` is never reachable from the public internet) and THIS Worker verifies
  // it. No new secret is required on the support Workers.
  const token = String(body.token || '').trim();
  if (token && env.JWT_Secret) {
    const payload = await verifyJwt(token, env.JWT_Secret);
    if (!payload) return jsonError(401, 'unauthorized', 'The forwarded session is not valid.');
    const tokenEmail = normalizeEmail(payload.sub);
    const tokenRole = await safeFindRole(env, tokenEmail);
    return jsonResponse({
      ok: true,
      allowed: hasPermission(tokenRole, permission),
      role: tokenRole?.role || null,
      permission,
      email: tokenEmail,
    });
  }

  return jsonError(401, 'invalid_signature', 'The support authorization request is not signed.');
}

async function handleInfluencerCouponUpdate(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const roleMirror = await readRoleMirrorRaw(env, session.email);
  if (!roleMirror || roleMirror.status !== 'active' || !isInfluencer(roleMirror)) {
    return jsonError(403, 'role_required', 'Your Influencer access is no longer active.', {
      revoked: roleMirror?.status === 'revoked',
      access_version: Number(roleMirror?.access_version) || 0,
    });
  }
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const forbidden = influencerAdminOnlyFieldsPresent(body);
  if (forbidden.length) {
    return jsonError(403, 'admin_only_field', 'Only an admin can change quota, discount or commission.', { fields: forbidden });
  }
  const check = validateCouponCode(body.code);
  if (!check.ok) return jsonError(400, 'invalid_code', 'Use 3-32 uppercase letters, digits or hyphens.');
  const result = await renameCoupon(env, session.email, check.code);
  if (!result.ok) {
    if (result.error === 'code_taken') return jsonError(409, 'code_taken', 'This coupon code is already used.');
    return jsonError(404, 'coupon_not_found', 'No coupon is assigned to this email.');
  }
  // KV mirror follows the rename so billingworker validates the NEW code.
  let mirror = null;
  if (result.coupon) {
    mirror = await writeCouponMirror(env, {
      ...couponRecordView(result.coupon),
      code: check.code,
      influencer_email: session.email,
    });
  }
  return jsonResponse({ ok: true, coupon: result.coupon, coupon_kv: mirror?.ok ? mirror.coupon : null });
}


// ---------- internal coupon routes (billingworker, HMAC-signed) ----------

async function handleCouponValidate(request, env) {
  const secret = env.HMAC_SECRET;
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const signingText = couponValidateText(body);
  if (!(await verifyCouponRequest(secret, signingText, body.signature, body.ts))) {
    return jsonError(401, 'invalid_signature', 'The coupon request signature is not valid.');
  }
  const code = normalizeCouponCode(body.code);
  if (!code) return jsonResponse({ ok: true, valid: false, error: 'invalid_code', coupon: null });
  const row = await findCoupon(env, code);
  const result = validateCouponRecord(row, { amount: body.amount });
  if (!result.valid) {
    return jsonResponse({ ok: true, valid: false, error: result.error, coupon: result.coupon });
  }
  return jsonResponse({
    ok: true,
    valid: true,
    code: result.coupon.code,
    discount_pct: result.coupon.discount_pct,
    commission_pct: result.coupon.commission_pct,
    discount_amount: result.discount_amount,
    payable_amount: result.payable_amount,
    max_uses: result.coupon.max_uses,
    used_count: result.coupon.used_count,
    remaining_uses: result.coupon.remaining_uses,
  });
}

async function handleCouponRedeem(request, env) {
  const secret = env.HMAC_SECRET;
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const signingText = couponRedeemText(body);
  if (!(await verifyCouponRequest(secret, signingText, body.signature, body.ts))) {
    return jsonError(401, 'invalid_signature', 'The coupon redemption signature is not valid.');
  }
  const result = await redeemCoupon(env, {
    code: body.code,
    invoiceNo: body.invoice_no,
    buyerEmail: body.buyer_email,
    grossAmount: body.gross_amount,
    netPaidAmount: body.net_paid_amount,
    discountAmount: body.discount_amount,
    currency: body.currency,
  });
  if (!result.ok) return jsonResponse({ ok: false, error: result.error }, 409);
  // Paid transition: mirror `used_count` (+ conversion counter) so the next checkout
  // already sees the new quota without touching Neon. A retried PAID callback is
  // idempotent (`already:true`) and must NOT bump the counter twice.
  if (result.already === true) return jsonResponse({ ok: true, ...result, coupon_kv: null });
  const currentMirror = await readCouponMirror(env, body.code);
  const mirror = await incrementCouponMirrorUsage(
    env,
    body.code,
    currentMirror ? { conversions: currentMirror.conversions + 1 } : {},
  );
  return jsonResponse({ ok: true, ...result, coupon_kv: mirror.ok ? mirror.coupon : null });
}

// ---------- Router ----------

export async function handleRequest(request, env = {}) {
  env = withSecretCompat(env);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  let response;
  try {
    if (method === 'GET' && (path === '/health' || path === '/api/access/health')) {
      response = jsonResponse({
        ok: true,
        service: 'accessmaintainworker',
        hyperdrive: dbConfigured(env),
        kv: Boolean(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV),
        r2: Boolean(env.SITE_ASSETS),
        jwt_secret: Boolean(env.JWT_Secret),
        hmac_secret: Boolean(env.HMAC_SECRET),
      });
    } else if (method === 'GET' && path === '/api/access/me') {
      response = await handleMe(request, env);
    } else if (method === 'GET' && path === '/api/access/roles') {
      response = await handleListRoles(request, env);
    } else if (method === 'POST' && path === '/api/access/roles') {
      response = await handleUpsertRole(request, env);
    } else if (method === 'POST' && path === '/api/access/roles/revoke') {
      response = await handleRevokeRole(request, env);
    } else if (method === 'GET' && path === '/api/access/telesales') {
      response = await handleTelesalesList(request, env);
    } else if (method === 'POST' && path === '/api/access/telesales') {
      response = await handleTelesalesGrant(request, env);
    } else if (method === 'POST' && path === '/api/access/telesales/revoke') {
      response = await handleTelesalesRevoke(request, env);
    } else if (method === 'GET' && path === '/api/access/telesales/access') {
      response = await handleTelesalesMyAccess(request, env);
    } else if (method === 'GET' && path === '/api/access/telesales/invoices') {
      response = await handleTelesalesInvoices(request, env);
    } else if (method === 'POST' && path === '/api/access/telesales/actions') {
      response = await handleTelesalesAction(request, env);
    } else if (path === '/api/access/telesales/call-logs' && (method === 'GET' || method === 'POST')) {
      response = await handleTelesalesCallLogs(request, env);
    } else if (method === 'GET' && path === '/api/access/pricing') {
      response = await handlePricingGet(request, env);
    } else if (method === 'PUT' && path === '/api/access/pricing') {
      response = await handlePricingUpdate(request, env);
    } else if (method === 'PUT' && path === '/api/access/pricing/visibility') {
      response = await handlePricingVisibility(request, env);
    } else if (method === 'PUT' && path === '/api/access/pricing/toggle') {
      response = await handlePricingToggle(request, env);
    } else if (method === 'GET' && path === '/api/access/admin/payment-email-status') {
      response = await handleAdminPaymentEmailStatus(request, env);
    } else if (method === 'GET' && path === '/api/access/admin/services/summary') {
      response = await handleAdminServicesSummary(request, env, url);
    } else if (method === 'GET' && path === '/api/access/admin/subscriptions/overview') {
      response = await handleAdminSubscriptionsOverview(request, env, url);
    } else if (method === 'POST' && path === '/api/access/admin/services/override') {
      response = await handleAdminServiceOverride(request, env);
    } else if (method === 'POST' && path === '/api/access/admin/services/revoke-invoice') {
      response = await handleAdminRevokeInvoice(request, env);
    } else if (method === 'GET' && path === '/api/access/pay-methods') {
      response = await handlePayMethodsGet(request, env);
    } else if (method === 'GET' && path === '/api/access/sms-rules') {
      response = await handleSmsRulesGet(request, env);
    } else if (method === 'PUT' && path === '/api/access/sms-rules') {
      response = await handleSmsRulesUpdate(request, env);
    } else if (method === 'PUT' && path === '/api/access/pay-methods') {
      response = await handlePayMethodsUpdate(request, env);
    } else if (method === 'GET' && path === '/api/access/mfs-providers') {
      response = await handleMfsProvidersGet(request, env);
    } else if (method === 'PUT' && path === '/api/access/mfs-providers') {
      response = await handleMfsProvidersUpdate(request, env);
    } else if (method === 'POST' && path === '/api/access/pay-methods/qr') {
      response = await handlePayMethodQrUpload(request, env);
    } else if (method === 'GET' && path === '/api/access/influencers') {
      response = await handleInfluencersGet(request, env);
    } else if (method === 'POST' && path === '/api/access/influencers') {
      response = await handleInfluencerUpsert(request, env);
    } else if (method === 'POST' && path === '/api/access/influencers/quota') {
      response = await handleCouponQuota(request, env);
    } else if ((method === 'PATCH' || method === 'PUT') && path === '/api/access/influencers/terms') {
      response = await handleInfluencerCouponEdit(request, env);
    } else if (method === 'GET' && path === '/api/access/billing-settings') {
      response = await handleBillingSettingsGet(request, env);
    } else if (method === 'PUT' && path === '/api/access/billing-settings') {
      response = await handleBillingSettingsUpdate(request, env);
    } else if (method === 'GET' && path === '/api/access/admin-coupons') {
      response = await handleAdminCouponsGet(request, env);
    } else if ((method === 'POST' || method === 'PATCH' || method === 'PUT') && path === '/api/access/admin-coupons') {
      response = await handleAdminCouponUpsert(request, env);
    } else if (method === 'DELETE' && path === '/api/access/admin-coupons') {
      response = await handleAdminCouponDelete(request, env, url);
    } else if (method === 'GET' && path === '/api/access/free-grants') {
      response = await handleFreeGrantsGet(request, env);
    } else if (method === 'POST' && path === '/api/access/free-grants') {
      response = await handleFreeGrantSave(request, env);
    } else if (method === 'DELETE' && path === '/api/access/free-grants') {
      response = await handleFreeGrantDelete(request, env, url);
    } else if (method === 'GET' && path === '/api/access/admin/domain-diagnostic') {
      response = await handleAdminDomainDiagnostic(request, env, url);
    } else if (method === 'GET' && path === '/api/access/admin/edtech/quota') {
      response = await handleAdminEdtechQuotaGet(request, env, url);
    } else if (method === 'POST' && path === '/api/access/admin/edtech/quota') {
      response = await handleAdminEdtechQuotaAdjust(request, env);
    } else if (method === 'GET' && path === '/api/access/subadmins') {
      response = await handleSubAdminsGet(request, env);
    } else if (method === 'POST' && path === '/api/access/subadmins') {
      response = await handleSubAdminUpsert(request, env);
    } else if (method === 'GET' && path === '/api/access/teachers') {
      response = await handleTeachersList(request, env);
    } else if (method === 'POST' && path === '/api/access/teachers') {
      response = await handleTeacherGrant(request, env);
    } else if (method === 'POST' && path === '/api/access/teachers/revoke') {
      response = await handleTeacherRevoke(request, env);
    } else if (method === 'GET' && path === '/api/access/teacher/me') {
      response = await handleTeacherMe(request, env);
    } else if (method === 'POST' && path === '/api/access/teacher/join-link') {
      response = await handleTeacherJoinLink(request, env);
    } else if (method === 'POST' && path === '/api/access/exam-reports') {
      response = await handleExamReportCreate(request, env);
    } else if (method === 'GET' && path === '/api/access/exam-reports/mine') {
      response = await handleExamReportMine(request, env);
    } else if (method === 'GET' && path === '/api/access/teacher/exam-reports') {
      response = await handleTeacherExamReports(request, env);
    } else if (method === 'POST' && path === '/api/access/teacher/exam-reports/review') {
      response = await handleTeacherExamReportReview(request, env);
    } else if (method === 'GET' && path === '/api/access/influencer/me') {
      response = await handleInfluencerMe(request, env);
    } else if ((method === 'PATCH' || method === 'PUT') && path === '/api/access/influencer/coupon') {
      response = await handleInfluencerCouponUpdate(request, env);
    } else if (method === 'GET' && path === '/api/access/influencer/chat') {
      response = await handleInfluencerChatGet(request, env);
    } else if (method === 'POST' && path === '/api/access/influencer/chat') {
      response = await handleInfluencerChatSend(request, env);
    } else if (method === 'POST' && path === '/api/access/influencer/payout/request') {
      response = await handleInfluencerPayoutRequest(request, env);
    } else if (method === 'GET' && path === '/api/access/influencer/chat/ws') {
      response = await handleInfluencerChatSocket(request, env, url);
    } else if (method === 'GET' && path === '/api/access/influencer-payouts') {
      response = await handleInfluencerPayoutThreads(request, env);
    } else if (method === 'POST' && path === '/api/access/influencer-payouts/message') {
      response = await handleInfluencerPayoutMessage(request, env);
    } else if (method === 'POST' && path === '/api/access/influencer-payouts/payment-done') {
      response = await handleInfluencerPayoutDone(request, env);
    } else if (method === 'GET' && path === '/api/access/influencer-payouts/ws') {
      response = await handleInfluencerPayoutSocket(request, env, url);
    } else if (method === 'POST' && path === '/internal/support-authorize') {
      response = await handleSupportAuthorize(request, env);
    } else if (method === 'POST' && path === '/internal/coupons/validate') {
      response = await handleCouponValidate(request, env);
    } else if (method === 'POST' && path === '/internal/coupons/redeem') {
      response = await handleCouponRedeem(request, env);
    } else {
      response = jsonError(404, 'not_found', 'This endpoint does not exist.');
    }
  } catch (error) {
    response = dbFailure(error);
  }

  // A 101 WebSocket upgrade must be returned untouched (wrapping its body would break it).
  if (response.status === 101) return response;
  return path.startsWith('/api/') || path.startsWith('/internal/') ? withCors(response, request, env) : response;
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
