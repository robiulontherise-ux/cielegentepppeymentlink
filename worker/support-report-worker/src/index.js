// support-report-worker — customer payment reports, private R2 proofs, sharded report
// storage and the 3-report brand auto-pause.
//
// Routes (same-origin `socialagent.site/api/support/*`):
//   POST /api/support/report                          public, no login (invoice_id + description + proof)
//   GET  /api/support/report/:invoice_id              public status (never returns the proof)
//   POST /api/support/internal/report-status          HMAC, support-call-worker only
//   GET  /api/support/admin/reports                   `invoices.view` or `support_calls.manage`
//   GET  /api/support/admin/reports/:id/proof         auth-gated private R2 read (401/403 without a role)
//   POST /api/support/admin/reports/:id/resolve       `support_calls.manage`
//   POST /api/support/admin/brands/:brand/pause       `support_calls.manage`
//   POST /api/support/admin/brands/:brand/unpause     `support_calls.manage`
//   GET  /api/support/admin/brands/:brand/pause-state `invoices.view` or `support_calls.manage`
//   GET  /api/support/admin/stats                     `support_calls.manage`
//   GET  /api/support/health
//
// Storage: R2 `socialagent-dispute-proofs` (private, no public domain) for proofs,
// `ReportIndexObject` for invoice -> shard routing + brand pause state and
// `ReportShardObject` (`report-shard-1`, `report-shard-2`, ...) for the report bodies.
// BRAND_KV `brand:pause:{brand}` is the mirror checkoutworker reads before it accepts a
// new payment. No report, call or chat row is ever written to Neon.

import { extractToken, verifyJwt } from '../../checkout-worker/src/jwt.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { normalizeBrandCode } from '../../shared/brandStore.js';
import { PAYMENT_PAUSED_MESSAGE } from '../../shared/brandPause.js';
import { normalizeInvoiceId } from './report-core.js';
import { MAX_PROOF_BYTES, parseProofDataUrl, proofErrorMessage, proofKey, safeProofName } from './proofs.js';
import { isPaidInvoiceStatus, renderReportPage } from '../../shared/reportPage.js';
import { sanitizeReportOrigin, sanitizeSupportContact } from '../../shared/successPage.js';

// NOTE: the Durable Object classes are exported by `src/worker-entry.js`, so this
// router stays importable from plain `node --test` (no `cloudflare:workers` import).

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const ADMIN_VIEW_PERMISSIONS = ['invoices.view', 'invoices.audit', 'support_calls.manage'];
const SUPPORT_PERMISSION = 'support_calls.manage';
const LOOKUP_LOCKED_MESSAGE = 'Report submission and priority live support are available only for verified paid invoices.';
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_LOOKUP = 20;
const RATE_LIMIT_MAX_SUBMIT = 10;
const rateBuckets = new Map();

export function resetReportRateLimits() {
  rateBuckets.clear();
}

function clientIp(request) {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return String(cf).trim().slice(0, 64);
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return String(fwd).split(',')[0].trim().slice(0, 64);
  return 'unknown';
}

function checkRateLimit(bucket, ip, maxRequests, now = Date.now()) {
  const key = `${bucket}:${ip}`;
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const list = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (list.length >= maxRequests) {
    const retryAfter = Math.max(1, Math.ceil((list[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    rateBuckets.set(key, list);
    return { allowed: false, retryAfter };
  }
  list.push(now);
  rateBuckets.set(key, list);
  if (rateBuckets.size > 2000) {
    for (const [k, vals] of rateBuckets.entries()) {
      if (!vals.some((ts) => ts > cutoff)) rateBuckets.delete(k);
    }
  }
  return { allowed: true, retryAfter: 0 };
}

async function readMerchantSupportContact(env, brandCode) {
  const kv = env?.BRAND_KV;
  if (!kv || !brandCode || typeof kv.get !== 'function') return { phone: '', whatsapp: '', live_call_url: '' };
  try {
    const raw = await kv.get(`brand:${brandCode}`);
    if (!raw) return { phone: '', whatsapp: '', live_call_url: '' };
    const parsed = JSON.parse(raw);
    return sanitizeSupportContact(parsed);
  } catch {
    return { phone: '', whatsapp: '', live_call_url: '' };
  }
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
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
    'access-control-allow-headers': 'authorization,content-type,x-requested-with',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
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

async function readJsonBody(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  let text = '';
  try {
    text = await request.text();
  } catch {
    return { ok: false, error: 'unreadable_body' };
  }
  if (!text || text.length > MAX_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'invalid_json' };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function indexStub(env) {
  return env.REPORT_INDEX.get(env.REPORT_INDEX.idFromName('report-index'));
}

function callPageUrl(env, invoiceId) {
  const base = text(env?.SUPPORT_CALL_URL, 400) || 'https://socialagent.site/api/support-call/page';
  return `${base}${base.includes('?') ? '&' : '?'}invoice_id=${encodeURIComponent(invoiceId)}`;
}


// ---------- invoice validation (no Neon) ----------

// `invoice:{brand}:{invoice_no}` is the canonical record. `invoice_lookup:{invoice_no}`
// is written by checkoutworker on every new invoice, so a customer only needs to type
// the invoice id. A fake / unknown invoice id is rejected with 404 invoice_not_found.
async function resolveInvoice(env, invoiceId, brandHint = '') {
  const invoice = normalizeInvoiceId(invoiceId);
  if (!invoice) return { ok: false, error: 'invalid_invoice_id' };
  const kv = env?.BRAND_KV;
  if (!kv || typeof kv.get !== 'function') return { ok: false, error: 'brand_kv_not_configured' };

  const hint = normalizeBrandCode(brandHint);
  const candidates = [];
  if (hint) candidates.push(hint);
  try {
    const looked = await kv.get(`invoice_lookup:${invoice}`);
    const code = normalizeBrandCode(String(looked || '').trim());
    if (code && !candidates.includes(code)) candidates.push(code);
  } catch {
    // ignore a KV hiccup; the explicit brand hint still works
  }

  for (const code of candidates) {
    try {
      const raw = await kv.get(`invoice:${code}:${invoice}`);
      if (!raw) continue;
      const record = JSON.parse(raw);
      if (record && typeof record === 'object') {
        return { ok: true, brand_unique_code: code, invoice: record };
      }
    } catch {
      // try the next candidate
    }
  }
  return { ok: false, error: 'invoice_not_found' };
}

// ---------- admin authorization (JWT + accessmaintainworker RBAC) ----------

async function authorizeAdmin(request, env, permissions) {
  const token = extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  if (!env?.ACCESS_WORKER || typeof env.ACCESS_WORKER.fetch !== 'function') {
    return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker binding is not configured.') };
  }
  const wanted = Array.isArray(permissions) ? permissions.filter(Boolean) : [permissions].filter(Boolean);
  const secret = String(env?.HMAC_SECRET || '');
  const ts = String(Math.floor(Date.now() / 1000));
  let email = '';
  if (env?.JWT_Secret) {
    const payload = await verifyJwt(token, env.JWT_Secret);
    if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
    email = text(payload.sub, 200).toLowerCase();
  }
  for (const permission of wanted) {
    // The raw session token is forwarded over the service binding; accessmaintainworker
    // verifies it itself, so this Worker needs no JWT_Secret. When HMAC_SECRET is also
    // configured the hop is additionally signed.
    const signature = secret && email
      ? await hmacSha256Hex(secret, `support-authorize|${email}|${permission}|${ts}`)
      : '';
    let data = {};
    try {
      const response = await env.ACCESS_WORKER.fetch('https://accessmaintainworker/internal/support-authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, permission, ts, signature, token }),
      });
      data = await response.json().catch(() => ({}));
      if (response.ok && data?.allowed === true) {
        return { email: data.email || email, role: data.role || null, permission };
      }
      if (response.status === 401) {
        return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
      }
    } catch {
      return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker is unreachable.') };
    }
  }
  return { error: jsonError(403, 'permission_denied', 'Your role does not include this permission.', { permission: wanted }) };
}

async function checkInternalSignature(env, body, signingText) {
  const secret = String(env?.HMAC_SECRET || '');
  if (!secret) return { ok: false, error: 'hmac_secret_not_configured' };
  const ts = Number(body?.ts);
  if (!Number.isInteger(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
    return { ok: false, error: 'signature_expired' };
  }
  const expected = await hmacSha256Hex(secret, signingText);
  const provided = String(body?.signature || '').trim().toLowerCase();
  if (!timingSafeEqualHex(expected, provided)) return { ok: false, error: 'invalid_signature' };
  return { ok: true };
}

// ---------- public: submit a report ----------

async function handleReportSubmit(request, env) {
  const limit = checkRateLimit('submit', clientIp(request), RATE_LIMIT_MAX_SUBMIT);
  if (!limit.allowed) {
    return jsonResponse(
      { ok: false, error: 'rate_limited', message: 'Too many report attempts. Please wait a minute and try again.' },
      429,
      { 'retry-after': String(limit.retryAfter) },
    );
  }
  const body = await readJsonBody(request);
  if (!body.ok) {
    const status = body.error === 'payload_too_large' ? 413 : 400;
    return jsonError(status, body.error, 'Send a valid JSON body (proof max 5 MB).');
  }
  const value = body.value;
  const invoiceId = normalizeInvoiceId(value.invoice_id);
  if (!invoiceId) return jsonError(400, 'invalid_invoice_id', 'Enter a valid invoice id.');
  const description = text(value.description, 4000);
  if (description.length < 10) {
    return jsonError(400, 'description_required', 'Please describe the problem (at least 10 characters).');
  }

  const resolved = await resolveInvoice(env, invoiceId, value.brand_unique_code);
  if (!resolved.ok) {
    if (resolved.error === 'invoice_not_found') {
      return jsonError(403, 'invoice_not_eligible', LOOKUP_LOCKED_MESSAGE);
    }
    return jsonError(503, resolved.error, 'The invoice store is not configured.');
  }
  if (!isPaidInvoiceStatus(resolved.invoice?.status)) {
    return jsonError(403, 'invoice_not_paid', LOOKUP_LOCKED_MESSAGE);
  }
  const brand = resolved.brand_unique_code;

  const bucket = env?.DISPUTE_PROOFS;
  if (!bucket || typeof bucket.put !== 'function') {
    return jsonError(503, 'r2_not_configured', 'The private proof bucket is not configured.');
  }

  const stub = indexStub(env);
  // 1 invoice_id = max 1 report: a repeat returns the existing report and never adds a
  // brand count (or a second proof upload).
  const existing = await stub.reportForInvoice({ invoiceId });
  if (existing?.ok === true) {
    return jsonResponse({
      ok: true,
      duplicate: true,
      report: existing.report,
      brand_unique_code: brand,
      message: 'This invoice already has a report. Our support team can see it.',
      live_call: { eligible: true, url: callPageUrl(env, invoiceId) },
    });
  }

  let proof = null;
  let uploadedKey = '';
  const proofData = value.proof || value.proof_data_url || '';
  if (proofData) {
    const maxBytes = Number(env.MAX_PROOF_BYTES) || MAX_PROOF_BYTES;
    const parsed = parseProofDataUrl(proofData, { maxBytes });
    if (!parsed.ok) return jsonError(400, parsed.error, proofErrorMessage(parsed.error));
    const reportHint = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    uploadedKey = proofKey({
      brandUniqueCode: brand,
      invoiceId,
      reportId: reportHint,
      extension: parsed.extension,
    });
    try {
      await bucket.put(uploadedKey, parsed.bytes, {
        httpMetadata: { contentType: parsed.contentType, cacheControl: 'private, no-store' },
        customMetadata: { invoice_id: invoiceId, brand_unique_code: brand },
      });
    } catch {
      return jsonError(503, 'r2_upload_failed', 'The proof could not be stored.');
    }
    proof = {
      key: uploadedKey,
      name: safeProofName(value.proof_name || `proof.${parsed.extension}`),
      type: parsed.contentType,
      size: parsed.size,
    };
  }

  const result = await stub.submit({ invoiceId, brandUniqueCode: brand, description, proof });
  if (!result || result.ok !== true) {
    if (uploadedKey) await bucket.delete(uploadedKey).catch(() => null);
    if (result?.error === 'invalid_invoice_id') {
      return jsonError(400, 'invalid_invoice_id', 'Enter a valid invoice id.');
    }
    return jsonError(503, result?.error || 'report_failed', 'The report could not be saved.');
  }
  if (result.duplicate === true) {
    if (uploadedKey) await bucket.delete(uploadedKey).catch(() => null);
    return jsonResponse({
      ok: true,
      duplicate: true,
      report: result.report,
      brand_unique_code: brand,
      live_call: { eligible: true, url: callPageUrl(env, invoiceId) },
    });
  }

  return jsonResponse({
    ok: true,
    duplicate: false,
    report: result.report,
    brand_unique_code: brand,
    payment_paused: result.payment_paused === true,
    paused_now: result.paused_now === true,
    pause_message: result.payment_paused === true ? PAYMENT_PAUSED_MESSAGE : '',
    live_call: { eligible: true, url: callPageUrl(env, invoiceId) },
    message: 'Your report is saved. You can start a live audio call with support.',
  }, 201);
}

// ---------- public: invoice-ID-gated lookup (zero PII) ----------

async function handleInvoiceLookup(request, env, url) {
  const limit = checkRateLimit('lookup', clientIp(request), RATE_LIMIT_MAX_LOOKUP);
  if (!limit.allowed) {
    return jsonResponse(
      { ok: false, error: 'rate_limited', message: 'Too many verification attempts. Please wait a minute and try again.' },
      429,
      { 'retry-after': String(limit.retryAfter) },
    );
  }
  const rawId = url.searchParams.get('invoice_id') || url.searchParams.get('invoice') || '';
  const invoiceId = normalizeInvoiceId(rawId);
  if (!invoiceId) {
    return jsonResponse({
      ok: true,
      eligible: false,
      status: 'locked',
      live_call: { eligible: false, url: '' },
      message: LOOKUP_LOCKED_MESSAGE,
    });
  }
  const resolved = await resolveInvoice(env, invoiceId);
  if (!resolved.ok) {
    if (resolved.error === 'brand_kv_not_configured') {
      return jsonError(503, resolved.error, 'The invoice store is not configured.');
    }
    return jsonResponse({
      ok: true,
      eligible: false,
      status: 'locked',
      live_call: { eligible: false, url: '' },
      message: LOOKUP_LOCKED_MESSAGE,
    });
  }
  if (!isPaidInvoiceStatus(resolved.invoice?.status)) {
    return jsonResponse({
      ok: true,
      eligible: false,
      status: 'locked',
      live_call: { eligible: false, url: '' },
      message: LOOKUP_LOCKED_MESSAGE,
    });
  }

  let existingReport = null;
  if (env?.REPORT_INDEX && typeof env.REPORT_INDEX.idFromName === 'function') {
    try {
      const res = await indexStub(env).reportForInvoice({ invoiceId });
      if (res?.ok && res.report) existingReport = res.report;
    } catch {
      existingReport = null;
    }
  }
  const supportContact = await readMerchantSupportContact(env, resolved.brand_unique_code);
  return jsonResponse({
    ok: true,
    eligible: true,
    status: 'paid',
    invoice_id: invoiceId,
    already_reported: Boolean(existingReport),
    report_id: existingReport?.report_id || '',
    live_call: { eligible: true, url: callPageUrl(env, invoiceId) },
    support_contact: supportContact,
  });
}

// ---------- public: report status (no proof, no description) ----------

async function handleReportStatus(env, invoiceIdParam) {
  const invoiceId = normalizeInvoiceId(decodeURIComponent(String(invoiceIdParam || '')));
  if (!invoiceId) return jsonError(400, 'invalid_invoice_id', 'Enter a valid invoice id.');
  const stub = indexStub(env);
  const result = await stub.reportForInvoice({ invoiceId });
  if (!result?.ok) {
    return jsonResponse({ ok: true, reported: false, invoice_id: invoiceId, live_call: { eligible: false, url: '' } });
  }
  return jsonResponse({
    ok: true,
    reported: true,
    invoice_id: invoiceId,
    report_id: result.report.report_id,
    brand_unique_code: result.report.brand_unique_code,
    created_at: result.report.created_at,
    live_call: { eligible: true, url: callPageUrl(env, invoiceId) },
  });
}

// ---------- internal: support-call-worker verification (HMAC) ----------

async function handleInternalReportStatus(request, env) {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const invoiceId = normalizeInvoiceId(body.value.invoice_id);
  const ts = String(body.value.ts || '');
  if (!invoiceId) return jsonError(400, 'invalid_invoice_id', 'invoice_id is required.');
  const check = await checkInternalSignature(env, { ts, signature: body.value.signature }, `support-report-status|${invoiceId}|${ts}`);
  if (!check.ok) return jsonError(401, check.error, 'The internal report signature is not valid.');

  const result = await indexStub(env).reportForInvoice({ invoiceId });
  if (!result?.ok) {
    return jsonResponse({ ok: true, reported: false, invoice_id: invoiceId });
  }
  return jsonResponse({
    ok: true,
    reported: true,
    invoice_id: invoiceId,
    report_id: result.report.report_id,
    brand_unique_code: result.report.brand_unique_code,
    created_at: result.report.created_at,
  });
}

// ---------- admin: reports, pause / unpause, stats ----------

async function handleAdminReports(request, env, url) {
  const auth = await authorizeAdmin(request, env, ADMIN_VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  const brand = normalizeBrandCode(url.searchParams.get('brand') || '');
  const limit = Number(url.searchParams.get('limit')) || 100;
  const stub = indexStub(env);
  const listed = await stub.list({ brandUniqueCode: brand, limit });
  const reports = Array.isArray(listed?.reports) ? listed.reports : [];
  const brands = {};
  for (const code of [...new Set(reports.map((entry) => entry.brand_unique_code))].slice(0, 50)) {
    const state = await stub.pauseState({ brandUniqueCode: code });
    if (state?.ok) brands[code] = state.brand;
  }
  return jsonResponse({
    ok: true,
    reports,
    brands,
    shards: listed?.shards || [],
    active_shard: listed?.active_shard || '',
    permissions: { viewer: auth.permission, email: auth.email },
  });
}

async function handleAdminProof(request, env, reportId) {
  const auth = await authorizeAdmin(request, env, ADMIN_VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  const stub = indexStub(env);
  const found = await stub.reportById({ reportId: decodeURIComponent(String(reportId || '')) });
  if (!found?.ok) return jsonError(404, 'report_not_found', 'This report does not exist.');
  const shard = env.REPORT_SHARD.get(env.REPORT_SHARD.idFromName(found.report.shard));
  const record = await shard.get({ reportId: found.report.report_id });
  const key = record?.proof?.key || found.report?.proof?.key || '';
  if (!key) return jsonError(404, 'proof_not_found', 'This report has no proof file.');
  const bucket = env?.DISPUTE_PROOFS;
  if (!bucket || typeof bucket.get !== 'function') {
    return jsonError(503, 'r2_not_configured', 'The private proof bucket is not configured.');
  }
  const object = await bucket.get(key);
  if (!object) return jsonError(404, 'proof_not_found', 'The proof file is no longer available.');
  const type = String(record?.proof?.type || found.report?.proof?.type || 'application/octet-stream');
  const name = safeProofName(record?.proof?.name || found.report?.proof?.name || 'proof');
  return new Response(object.body, {
    status: 200,
    headers: {
      'content-type': type,
      'content-length': String(object.size || ''),
      'cache-control': 'private, no-store',
      'content-disposition': `inline; filename="${name}"`,
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

async function handleAdminPause(request, env, brandParam, pause) {
  const auth = await authorizeAdmin(request, env, SUPPORT_PERMISSION);
  if (auth.error) return auth.error;
  const brand = normalizeBrandCode(decodeURIComponent(String(brandParam || '')));
  if (!brand) return jsonError(400, 'invalid_brand', 'Choose a valid brand_unique_code.');
  const stub = indexStub(env);
  const result = pause
    ? await stub.pause({ brandUniqueCode: brand, byEmail: auth.email })
    : await stub.unpause({ brandUniqueCode: brand, byEmail: auth.email });
  if (!result?.ok) return jsonError(503, result?.error || 'pause_failed', 'The brand pause state could not be saved.');
  return jsonResponse({
    ok: true,
    payment_paused: result.brand.payment_paused === true,
    already: result.already === true,
    added_ms: result.added_ms || 0,
    expiry_extension_ms: result.brand.expiry_extension_ms || 0,
    brand: result.brand,
  });
}

async function handleAdminPauseState(request, env, brandParam) {
  const auth = await authorizeAdmin(request, env, ADMIN_VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  const brand = normalizeBrandCode(decodeURIComponent(String(brandParam || '')));
  if (!brand) return jsonError(400, 'invalid_brand', 'Choose a valid brand_unique_code.');
  const state = await indexStub(env).pauseState({ brandUniqueCode: brand });
  return jsonResponse({ ok: true, brand: state?.brand || null });
}

async function handleAdminResolve(request, env, reportIdParam) {
  const auth = await authorizeAdmin(request, env, SUPPORT_PERMISSION);
  if (auth.error) return auth.error;
  const reportId = text(decodeURIComponent(String(reportIdParam || '')), 80);
  if (!reportId) return jsonError(400, 'invalid_report_id', 'Enter a valid report id.');
  let resolved = true;
  if (request.headers.get('content-type')?.includes('application/json')) {
    const body = await readJsonBody(request);
    if (body.ok && typeof body.value.resolved === 'boolean') resolved = body.value.resolved;
  }
  const stub = indexStub(env);
  if (typeof stub.resolve !== 'function') {
    return jsonError(503, 'resolve_not_supported', 'Report resolve is not supported.');
  }
  const result = await stub.resolve({ reportId, byEmail: auth.email, resolved });
  if (!result?.ok) {
    const status = result?.error === 'report_not_found' ? 404 : 503;
    return jsonError(status, result?.error || 'resolve_failed', 'Could not update the report status.');
  }
  return jsonResponse({
    ok: true,
    already: result.already === true,
    report: result.report,
  });
}

async function handleAdminStats(request, env) {
  const auth = await authorizeAdmin(request, env, SUPPORT_PERMISSION);
  if (auth.error) return auth.error;
  const stats = await indexStub(env).stats();
  return jsonResponse({ ok: true, ...(stats || {}) });
}


// ---------- router ----------

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  let response;
  if (method === 'GET' && (path === '/health' || path === '/api/support/health')) {
    response = jsonResponse({
      ok: true,
      service: 'support-report-worker',
      kv: Boolean(env.BRAND_KV),
      r2: Boolean(env.DISPUTE_PROOFS),
      report_index: Boolean(env.REPORT_INDEX),
      report_shard: Boolean(env.REPORT_SHARD),
      access_worker: Boolean(env.ACCESS_WORKER),
      jwt_secret: Boolean(env.JWT_Secret),
      hmac_secret: Boolean(env.HMAC_SECRET),
    });
  } else if (method === 'GET' && path === '/report') {
    const base = sanitizeReportOrigin(env?.SUPPORT_BASE_URL || url.origin);
    response = new Response(
      renderReportPage({
        prefillInvoice: url.searchParams.get('invoice') || url.searchParams.get('invoice_id') || '',
        supportBaseUrl: base,
        lookupUrl: `${base}/api/support/lookup`,
        reportUrl: `${base}/api/support/report`,
      }),
      {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'strict-origin-when-cross-origin',
          'x-robots-tag': 'noindex, nofollow',
        },
      },
    );
  } else if (method === 'GET' && path === '/api/support/lookup') {
    response = await handleInvoiceLookup(request, env, url);
  } else if (method === 'POST' && path === '/api/support/report') {
    response = await handleReportSubmit(request, env);
  } else if (method === 'POST' && path === '/api/support/internal/report-status') {
    response = await handleInternalReportStatus(request, env);
  } else if (method === 'GET' && path === '/api/support/admin/reports') {
    response = await handleAdminReports(request, env, url);
  } else if (method === 'GET' && path === '/api/support/admin/stats') {
    response = await handleAdminStats(request, env);
  } else if (method === 'GET' && path.startsWith('/api/support/admin/reports/') && path.endsWith('/proof')) {
    const reportId = path.slice('/api/support/admin/reports/'.length, -'/proof'.length);
    response = await handleAdminProof(request, env, reportId);
  } else if (method === 'POST' && path.startsWith('/api/support/admin/reports/') && path.endsWith('/resolve')) {
    const reportId = path.slice('/api/support/admin/reports/'.length, -'/resolve'.length);
    response = await handleAdminResolve(request, env, reportId);
  } else if (method === 'POST' && path.startsWith('/api/support/admin/brands/') && path.endsWith('/pause')) {
    const brand = path.slice('/api/support/admin/brands/'.length, -'/pause'.length);
    response = await handleAdminPause(request, env, brand, true);
  } else if (method === 'POST' && path.startsWith('/api/support/admin/brands/') && path.endsWith('/unpause')) {
    const brand = path.slice('/api/support/admin/brands/'.length, -'/unpause'.length);
    response = await handleAdminPause(request, env, brand, false);
  } else if (method === 'GET' && path.startsWith('/api/support/admin/brands/') && path.endsWith('/pause-state')) {
    const brand = path.slice('/api/support/admin/brands/'.length, -'/pause-state'.length);
    response = await handleAdminPauseState(request, env, brand);
  } else if (method === 'GET' && path.startsWith('/api/support/report/')) {
    response = await handleReportStatus(env, path.slice('/api/support/report/'.length));
  } else {
    response = jsonError(404, 'not_found', 'This endpoint does not exist.');
  }

  return withCors(response, request, env);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
