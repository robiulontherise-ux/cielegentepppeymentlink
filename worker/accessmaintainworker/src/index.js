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
  roleView,
  telesalesAccessView,
  teacherAccessView,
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
} from './coupons.js';
import { readPricing, savePricing, setServicePrice, setServiceVisibility, signPricingCatalog } from './pricing.js';
import {
  BILLING_SETTINGS_KV_KEY,
  incrementCouponMirrorUsage,
  readBillingSettings,
  readCouponMirror,
  saveBillingSettings,
  validateCouponTerms,
  writeCouponMirror,
} from '../../shared/influencerCoupons.js';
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
  signTeacherJoinToken,
  teacherJoinUrl,
  TEACHER_JOIN_ROLES,
} from '../../middle-worker/src/edtech.js';
import { payoutSummaryText } from './influencer-chat-core.js';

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

// Brand access: the brand owner (Neon `brands.user_id` -> `profiles.email`) or a
// platform Super Admin. A TeleSales member is only accepted when `allowMember`,
// and `denyTeacher` blocks the money paths for a teacher even if a TeleSales row
// exists for the same email.
async function authorizeBrand(request, env, brandId, { allowMember = false, denyTeacher = false } = {}) {
  const session = await requireSession(request, env);
  if (session.error) return session;
  const owner = await brandOwner(env, brandId);
  if (!owner) return { error: jsonError(404, 'brand_not_found', 'This brand does not exist.') };
  const role = await safeFindRole(env, session.email);
  const isOwner = normalizeEmail(owner.email) === session.email;
  if (isOwner || isSuperAdmin(role)) {
    return { ...session, owner, isOwner, role };
  }
  // A teacher only ever gets live class + syllabus: never an invoice, a payment
  // or an order, even if a TeleSales grant row exists for the same email.
  if (denyTeacher && isTeacher(role)) {
    return {
      error: jsonError(403, 'teacher_payment_denied', 'A teacher can only access live classes and the syllabus.'),
    };
  }
  if (allowMember) {
    const access = await getTelesalesAccess(env, brandId, session.email);
    if (access && access.status === 'active') {
      return { ...session, owner, isOwner: false, role, access };
    }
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
    status: 'active',
    granted_by_email: email,
    updated_at: '',
  };
}


// ---------- session / platform roles ----------

async function handleMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const role = await safeFindRole(env, session.email);
  const view = roleView(role);
  return jsonResponse({
    ok: true,
    email: session.email,
    client_id: session.clientId,
    role: view,
    permissions: view ? view.permissions : [],
    permission_keys: PERMISSION_KEYS,
  });
}

async function handleListRoles(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const rows = await listRoles(env);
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
  return jsonResponse({ ok: true, role: row });
}

async function handleRevokeRole(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  const email = normalizeEmail(body.email);
  if (!email) return jsonError(400, 'invalid_email', 'A valid email is required.');
  if (email === auth.email) return jsonError(400, 'cannot_revoke_self', 'You cannot revoke your own role.');
  const removed = await deleteRole(env, email, {
    role: String(body.role || '').trim().toLowerCase(),
    brandId: String(body.brand_id || '').trim(),
  });
  return jsonResponse({ ok: true, removed });
}

// ---------- TeleSales access (EMAIL ONLY) ----------

async function handleTelesalesList(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId);
  if (auth.error) return auth.error;
  const members = await listTelesales(env, brandId);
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
  });
  if (!grant.ok) return jsonError(400, grant.error, 'Select a page access level and at least one field for actions.');
  const access = await upsertTelesales(env, {
    clientId: auth.owner?.client_id || auth.clientId,
    brandId,
    memberEmail,
    pageAccess: grant.value.page_access,
    allowedFields: grant.value.allowed_fields,
    allowedActions: grant.value.allowed_actions,
    grantedByEmail: auth.email,
  });
  return jsonResponse({ ok: true, access }, 201);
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
  return jsonResponse({ ok: true, removed });
}

async function handleTelesalesMyAccess(request, env) {
  const url = new URL(request.url);
  const brandId = String(url.searchParams.get('brand_id') || '').trim();
  const auth = await authorizeBrand(request, env, brandId, { allowMember: true, denyTeacher: true });
  if (auth.error) return auth.error;
  const access = auth.isOwner || isSuperAdmin(auth.role)
    ? ownerAccessView(brandId, auth.email)
    : telesalesAccessView(auth.access);
  return jsonResponse({
    ok: true,
    brand_id: brandId,
    access,
    field_keys: INVOICE_FIELDS,
    action_keys: access ? access.allowed_actions : [],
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
  if (!memberAccess || (memberAccess.page_access === 'none' && !memberAccess.allowed_fields.length)) {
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
  const result = setServicePrice(pricing, body.service_id, body.price);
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
  return jsonResponse({
    ok: true,
    influencer: {
      email,
      status,
      influencer_profile_id: result.influencer_profile_id,
      coupon: result.coupon,
    },
    coupon_kv: mirror.ok ? mirror.coupon : null,
    role: roleView(roleRow),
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
  const { settings, source } = await readBillingSettings(env);
  return jsonResponse({ ok: true, kv_key: BILLING_SETTINGS_KV_KEY, source, billing_settings: settings });
}

async function handleBillingSettingsUpdate(request, env) {
  const auth = await requirePermission(request, env, 'pricing.edit');
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body) return jsonError(400, 'invalid_json', 'Send a valid JSON object body.');
  if (!Object.prototype.hasOwnProperty.call(body, 'show_coupon_box')) {
    return jsonError(400, 'missing_show_coupon_box', 'show_coupon_box (true/false) is required.');
  }
  const saved = await saveBillingSettings(env, { show_coupon_box: body.show_coupon_box });
  if (!saved.ok) {
    return jsonError(503, saved.error === 'kv_not_configured' ? 'kv_not_configured' : 'kv_write_failed', 'The billing settings could not be saved.');
  }
  return jsonResponse({ ok: true, kv_key: BILLING_SETTINGS_KV_KEY, billing_settings: saved.settings });
}

// ---------- sub-admins (exact button permissions) ----------

async function handleSubAdminsGet(request, env) {
  const auth = await requirePermission(request, env, 'subadmins.manage');
  if (auth.error) return auth.error;
  const rows = await listRoles(env, 'sub_admin');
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
  return jsonResponse({ ok: true, sub_admin: roleView(row) }, 201);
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
  const teacher = await upsertTeacher(env, {
    clientId: auth.owner?.client_id || auth.clientId,
    brandId,
    teacherEmail,
    status,
    grantedByEmail: auth.email,
  });
  return jsonResponse({ ok: true, teacher }, 201);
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
  return jsonResponse({ ok: true, removed });
}

// GET /api/access/teacher/me — the teacher's own live classes and syllabus ONLY.
async function handleTeacherMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const role = await safeFindRole(env, session.email);
  if (!isTeacher(role)) return jsonError(403, 'role_required', 'This email is not an active teacher.');
  const brands = await teacherBrands(env, session.email);
  const classes = await readTeacherClasses(env, brands);
  return jsonResponse({
    ok: true,
    teacher: teacherAccessView({ email: session.email, brands, classes }),
    role,
    class_count: classes.length,
    join_roles: TEACHER_JOIN_ROLES,
  });
}

// POST /api/access/teacher/join-link — a logged-in teacher signs their OWN host
// link. It is the exact same HMAC token the 1-click guest Teacher Join Link uses
// (`/api/nc/v1/live/join?token=`), so both stay compatible.
async function handleTeacherJoinLink(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const role = await safeFindRole(env, session.email);
  if (!isTeacher(role)) return jsonError(403, 'role_required', 'This email is not an active teacher.');
  const secret = String(env.HMAC_SECRET || '');
  if (!secret) return jsonError(503, 'hmac_secret_not_configured', 'HMAC_SECRET is not configured.');
  const body = (await readJson(request)) || {};
  const brands = await teacherBrands(env, session.email);
  const wantedBrandId = String(body.brand_id || '').trim();
  const brand = wantedBrandId
    ? brands.find((row) => String(row.brand_id) === wantedBrandId)
    : brands[0];
  if (!brand) return jsonError(403, 'brand_not_found', 'No live class brand is assigned to this email.');
  const courseId = String(body.course_id || '').trim();
  if (!courseId) return jsonError(400, 'missing_course', 'course_id is required.');
  const requestedRole = String(body.role || 'host').trim().toLowerCase();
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

// ---------- influencer self-service ----------

async function handleInfluencerMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  const role = await findRole(env, session.email);
  if (!isInfluencer(role)) return jsonError(403, 'role_required', 'This email is not an active influencer.');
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
  const role = await findRole(env, session.email);
  if (!isInfluencer(role)) {
    return { error: jsonError(403, 'role_required', 'This email is not an active influencer.') };
  }
  return { ...session, role };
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
  const role = await findRole(env, session.email);
  if (!isInfluencer(role)) return jsonError(403, 'role_required', 'This email is not an active influencer.');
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
  return jsonResponse({ ok: true, coupon: result.coupon });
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

