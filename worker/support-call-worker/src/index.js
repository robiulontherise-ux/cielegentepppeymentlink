// support-call-worker — a completely separate live AUDIO call channel for payment
// reports. It shares nothing with the EdTech live class (`nocode-middle-worker`):
// its own Worker, its own `SUPPORT_REALTIMEKIT_*` secrets and an audio-only preset.
//
// Routes (same-origin `socialagent.site/api/support-call/*`):
//   GET  /api/support-call/page?invoice_id=...      public, login-free call page
//   POST /api/support-call/verify                   report check (invoice -> report)
//   POST /api/support-call/join                     3x2s retry, audio-only room
//   GET  /api/support-call/status?call_id=...       customer call status
//   GET  /api/support-call/ws?call_id=...           customer WebSocket
//   GET  /api/support-call/admin/ws?token=...       admin presence WebSocket (hibernation)
//   GET  /api/support-call/admin/queue              live Waiting / Connected / Online
//   POST /api/support-call/admin/presence           online / busy / offline
//   POST /api/support-call/admin/answer             which invoice an admin picked up
//   POST /api/support-call/admin/end                end a call
//   GET  /api/support-call/health
//
// Fail-closed: without SUPPORT_REALTIMEKIT_APP_ID / SUPPORT_REALTIMEKIT_API_TOKEN the
// Worker answers 503 support_call_not_configured and never creates a fake room.

import { extractToken, verifyJwt } from '../../checkout-worker/src/jwt.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import { normalizeInvoiceId } from '../../support-report-worker/src/report-core.js';
import {
  CALL_RETRY_POLICY,
  SUPPORT_MEDIA_PRESET,
  SUPPORT_MESSAGES,
  buildSupportRoomRequest,
  supportAvailabilityStatus,
  supportCallConfigured,
  withCallRetry,
} from './call-core.js';
import { renderCallPage } from './call-page.js';

const SUPPORT_PERMISSION = 'support_calls.manage';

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

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' wss: https:; img-src 'self' data:; frame-ancestors *",
    },
  });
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

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > 128 * 1024) return { ok: false, error: 'payload_too_large' };
  try {
    const text = await request.text();
    if (!text || text.length > 128 * 1024) return { ok: false, error: 'payload_too_large' };
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { ok: true, value }
      : { ok: false, error: 'invalid_json' };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function hubStub(env) {
  return env.SUPPORT_CALL_HUB.get(env.SUPPORT_CALL_HUB.idFromName('support-call-hub'));
}


// ---------- report verification (support-report-worker, HMAC) ----------

async function reportStatusFor(env, invoiceId) {
  if (!env?.REPORT_WORKER || typeof env.REPORT_WORKER.fetch !== 'function') {
    return { ok: false, error: 'report_worker_unavailable' };
  }
  const secret = String(env?.HMAC_SECRET || '');
  // Preferred: HMAC-signed internal route (no public exposure at all).
  if (secret) {
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = await hmacSha256Hex(secret, `support-report-status|${invoiceId}|${ts}`);
    try {
      const response = await env.REPORT_WORKER.fetch('https://support-report-worker/api/support/internal/report-status', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ invoice_id: invoiceId, ts, signature }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return { ok: true, reported: data?.reported === true, report: data || null };
    } catch {
      // fall through to the public status endpoint
    }
  }
  // Fallback (no HMAC_SECRET on this Worker yet): the public, proof-free status route.
  try {
    const response = await env.REPORT_WORKER.fetch(
      `https://support-report-worker/api/support/report/${encodeURIComponent(invoiceId)}`,
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: data?.error || 'report_lookup_failed' };
    return {
      ok: true,
      reported: data?.reported === true,
      report: data?.reported
        ? { report_id: data.report_id, brand_unique_code: data.brand_unique_code, created_at: data.created_at }
        : null,
    };
  } catch {
    return { ok: false, error: 'report_worker_unavailable' };
  }
}

// ---------- admin authorization (JWT + accessmaintainworker RBAC) ----------

async function authorizeAdmin(request, env, tokenOverride = '') {
  const token = tokenOverride || extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  if (!env?.ACCESS_WORKER || typeof env.ACCESS_WORKER.fetch !== 'function') {
    return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker binding is not configured.') };
  }
  let email = '';
  if (env?.JWT_Secret) {
    const payload = await verifyJwt(token, env.JWT_Secret);
    if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
    email = text(payload.sub, 200).toLowerCase();
  }
  const secret = String(env?.HMAC_SECRET || '');
  const ts = String(Math.floor(Date.now() / 1000));
  // accessmaintainworker verifies the forwarded JWT itself, so this Worker needs no
  // JWT_Secret. When HMAC_SECRET is configured the hop is additionally signed.
  const signature = secret && email
    ? await hmacSha256Hex(secret, `support-authorize|${email}|${SUPPORT_PERMISSION}|${ts}`)
    : '';
  let data = {};
  try {
    const response = await env.ACCESS_WORKER.fetch('https://accessmaintainworker/internal/support-authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, permission: SUPPORT_PERMISSION, ts, signature, token }),
    });
    data = await response.json().catch(() => ({}));
    if (!response.ok || data?.allowed !== true) {
      if (response.status === 401) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
      return { error: jsonError(403, 'permission_denied', 'Your role does not include support_calls.manage.') };
    }
  } catch {
    return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker is unreachable.') };
  }
  return { email: data.email || email, role: data.role || null, token };
}

// ---------- RealtimeKit room (audio only, 3 x 2s retry) ----------

async function createSupportRoom(env, invoiceId) {
  const spec = buildSupportRoomRequest({
    accountId: env.SUPPORT_REALTIMEKIT_ACCOUNT_ID,
    appId: env.SUPPORT_REALTIMEKIT_APP_ID,
    orgId: env.SUPPORT_REALTIMEKIT_ORG_ID,
    token: env.SUPPORT_REALTIMEKIT_API_TOKEN,
    title: `Support call ${invoiceId}`,
  });
  if (!spec.ok) {
    const error = new Error(spec.error);
    error.status = 0;
    throw error;
  }
  const response = await fetch(spec.url, {
    method: 'POST',
    headers: spec.headers,
    body: JSON.stringify(spec.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success !== true) {
    const error = new Error(data?.errors?.[0]?.message || 'room_create_failed');
    error.status = response.status;
    throw error;
  }
  const result = data.result || {};
  return {
    meeting_id: String(result.id || result.meeting_id || '').slice(0, 120),
    join_url: String(result.join_link || result.link || result.url || '').slice(0, 500),
  };
}


// ---------- public: verify + join ----------

async function handleVerify(request, env) {
  const body = await readJson(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const invoiceId = normalizeInvoiceId(body.value.invoice_id);
  if (!invoiceId) return jsonError(400, 'invalid_invoice_id', 'Enter a valid invoice id.');
  const status = await reportStatusFor(env, invoiceId);
  if (!status.ok) return jsonError(503, status.error, 'The report service is unavailable.');
  let availability = null;
  if (status.reported === true && env?.SUPPORT_CALL_HUB && typeof env.SUPPORT_CALL_HUB.idFromName === 'function') {
    try {
      availability = await hubStub(env).adminAvailable();
    } catch {
      availability = null;
    }
  }
  const availabilityStatus = availability
    ? (availability.status || supportAvailabilityStatus(availability.counts))
    : '';
  return jsonResponse({
    ok: true,
    eligible: status.reported === true,
    invoice_id: invoiceId,
    report_id: status.report?.report_id || '',
    brand_unique_code: status.report?.brand_unique_code || '',
    availability_status: availabilityStatus,
    counts: availability?.counts || null,
    message: status.reported === true ? '' : SUPPORT_MESSAGES.report_required,
  });
}

async function handleJoin(request, env) {
  const body = await readJson(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const invoiceId = normalizeInvoiceId(body.value.invoice_id);
  const customerName = text(body.value.name, 120);
  if (!invoiceId) return jsonError(400, 'invalid_invoice_id', 'Enter a valid invoice id.');

  // 1. A report must exist — the Live Audio Call button is never unlocked without one.
  const status = await reportStatusFor(env, invoiceId);
  if (!status.ok) return jsonError(503, status.error, 'The report service is unavailable.');
  if (status.reported !== true) {
    return jsonError(403, 'report_required', SUPPORT_MESSAGES.report_required, { invoice_id: invoiceId });
  }
  const brandUniqueCode = String(status.report?.brand_unique_code || '').slice(0, 64);

  const hub = hubStub(env);

  // 2. No approved Admin / Super Admin ONLINE -> never open a room. This is checked
  // BEFORE the RealtimeKit config so the customer always sees the correct message.
  const availability = await hub.adminAvailable();
  if (!availability?.available) {
    return jsonError(409, 'support_admin_offline', SUPPORT_MESSAGES.no_admin_online, {
      availability_status: 'offline',
      counts: availability?.counts || null,
      retry: { attempts: 0, delay_ms: 0 },
    });
  }
  const preJoinStatus = availability?.status || supportAvailabilityStatus(availability?.counts);

  // 3. Fail-closed when the separate SUPPORT_REALTIMEKIT_* secrets are missing.
  if (!supportCallConfigured(env)) {
    return jsonError(503, 'support_call_not_configured', SUPPORT_MESSAGES.call_not_configured, {
      required_secrets: ['SUPPORT_REALTIMEKIT_ACCOUNT_ID', 'SUPPORT_REALTIMEKIT_APP_ID', 'SUPPORT_REALTIMEKIT_API_TOKEN'],
    });
  }

  // 4. An admin is online: retry 3 times with a 2 second gap on 429/5xx/concurrent.
  const retried = await withCallRetry(() => createSupportRoom(env, invoiceId), {
    attempts: CALL_RETRY_POLICY.attempts,
    delayMs: CALL_RETRY_POLICY.delay_ms,
  });
  if (!retried.ok) {
    return jsonError(503, 'line_busy', SUPPORT_MESSAGES.line_busy, {
      retry: { attempts: retried.attempts, delay_ms: CALL_RETRY_POLICY.delay_ms },
      errors: retried.errors.map((entry) => entry.status || entry.message).slice(0, 3),
    });
  }

  const registered = await hub.registerCall({
    invoiceId,
    brandUniqueCode,
    customerName,
    meetingId: retried.value.meeting_id,
    joinUrl: retried.value.join_url,
  });
  if (!registered?.ok) {
    return jsonError(503, registered?.error || 'call_register_failed', 'The call could not be queued.');
  }

  const queuePosition = Number(registered.queue_position) || 0;
  const availabilityStatus = registered.availability_status || preJoinStatus || 'online';
  const waitingMessage = queuePosition > 0
    ? (availabilityStatus === 'busy'
      ? `সব সাপোর্ট অ্যাডমিন এখন ব্যস্ত। আপনার সিরিয়াল: ${queuePosition} নম্বরে — একটু অপেক্ষা করুন।`
      : `আপনার সিরিয়াল: ${queuePosition} নম্বরে — একটু অপেক্ষা করুন।`)
    : 'Connecting...';

  return jsonResponse({
    ok: true,
    call_id: registered.call.call_id,
    invoice_id: invoiceId,
    brand_unique_code: brandUniqueCode,
    status: registered.call.status,
    queue_position: queuePosition,
    availability_status: availabilityStatus,
    counts: registered.counts || availability?.counts || null,
    meeting_id: registered.call.meeting_id,
    join_url: retried.value.join_url,
    audio_only: true,
    media: SUPPORT_MEDIA_PRESET,
    retry: { attempts: retried.attempts, delay_ms: CALL_RETRY_POLICY.delay_ms },
    message: waitingMessage,
  }, 201);
}

async function handleCallStatus(request, env, url) {
  const callId = text(url.searchParams.get('call_id'), 80);
  if (!callId) return jsonError(400, 'missing_call_id', 'call_id is required.');
  const result = await hubStub(env).callStatus({ callId });
  if (!result?.ok) return jsonError(404, 'call_not_found', 'This call does not exist.');
  return jsonResponse({
    ok: true,
    call: result.call,
    queue_position: Number(result.queue_position) || 0,
    availability_status: result.availability_status || '',
    counts: result.counts || null,
  });
}

// ---------- admin: live presence + queue ----------

async function handleAdminQueue(request, env) {
  const auth = await authorizeAdmin(request, env);
  if (auth.error) return auth.error;
  const snapshot = await hubStub(env).snapshot();
  return jsonResponse({ ok: true, admin: auth.email, ...snapshot });
}

async function handleAdminPresence(request, env) {
  const auth = await authorizeAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const status = text(body.value.status, 16).toLowerCase();
  if (!['online', 'busy', 'offline'].includes(status)) {
    return jsonError(400, 'invalid_status', 'status must be online, busy or offline.');
  }
  const result = await hubStub(env).presence({ email: auth.email, status });
  if (!result?.ok) return jsonError(400, result?.error || 'presence_failed', 'The presence could not be saved.');
  return jsonResponse({ ok: true, admin: result.admin, counts: result.counts });
}

async function handleAdminAnswer(request, env) {
  const auth = await authorizeAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const callId = text(body.value.call_id, 80);
  if (!callId) return jsonError(400, 'missing_call_id', 'call_id is required.');
  const result = await hubStub(env).answer({ callId, adminEmail: auth.email });
  if (!result?.ok) return jsonError(404, result?.error || 'call_not_found', 'This call could not be answered.');
  return jsonResponse({ ok: true, call: result.call, admin: auth.email });
}

async function handleAdminEnd(request, env) {
  const auth = await authorizeAdmin(request, env);
  if (auth.error) return auth.error;
  const body = await readJson(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const callId = text(body.value.call_id, 80);
  if (!callId) return jsonError(400, 'missing_call_id', 'call_id is required.');
  const result = await hubStub(env).end({ callId, reason: text(body.value.reason, 80) || 'admin_ended' });
  if (!result?.ok) return jsonError(404, result?.error || 'call_not_found', 'This call could not be ended.');
  return jsonResponse({ ok: true, call: result.call, admin: auth.email });
}

// ---------- WebSocket forwarding ----------

async function handleCustomerSocket(request, env, url) {
  const callId = text(url.searchParams.get('call_id'), 80);
  if (!callId) return jsonError(400, 'missing_call_id', 'call_id is required.');
  const target = new URL(request.url);
  target.searchParams.set('role', 'customer');
  target.searchParams.set('call_id', callId);
  return hubStub(env).fetch(new Request(target.toString(), request));
}

async function handleAdminSocket(request, env, url) {
  // Browsers cannot set an Authorization header on a WebSocket, so the JWT arrives in
  // `?token=`. The Worker verifies it + `support_calls.manage` before it forwards.
  const auth = await authorizeAdmin(request, env, text(url.searchParams.get('token'), 4096));
  if (auth.error) return auth.error;
  const target = new URL(request.url);
  target.searchParams.set('role', 'admin');
  target.searchParams.delete('token');
  const headers = new Headers(request.headers);
  headers.set('x-support-admin', auth.email);
  return hubStub(env).fetch(new Request(target.toString(), { headers, method: 'GET' }));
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
  if (method === 'GET' && (path === '/health' || path === '/api/support-call/health')) {
    response = jsonResponse({
      ok: true,
      service: 'support-call-worker',
      configured: supportCallConfigured(env),
      required_secrets: ['SUPPORT_REALTIMEKIT_ACCOUNT_ID', 'SUPPORT_REALTIMEKIT_APP_ID', 'SUPPORT_REALTIMEKIT_API_TOKEN'],
      audio_only: true,
      media: SUPPORT_MEDIA_PRESET,
      retry: CALL_RETRY_POLICY,
      hub: Boolean(env.SUPPORT_CALL_HUB),
      report_worker: Boolean(env.REPORT_WORKER),
      access_worker: Boolean(env.ACCESS_WORKER),
      jwt_secret: Boolean(env.JWT_Secret),
      hmac_secret: Boolean(env.HMAC_SECRET),
    });
  } else if (method === 'GET' && path === '/api/support-call/page') {
    response = htmlResponse(renderCallPage({ invoiceId: url.searchParams.get('invoice_id') || '' }));
  } else if (method === 'POST' && path === '/api/support-call/verify') {
    response = await handleVerify(request, env);
  } else if (method === 'POST' && path === '/api/support-call/join') {
    response = await handleJoin(request, env);
  } else if (method === 'GET' && path === '/api/support-call/status') {
    response = await handleCallStatus(request, env, url);
  } else if (method === 'GET' && path === '/api/support-call/ws') {
    response = await handleCustomerSocket(request, env, url);
  } else if (method === 'GET' && path === '/api/support-call/admin/ws') {
    response = await handleAdminSocket(request, env, url);
  } else if (method === 'GET' && path === '/api/support-call/admin/queue') {
    response = await handleAdminQueue(request, env);
  } else if (method === 'POST' && path === '/api/support-call/admin/presence') {
    response = await handleAdminPresence(request, env);
  } else if (method === 'POST' && path === '/api/support-call/admin/answer') {
    response = await handleAdminAnswer(request, env);
  } else if (method === 'POST' && path === '/api/support-call/admin/end') {
    response = await handleAdminEnd(request, env);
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
