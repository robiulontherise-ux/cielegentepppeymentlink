// Pure zero-dependency EdTech Exam Prepaid Wallet, Online MCQ Monthly Quota,
// Safe PDF/Image Page Counter, Course Access Deliverables sanitizer, and
// Idempotent 1-use (`member_limit: 1`) Telegram Group Invite helper.
//
// Zero external dependencies (safe for worker unit tests with `node --test`).

import { PRICING_KV_KEY } from './serviceAccess.js';

export const DEFAULT_EXAM_RATES = Object.freeze({
  mcqFreeExamsPerMonth: 10,
  mcqExtraExamUsd: 1.0,
  omrPerPageUsd: 0.02,
  cqPerPageUsd: 0.05,
});

export const MAX_OFFLINE_PDF_BYTES = 15 * 1024 * 1024;
export const MAX_OFFLINE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_OFFLINE_PDF_PAGES = 200;
export const MAX_LEDGER_ENTRIES = 100;

export const examBillingKeys = Object.freeze({
  wallet: (brand) => `edtech_exam_wallet:${String(brand || '').trim()}`,
  mcqMonth: (brand, month) => `edtech_mcq_usage:${String(brand || '').trim()}:${String(month || '').trim()}`,
  ledger: (brand) => `edtech_exam_ledger:${String(brand || '').trim()}`,
  tgInvite: (brand, courseId, studentKey) => (
    `edtech_tg_invite:${String(brand || '').trim()}:${String(courseId || '').trim()}:${String(studentKey || '').trim()}`
  ),
  refundRef: (brand, reference) => (
    `edtech_exam_refund_ref:${String(brand || '').trim()}:${String(reference || '').trim()}`
  ),
});

function round4(value) {
  const n = Math.round((Number(value) || 0) * 10000) / 10000;
  return Object.is(n, -0) ? 0 : Math.max(0, n);
}

function round2(value) {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  return Object.is(n, -0) ? 0 : Math.max(0, n);
}

function cleanText(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function currentMonthKey(now = Date.now()) {
  const dt = new Date(now);
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

async function readKvJson(kv, key, fallback = null) {
  if (!kv || typeof kv.get !== 'function' || !key) return fallback;
  try {
    const raw = await kv.get(key);
    if (!raw) return fallback;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return fallback;
  }
}

async function writeKvJson(kv, key, value) {
  if (!kv || typeof kv.put !== 'function' || !key) return false;
  try {
    await kv.put(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// Reads Phase 2 canonical rates from `platform:pricing` (SOCIAL_AGENT_WEBSITE_SERVICE_KV)
// with safe defaults when unset.
export async function resolveExamRates(env) {
  const pricing = await readKvJson(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, PRICING_KV_KEY, null);
  const services = Array.isArray(pricing?.services) ? pricing.services : [];
  const byId = (id) => services.find((s) => String(s?.id || s?.service_id || '').trim().toLowerCase() === id) || null;

  const mcq = byId('edtech_mcq_extra_exam');
  const omr = byId('edtech_omr_page');
  const cq = byId('edtech_cq_page');

  const mcqUsd = Number(mcq?.price_usd);
  const mcqFree = Number(mcq?.free_quota);
  const omrUsd = Number(omr?.price_usd);
  const cqUsd = Number(cq?.price_usd);

  return {
    mcqFreeExamsPerMonth: Number.isFinite(mcqFree) && mcqFree >= 0 ? Math.floor(mcqFree) : DEFAULT_EXAM_RATES.mcqFreeExamsPerMonth,
    mcqExtraExamUsd: Number.isFinite(mcqUsd) && mcqUsd >= 0 ? round4(mcqUsd) : DEFAULT_EXAM_RATES.mcqExtraExamUsd,
    omrPerPageUsd: Number.isFinite(omrUsd) && omrUsd >= 0 ? round4(omrUsd) : DEFAULT_EXAM_RATES.omrPerPageUsd,
    cqPerPageUsd: Number.isFinite(cqUsd) && cqUsd >= 0 ? round4(cqUsd) : DEFAULT_EXAM_RATES.cqPerPageUsd,
  };
}

export async function readExamWalletState(env, brandCode, now = Date.now()) {
  const brand = String(brandCode || '').trim();
  const month = currentMonthKey(now);
  const kv = env?.BRAND_KV;
  const [rates, walletDoc, monthDoc, ledgerDoc] = await Promise.all([
    resolveExamRates(env),
    readKvJson(kv, examBillingKeys.wallet(brand), null),
    readKvJson(kv, examBillingKeys.mcqMonth(brand, month), null),
    readKvJson(kv, examBillingKeys.ledger(brand), []),
  ]);
  const balanceUsd = round4(walletDoc?.balance_usd ?? 0);
  const examIds = Array.isArray(monthDoc?.exam_ids) ? monthDoc.exam_ids.filter(Boolean) : [];
  const freeUsed = Math.max(Number(monthDoc?.count) || 0, examIds.length);
  const freeQuota = rates.mcqFreeExamsPerMonth;
  const freeRemaining = Math.max(0, freeQuota - freeUsed);
  const ledger = Array.isArray(ledgerDoc) ? ledgerDoc.slice(0, 30) : [];

  return {
    brand_unique_code: brand,
    month,
    balance_usd: balanceUsd,
    balance_display: round2(balanceUsd),
    free_quota: freeQuota,
    free_used: freeUsed,
    free_remaining: freeRemaining,
    mcq_exam_ids: examIds,
    rates,
    ledger,
    updated_at: String(walletDoc?.updated_at || ''),
  };
}

export async function appendExamLedger(env, brandCode, entry) {
  const kv = env?.BRAND_KV;
  if (!kv) return [];
  const key = examBillingKeys.ledger(brandCode);
  const existing = await readKvJson(kv, key, []);
  const list = Array.isArray(existing) ? existing.slice() : [];
  const row = {
    id: `led-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ...entry,
    created_at: new Date().toISOString(),
  };
  list.unshift(row);
  const capped = list.slice(0, MAX_LEDGER_ENTRIES);
  await writeKvJson(kv, key, capped);
  return capped;
}

export async function creditExamWallet(env, { brandCode, amountUsd, note = 'Exam credit top-up', reference = '' } = {}) {
  const brand = String(brandCode || '').trim();
  const add = round4(amountUsd);
  if (!brand || add <= 0) return { ok: false, error: 'invalid_credit_amount' };
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'wallet_store_unavailable' };

  const current = await readKvJson(kv, examBillingKeys.wallet(brand), null);
  const nextBalance = round4((Number(current?.balance_usd) || 0) + add);
  const nowIso = new Date().toISOString();
  await writeKvJson(kv, examBillingKeys.wallet(brand), { balance_usd: nextBalance, updated_at: nowIso });
  await appendExamLedger(env, brand, {
    kind: 'topup',
    exam_type: 'wallet',
    amount_usd: add,
    balance_after_usd: nextBalance,
    reference: cleanText(reference, 120),
    note: cleanText(note, 200),
  });
  return { ok: true, balance_usd: nextBalance, credited_usd: add, updated_at: nowIso };
}

// Idempotent refund for failed offline exam uploads or rejected queue submissions.
export async function refundExamWallet(env, {
  brandCode,
  amountUsd,
  reference = '',
  courseId = '',
  examId = '',
  examType = 'offline_cq',
  pages = 0,
  note = 'Auto-refund for failed exam submission',
} = {}) {
  const brand = String(brandCode || '').trim();
  const refund = round4(amountUsd);
  const safeRef = cleanText(reference, 120);
  if (!brand || refund <= 0) return { ok: false, error: 'invalid_refund_amount', refunded_usd: 0 };
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'wallet_store_unavailable', refunded_usd: 0 };

  if (safeRef) {
    const markerKey = examBillingKeys.refundRef(brand, safeRef);
    const seen = await readKvJson(kv, markerKey, null);
    if (seen && seen.status === 'refunded') {
      const currentDoc = await readKvJson(kv, examBillingKeys.wallet(brand), null);
      return {
        ok: true,
        already: true,
        refunded_usd: 0,
        balance_usd: round4(currentDoc?.balance_usd ?? 0),
        reference: safeRef,
      };
    }
  }

  const current = await readKvJson(kv, examBillingKeys.wallet(brand), null);
  const nextBalance = round4((Number(current?.balance_usd) || 0) + refund);
  const nowIso = new Date().toISOString();
  await writeKvJson(kv, examBillingKeys.wallet(brand), { balance_usd: nextBalance, updated_at: nowIso });
  if (safeRef) {
    await writeKvJson(kv, examBillingKeys.refundRef(brand, safeRef), {
      status: 'refunded',
      amount_usd: refund,
      course_id: cleanText(courseId, 64),
      exam_id: cleanText(examId, 64),
      created_at: nowIso,
    });
  }
  await appendExamLedger(env, brand, {
    kind: 'offline_refund',
    exam_type: String(examType || 'offline_cq').toLowerCase() === 'offline_omr' ? 'offline_omr' : 'offline_cq',
    course_id: cleanText(courseId, 64),
    exam_id: cleanText(examId, 64),
    pages: Math.max(0, Math.floor(Number(pages) || 0)),
    amount_usd: refund,
    balance_after_usd: nextBalance,
    reference: safeRef,
    note: cleanText(note, 200),
  });
  return {
    ok: true,
    already: false,
    refunded_usd: refund,
    balance_usd: nextBalance,
    reference: safeRef,
    updated_at: nowIso,
  };
}

// Tracks monthly Online MCQ exam creation (never charges per student).
// First `free_quota` (10) unique exams/month are free; starting #11 requires prepaid balance >= rate.
export async function chargeOnlineMcqCreation(env, { brandCode, courseId = '', examId = '', isUpdate = false, now = Date.now() } = {}) {
  const brand = String(brandCode || '').trim();
  const eid = String(examId || '').trim().toLowerCase();
  if (!brand || !eid) return { ok: false, error: 'invalid_exam_identifier', http_status: 400 };
  if (isUpdate) {
    return { ok: true, charged: false, skipped: true, reason: 'existing_exam_edit' };
  }

  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'wallet_store_unavailable', http_status: 503 };

  const state = await readExamWalletState(env, brand, now);
  const uniqueKey = `${String(courseId || '').trim().toLowerCase()}:${eid}`;
  if (state.mcq_exam_ids.includes(uniqueKey)) {
    return { ok: true, charged: false, skipped: true, reason: 'already_counted', state };
  }

  const nextExamIds = [...state.mcq_exam_ids, uniqueKey];
  const nextCount = nextExamIds.length;
  const nowIso = new Date(now).toISOString();

  // First 10 exams/month = FREE (unlimited students per exam).
  if (nextCount <= state.free_quota) {
    await writeKvJson(kv, examBillingKeys.mcqMonth(brand, state.month), {
      count: nextCount,
      exam_ids: nextExamIds,
      updated_at: nowIso,
    });
    await appendExamLedger(env, brand, {
      kind: 'online_mcq_free',
      exam_type: 'online_mcq',
      course_id: courseId,
      exam_id: eid,
      pages: 0,
      rate_usd: 0,
      amount_usd: 0,
      balance_after_usd: state.balance_usd,
      note: `Free monthly online MCQ (${nextCount}/${state.free_quota})`,
    });
    return {
      ok: true,
      charged: false,
      free_used: nextCount,
      free_quota: state.free_quota,
      free_remaining: Math.max(0, state.free_quota - nextCount),
      balance_usd: state.balance_usd,
    };
  }

  // Starting #11: require prepaid Exam Wallet balance >= canonical rate.
  const rateUsd = state.rates.mcqExtraExamUsd;
  if (state.balance_usd + 1e-9 < rateUsd) {
    return {
      ok: false,
      http_status: 402,
      error: 'exam_quota_exceeded_topup_required',
      message: `Free monthly Online MCQ quota (${state.free_quota}/${state.free_quota}) is used. Top up your Exam Wallet ($${rateUsd.toFixed(2)} per extra exam; current balance $${state.balance_usd.toFixed(2)}).`,
      free_used: state.free_used,
      free_quota: state.free_quota,
      rate_usd: rateUsd,
      required_usd: rateUsd,
      balance_usd: state.balance_usd,
    };
  }

  const nextBalance = round4(state.balance_usd - rateUsd);
  await writeKvJson(kv, examBillingKeys.wallet(brand), { balance_usd: nextBalance, updated_at: nowIso });
  await writeKvJson(kv, examBillingKeys.mcqMonth(brand, state.month), {
    count: nextCount,
    exam_ids: nextExamIds,
    updated_at: nowIso,
  });
  await appendExamLedger(env, brand, {
    kind: 'online_mcq_extra',
    exam_type: 'online_mcq',
    course_id: courseId,
    exam_id: eid,
    pages: 0,
    rate_usd: rateUsd,
    amount_usd: -rateUsd,
    balance_after_usd: nextBalance,
    note: `Extra online MCQ exam #${nextCount}`,
  });

  return {
    ok: true,
    charged: true,
    amount_usd: rateUsd,
    free_used: nextCount,
    free_quota: state.free_quota,
    free_remaining: 0,
    balance_usd: nextBalance,
  };
}

// Safely parses a PDF byte array to obtain its REAL page count without external deps.
// Rejects malformed headers, truncated files, zero-page files, and oversized files.
export function parsePdfPageCount(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 32) {
    return { ok: false, error: 'invalid_pdf', message: 'PDF file is empty or corrupted.' };
  }
  if (bytes.length > MAX_OFFLINE_PDF_BYTES) {
    return { ok: false, error: 'pdf_too_large', message: 'PDF exceeds the 15 MB upload limit.' };
  }
  // Check standard %PDF- magic header within the first 16 bytes.
  const headerSlice = bytes.subarray(0, 16);
  let headerStr = '';
  for (let i = 0; i < headerSlice.length; i += 1) headerStr += String.fromCharCode(headerSlice[i]);
  if (!headerStr.includes('%PDF-')) {
    return { ok: false, error: 'invalid_pdf', message: 'File is not a valid PDF document.' };
  }

  // Decode bytes as latin-1 so byte offsets match ASCII dictionary tokens reliably.
  let raw = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    raw += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  if (!raw.includes('%%EOF') && !raw.includes('/Type') && !raw.includes('/Pages')) {
    return { ok: false, error: 'invalid_pdf', message: 'PDF appears truncated or malformed.' };
  }

  // Strip binary stream payloads so random bytes inside compressed images/fonts cannot spoof /Type /Page.
  const stripped = raw.replace(/stream[\r\n]+[\s\S]*?[\r\n]*endstream/g, 'stream endstream');

  // Primary: count actual `/Type /Page` leaf dictionaries (NOT `/Type /Pages`).
  const pageMatches = stripped.match(/\/Type\s*\/Page(?![a-zA-Z0-9])/g);
  const leafCount = pageMatches ? pageMatches.length : 0;

  // Secondary cross-check: `/Pages` tree `/Count N`.
  let maxTreeCount = 0;
  const countMatches = stripped.matchAll(/\/Type\s*\/Pages(?![a-zA-Z0-9])[\s\S]{0,240}?\/Count\s+(\d+)/g);
  for (const m of countMatches) {
    const val = Number(m[1]);
    if (Number.isInteger(val) && val > maxTreeCount) maxTreeCount = val;
  }

  const pageCount = Math.max(leafCount, maxTreeCount);
  if (!Number.isInteger(pageCount) || pageCount <= 0) {
    return { ok: false, error: 'invalid_pdf', message: 'Could not determine page count from this PDF.' };
  }
  if (pageCount > MAX_OFFLINE_PDF_PAGES) {
    return { ok: false, error: 'pdf_too_many_pages', message: `PDF exceeds the maximum of ${MAX_OFFLINE_PDF_PAGES} pages per submission.` };
  }
  return { ok: true, pages: pageCount };
}

// Counts real pages across a list of parsed answer submission items `{ contentType, bytes }`.
export function countSubmissionPages(parsedFiles = []) {
  if (!Array.isArray(parsedFiles) || parsedFiles.length === 0) {
    return { ok: false, error: 'no_files_submitted', http_status: 400, message: 'Submit at least one image or PDF page.' };
  }
  let totalPages = 0;
  const breakdown = [];
  for (let i = 0; i < parsedFiles.length; i += 1) {
    const item = parsedFiles[i];
    if (!item || !(item.bytes instanceof Uint8Array) || !item.bytes.length) {
      return { ok: false, error: 'invalid_submission_file', http_status: 400, message: `Submitted file #${i + 1} is invalid or empty.` };
    }
    const mime = String(item.contentType || '').toLowerCase();
    if (mime === 'application/pdf') {
      const pdf = parsePdfPageCount(item.bytes);
      if (!pdf.ok) {
        return { ok: false, error: pdf.error, http_status: 400, message: `File #${i + 1}: ${pdf.message}` };
      }
      totalPages += pdf.pages;
      breakdown.push({ index: i + 1, type: 'pdf', pages: pdf.pages });
    } else if (mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/png' || mime === 'image/webp') {
      if (item.bytes.length > MAX_OFFLINE_IMAGE_BYTES) {
        return { ok: false, error: 'image_too_large', http_status: 400, message: `Image #${i + 1} exceeds the 5 MB limit.` };
      }
      totalPages += 1;
      breakdown.push({ index: i + 1, type: 'image', pages: 1 });
    } else {
      return { ok: false, error: 'unsupported_file_type', http_status: 400, message: `File #${i + 1} type is not supported.` };
    }
  }
  return { ok: true, pages: totalPages, breakdown };
}

// Pre-checks balance & deducts atomically BEFORE running automated OMR/CQ evaluation.
export async function chargeOfflineSubmission(env, {
  brandCode,
  courseId = '',
  examId = '',
  examType = 'offline_cq',
  pages = 0,
  studentId = '',
  now = Date.now(),
} = {}) {
  const brand = String(brandCode || '').trim();
  const safePages = Math.max(0, Math.floor(Number(pages) || 0));
  if (!brand || safePages <= 0) {
    return { ok: false, http_status: 400, error: 'invalid_page_count', message: 'Valid page count is required.' };
  }
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, http_status: 503, error: 'wallet_store_unavailable' };

  const type = String(examType || 'offline_cq').toLowerCase() === 'offline_omr' ? 'offline_omr' : 'offline_cq';
  const state = await readExamWalletState(env, brand, now);
  const rateUsd = type === 'offline_omr' ? state.rates.omrPerPageUsd : state.rates.cqPerPageUsd;
  const requiredUsd = round4(safePages * rateUsd);

  if (state.balance_usd + 1e-9 < requiredUsd) {
    return {
      ok: false,
      http_status: 402,
      error: 'insufficient_exam_credits',
      message: `Insufficient Exam Credits (${safePages} page${safePages === 1 ? '' : 's'} × $${rateUsd.toFixed(2)} = $${requiredUsd.toFixed(2)} required, balance $${state.balance_usd.toFixed(2)}).`,
      pages: safePages,
      rate: rateUsd,
      rate_usd: rateUsd,
      required: requiredUsd,
      required_usd: requiredUsd,
      balance: state.balance_usd,
      balance_usd: state.balance_usd,
    };
  }

  const nextBalance = round4(state.balance_usd - requiredUsd);
  const nowIso = new Date(now).toISOString();
  await writeKvJson(kv, examBillingKeys.wallet(brand), { balance_usd: nextBalance, updated_at: nowIso });
  await appendExamLedger(env, brand, {
    kind: type === 'offline_omr' ? 'offline_omr_eval' : 'offline_cq_eval',
    exam_type: type,
    course_id: cleanText(courseId, 64),
    exam_id: cleanText(examId, 64),
    student_ref: studentId ? 'enrolled' : '',
    pages: safePages,
    rate_usd: rateUsd,
    amount_usd: -requiredUsd,
    balance_after_usd: nextBalance,
    note: `${type === 'offline_omr' ? 'OMR' : 'CQ'} evaluation (${safePages} page${safePages === 1 ? '' : 's'})`,
  });

  return {
    ok: true,
    charged: true,
    pages: safePages,
    rate: rateUsd,
    rate_usd: rateUsd,
    charged_usd: requiredUsd,
    balance: nextBalance,
    balance_usd: nextBalance,
  };
}

// Strict HTTPS-only validator for Course Access Deliverables resource links.
export function isStrictHttpsUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function sanitizeCourseDeliverables(input, existing = null, { strict = false } = {}) {
  const base = existing && typeof existing === 'object' ? existing : {};
  const src = input && typeof input === 'object' ? input : {};
  const rawGroupId = src.telegram_group_id !== undefined ? String(src.telegram_group_id || '').trim() : String(base.telegram_group_id || '').trim();
  const telegramGroupId = /^(-?\d{5,20}|@[a-zA-Z0-9_]{5,32})$/.test(rawGroupId) ? rawGroupId : '';

  const rawLinks = Array.isArray(src.resource_links) ? src.resource_links : (Array.isArray(base.resource_links) ? base.resource_links : []);
  const resourceLinks = [];
  for (let i = 0; i < Math.min(rawLinks.length, 30); i += 1) {
    const item = rawLinks[i];
    if (!item || typeof item !== 'object') continue;
    const url = cleanText(item.url, 1024);
    if (!url) continue;
    if (!isStrictHttpsUrl(url)) {
      if (strict) {
        return {
          ok: false,
          error: 'invalid_resource_url',
          message: `Resource link #${i + 1} must start with https:// (unsafe protocols are rejected).`,
        };
      }
      continue;
    }
    resourceLinks.push({
      id: cleanText(item.id, 64) || `res-${i + 1}`,
      label: cleanText(item.label, 120) || `Resource ${i + 1}`,
      url,
    });
  }

  const rawFiles = Array.isArray(src.study_files) ? src.study_files : (Array.isArray(base.study_files) ? base.study_files : []);
  const studyFiles = [];
  for (let i = 0; i < Math.min(rawFiles.length, 30); i += 1) {
    const item = rawFiles[i];
    if (!item || typeof item !== 'object') continue;
    const key = cleanText(item.key, 300);
    const url = cleanText(item.url, 1024);
    if (url && !isStrictHttpsUrl(url)) {
      if (strict) {
        return {
          ok: false,
          error: 'invalid_study_file_url',
          message: `Study file #${i + 1} URL must start with https://.`,
        };
      }
      continue;
    }
    if (!key && !url) continue;
    studyFiles.push({
      id: cleanText(item.id, 64) || `file-${i + 1}`,
      label: cleanText(item.label, 120) || `Study File ${i + 1}`,
      key,
      url: isStrictHttpsUrl(url) ? url : '',
      content_type: cleanText(item.content_type, 80) || 'application/pdf',
    });
  }

  return {
    ok: true,
    deliverables: {
      telegram_group_id: telegramGroupId,
      study_files: studyFiles,
      resource_links: resourceLinks,
    },
  };
}

function stableStudentKey(studentId) {
  const clean = String(studentId || '').trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < clean.length; i += 1) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// Reuses the exact `createChatInviteLink` (`member_limit: 1`) Telegram Bot API pattern
// from `checkout-worker/src/fulfillment.js`, made idempotent per `(student, course)`.
export async function issueCourseTelegramInvite(env, {
  brandCode,
  courseId,
  studentId,
  chatId,
  fetchImpl = globalThis.fetch,
} = {}) {
  const brand = String(brandCode || '').trim();
  const cid = String(courseId || '').trim();
  const student = String(studentId || '').trim().toLowerCase();
  const targetChatId = String(chatId || '').trim();
  if (!brand || !cid || !student || !targetChatId) {
    return { ok: false, error: 'missing_invite_params', http_status: 400 };
  }

  const kv = env?.BRAND_KV;
  const studentKey = stableStudentKey(student);
  const cacheKey = examBillingKeys.tgInvite(brand, cid, studentKey);
  const existing = await readKvJson(kv, cacheKey, null);
  if (existing && isStrictHttpsUrl(existing.invite_link)) {
    return {
      ok: true,
      invite_link: existing.invite_link,
      member_limit: 1,
      reused: true,
      issued_at: existing.issued_at || '',
    };
  }

  const botToken = String(env?.TELEGRAM_GROUP_BOT_TOKEN || env?.TELEGRAM_BOT_TOKEN || '').trim();
  if (!botToken) {
    return { ok: false, error: 'telegram_group_bot_token_missing', http_status: 503 };
  }

  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/createChatInviteLink`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: targetChatId,
        member_limit: 1,
        name: `course-${cid.slice(0, 16)}-${studentKey}`,
      }),
    });
    const data = await response.json().catch(() => null);
    const link = String(data?.result?.invite_link || '').trim();
    if (!response.ok || !data?.ok || !isStrictHttpsUrl(link)) {
      return { ok: false, error: 'telegram_invite_failed', http_status: 502 };
    }
    const nowIso = new Date().toISOString();
    await writeKvJson(kv, cacheKey, { invite_link: link, member_limit: 1, issued_at: nowIso });
    return {
      ok: true,
      invite_link: link,
      member_limit: 1,
      reused: false,
      issued_at: nowIso,
    };
  } catch {
    return { ok: false, error: 'telegram_invite_failed', http_status: 502 };
  }
}

export default {
  DEFAULT_EXAM_RATES,
  MAX_OFFLINE_PDF_BYTES,
  MAX_OFFLINE_IMAGE_BYTES,
  MAX_OFFLINE_PDF_PAGES,
  examBillingKeys,
  currentMonthKey,
  resolveExamRates,
  readExamWalletState,
  appendExamLedger,
  creditExamWallet,
  refundExamWallet,
  chargeOnlineMcqCreation,
  parsePdfPageCount,
  countSubmissionPages,
  chargeOfflineSubmission,
  isStrictHttpsUrl,
  sanitizeCourseDeliverables,
  issueCourseTelegramInvite,
};
