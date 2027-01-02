// Browser client for accessmaintainworker (same-origin `socialagent.site/api/access`).
//
// The dashboard never sends a role: every request carries the authworker session
// JWT and the Worker re-reads the role from the existing Neon tables
// (`profiles.is_super_admin` / `is_sub_admin` + `permissions`,
// `brand_memberships` for teachers, `influencer_profiles`) on the server.

import { getBillingSessionToken } from '../my-section/billingClient';

const ACCESS_BASE = String(import.meta?.env?.VITE_ACCESS_WORKER_URL || '/api/access').replace(/\/+$/, '');

function accessUrl(path) {
  const clean = String(path || '');
  if (/^https?:\/\//i.test(clean)) return clean;
  return `${ACCESS_BASE}${clean.startsWith('/') ? '' : '/'}${clean}`;
}

async function accessRequest(path, options = {}) {
  const headers = { 'x-requested-with': 'sa-access' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(accessUrl(path), {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchAccessMe = () => accessRequest('/me');

// TeleSales (email only)
export const fetchTeleSalesMembers = (brandId) => accessRequest(`/telesales?brand_id=${encodeURIComponent(brandId)}`);
export const grantTeleSalesAccess = (payload) => accessRequest('/telesales', { method: 'POST', body: payload });
export const revokeTeleSalesAccess = (payload) => accessRequest('/telesales/revoke', { method: 'POST', body: payload });
export const fetchMyTeleSalesAccess = (brandId) => accessRequest(`/telesales/access?brand_id=${encodeURIComponent(brandId)}`);
export const fetchTeleSalesInvoices = (brandId, limit = 100) => accessRequest(
  `/telesales/invoices?brand_id=${encodeURIComponent(brandId)}&limit=${Number(limit) || 100}`,
);
export const runTeleSalesAction = (payload) => accessRequest('/telesales/actions', { method: 'POST', body: payload });
export const fetchTeleSalesCallLogs = (brandId, invoiceNo) => accessRequest(
  `/telesales/call-logs?brand_id=${encodeURIComponent(brandId)}&invoice_no=${encodeURIComponent(invoiceNo)}`,
);
export const saveTeleSalesCallLog = (payload) => accessRequest('/telesales/call-logs', { method: 'POST', body: payload });

// Influencer
export const fetchInfluencerDashboard = () => accessRequest('/influencer/me');
export const updateInfluencerCoupon = (code) => accessRequest('/influencer/coupon', { method: 'PATCH', body: { code } });

// Super Admin / Sub-Admin
export const fetchPlatformRoles = () => accessRequest('/roles');
export const upsertPlatformRole = (payload) => accessRequest('/roles', { method: 'POST', body: payload });
export const revokePlatformRole = (email) => accessRequest('/roles/revoke', { method: 'POST', body: { email } });
export const fetchPlatformPricing = () => accessRequest('/pricing');
export const updateServicePrice = (serviceId, price, priceUsd) => accessRequest('/pricing', {
  method: 'PUT',
  body: {
    service_id: serviceId,
    price,
    ...(priceUsd !== undefined && priceUsd !== '' && Number.isFinite(Number(priceUsd))
      ? { price_usd: Number(priceUsd) }
      : {}),
  },
});
export const updateServiceVisibility = (serviceId, visible) => accessRequest('/pricing/visibility', {
  method: 'PUT',
  body: { service_id: serviceId, visible },
});
export const toggleServiceGlobal = (serviceId, globalEnabled) => accessRequest('/pricing/toggle', {
  method: 'PUT',
  body: { service_id: serviceId, global_enabled: Boolean(globalEnabled) },
});
export const fetchAdminPaymentEmailStatus = () => accessRequest('/admin/payment-email-status');
export const fetchAdminServicesSummary = (clientId = '') => accessRequest(
  `/admin/services/summary${clientId ? `?client_id=${encodeURIComponent(String(clientId).trim())}` : ''}`,
);
export const fetchAdminSubscriptionsOverview = (month = '') => accessRequest(
  `/admin/subscriptions/overview${month ? `?month=${encodeURIComponent(String(month).trim())}` : ''}`,
);
export const overrideAdminService = (payload) => accessRequest('/admin/services/override', {
  method: 'POST',
  body: payload,
});
export const revokeAdminInvoiceService = (payload) => accessRequest('/admin/services/revoke-invoice', {
  method: 'POST',
  body: payload,
});
export const fetchPayMethodConfig = () => accessRequest('/pay-methods');
export const updatePayMethodConfig = (payload) => accessRequest('/pay-methods', { method: 'PUT', body: payload });
export const uploadPayMethodQr = (payload) => accessRequest('/pay-methods/qr', { method: 'POST', body: payload });

// Platform MFS providers (`platform:mfs-providers`) — 10 Bangladesh wallets with an
// ON/OFF switch and four limits each (daily/monthly × amount/count, Asia/Dhaka).
// Super Admin or a Sub-Admin holding `qr.manage`.
export const fetchMfsProviders = () => accessRequest('/mfs-providers');
export const updateMfsProviders = (payload) => accessRequest('/mfs-providers', { method: 'PUT', body: payload });

// Country-wise SMS forwarder rules (`platform:sms-rules`). Super Admin or `pricing.edit`.
export const fetchSmsRules = () => accessRequest('/sms-rules');
export const updateSmsRules = (payload) => accessRequest('/sms-rules', { method: 'PUT', body: payload });
export const fetchInfluencers = () => accessRequest('/influencers');
export const upsertInfluencer = (payload) => accessRequest('/influencers', { method: 'POST', body: payload });
export const updateCouponQuota = (code, maxUses) => accessRequest('/influencers/quota', {
  method: 'POST',
  body: { code, max_uses: maxUses },
});
// Super Admin only: edit discount_pct / commission_pct / max_uses of ONE coupon.
// The Worker enforces `discount_pct + commission_pct <= 100` and mirrors `coupon:{CODE}`.
export const updateInfluencerCouponTerms = (payload) => accessRequest('/influencers/terms', {
  method: 'PATCH',
  body: payload,
});

// Global coupon toggles (`platform:billing-settings`).
export const fetchBillingSettings = () => accessRequest('/billing-settings');
export const updateBillingSettings = (patchOrBool) => accessRequest('/billing-settings', {
  method: 'PUT',
  body: typeof patchOrBool === 'object' && patchOrBool !== null
    ? patchOrBool
    : { show_coupon_box: patchOrBool },
});
// Standalone Admin Custom Text Coupons (NO QR codes, up to 100% off).
export const fetchAdminCoupons = () => accessRequest('/admin-coupons');
export const upsertAdminCoupon = (payload) => accessRequest('/admin-coupons', {
  method: 'POST',
  body: payload,
});
export const deleteAdminCoupon = (code) => accessRequest(
  `/admin-coupons?code=${encodeURIComponent(String(code || '').trim().toUpperCase())}`,
  { method: 'DELETE' },
);
// Free Grant (৳0 / lifetime) by brand or account.
export const fetchFreeGrants = () => accessRequest('/free-grants');
export const grantFreeAccess = (payload) => accessRequest('/free-grants', {
  method: 'POST',
  body: payload,
});
export const revokeFreeAccess = (targetType, targetId) => accessRequest(
  `/free-grants?target_type=${encodeURIComponent(String(targetType || '').trim())}&target_id=${encodeURIComponent(String(targetId || '').trim())}`,
  { method: 'DELETE' },
);
// Global Adaptive Streaming ON/OFF (`feature:edtech_stream_enabled`, default false).
export const updateEdtechStreamFlag = (enabled) => accessRequest('/billing-settings', {
  method: 'PUT',
  body: { edtech_stream_enabled: Boolean(enabled) },
});
export const fetchSubAdmins = () => accessRequest('/subadmins');
export const upsertSubAdmin = (payload) => accessRequest('/subadmins', { method: 'POST', body: payload });

// Super Admin: inspect/adjust per-brand EdTech quota (`edtech_quota:{brand}`).
export const fetchAdminEdtechQuota = (brand) => accessRequest(
  `/admin/edtech/quota?brand=${encodeURIComponent(String(brand || '').trim())}`,
);
export const fetchAdminEdtechQuotaBrands = () => accessRequest('/admin/edtech/quota?list=1');
export const adjustAdminEdtechQuota = (payload) => accessRequest('/admin/edtech/quota', {
  method: 'POST',
  body: payload,
});

// Super Admin: read-only, secret-free custom domain routing diagnostic.
export const fetchAdminDomainDiagnostic = (hostname, { probe = false } = {}) => accessRequest(
  `/admin/domain-diagnostic?hostname=${encodeURIComponent(String(hostname || '').trim())}${probe ? '&probe=1' : ''}`,
);

// Super Admin: Telegram login webhook diagnostics (authworker — booleans and safe metadata only).
async function authAdminRequest(path) {
  const headers = { 'x-requested-with': 'sa-access', accept: 'application/json' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`/api/auth/admin/telegram${path}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchTelegramDebug = () => authAdminRequest('/debug');
export const fetchTelegramWebhookInfo = () => authAdminRequest('/webhook-info');

async function adminTelegramRequest(path, { method = 'GET' } = {}) {
  const headers = { 'x-requested-with': 'sa-access', accept: 'application/json' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`/api/admin/telegram${path}`, {
    method,
    headers,
    credentials: 'include',
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchAdminTelegramStatus = () => adminTelegramRequest('/status', { method: 'GET' });
export const registerAdminTelegramWebhook = () => adminTelegramRequest('/register-webhook', { method: 'POST' });

// Teachers (email only: live class + syllabus, never payments/invoices/orders)
export const fetchTeachers = (brandId) => accessRequest(`/teachers?brand_id=${encodeURIComponent(brandId)}`);
export const grantTeacher = (payload) => accessRequest('/teachers', { method: 'POST', body: payload });
export const revokeTeacher = (payload) => accessRequest('/teachers/revoke', { method: 'POST', body: payload });
export const fetchTeacherMe = () => accessRequest('/teacher/me');
export const createTeacherJoinLink = (payload) => accessRequest('/teacher/join-link', { method: 'POST', body: payload });
// Student AI mark reports (access worker KV mirror of the middle-worker store).
export const createExamReport = (payload) => accessRequest('/exam-reports', { method: 'POST', body: payload });
export const fetchMyExamReports = () => accessRequest('/exam-reports/mine');
// Teacher Self-Panel: pending reports routed only to this teacher's course+subject scope.
export const fetchTeacherExamReports = (params = {}) => {
  const qs = new URLSearchParams();
  if (params.course_id) qs.set('course_id', params.course_id);
  if (params.subject_id) qs.set('subject_id', params.subject_id);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return accessRequest(`/teacher/exam-reports${suffix}`);
};
export const reviewTeacherExamReport = (payload) => accessRequest('/teacher/exam-reports/review', { method: 'POST', body: payload });

// ---------- Influencer payout messaging (single InfluencerChatObject) ----------
export const fetchInfluencerChat = () => accessRequest('/influencer/chat');
export const sendInfluencerChat = (text) => accessRequest('/influencer/chat', { method: 'POST', body: { text } });
export const requestInfluencerPayout = (payload = {}) => accessRequest('/influencer/payout/request', {
  method: 'POST',
  body: payload,
});
export const fetchInfluencerPayoutThreads = () => accessRequest('/influencer-payouts');
export const sendInfluencerPayoutMessage = (payload) => accessRequest('/influencer-payouts/message', {
  method: 'POST',
  body: payload,
});
export const markInfluencerPaymentDone = (payload) => accessRequest('/influencer-payouts/payment-done', {
  method: 'POST',
  body: payload,
});

// ---------- Payment reports + brand Pause / Unpause (support-report-worker) ----------
// `socialagent.site/api/support/*` is a different Worker from `/api/access/*`, so these
// calls go to the absolute support base with the same session JWT.
const SUPPORT_BASE = String(import.meta?.env?.VITE_SUPPORT_WORKER_URL || 'https://socialagent.site/api/support').replace(/\/+$/, '');

async function supportRequest(path, options = {}) {
  const headers = { 'x-requested-with': 'sa-support' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${SUPPORT_BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchPaymentReports = (brand = '', limit = 100) => supportRequest(
  `/admin/reports?limit=${Number(limit) || 100}${brand ? `&brand=${encodeURIComponent(brand)}` : ''}`,
);
export const pauseBrandPayments = (brand) => supportRequest(`/admin/brands/${encodeURIComponent(brand)}/pause`, { method: 'POST' });
export const unpauseBrandPayments = (brand) => supportRequest(`/admin/brands/${encodeURIComponent(brand)}/unpause`, { method: 'POST' });
export const resolvePaymentReport = (reportId, resolved = true) => supportRequest(
  `/admin/reports/${encodeURIComponent(reportId)}/resolve`,
  { method: 'POST', body: { resolved: Boolean(resolved) } },
);
export const fetchBrandPauseState = (brand) => supportRequest(`/admin/brands/${encodeURIComponent(brand)}/pause-state`);
// Auth-gated private R2 read: the Worker streams the proof only for an approved role.
export const paymentReportProofUrl = (reportId) => `${SUPPORT_BASE}/admin/reports/${encodeURIComponent(reportId)}/proof`;

// Live support queue (support-call-worker) — Waiting / Connected / Admin presence.
export const fetchSupportCallQueue = async () => {
  const token = getBillingSessionToken();
  const response = await fetch('https://socialagent.site/api/support-call/admin/queue', {
    headers: token ? { authorization: `Bearer ${token}`, 'x-requested-with': 'sa-support' } : { 'x-requested-with': 'sa-support' },
    credentials: 'include',
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
};

// Marks the signed-in admin Online / Busy / Offline in SupportCallHubObject. Opening the
// Platform Admin -> Reports tab is what makes the "Live Audio Call" button usable.
export const setSupportPresence = async (status) => {
  const token = getBillingSessionToken();
  const response = await fetch('https://socialagent.site/api/support-call/admin/presence', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-requested-with': 'sa-support',
    },
    credentials: 'include',
    body: JSON.stringify({ status }),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
};

// `support_calls.manage` holder picks up a waiting call (which invoice they are on).
export const answerSupportCall = async (callId) => {
  const token = getBillingSessionToken();
  const response = await fetch('https://socialagent.site/api/support-call/admin/answer', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-requested-with': 'sa-support',
    },
    credentials: 'include',
    body: JSON.stringify({ call_id: callId }),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
};

// ---------- Email Routing Inbox + Rizon Payment Mail (Super Admin) ----------
// Two SEPARATE Workers: `email-routing-worker` (report@ / info@ / support@) and
// `rizon-email-worker` (rizon@ payment verification log). Both are same-origin and
// reuse the authworker session JWT; the Workers enforce RBAC and answer 401 / 403.
const EMAIL_INBOX_BASE = String(import.meta?.env?.VITE_EMAIL_INBOX_WORKER_URL || 'https://socialagent.site/api/email-inbox').replace(/\/+$/, '');
const RIZON_MAIL_BASE = String(import.meta?.env?.VITE_RIZON_MAIL_WORKER_URL || 'https://socialagent.site/api/rizon-mail').replace(/\/+$/, '');

async function emailWorkerRequest(base, path, options = {}) {
  const headers = { 'x-requested-with': 'sa-email' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${base}${path}`, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  if (options.raw === true) return { ok: response.ok, status: response.status, response };
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchEmailInboxFolders = () => emailWorkerRequest(EMAIL_INBOX_BASE, '/admin/folders');

export const fetchEmailInboxMessages = (folder, { limit = 50, unreadOnly = false, before = '' } = {}) => {
  const params = new URLSearchParams({ folder: String(folder || ''), limit: String(Number(limit) || 50) });
  if (unreadOnly) params.set('unread', '1');
  if (before) params.set('before', before);
  return emailWorkerRequest(EMAIL_INBOX_BASE, `/admin/messages?${params.toString()}`);
};

export const fetchEmailInboxMessage = (messageKey, markRead = true) => emailWorkerRequest(
  EMAIL_INBOX_BASE,
  `/admin/messages/${encodeURIComponent(messageKey)}${markRead ? '' : '?mark_read=0'}`,
);

export const setEmailInboxRead = (messageKey, unread) => emailWorkerRequest(
  EMAIL_INBOX_BASE,
  `/admin/messages/${encodeURIComponent(messageKey)}/read`,
  { method: 'POST', body: { unread } },
);

export const replyEmailInboxMessage = (messageKey, payload) => emailWorkerRequest(
  EMAIL_INBOX_BASE,
  `/admin/messages/${encodeURIComponent(messageKey)}/reply`,
  { method: 'POST', body: payload },
);

// Auth-gated private R2 download (bearer/cookie stays in the fetch, never in an <a href>).
export const fetchEmailInboxAttachment = (messageKey, idx) => emailWorkerRequest(
  EMAIL_INBOX_BASE,
  `/admin/messages/${encodeURIComponent(messageKey)}/attachments/${Number(idx) || 0}`,
  { raw: true },
);

export const fetchRizonPaymentMails = (limit = 100) => emailWorkerRequest(
  RIZON_MAIL_BASE,
  `/admin/messages?limit=${Number(limit) || 100}`,
);

export const fetchRizonPaymentMailStats = () => emailWorkerRequest(RIZON_MAIL_BASE, '/admin/stats');

// ---------- WhatsApp / Baileys Manager (Super Admin only, separate Worker) ----------
const BAILEYS_ADMIN_BASE = String(import.meta?.env?.VITE_BAILEYS_ADMIN_URL || '/api/baileys/admin').replace(/\/+$/, '');

async function baileysAdminRequest(options = {}) {
  const headers = { 'x-requested-with': 'sa-access', accept: 'application/json' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(BAILEYS_ADMIN_BASE, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchBaileysAdmin = () => baileysAdminRequest();
export const updateBaileysSettings = (payload) => baileysAdminRequest({
  method: 'POST',
  body: { action: 'settings', ...payload },
});
export const reconcileBaileysShards = () => baileysAdminRequest({
  method: 'POST',
  body: { action: 'reconcile' },
});
export const destroyBaileysShard = (shardIndex, wipeAuth = false) => baileysAdminRequest({
  method: 'POST',
  body: { action: 'destroy_shard', shard_index: Number(shardIndex), wipe_auth: wipeAuth === true },
});

export default {
  fetchAccessMe,
  fetchTeleSalesMembers,
  grantTeleSalesAccess,
  revokeTeleSalesAccess,
  fetchMyTeleSalesAccess,
  fetchTeleSalesInvoices,
  runTeleSalesAction,
  fetchTeleSalesCallLogs,
  saveTeleSalesCallLog,
  fetchInfluencerDashboard,
  updateInfluencerCoupon,
  fetchPlatformRoles,
  upsertPlatformRole,
  revokePlatformRole,
  fetchPlatformPricing,
  updateServicePrice,
  updateServiceVisibility,
  toggleServiceGlobal,
  fetchAdminPaymentEmailStatus,
  fetchAdminServicesSummary,
  overrideAdminService,
  fetchPayMethodConfig,
  updatePayMethodConfig,
  uploadPayMethodQr,
  fetchMfsProviders,
  updateMfsProviders,
  fetchSmsRules,
  updateSmsRules,
  fetchInfluencers,
  upsertInfluencer,
  updateCouponQuota,
  updateInfluencerCouponTerms,
  fetchBillingSettings,
  updateBillingSettings,
  fetchSubAdmins,
  upsertSubAdmin,
  fetchAdminEdtechQuota,
  adjustAdminEdtechQuota,
  fetchTelegramDebug,
  fetchTelegramWebhookInfo,
  fetchTeachers,
  grantTeacher,
  revokeTeacher,
  fetchTeacherMe,
  createTeacherJoinLink,
  createExamReport,
  fetchMyExamReports,
  fetchTeacherExamReports,
  reviewTeacherExamReport,
  fetchInfluencerChat,
  sendInfluencerChat,
  requestInfluencerPayout,
  fetchInfluencerPayoutThreads,
  sendInfluencerPayoutMessage,
  markInfluencerPaymentDone,
  fetchPaymentReports,
  pauseBrandPayments,
  unpauseBrandPayments,
  resolvePaymentReport,
  fetchBrandPauseState,
  paymentReportProofUrl,
  fetchSupportCallQueue,
  setSupportPresence,
  answerSupportCall,
  fetchEmailInboxFolders,
  fetchEmailInboxMessages,
  fetchEmailInboxMessage,
  setEmailInboxRead,
  replyEmailInboxMessage,
  fetchEmailInboxAttachment,
  fetchRizonPaymentMails,
  fetchRizonPaymentMailStats,
  fetchBaileysAdmin,
  updateBaileysSettings,
  reconcileBaileysShards,
  destroyBaileysShard,
};
