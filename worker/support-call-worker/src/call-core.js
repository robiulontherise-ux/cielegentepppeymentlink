// Pure helpers for support-call-worker (no Cloudflare imports, unit testable).
//
// Rules encoded here:
//   * No approved Admin / Super Admin ONLINE -> do not open a room at all; show
//     "এই মুহূর্তে কোনো সাপোর্ট অ্যাডমিন অনলাইনে নেই। আপনার রিপোর্ট জমা আছে — কিছুক্ষণ পর আবার চেষ্টা করুন।"
//   * An admin IS online but RealtimeKit answers 429 / 5xx / concurrent -> retry 3 times
//     with a 2 second gap; only then show "সব লাইন ব্যস্ত, কিছুক্ষণ পর চেষ্টা করুন।"
//   * Support calls are AUDIO ONLY (video + screen share disabled), unlike the EdTech
//     live class which keeps camera + audio + screen share enabled.

export const ADMIN_ONLINE_WINDOW_MS = 90 * 1000;
export const ADMIN_STATUSES = Object.freeze(['online', 'busy', 'offline']);
export const CALL_RETRY_POLICY = Object.freeze({ attempts: 3, delay_ms: 2000 });

export const SUPPORT_MEDIA_PRESET = Object.freeze({
  audio: true,
  video: false,
  screen_share: false,
  preset_name: 'audio_only',
  audio_only: true,
});

export const SUPPORT_MESSAGES = Object.freeze({
  no_admin_online: 'এই মুহূর্তে কোনো সাপোর্ট অ্যাডমিন অনলাইনে নেই। আপনার রিপোর্ট জমা আছে — কিছুক্ষণ পর আবার চেষ্টা করুন।',
  all_agents_busy: 'সব সাপোর্ট অ্যাডমিন এখন অন্য কলে ব্যস্ত আছেন। অনুগ্রহ করে একটু অপেক্ষা করুন।',
  line_busy: 'সব লাইন ব্যস্ত, কিছুক্ষণ পর চেষ্টা করুন।',
  report_required: 'এই ইনভয়েসের জন্য কোনো রিপোর্ট পাওয়া যায়নি। আগে রিপোর্ট জমা দিন, তারপর Live Audio Call করুন।',
  call_not_configured: 'Support call এখনো কনফিগার করা হয়নি।',
  connecting: 'Connecting...',
});

function text(value, max = 160) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export function normalizeAdminEmail(value) {
  const email = text(value, 200).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

export function normalizeAdminStatus(value) {
  const status = text(value, 16).toLowerCase();
  return ADMIN_STATUSES.includes(status) ? status : '';
}

export function emptyHubState() {
  return { version: 1, admins: {}, calls: {}, counter: 0 };
}

export function normalizeHubState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const admins = {};
  for (const [email, entry] of Object.entries(source.admins && typeof source.admins === 'object' ? source.admins : {})) {
    const normalized = normalizeAdminEmail(email);
    const status = normalizeAdminStatus(entry?.status);
    if (!normalized || !status) continue;
    admins[normalized] = {
      email: normalized,
      status,
      updated_at: text(entry?.updated_at, 40),
      call_id: text(entry?.call_id, 80),
    };
  }
  const calls = {};
  for (const [callId, entry] of Object.entries(source.calls && typeof source.calls === 'object' ? source.calls : {})) {
    const id = text(callId, 80);
    if (!id) continue;
    const status = ['waiting', 'connected', 'ended'].includes(String(entry?.status || '')) ? String(entry.status) : 'waiting';
    calls[id] = {
      call_id: id,
      invoice_id: text(entry?.invoice_id, 128),
      brand_unique_code: text(entry?.brand_unique_code, 64),
      customer_name: text(entry?.customer_name, 120),
      status,
      admin_email: normalizeAdminEmail(entry?.admin_email),
      created_at: text(entry?.created_at, 40),
      connected_at: text(entry?.connected_at, 40),
      ended_at: text(entry?.ended_at, 40),
      meeting_id: text(entry?.meeting_id, 120),
      join_url: text(entry?.join_url, 500),
      end_reason: text(entry?.end_reason, 80),
    };
  }
  return { version: 1, admins, calls, counter: int(source.counter, 0) };
}

export function adminIsFresh(entry, now = Date.now()) {
  if (!entry || entry.status === 'offline') return false;
  const seen = Date.parse(entry.updated_at || '');
  return Number.isFinite(seen) && now - seen <= ADMIN_ONLINE_WINDOW_MS;
}

// `online` = free and fresh, `busy` = on a call but still present.
export function adminCounts(state, now = Date.now()) {
  const normalized = normalizeHubState(state);
  const counts = { online: 0, busy: 0, offline: 0, available: 0 };
  for (const entry of Object.values(normalized.admins)) {
    if (!adminIsFresh(entry, now)) {
      counts.offline += 1;
      continue;
    }
    if (entry.status === 'busy') counts.busy += 1;
    else counts.online += 1;
  }
  counts.available = counts.online;
  return counts;
}

export function hasSupportAdmin(state, now = Date.now()) {
  const counts = adminCounts(state, now);
  return counts.online + counts.busy > 0;
}

export function setAdminPresence(state, { email, status = 'online', now = Date.now(), callId = '' } = {}) {
  const normalized = normalizeHubState(state);
  const admin = normalizeAdminEmail(email);
  const wanted = normalizeAdminStatus(status);
  if (!admin || !wanted) return { ok: false, error: 'invalid_presence', state: normalized };
  normalized.admins[admin] = {
    email: admin,
    status: wanted,
    updated_at: new Date(now).toISOString(),
    call_id: text(callId, 80),
  };
  return { ok: true, state: normalized, admin: normalized.admins[admin], counts: adminCounts(normalized, now) };
}

export function newCallId(now = Date.now(), counter = 0) {
  return `SC-${now.toString(36).toUpperCase()}-${String(counter).padStart(3, '0')}`;
}

export function createCall(state, {
  invoiceId = '',
  brandUniqueCode = '',
  customerName = '',
  meetingId = '',
  joinUrl = '',
  now = Date.now(),
} = {}) {
  const normalized = normalizeHubState(state);
  const invoice = text(invoiceId, 128);
  if (!invoice) return { ok: false, error: 'invalid_invoice_id', state: normalized };
  const existing = Object.values(normalized.calls).find(
    (call) => call.invoice_id === invoice && call.status !== 'ended',
  );
  if (existing) return { ok: true, already: true, call: existing, state: normalized };
  const counter = normalized.counter + 1;
  const call = {
    call_id: newCallId(now, counter),
    invoice_id: invoice,
    brand_unique_code: text(brandUniqueCode, 64),
    customer_name: text(customerName, 120),
    status: 'waiting',
    admin_email: '',
    created_at: new Date(now).toISOString(),
    connected_at: '',
    ended_at: '',
    meeting_id: text(meetingId, 120),
    join_url: text(joinUrl, 500),
    end_reason: '',
  };
  normalized.counter = counter;
  normalized.calls[call.call_id] = call;
  return { ok: true, already: false, call, state: normalized };
}

export function answerCall(state, { callId = '', adminEmail = '', now = Date.now() } = {}) {
  const normalized = normalizeHubState(state);
  const call = normalized.calls[text(callId, 80)];
  const admin = normalizeAdminEmail(adminEmail);
  if (!call) return { ok: false, error: 'call_not_found', state: normalized };
  if (!admin) return { ok: false, error: 'invalid_admin', state: normalized };
  if (call.status === 'ended') return { ok: false, error: 'call_ended', state: normalized };
  call.status = 'connected';
  call.admin_email = admin;
  call.connected_at = call.connected_at || new Date(now).toISOString();
  normalized.calls[call.call_id] = call;
  normalized.admins[admin] = {
    email: admin,
    status: 'busy',
    updated_at: new Date(now).toISOString(),
    call_id: call.call_id,
  };
  return { ok: true, call, state: normalized, admin: normalized.admins[admin] };
}

export function endCall(state, { callId = '', now = Date.now(), reason = 'ended' } = {}) {
  const normalized = normalizeHubState(state);
  const call = normalized.calls[text(callId, 80)];
  if (!call) return { ok: false, error: 'call_not_found', state: normalized };
  if (call.status === 'ended') return { ok: true, already: true, call, state: normalized };
  call.status = 'ended';
  call.ended_at = new Date(now).toISOString();
  call.end_reason = text(reason, 80) || 'ended';
  normalized.calls[call.call_id] = call;
  if (call.admin_email && normalized.admins[call.admin_email]) {
    normalized.admins[call.admin_email] = {
      ...normalized.admins[call.admin_email],
      status: 'online',
      call_id: '',
      updated_at: new Date(now).toISOString(),
    };
  }
  return { ok: true, already: false, call, state: normalized };
}

export function supportAvailabilityStatus(counts = {}) {
  const online = Number(counts?.admins_online ?? counts?.online) || 0;
  const busy = Number(counts?.admins_busy ?? counts?.busy) || 0;
  if (online > 0) return 'online';
  if (busy > 0) return 'busy';
  return 'offline';
}

export function queuePositionFor(state, callId, now = Date.now()) {
  const id = text(callId, 80);
  if (!id) return 0;
  const view = queueView(state, now);
  const index = view.waiting.findIndex((call) => call.call_id === id);
  return index >= 0 ? index + 1 : 0;
}

export function queueView(state, now = Date.now()) {
  const normalized = normalizeHubState(state);
  const calls = Object.values(normalized.calls);
  const waiting = calls
    .filter((call) => call.status === 'waiting')
    .sort((a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0));
  const connected = calls.filter((call) => call.status === 'connected');
  const counts = adminCounts(normalized, now);
  return {
    waiting,
    connected,
    counts: {
      waiting: waiting.length,
      connected: connected.length,
      admins_online: counts.online,
      admins_busy: counts.busy,
    },
    admins: Object.values(normalized.admins).map((entry) => ({
      email: entry.email,
      status: adminIsFresh(entry, now) ? entry.status : 'offline',
      call_id: entry.call_id,
      updated_at: entry.updated_at,
    })),
    server_time: new Date(now).toISOString(),
  };
}

// 429 (rate limit), 5xx and "concurrent" RealtimeKit answers are retryable.
export function isRetryableStatus(status) {
  const code = Number(status);
  return code === 409 || code === 429 || (code >= 500 && code <= 599);
}

export function isRetryableError(error) {
  if (!error) return false;
  if (typeof error === 'object') {
    if (isRetryableStatus(error.status)) return true;
    const message = String(error.message || error.error || '').toLowerCase();
    return message.includes('concurrent') || message.includes('rate limit') || message.includes('timeout');
  }
  const message = String(error).toLowerCase();
  return message.includes('concurrent') || message.includes('rate limit') || message.includes('timeout');
}

// Runs `fn(attempt)` up to `attempts` times with `delayMs` between failures. Only a
// retryable failure is retried; anything else returns immediately.
export async function withCallRetry(fn, {
  attempts = CALL_RETRY_POLICY.attempts,
  delayMs = CALL_RETRY_POLICY.delay_ms,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isRetryable = isRetryableError,
} = {}) {
  const max = Math.max(Math.trunc(Number(attempts)) || 1, 1);
  const gap = Math.max(Math.trunc(Number(delayMs)) || 0, 0);
  const errors = [];
  for (let attempt = 1; attempt <= max; attempt += 1) {
    try {
      const value = await fn(attempt);
      return { ok: true, value, attempts: attempt, errors };
    } catch (error) {
      errors.push({ attempt, message: String(error?.message || error || 'failed'), status: error?.status || 0 });
      if (attempt >= max || !isRetryable(error)) {
        return { ok: false, attempts: attempt, errors, busy: isRetryable(error) && attempt >= max, error };
      }
      if (gap) await sleep(gap);
    }
  }
  return { ok: false, attempts: max, errors, busy: true };
}

// RealtimeKit meeting create request (audio-only preset for support calls).
export function buildSupportRoomRequest({ accountId = '', appId = '', orgId = '', token = '', title = '' } = {}) {
  if (!accountId || !appId || !token) return { ok: false, error: 'support_call_not_configured' };
  return {
    ok: true,
    url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/realtime/kit/${encodeURIComponent(appId)}/meetings`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: {
      title: text(title, 120) || 'Support audio call',
      preset_name: SUPPORT_MEDIA_PRESET.preset_name,
      audio_only: true,
      video_enabled: false,
      screenshare_enabled: false,
      org_id: text(orgId, 64),
    },
  };
}

export function supportCallConfigured(env = {}) {
  const account = text(env.SUPPORT_REALTIMEKIT_ACCOUNT_ID || env.SUPPORT_REALTIMEKIT_APP_ID, 64);
  return Boolean(account && text(env.SUPPORT_REALTIMEKIT_APP_ID, 64) && text(env.SUPPORT_REALTIMEKIT_API_TOKEN, 400));
}

export default {
  ADMIN_ONLINE_WINDOW_MS,
  ADMIN_STATUSES,
  CALL_RETRY_POLICY,
  SUPPORT_MEDIA_PRESET,
  SUPPORT_MESSAGES,
  emptyHubState,
  normalizeHubState,
  adminCounts,
  adminIsFresh,
  hasSupportAdmin,
  setAdminPresence,
  createCall,
  answerCall,
  endCall,
  queueView,
  queuePositionFor,
  supportAvailabilityStatus,
  isRetryableStatus,
  isRetryableError,
  withCallRetry,
  buildSupportRoomRequest,
  supportCallConfigured,
};

