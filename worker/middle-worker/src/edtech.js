// Pure EdTech helpers for the No-Code Middle Worker (unit testable, no KV/R2 here).
//
// Class -> Subject -> Serial Lessons curriculum, per-brand Video & Live Class quota,
// Cloudflare Stream direct-upload request and RealtimeKit SFU room request builders.

import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';

export const LESSON_TYPES = Object.freeze(['video', 'live']);

// Signed Teacher Join Link roles. `speaker` is capped at 20 active speakers; listeners
// join an unlimited FIFO queue.
export const TEACHER_JOIN_ROLES = Object.freeze(['host', 'speaker', 'listener']);
export const TEACHER_SPEAKER_MAX = 20;
export const ROOM_PING_WINDOW_MS = 60 * 1000; // two 30s pings keep a participant active
export const TEACHER_JOIN_TTL_MINUTES = 120;

export const DEFAULT_R2_FREE_BYTES = 1 * 1024 * 1024 * 1024; // 1 GB safe default before a paid storage plan
export const R2_MAX_TRACKED_BYTES = 1000 * 1024 * 1024 * 1024; // 1 TB safety clamp

export const R2_STORAGE_PLAN_BYTES = Object.freeze({
  edtech_r2_storage_10gb: 10 * 1024 * 1024 * 1024,
  edtech_r2_storage_50gb: 50 * 1024 * 1024 * 1024,
  edtech_r2_storage_100gb: 100 * 1024 * 1024 * 1024,
});

export const LIVE_TRIAL_MINUTES = 5;

export const DEFAULT_EDTECH_QUOTA = Object.freeze({
  video_total: 60,
  video_used: 0,
  live_total: 60,
  live_used: 0,
  r2_bytes_total: DEFAULT_R2_FREE_BYTES,
  r2_bytes_used: 0,
  live_trial_granted: false,
  live_trial_total: 0,
});

export const DEFAULT_TOPUP_PACKAGES = Object.freeze({
  video: [
    { id: 'video-300', name: 'Video 300 minutes', minutes: 300, price: 5 },
    { id: 'video-1000', name: 'Video 1000 minutes', minutes: 1000, price: 12 },
  ],
  live: [
    { id: 'live-600', name: 'Live class 600 min', minutes: 600, price: 1.32 },
    { id: 'live-2000', name: 'Live class 2,000 min', minutes: 2000, price: 4.4 },
    { id: 'live-6000', name: 'Live class 6,000 min', minutes: 6000, price: 13.2 },
  ],
});

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function int(value, fallback = 0, max = 1000000) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function safeUrl(value) {
  const raw = text(value, 2048);
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    return '';
  }
  return '';
}

function normalizeId(value, fallback) {
  const id = text(value, 64).toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return id && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ? id : fallback;
}

export function bytesToGb(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  return Math.round((value / (1024 * 1024 * 1024)) * 100) / 100;
}

// Reads active, non-expired `edtech_r2_storage_*` entitlements from a client's
// `SOCIAL_AGENT_WEBSITE_SERVICE_KV` services record (`client:{client_id}:services`).
// Returns 0 when no paid R2 storage plan is active so callers can fall back to the default cap.
export function resolveR2PlanBytesFromServices(servicesState, now = Date.now()) {
  const services = servicesState && typeof servicesState.services === 'object' ? servicesState.services : {};
  let maxBytes = 0;
  for (const [serviceId, planBytes] of Object.entries(R2_STORAGE_PLAN_BYTES)) {
    const entry = services[serviceId];
    if (!entry || typeof entry !== 'object') continue;
    const status = String(entry.status || '').toLowerCase();
    if (status !== 'on' && status !== 'active' && entry.active !== true) continue;
    const expiresMs = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(expiresMs) || expiresMs <= now) continue;
    if (planBytes > maxBytes) maxBytes = planBytes;
  }
  return maxBytes;
}

export function normalizeEdtechQuota(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const hasExplicitR2Total = source.r2_bytes_total !== undefined && source.r2_bytes_total !== null;
  const trialGranted = source.live_trial_granted === true;
  return {
    video_total: int(source.video_total, DEFAULT_EDTECH_QUOTA.video_total, 1000000),
    video_used: int(source.video_used, 0, 1000000),
    live_total: int(source.live_total, DEFAULT_EDTECH_QUOTA.live_total, 10000000),
    live_used: int(source.live_used, 0, 10000000),
    r2_bytes_total: hasExplicitR2Total
      ? int(source.r2_bytes_total, DEFAULT_R2_FREE_BYTES, R2_MAX_TRACKED_BYTES)
      : DEFAULT_R2_FREE_BYTES,
    r2_bytes_used: int(source.r2_bytes_used, 0, R2_MAX_TRACKED_BYTES),
    live_trial_granted: trialGranted,
    live_trial_total: trialGranted
      ? int(source.live_trial_total, LIVE_TRIAL_MINUTES, LIVE_TRIAL_MINUTES)
      : 0,
  };
}

// Grants 5 free trial live class minutes ONCE per brand (never repeats/resets after exhaustion).
export function applyLiveTrialGrant(raw) {
  const base = normalizeEdtechQuota(raw);
  if (raw && typeof raw === 'object' && raw.live_trial_granted === true) {
    return { quota: base, granted: false };
  }
  const nextLiveTotal = base.live_total <= base.live_used
    ? Math.max(base.live_total, base.live_used + LIVE_TRIAL_MINUTES, LIVE_TRIAL_MINUTES)
    : Math.max(base.live_total, LIVE_TRIAL_MINUTES);
  return {
    quota: {
      ...base,
      live_total: nextLiveTotal,
      live_trial_granted: true,
      live_trial_total: LIVE_TRIAL_MINUTES,
    },
    granted: true,
  };
}

export function quotaView(quota, packages) {
  const safe = normalizeEdtechQuota(quota);
  const videoLeft = Math.max(safe.video_total - safe.video_used, 0);
  const liveLeft = Math.max(safe.live_total - safe.live_used, 0);
  const r2BytesLeft = Math.max(safe.r2_bytes_total - safe.r2_bytes_used, 0);
  const isTrialOnlyBucket = safe.live_trial_granted && safe.live_trial_total > 0 && safe.live_total <= safe.live_trial_total;
  const liveTrialLeft = isTrialOnlyBucket ? Math.min(liveLeft, safe.live_trial_total) : 0;
  return {
    ...safe,
    video_left: videoLeft,
    live_left: liveLeft,
    live_remaining: liveLeft,
    live_trial_left: liveTrialLeft,
    live_trial_active: liveTrialLeft > 0,
    video_percent: safe.video_total > 0 ? Math.min(Math.round((safe.video_used / safe.video_total) * 100), 100) : 100,
    live_percent: safe.live_total > 0 ? Math.min(Math.round((safe.live_used / safe.live_total) * 100), 100) : 100,
    video_exhausted: videoLeft <= 0,
    live_exhausted: liveLeft <= 0,
    r2_bytes_left: r2BytesLeft,
    r2_gb_used: bytesToGb(safe.r2_bytes_used),
    r2_gb_total: bytesToGb(safe.r2_bytes_total),
    r2_gb_left: bytesToGb(r2BytesLeft),
    r2_percent: safe.r2_bytes_total > 0 ? Math.min(Math.round((safe.r2_bytes_used / safe.r2_bytes_total) * 100), 100) : 100,
    r2_exhausted: r2BytesLeft <= 0,
    packages: normalizeTopupPackages(packages),
  };
}

// usage: { video_minutes, live_minutes, r2_bytes }.
export function addQuotaUsage(quota, { video_minutes = 0, live_minutes = 0, r2_bytes = 0 } = {}) {
  const safe = normalizeEdtechQuota(quota);
  return {
    ...safe,
    video_used: safe.video_used + int(video_minutes, 0, 1000000),
    live_used: safe.live_used + int(live_minutes, 0, 1000000),
    r2_bytes_used: Math.min(safe.r2_bytes_used + int(r2_bytes, 0, R2_MAX_TRACKED_BYTES), R2_MAX_TRACKED_BYTES),
  };
}

export function addR2Bytes(quota, bytes = 0) {
  const safe = normalizeEdtechQuota(quota);
  const delta = int(bytes, 0, R2_MAX_TRACKED_BYTES);
  return {
    ...safe,
    r2_bytes_used: Math.min(safe.r2_bytes_used + delta, R2_MAX_TRACKED_BYTES),
  };
}

export function subtractR2Bytes(quota, bytes = 0) {
  const safe = normalizeEdtechQuota(quota);
  const delta = int(bytes, 0, R2_MAX_TRACKED_BYTES);
  return {
    ...safe,
    r2_bytes_used: Math.max(safe.r2_bytes_used - delta, 0),
  };
}

export function creditQuota(quota, { kind, minutes }) {
  const safe = normalizeEdtechQuota(quota);
  const add = int(minutes, 0, 1000000);
  if (!add) return safe;
  if (kind === 'live') return { ...safe, live_total: safe.live_total + add };
  return { ...safe, video_total: safe.video_total + add };
}

function normalizePackage(entry, kind) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id || entry.package_id, 64).toLowerCase();
  const minutes = int(entry.minutes, 0, 1000000);
  if (!id || !minutes) return null;
  return {
    id,
    kind,
    name: text(entry.name || entry.title, 120) || id,
    minutes,
    price: Math.round((Number(entry.price) || 0) * 100) / 100,
  };
}

export function normalizeTopupPackages(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const video = (Array.isArray(source.video) ? source.video : [])
    .map((entry) => normalizePackage(entry, 'video')).filter(Boolean);
  const live = (Array.isArray(source.live) ? source.live : [])
    .map((entry) => normalizePackage(entry, 'live')).filter(Boolean);
  return {
    video: video.length ? video : DEFAULT_TOPUP_PACKAGES.video.map((entry) => normalizePackage(entry, 'video')),
    live: live.length ? live : DEFAULT_TOPUP_PACKAGES.live.map((entry) => normalizePackage(entry, 'live')),
  };
}

export function normalizeLesson(entry, index = 0, subjectId = '') {
  if (!entry || typeof entry !== 'object') return null;
  const fallbackId = `${subjectId || 'lesson'}-${index + 1}`;
  const id = normalizeId(entry.id || entry.lesson_id, fallbackId);
  const type = LESSON_TYPES.includes(String(entry.type || '').toLowerCase())
    ? String(entry.type).toLowerCase()
    : (safeUrl(entry.live?.join_url) || entry.live ? 'live' : 'video');
  const liveInput = entry.live && typeof entry.live === 'object' ? entry.live : {};
  return {
    id,
    title: text(entry.title, 160) || `Lesson ${index + 1}`,
    serial: int(entry.serial, index + 1, 10000) || index + 1,
    type,
    duration_mins: int(entry.duration_mins, 0, 10000),
    video_uid: text(entry.video_uid, 120),
    video_signed: entry.video_signed === true,
    video_r2_key: text(entry.video_r2_key, 300),
    video_url: safeUrl(entry.video_url),
    thumb_url: safeUrl(entry.thumb_url),
    thumb_r2_key: text(entry.thumb_r2_key, 300),
    notes_url: safeUrl(entry.notes_url),
    notes_key: text(entry.notes_key, 300),
    notes_name: text(entry.notes_name, 160),
    source_course_id: normalizeId(entry.source_course_id, ''),
    source_lesson_id: normalizeId(entry.source_lesson_id, ''),
    live: {
      title: text(liveInput.title || entry.title, 160),
      schedule_at: text(liveInput.schedule_at, 40),
      join_url: safeUrl(liveInput.join_url),
      room_id: text(liveInput.room_id, 120),
    },
  };
}

export function normalizeSubject(entry, index = 0) {
  if (!entry || typeof entry !== 'object') return null;
  const fallbackId = `subject-${index + 1}`;
  const id = normalizeId(entry.id || entry.subject_id, fallbackId);
  const lessons = (Array.isArray(entry.lessons) ? entry.lessons : [])
    .map((lesson, lessonIndex) => normalizeLesson(lesson, lessonIndex, id))
    .filter(Boolean)
    .sort((a, b) => a.serial - b.serial)
    .map((lesson, lessonIndex) => ({ ...lesson, serial: lessonIndex + 1 }));
  return {
    id,
    name: text(entry.name || entry.title, 120) || `Subject ${index + 1}`,
    serial: int(entry.serial, index + 1, 10000) || index + 1,
    source_course_id: normalizeId(entry.source_course_id, ''),
    source_subject_id: normalizeId(entry.source_subject_id, ''),
    lessons,
  };
}

// Class -> Subject -> Serial Lessons, plus the "items per page/section" setting.
export function normalizeCurriculum(body = {}, base = {}) {
  const subjectsInput = body.subjects !== undefined
    ? body.subjects
    : (Array.isArray(base.subjects) ? base.subjects : []);
  const subjects = (Array.isArray(subjectsInput) ? subjectsInput : [])
    .slice(0, 60)
    .map((subject, index) => normalizeSubject(subject, index))
    .filter(Boolean)
    .sort((a, b) => a.serial - b.serial)
    .map((subject, index) => ({ ...subject, serial: index + 1 }));
  const displayInput = body.display && typeof body.display === 'object' ? body.display : {};
  const displayBase = base.display && typeof base.display === 'object' ? base.display : {};
  return {
    class_name: text(body.class_name !== undefined ? body.class_name : base.class_name, 120),
    subject: text(body.subject !== undefined ? body.subject : base.subject, 120),
    subjects,
    display: {
      lessons_per_page: Math.min(Math.max(int(
        displayInput.lessons_per_page !== undefined ? displayInput.lessons_per_page : displayBase.lessons_per_page,
        10,
        100,
      ), 1), 100),
      subjects_per_page: Math.min(Math.max(int(
        displayInput.subjects_per_page !== undefined ? displayInput.subjects_per_page : displayBase.subjects_per_page,
        10,
        100,
      ), 1), 100),
    },
  };
}

// Drag-and-drop save: `{ subjects: [id...] }` reorders subjects, or
// `{ subject_id, lessons: [id...] }` reorders the lessons of one subject.
export function reorderCurriculum(record, body = {}) {
  const curriculum = normalizeCurriculum({}, record);
  const order = Array.isArray(body.subjects) ? body.subjects.map((id) => text(id, 64)) : null;
  if (order && order.length) {
    const map = new Map(curriculum.subjects.map((subject) => [subject.id, subject]));
    const next = [];
    for (const id of order) {
      const subject = map.get(id);
      if (subject && !next.includes(subject)) next.push(subject);
    }
    for (const subject of curriculum.subjects) {
      if (!next.includes(subject)) next.push(subject);
    }
    curriculum.subjects = next.map((subject, index) => ({ ...subject, serial: index + 1 }));
    return curriculum;
  }
  const subjectId = text(body.subject_id, 64);
  const lessonOrder = Array.isArray(body.lessons) ? body.lessons.map((id) => text(id, 64)) : [];
  if (subjectId && lessonOrder.length) {
    curriculum.subjects = curriculum.subjects.map((subject) => {
      if (subject.id !== subjectId) return subject;
      const byId = new Map(subject.lessons.map((lesson) => [lesson.id, lesson]));
      const ordered = [];
      for (const id of lessonOrder) {
        const lesson = byId.get(id);
        if (lesson && !ordered.includes(lesson)) ordered.push(lesson);
      }
      for (const lesson of subject.lessons) {
        if (!ordered.includes(lesson)) ordered.push(lesson);
      }
      return { ...subject, lessons: ordered.map((lesson, index) => ({ ...lesson, serial: index + 1 })) };
    });
  }
  return curriculum;
}

// Checks whether a course's curriculum explicitly references a given private R2 key
// (allows cross-course linked lessons to stream/download safely without copying files).
export function courseReferencesMediaKey(course, key) {
  const target = text(key, 400);
  if (!target || !course || typeof course !== 'object') return false;
  const subjects = Array.isArray(course.subjects) ? course.subjects : [];
  for (const subject of subjects) {
    const lessons = Array.isArray(subject?.lessons) ? subject.lessons : [];
    for (const lesson of lessons) {
      if (
        lesson
        && (lesson.video_r2_key === target || lesson.thumb_r2_key === target || lesson.notes_key === target)
      ) {
        return true;
      }
    }
  }
  return false;
}

function uniqueId(base, usedSet) {
  const root = normalizeId(base, 'item').slice(0, 52);
  let candidate = root;
  let counter = 2;
  while (usedSet.has(candidate)) {
    candidate = `${root}-${counter}`.slice(0, 64);
    counter += 1;
  }
  usedSet.add(candidate);
  return candidate;
}

// Links/imports a module (subject) or a single lesson from sourceCourse into targetCourse.
// Preserves exact video_r2_key, thumb_r2_key, notes_key, video_uid, and URLs so large media
// files are NEVER duplicated in R2.
export function importCurriculumFromCourse(targetCourse, sourceCourse, options = {}) {
  const sourceId = normalizeId(sourceCourse?.course_id, '');
  if (!sourceId) return { ok: false, error: 'invalid_source_course' };
  const targetId = normalizeId(targetCourse?.course_id, '');
  if (targetId && targetId === sourceId) return { ok: false, error: 'same_course' };

  const targetCur = normalizeCurriculum({}, targetCourse || {});
  const sourceCur = normalizeCurriculum({}, sourceCourse || {});
  const mode = String(options.mode || 'lesson').toLowerCase() === 'subject' ? 'subject' : 'lesson';
  const sourceSubjectId = normalizeId(options.source_subject_id, '');
  const sourceLessonId = normalizeId(options.source_lesson_id, '');
  const sourceSubject = sourceCur.subjects.find((s) => s.id === sourceSubjectId) || null;
  if (!sourceSubject) return { ok: false, error: 'source_subject_not_found' };

  const usedSubjectIds = new Set(targetCur.subjects.map((s) => s.id));
  const cloneLessonRef = (lesson, usedLessonIds) => {
    const nextLessonId = uniqueId(lesson.id, usedLessonIds);
    return {
      ...lesson,
      id: nextLessonId,
      live: { ...(lesson.live || {}) },
      source_course_id: lesson.source_course_id || sourceId,
      source_lesson_id: lesson.source_lesson_id || lesson.id,
    };
  };

  if (mode === 'subject') {
    const nextSubjectId = uniqueId(sourceSubject.id, usedSubjectIds);
    const usedLessonIds = new Set();
    const clonedLessons = sourceSubject.lessons.map((lesson, idx) => ({
      ...cloneLessonRef(lesson, usedLessonIds),
      serial: idx + 1,
    }));
    const importedSubject = {
      id: nextSubjectId,
      name: text(options.target_subject_name, 120) || sourceSubject.name,
      serial: targetCur.subjects.length + 1,
      source_course_id: sourceSubject.source_course_id || sourceId,
      source_subject_id: sourceSubject.source_subject_id || sourceSubject.id,
      lessons: clonedLessons,
    };
    const nextSubjects = [...targetCur.subjects, importedSubject].map((s, idx) => ({ ...s, serial: idx + 1 }));
    return {
      ok: true,
      curriculum: { ...targetCur, subjects: nextSubjects },
      imported_count: clonedLessons.length,
      imported_subject: importedSubject,
    };
  }

  const sourceLesson = sourceSubject.lessons.find((l) => l.id === sourceLessonId) || null;
  if (!sourceLesson) return { ok: false, error: 'source_lesson_not_found' };

  const wantedTargetSubjectId = normalizeId(options.target_subject_id, '');
  const wantedTargetSubjectName = text(options.target_subject_name, 120);
  const subjects = targetCur.subjects.map((s) => ({ ...s, lessons: s.lessons.map((l) => ({ ...l })) }));
  let destSubject = wantedTargetSubjectId
    ? subjects.find((s) => s.id === wantedTargetSubjectId)
    : (wantedTargetSubjectName
      ? subjects.find((s) => s.name.trim().toLowerCase() === wantedTargetSubjectName.toLowerCase())
      : subjects[0]);
  if (!destSubject) {
    const newId = uniqueId(wantedTargetSubjectName || sourceSubject.name || 'subject-1', usedSubjectIds);
    destSubject = {
      id: newId,
      name: wantedTargetSubjectName || sourceSubject.name || 'Imported Lessons',
      serial: subjects.length + 1,
      source_course_id: '',
      source_subject_id: '',
      lessons: [],
    };
    subjects.push(destSubject);
  }
  const usedLessonIds = new Set(destSubject.lessons.map((l) => l.id));
  const importedLesson = {
    ...cloneLessonRef(sourceLesson, usedLessonIds),
    serial: destSubject.lessons.length + 1,
  };
  destSubject.lessons.push(importedLesson);
  const nextSubjects = subjects.map((s, idx) => ({
    ...s,
    serial: idx + 1,
    lessons: s.lessons.map((l, lIdx) => ({ ...l, serial: lIdx + 1 })),
  }));
  return {
    ok: true,
    curriculum: { ...targetCur, subjects: nextSubjects },
    imported_count: 1,
    imported_lesson: importedLesson,
    target_subject_id: destSubject.id,
  };
}

export const STREAM_SIGNING_DEFAULT_TTL_SECONDS = 3600; // 1 hour playback token

export function parseStreamSigningJwk(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  if (obj.kty !== 'RSA' || !obj.n || !obj.e || !obj.d) return null;
  return obj;
}

export function isStreamSigningConfigured(env = {}) {
  const keyId = text(env?.STREAM_SIGNING_KEY_ID, 128);
  const jwk = parseStreamSigningJwk(env?.STREAM_SIGNING_JWK);
  return Boolean(keyId && jwk);
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Mints a short-lived RS256 Cloudflare Stream playback JWT using Web Crypto (`crypto.subtle`).
// Zero external dependencies; never logs or exposes the signing JWK.
export async function mintStreamPlaybackToken({
  uid,
  keyId,
  jwk,
  jwkJson,
  ttlSeconds = STREAM_SIGNING_DEFAULT_TTL_SECONDS,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const safeUid = text(uid, 120);
  const safeKeyId = text(keyId, 128);
  const parsedJwk = parseStreamSigningJwk(jwk || jwkJson);
  if (!safeUid) return { ok: false, error: 'missing_uid' };
  if (!safeKeyId || !parsedJwk) return { ok: false, error: 'signing_not_configured' };

  const ttl = Math.min(Math.max(int(ttlSeconds, STREAM_SIGNING_DEFAULT_TTL_SECONDS, 7200), 60), 7200);
  const now = int(nowSec, Math.floor(Date.now() / 1000), 4102444800);
  const exp = now + ttl;
  const nbf = Math.max(now - 30, 0);

  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'RS256', kid: safeKeyId, typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify({
    sub: safeUid,
    kid: safeKeyId,
    exp,
    nbf,
  }));
  const signingInput = `${headerB64}.${payloadB64}`;

  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      parsedJwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBuffer = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      key,
      new TextEncoder().encode(signingInput),
    );
    const sigB64 = base64UrlEncodeBytes(new Uint8Array(sigBuffer));
    return { ok: true, token: `${signingInput}.${sigB64}`, expires_at: exp };
  } catch {
    return { ok: false, error: 'signing_failed' };
  }
}

// Cloudflare Stream direct creator upload: POST /accounts/{id}/stream/direct_upload
export function buildStreamDirectUploadRequest({
  accountId,
  token,
  maxDurationSeconds = 3600,
  name = '',
  requireSignedURLs = false,
}) {
  if (!accountId || !token) return { ok: false, error: 'stream_not_configured' };
  return {
    ok: true,
    url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/stream/direct_upload`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: {
      maxDurationSeconds: Math.min(Math.max(int(maxDurationSeconds, 3600, 86400), 60), 86400),
      meta: { name: text(name, 120) || 'Course video' },
      requireSignedURLs: Boolean(requireSignedURLs),
    },
  };
}

// ---------- Signed Teacher Join Link (host / speaker max 20 / listener queue) ----------

function base64UrlEncode(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value) {
  const input = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input)) return '';
  try {
    const binary = atob(input.padEnd(Math.ceil(input.length / 4) * 4, '='));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export function normalizeTeacherJoinRole(value) {
  const role = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return TEACHER_JOIN_ROLES.includes(role) ? role : '';
}

export const DISPLAY_NAME_MAX_LENGTH = 40;
export const PIP_WIDTH_MIN_PCT = 5;
export const PIP_WIDTH_MAX_PCT = 40;

const EMAIL_IN_TEXT_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const TELEGRAM_ID_RE = /^(?:tg[:_-]?)?-?\d{5,}$/i;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export function isUnsafeLiveDisplayName(value) {
  const s = String(value ?? '').trim();
  if (!s) return true;
  if (CONTROL_CHAR_RE.test(String(value ?? ''))) return true;
  if (s.includes('@') || EMAIL_IN_TEXT_RE.test(s)) return true;
  if (TELEGRAM_ID_RE.test(s)) return true;
  return false;
}

export function escapePlainText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeLiveDisplayName(value, fallback = '') {
  const raw = String(value ?? '');
  if (!raw.trim() || CONTROL_CHAR_RE.test(raw)) return fallback;
  const cleaned = raw
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DISPLAY_NAME_MAX_LENGTH);
  if (!cleaned || isUnsafeLiveDisplayName(cleaned)) return fallback;
  return cleaned;
}

export function validateLiveDisplayName(value) {
  const raw = String(value ?? '');
  if (CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      error: 'invalid_display_name',
      message: 'Display name cannot contain control characters.',
    };
  }
  const stripped = raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!stripped) {
    return {
      ok: false,
      error: 'display_name_required',
      message: 'Please enter a display name before joining.',
    };
  }
  if (stripped.length > DISPLAY_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: 'display_name_too_long',
      message: `Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (stripped.includes('@') || EMAIL_IN_TEXT_RE.test(stripped)) {
    return {
      ok: false,
      error: 'email_not_allowed',
      message: 'Please enter a display name — email addresses are not allowed.',
    };
  }
  if (TELEGRAM_ID_RE.test(stripped)) {
    return {
      ok: false,
      error: 'telegram_id_not_allowed',
      message: 'Please enter a display name — numeric IDs are not allowed.',
    };
  }
  return { ok: true, display_name: stripped, escaped: escapePlainText(stripped) };
}

export function sanitizeLiveChatList(chat) {
  if (!Array.isArray(chat)) return [];
  return chat.slice(-ROOM_CHAT_MAX_MESSAGES).map((m) => {
    const safeRole = normalizeTeacherJoinRole(m?.role) || 'listener';
    const fallbackName = safeRole === 'host' ? 'Teacher' : 'Participant';
    const safeName = sanitizeLiveDisplayName(m?.display_name || m?.name, fallbackName);
    return {
      id: text(m?.id, 80),
      participant_id: text(m?.participant_id, 80),
      display_name: safeName,
      name: safeName,
      role: safeRole,
      text: String(m?.text || '').replace(/[\x00-\x1F\x7F]/g, ' ').trim().slice(0, ROOM_CHAT_MAX_LENGTH),
      created_at: text(m?.created_at, 40),
      is_notice: Boolean(m?.is_notice),
    };
  });
}

export function buildTeacherJoinClaims({
  brand,
  courseId,
  role = 'listener',
  name = '',
  email = '',
  now = Date.now(),
  ttlMinutes = TEACHER_JOIN_TTL_MINUTES,
  participantId = '',
  meetingId = '',
  liveClassId = '',
} = {}) {
  const safeRole = normalizeTeacherJoinRole(role);
  const safeBrand = text(brand, 80);
  const safeCourse = normalizeId(courseId, '');
  if (!safeRole || !safeBrand || !safeCourse) return { ok: false, error: 'invalid_join_claims' };
  const ttl = Math.min(Math.max(Math.trunc(Number(ttlMinutes) || TEACHER_JOIN_TTL_MINUTES), 5), 720);
  const cleanMeetingId = text(meetingId, 128);
  const cleanLiveClassId = liveClassId ? normalizeLiveClassId(liveClassId) : '';
  const safeDisplayName = sanitizeLiveDisplayName(name, '');
  return {
    ok: true,
    claims: {
      v: 1,
      brand: safeBrand,
      course_id: safeCourse,
      role: safeRole,
      name: safeDisplayName,
      display_name: safeDisplayName,
      email: text(email, 200),
      participant_id: text(participantId, 80) || `p-${Math.floor(now / 1000)}-${Math.random().toString(16).slice(2, 10)}`,
      ...(cleanMeetingId ? { meeting_id: cleanMeetingId } : {}),
      ...(cleanLiveClassId ? { live_class_id: cleanLiveClassId } : {}),
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + ttl * 60,
    },
  };
}

export function teacherJoinSigningText(payloadSegment) {
  return `teacher-join|${payloadSegment}`;
}

export async function signTeacherJoinToken(claims, secret) {
  if (!secret || !claims || typeof claims !== 'object') return '';
  const payloadSegment = base64UrlEncode(JSON.stringify(claims));
  const signature = await hmacSha256Hex(secret, teacherJoinSigningText(payloadSegment));
  return `${payloadSegment}.${signature}`;
}

export async function verifyTeacherJoinToken(token, secret, now = Date.now()) {
  if (!secret || typeof token !== 'string' || !token.includes('.')) return { ok: false, error: 'invalid_token' };
  const [payloadSegment, signature] = token.split('.');
  if (!payloadSegment || !signature) return { ok: false, error: 'invalid_token' };
  const expected = await hmacSha256Hex(secret, teacherJoinSigningText(payloadSegment));
  if (!timingSafeEqualHex(expected, signature)) return { ok: false, error: 'invalid_signature' };
  let claims;
  try {
    claims = JSON.parse(base64UrlDecode(payloadSegment));
  } catch {
    return { ok: false, error: 'invalid_payload' };
  }
  if (!claims || claims.v !== 1 || !normalizeTeacherJoinRole(claims.role)) {
    return { ok: false, error: 'invalid_payload' };
  }
  const expires = Number(claims.exp) * 1000;
  if (!Number.isFinite(expires) || expires <= now) return { ok: false, error: 'expired' };
  return { ok: true, claims };
}

export function teacherJoinUrl(baseUrl, token) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return `${base}/api/nc/v1/live/join?token=${encodeURIComponent(token)}`;
}

// ---------- RealtimeKit room presence (ping / joined / left / 20-speaker cap / controls / chat) ----------

export const DEFAULT_ROOM_PERMISSIONS = Object.freeze({
  allow_self_unmute: false,
  allow_hand_raise: true,
  allow_chat: true,
});

export const DEFAULT_ROOM_LAYOUT = Object.freeze({
  solo_mode: 'rounded',          // 'circle' | 'rounded' | 'fullscreen'
  pip_shape: 'circle',           // 'circle' | 'square'
  pip_size: 'medium',            // 'xsmall' | 'small' | 'medium' | 'large'
  pip_corner: 'bottom-right',    // 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left' | 'center'
  pip_x: 86,                     // normalized center X (0-100%)
  pip_y: 80,                     // normalized center Y (0-100%)
  pip_width_pct: 16,             // overlay width as % of stage (5-40%)
  panel_position: 'right',       // 'right' | 'left' | 'bottom' | 'hidden'
});

const SOLO_MODES = new Set(['circle', 'rounded', 'fullscreen']);
const PIP_SHAPES = new Set(['circle', 'square']);
const PIP_SIZES = new Set(['xsmall', 'small', 'medium', 'large']);
const PIP_CORNERS = new Set(['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center']);
const PANEL_POSITIONS = new Set(['right', 'left', 'bottom', 'hidden']);
const PIP_CORNER_COORDS = Object.freeze({
  'bottom-right': { x: 86, y: 80 },
  'bottom-left': { x: 14, y: 80 },
  'top-right': { x: 86, y: 20 },
  'top-left': { x: 14, y: 24 },
  center: { x: 50, y: 50 },
});
const PIP_SIZE_WIDTH_PCT = Object.freeze({
  xsmall: 6,
  small: 10,
  medium: 16,
  large: 24,
});
export const ROOM_CHAT_MAX_MESSAGES = 100;
export const ROOM_CHAT_MAX_LENGTH = 500;
export const ROOM_CHAT_RATE_MS = 1500;

function clampNumber(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)) * 10) / 10;
}

export function speakerQueueFullMessage(serial) {
  const num = Math.max(1, Math.floor(Number(serial) || 1));
  return `২০ জন স্পিকার পূর্ণ হয়ে গেছে — আপনি এখন শুনতে পারবেন; একজন স্পিকার সরে গেলে সুযোগ পাবেন (সিরিয়াল: #${num})।`;
}

export function normalizeRoomPermissions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    allow_self_unmute: src.allow_self_unmute === true,
    allow_hand_raise: src.allow_hand_raise !== false,
    allow_chat: src.allow_chat !== false,
  };
}

export function normalizeRoomLayout(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const soloMode = String(src.solo_mode || '').toLowerCase();
  const pipShape = String(src.pip_shape || '').toLowerCase();
  const pipSize = String(src.pip_size || '').toLowerCase();
  const pipCorner = String(src.pip_corner || '').toLowerCase();
  const panelPosition = String(src.panel_position || '').toLowerCase();
  const resolvedCorner = PIP_CORNERS.has(pipCorner) ? pipCorner : DEFAULT_ROOM_LAYOUT.pip_corner;
  const resolvedSize = PIP_SIZES.has(pipSize) ? pipSize : DEFAULT_ROOM_LAYOUT.pip_size;
  const cornerDefault = PIP_CORNER_COORDS[resolvedCorner] || { x: DEFAULT_ROOM_LAYOUT.pip_x, y: DEFAULT_ROOM_LAYOUT.pip_y };
  const sizeDefault = PIP_SIZE_WIDTH_PCT[resolvedSize] || DEFAULT_ROOM_LAYOUT.pip_width_pct;
  return {
    solo_mode: SOLO_MODES.has(soloMode) ? soloMode : DEFAULT_ROOM_LAYOUT.solo_mode,
    pip_shape: PIP_SHAPES.has(pipShape) ? pipShape : DEFAULT_ROOM_LAYOUT.pip_shape,
    pip_size: resolvedSize,
    pip_corner: resolvedCorner,
    pip_x: clampNumber(src.pip_x, 0, 100, cornerDefault.x),
    pip_y: clampNumber(src.pip_y, 0, 100, cornerDefault.y),
    pip_width_pct: clampNumber(src.pip_width_pct, PIP_WIDTH_MIN_PCT, PIP_WIDTH_MAX_PCT, sizeDefault),
    panel_position: PANEL_POSITIONS.has(panelPosition) ? panelPosition : DEFAULT_ROOM_LAYOUT.panel_position,
  };
}

export function emptyRoomState() {
  return {
    participants: [],
    permissions: { ...DEFAULT_ROOM_PERMISSIONS },
    layout: { ...DEFAULT_ROOM_LAYOUT },
    chat: [],
    chat_rate: {},
  };
}

function normalizeRoomState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    participants: Array.isArray(src.participants) ? src.participants.filter((item) => item && item.participant_id) : [],
    permissions: normalizeRoomPermissions(src.permissions),
    layout: normalizeRoomLayout(src.layout),
    chat: Array.isArray(src.chat) ? src.chat.filter((m) => m && typeof m.text === 'string').slice(-ROOM_CHAT_MAX_MESSAGES) : [],
    chat_rate: src.chat_rate && typeof src.chat_rate === 'object' && !Array.isArray(src.chat_rate) ? { ...src.chat_rate } : {},
  };
}

function roomParticipants(state) {
  return Array.isArray(state?.participants) ? state.participants.filter((item) => item && item.participant_id) : [];
}

export function participantIsActive(participant, now = Date.now()) {
  if (!participant || participant.left_at) return false;
  if (participant.removed_by_host) return false;
  const seen = Date.parse(participant.last_seen_at || participant.joined_at || '');
  return Number.isFinite(seen) && now - seen <= ROOM_PING_WINDOW_MS;
}

export function roomPresenceView(state, now = Date.now()) {
  const normalized = normalizeRoomState(state);
  const participants = normalized.participants;
  const active = participants.filter((item) => participantIsActive(item, now));
  const speakers = active.filter((item) => item.role === 'speaker');
  const listeners = active
    .filter((item) => item.role === 'listener')
    .sort((a, b) => Date.parse(a.queue_joined_at || a.joined_at || 0) - Date.parse(b.queue_joined_at || b.joined_at || 0));
  const handQueue = active
    .filter((item) => item.role !== 'host' && item.hand_raised)
    .sort((a, b) => Date.parse(a.hand_raised_at || a.joined_at || 0) - Date.parse(b.hand_raised_at || b.joined_at || 0));

  return {
    host: active.some((item) => item.role === 'host'),
    speakers: speakers.length,
    speaker_max: TEACHER_SPEAKER_MAX,
    speaker_full: speakers.length >= TEACHER_SPEAKER_MAX,
    listeners: listeners.length,
    queue: listeners.map((item, index) => {
      const safeName = sanitizeLiveDisplayName(item.display_name || item.name, 'Participant');
      return {
        position: index + 1,
        participant_id: item.participant_id,
        display_name: safeName,
        name: safeName,
        joined_at: item.queue_joined_at || item.joined_at || '',
        hand_raised: Boolean(item.hand_raised),
      };
    }),
    hand_queue: handQueue.map((item, index) => {
      const safeName = sanitizeLiveDisplayName(item.display_name || item.name, 'Participant');
      return {
        position: index + 1,
        participant_id: item.participant_id,
        display_name: safeName,
        name: safeName,
        role: item.role,
        hand_raised_at: item.hand_raised_at || '',
      };
    }),
    participants: active.map((item) => {
      const safeName = sanitizeLiveDisplayName(item.display_name || item.name, item.role === 'host' ? 'Host' : 'Participant');
      return {
        participant_id: item.participant_id,
        display_name: safeName,
        name: safeName,
        role: item.role,
        hand_raised: Boolean(item.hand_raised),
        muted_by_host: Boolean(item.muted_by_host),
        queued: Boolean(item.queued),
        queue_position: item.role === 'listener'
          ? (listeners.findIndex((l) => l.participant_id === item.participant_id) + 1)
          : 0,
      };
    }),
    active: active.length,
    ping_window_seconds: Math.round(ROOM_PING_WINDOW_MS / 1000),
  };
}

export function listenerQueuePosition(state, participantId, now = Date.now()) {
  const view = roomPresenceView(state, now);
  const entry = view.queue.find((item) => item.participant_id === participantId);
  return entry ? entry.position : 0;
}

// joined -> add (speaker is downgraded to a queued listener once 20 speakers are live)
// ping   -> refresh `last_seen_at` (never overrides host-promoted speaker / listener role)
// left   -> mark `left_at` so the queue moves up
export function applyRoomEvent(state, { type = 'ping', participantId = '', role = 'listener', name = '', now = Date.now() } = {}) {
  const event = String(type || '').toLowerCase();
  if (!['joined', 'ping', 'left'].includes(event)) return { ok: false, error: 'invalid_event' };
  const id = text(participantId, 80);
  if (!id) return { ok: false, error: 'missing_participant' };
  const base = normalizeRoomState(state);
  const participants = base.participants.slice();
  const index = participants.findIndex((item) => item.participant_id === id);
  const stamp = new Date(now).toISOString();

  if (event === 'joined') {
    const wanted = normalizeTeacherJoinRole(role) || 'listener';
    const existing = index >= 0 ? participants[index] : null;
    if (existing?.removed_by_host) {
      return { ok: false, error: 'removed_by_host' };
    }
    const others = participants.filter((item) => item.participant_id !== id);
    const otherPresence = roomPresenceView({ ...base, participants: others }, now);
    const effectiveWanted = existing?.role === 'speaker' && wanted === 'listener' ? 'speaker'
      : (existing?.role === 'listener' && existing?.demoted_by_host ? 'listener' : wanted);
    const assigned = effectiveWanted === 'speaker' && otherPresence.speaker_full ? 'listener' : effectiveWanted;
    const isQueued = assigned === 'listener';
    const safeDisplayName = sanitizeLiveDisplayName(name, '') || sanitizeLiveDisplayName(existing?.display_name || existing?.name, '');
    const record = {
      ...(existing || {}),
      participant_id: id,
      role: assigned,
      requested_role: wanted,
      display_name: safeDisplayName,
      name: safeDisplayName,
      joined_at: existing?.joined_at || stamp,
      queue_joined_at: isQueued ? (existing?.queue_joined_at || stamp) : '',
      last_seen_at: stamp,
      left_at: '',
      queued: isQueued,
      hand_raised: Boolean(existing?.hand_raised),
      muted_by_host: Boolean(existing?.muted_by_host),
      removed_by_host: false,
    };
    if (index >= 0) participants[index] = record;
    else participants.push(record);
    const nextState = { ...base, participants };
    return {
      ok: true,
      state: nextState,
      participant: record,
      presence: roomPresenceView(nextState, now),
    };
  }

  if (index < 0) return { ok: false, error: 'unknown_participant' };
  if (event === 'left') {
    participants[index] = {
      ...participants[index],
      left_at: stamp,
      last_seen_at: stamp,
      hand_raised: false,
      queued: false,
    };
  } else {
    const updatedName = sanitizeLiveDisplayName(name, '')
      || sanitizeLiveDisplayName(participants[index].display_name || participants[index].name, '');
    participants[index] = {
      ...participants[index],
      display_name: updatedName,
      name: updatedName,
      last_seen_at: stamp,
      left_at: '',
    };
  }
  const nextState = { ...base, participants };
  return {
    ok: true,
    state: nextState,
    participant: participants[index],
    presence: roomPresenceView(nextState, now),
  };
}

export function applyRoomPermissions(state, patch = {}) {
  const base = normalizeRoomState(state);
  const nextPermissions = {
    allow_self_unmute: typeof patch.allow_self_unmute === 'boolean' ? patch.allow_self_unmute : base.permissions.allow_self_unmute,
    allow_hand_raise: typeof patch.allow_hand_raise === 'boolean' ? patch.allow_hand_raise : base.permissions.allow_hand_raise,
    allow_chat: typeof patch.allow_chat === 'boolean' ? patch.allow_chat : base.permissions.allow_chat,
  };
  return { ok: true, state: { ...base, permissions: nextPermissions }, permissions: nextPermissions };
}

export function applyRoomLayout(state, patch = {}) {
  const base = normalizeRoomState(state);
  const src = patch && typeof patch === 'object' ? { ...patch } : {};
  const merged = { ...base.layout, ...src };
  const hasExplicitCoords = src.pip_x !== undefined || src.pip_y !== undefined;
  if (!hasExplicitCoords && typeof src.pip_corner === 'string') {
    const cornerKey = src.pip_corner.trim().toLowerCase();
    const coords = PIP_CORNER_COORDS[cornerKey];
    if (coords) {
      merged.pip_x = coords.x;
      merged.pip_y = coords.y;
    }
  }
  const hasExplicitWidth = src.pip_width_pct !== undefined;
  if (!hasExplicitWidth && typeof src.pip_size === 'string') {
    const sizeKey = src.pip_size.trim().toLowerCase();
    if (PIP_SIZE_WIDTH_PCT[sizeKey]) {
      merged.pip_width_pct = PIP_SIZE_WIDTH_PCT[sizeKey];
    }
  }
  const nextLayout = normalizeRoomLayout(merged);
  return { ok: true, state: { ...base, layout: nextLayout }, layout: nextLayout };
}

export function applyRoomHandEvent(state, { participantId = '', raised = true, requestSpeaker = false, name = '', now = Date.now() } = {}) {
  const id = text(participantId, 80);
  if (!id) return { ok: false, error: 'missing_participant' };
  const base = normalizeRoomState(state);
  const participants = base.participants.slice();
  const stamp = new Date(now).toISOString();
  let index = participants.findIndex((item) => item.participant_id === id);
  if (index < 0) {
    const safeName = sanitizeLiveDisplayName(name, 'Participant');
    participants.push({
      participant_id: id,
      role: 'listener',
      requested_role: requestSpeaker ? 'speaker' : 'listener',
      display_name: safeName,
      name: safeName,
      joined_at: stamp,
      queue_joined_at: stamp,
      last_seen_at: stamp,
      left_at: '',
      queued: true,
      hand_raised: false,
      muted_by_host: false,
      removed_by_host: false,
    });
    index = participants.length - 1;
  }
  const current = participants[index];
  if (current.removed_by_host) return { ok: false, error: 'removed_by_host' };

  const others = participants.filter((item) => item.participant_id !== id);
  const otherPresence = roomPresenceView({ ...base, participants: others }, now);

  if (requestSpeaker && current.role === 'listener' && otherPresence.speaker_full) {
    participants[index] = {
      ...current,
      queued: true,
      queue_joined_at: current.queue_joined_at || stamp,
      hand_raised: true,
      hand_raised_at: current.hand_raised_at || stamp,
      last_seen_at: stamp,
    };
    const nextState = { ...base, participants };
    const presence = roomPresenceView(nextState, now);
    const pos = listenerQueuePosition(nextState, id, now) || presence.listeners;
    return {
      ok: true,
      queued: true,
      speaker_full: true,
      queue_position: pos,
      message: speakerQueueFullMessage(pos),
      state: nextState,
      presence,
    };
  }

  if (raised && !base.permissions.allow_hand_raise && current.role !== 'host') {
    return { ok: false, error: 'hand_raise_disabled', message: 'Hand raise is currently turned off by the teacher.' };
  }

  participants[index] = {
    ...current,
    hand_raised: Boolean(raised),
    hand_raised_at: raised ? (current.hand_raised_at || stamp) : '',
    last_seen_at: stamp,
  };
  const nextState = { ...base, participants };
  return {
    ok: true,
    queued: false,
    speaker_full: otherPresence.speaker_full,
    state: nextState,
    participant: participants[index],
    presence: roomPresenceView(nextState, now),
  };
}

export function applyRoomHostModeration(state, { action = '', targetParticipantId = '', now = Date.now() } = {}) {
  const targetId = text(targetParticipantId, 80);
  if (!targetId) return { ok: false, error: 'missing_target_participant' };
  const base = normalizeRoomState(state);
  const participants = base.participants.slice();
  const index = participants.findIndex((item) => item.participant_id === targetId);
  if (index < 0) return { ok: false, error: 'unknown_participant' };
  const current = participants[index];
  if (current.role === 'host') return { ok: false, error: 'cannot_moderate_host' };
  const stamp = new Date(now).toISOString();

  if (action === 'allow_speaker') {
    const others = participants.filter((item) => item.participant_id !== targetId);
    const otherPresence = roomPresenceView({ ...base, participants: others }, now);
    if (otherPresence.speaker_full) {
      const pos = listenerQueuePosition(base, targetId, now) || otherPresence.listeners + 1;
      return {
        ok: false,
        error: 'speaker_cap_reached',
        queue_position: pos,
        message: speakerQueueFullMessage(pos),
        presence: roomPresenceView(base, now),
      };
    }
    participants[index] = {
      ...current,
      role: 'speaker',
      queued: false,
      queue_joined_at: '',
      hand_raised: false,
      hand_raised_at: '',
      demoted_by_host: false,
      muted_by_host: false,
      last_seen_at: stamp,
    };
  } else if (action === 'move_to_listener') {
    participants[index] = {
      ...current,
      role: 'listener',
      queued: true,
      queue_joined_at: stamp,
      hand_raised: false,
      hand_raised_at: '',
      demoted_by_host: true,
      muted_by_host: true,
      last_seen_at: stamp,
    };
  } else if (action === 'mute_participant') {
    participants[index] = {
      ...current,
      muted_by_host: true,
      muted_at: stamp,
    };
  } else if (action === 'remove_participant') {
    participants[index] = {
      ...current,
      removed_by_host: true,
      left_at: stamp,
      hand_raised: false,
      queued: false,
    };
  } else {
    return { ok: false, error: 'invalid_action' };
  }

  const nextState = { ...base, participants };
  return {
    ok: true,
    state: nextState,
    participant: participants[index],
    presence: roomPresenceView(nextState, now),
  };
}

export function applyRoomChatMessage(state, {
  participantId = '',
  name = '',
  role = 'listener',
  messageText = '',
  now = Date.now(),
} = {}) {
  const id = text(participantId, 80);
  const safeRole = normalizeTeacherJoinRole(role) || 'listener';
  const isHost = safeRole === 'host';
  const cleanText = String(messageText || '').replace(/[\r\n]+/g, ' ').trim().slice(0, ROOM_CHAT_MAX_LENGTH);
  if (!id) return { ok: false, error: 'missing_participant' };
  if (!cleanText) return { ok: false, error: 'empty_message', message: 'Please enter a message.' };

  const base = normalizeRoomState(state);
  if (!isHost && !base.permissions.allow_chat) {
    return { ok: false, error: 'chat_disabled', message: 'Live chat is currently turned off by the teacher.' };
  }
  const prevMs = Number(base.chat_rate[id] || 0);
  if (!isHost && prevMs > 0 && now - prevMs < ROOM_CHAT_RATE_MS) {
    return { ok: false, error: 'rate_limited', message: 'Please wait a moment before sending another message.' };
  }

  const safeName = sanitizeLiveDisplayName(name, isHost ? 'Teacher' : 'Participant');
  const msg = {
    id: `m-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    participant_id: id,
    display_name: safeName,
    name: safeName,
    role: safeRole,
    text: cleanText,
    created_at: new Date(now).toISOString(),
    is_notice: isHost && !base.permissions.allow_chat,
  };
  const nextChat = [...base.chat, msg].slice(-ROOM_CHAT_MAX_MESSAGES);
  const nextRate = { ...base.chat_rate, [id]: now };
  return {
    ok: true,
    message: msg,
    chat: nextChat,
    state: { ...base, chat: nextChat, chat_rate: nextRate },
  };
}


export function roomEventSignatureText({ brand = '', courseId = '', event = '', participantId = '', role = '', ts = '' } = {}) {
  return `edtech-room|${text(brand, 80)}|${normalizeId(courseId, '')}|${String(event || '').toLowerCase()}|${text(participantId, 80)}|${String(role || '').toLowerCase()}|${text(ts, 20)}`;
}

// ---------- Auto-Record: recording.statusUpdate -> lesson ----------

export function recordingSignatureText({ brand = '', courseId = '', status = '', recordingUrl = '', ts = '' } = {}) {
  return `edtech-recording|${text(brand, 80)}|${normalizeId(courseId, '')}|${String(status || '').toLowerCase()}|${text(recordingUrl, 500)}|${text(ts, 20)}`;
}

// `finished` and `ready` are the RealtimeKit / Stream terminal states that mean the
// recording is available in R2 and should appear as a serial lesson.
export function recordingIsReady(status) {
  return ['finished', 'ready', 'completed', 'done'].includes(String(status || '').toLowerCase());
}

export function applyRecordingToCourse(course, {
  recordingUrl = '',
  title = '',
  durationMins = 0,
  lessonId = '',
  subjectId = '',
  now = Date.now(),
} = {}) {
  const url = safeUrl(recordingUrl);
  if (!url) return { ok: false, error: 'missing_recording_url' };
  const base = course && typeof course === 'object' ? course : {};
  const subjects = (Array.isArray(base.subjects) ? base.subjects : []).map((subject) => ({
    ...subject,
    lessons: (Array.isArray(subject.lessons) ? subject.lessons : []).map((lesson) => ({ ...lesson })),
  }));
  const stamp = new Date(now).toISOString();
  const wantedLesson = normalizeId(lessonId, '');

  for (const subject of subjects) {
    const index = subject.lessons.findIndex((lesson) => lesson.id === wantedLesson);
    if (index >= 0) {
      const updated = {
        ...subject.lessons[index],
        type: 'video',
        video_url: url,
        duration_mins: int(durationMins, subject.lessons[index].duration_mins || 0, 10000),
        auto_recorded: true,
        recorded_at: stamp,
      };
      subject.lessons[index] = updated;
      return { ok: true, course: { ...base, subjects }, lesson: updated, updated: true };
    }
  }

  let target = subjects.find((subject) => subject.id === normalizeId(subjectId, '')) || subjects[0] || null;
  if (!target) {
    target = { id: 'recorded', name: 'Recorded classes', serial: 1, lessons: [] };
    subjects.push(target);
  }
  const lesson = {
    id: `auto-recording-${now}`,
    title: text(title, 160) || `Recorded class ${new Date(now).toLocaleDateString('en-GB')}`,
    serial: target.lessons.length + 1,
    type: 'video',
    duration_mins: int(durationMins, 0, 10000),
    video_uid: '',
    video_url: url,
    thumb_url: '',
    notes_url: '',
    notes_key: '',
    live: { title: '', schedule_at: '', join_url: '', room_id: '' },
    auto_recorded: true,
    recorded_at: stamp,
  };
  target.lessons.push(lesson);
  return { ok: true, course: { ...base, subjects }, lesson, updated: false };
}


function sanitizeCredential(value, max = 256, { stripBearer = false } = {}) {
  let out = String(value === null || value === undefined ? '' : value).trim();
  if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
    out = out.slice(1, -1).trim();
  }
  if (stripBearer) {
    out = out.replace(/^Bearer\s+/i, '').trim();
  }
  return out.slice(0, max);
}

// Formats an upstream Cloudflare RealtimeKit HTTP error safely without ever printing secrets/tokens.
export function formatRealtimeKitError({ status = 0, data = null } = {}) {
  const httpStatus = Number(status) || 0;
  const firstErr = Array.isArray(data?.errors) ? data.errors[0] : null;
  const cfCode = firstErr && firstErr.code !== undefined && firstErr.code !== null ? String(firstErr.code).trim() : '';
  const rawMsg = String(firstErr?.message || data?.message || data?.error || '').trim().slice(0, 180);
  const codeTag = cfCode ? ` code ${cfCode}` : '';
  const msgPart = rawMsg ? ` (${rawMsg})` : '';
  if (httpStatus === 401 || cfCode === '10000' || /authentication error|invalid token|unauthorized/i.test(rawMsg)) {
    return {
      code: 'realtimekit_auth_failed',
      upstream_status: httpStatus || 401,
      upstream_code: cfCode || '10000',
      message: `realtimekit_auth_failed: HTTP ${httpStatus || 401}${codeTag}${msgPart}. Verify REALTIMEKIT_API_TOKEN is a Cloudflare API Token with RealtimeKit Edit permission (not a legacy Basic secret) matching REALTIMEKIT_ACCOUNT_ID and REALTIMEKIT_APP_ID.`,
    };
  }
  if (httpStatus === 403) {
    return {
      code: 'realtimekit_forbidden',
      upstream_status: 403,
      upstream_code: cfCode,
      message: `realtimekit_forbidden: HTTP 403${codeTag}${msgPart}. Check that REALTIMEKIT_API_TOKEN includes RealtimeKit Edit scope for this account and app.`,
    };
  }
  if (httpStatus === 404) {
    return {
      code: 'realtimekit_not_found',
      upstream_status: 404,
      upstream_code: cfCode,
      message: `realtimekit_http_404: HTTP 404${codeTag}${msgPart || ' (RealtimeKit app or endpoint not found)'}. Verify REALTIMEKIT_ACCOUNT_ID and REALTIMEKIT_APP_ID.`,
    };
  }
  if (httpStatus === 400 || httpStatus === 422) {
    return {
      code: `realtimekit_http_${httpStatus}`,
      upstream_status: httpStatus,
      upstream_code: cfCode,
      message: `realtimekit_http_${httpStatus}: HTTP ${httpStatus}${codeTag}${msgPart || ' (Invalid meeting request payload)'}.`,
    };
  }
  const effectiveStatus = httpStatus || 502;
  return {
    code: 'realtimekit_api_error',
    upstream_status: effectiveStatus,
    upstream_code: cfCode,
    message: `realtimekit_api_error: HTTP ${effectiveStatus}${codeTag}${msgPart || ' (Live room could not be created.)'}`,
  };
}

// Pure payment-service gate helper for website-only clients.
// Legacy / existing accounts with no services record or no explicit nocode_website entry
// stay unaffected (allowed: true). Only clients whose services record explicitly enables
// nocode_website (or explicitly disables site_payment) without an active non-expired
// site_payment entitlement are blocked from creating payment links / accepting checkout orders.
export const SITE_PAYMENT_REQUIRED_MESSAGE = 'Activate Payment service to create payment links and accept orders.';

function isEntitlementActive(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return false;
  const status = String(entry.status || '').trim().toLowerCase();
  const flaggedOn = status === 'on' || status === 'active' || entry.active === true;
  if (!flaggedOn) return false;
  const rawExpiry = String(entry.expires_at || '').trim();
  if (!rawExpiry) return true;
  const expiresMs = Date.parse(rawExpiry);
  return Number.isFinite(expiresMs) && expiresMs > now;
}

export function checkSitePaymentGate(servicesState, now = Date.now()) {
  if (!servicesState || typeof servicesState !== 'object') {
    return { allowed: true, reason: 'no_services_record' };
  }
  const services = servicesState.services && typeof servicesState.services === 'object'
    ? servicesState.services
    : null;
  if (!services || Object.keys(services).length === 0) {
    return { allowed: true, reason: 'empty_services' };
  }
  const sitePaymentEntry = services.site_payment;
  if (isEntitlementActive(sitePaymentEntry, now)) {
    return { allowed: true, reason: 'site_payment_active' };
  }
  const hasExplicitPaymentOff = Boolean(sitePaymentEntry && typeof sitePaymentEntry === 'object');
  const hasNocodeWebsite = isEntitlementActive(services.nocode_website, now);
  if (hasNocodeWebsite || hasExplicitPaymentOff) {
    return {
      allowed: false,
      code: 'site_payment_required',
      reason: hasNocodeWebsite ? 'website_only_no_site_payment' : 'site_payment_inactive_or_expired',
      message: SITE_PAYMENT_REQUIRED_MESSAGE,
    };
  }
  return { allowed: true, reason: 'legacy_unscoped' };
}

export function buildRealtimeKitRoomRequest({ accountId, appId, token, title = '' }) {
  const cleanAccountId = sanitizeCredential(accountId, 128);
  const cleanAppId = sanitizeCredential(appId, 128);
  const cleanToken = sanitizeCredential(token, 512, { stripBearer: true });
  const missingEnv = [];
  if (!cleanAccountId) missingEnv.push('REALTIMEKIT_ACCOUNT_ID');
  if (!cleanAppId) missingEnv.push('REALTIMEKIT_APP_ID');
  if (!cleanToken) missingEnv.push('REALTIMEKIT_API_TOKEN');
  if (missingEnv.length > 0) {
    return {
      ok: false,
      error: 'realtimekit_not_configured',
      missing_env: missingEnv,
    };
  }
  return {
    ok: true,
    url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/realtime/kit/${encodeURIComponent(cleanAppId)}/meetings`,
    headers: { authorization: `Bearer ${cleanToken}`, 'content-type': 'application/json' },
    body: { title: text(title, 120) || 'Live class' },
  };
}

export function resolveRealtimeKitPreset(role, env = {}) {
  const safeRole = normalizeTeacherJoinRole(role) || 'listener';
  if (safeRole === 'host') {
    return sanitizeCredential(env?.REALTIMEKIT_HOST_PRESET, 64) || 'group_call_host';
  }
  if (safeRole === 'speaker') {
    return sanitizeCredential(env?.REALTIMEKIT_SPEAKER_PRESET, 64) || 'group_call_participant';
  }
  return sanitizeCredential(env?.REALTIMEKIT_LISTENER_PRESET, 64) || 'webinar_viewer';
}

export function buildRealtimeKitParticipantRequest({
  accountId,
  appId,
  token,
  meetingId,
  name = '',
  presetName = 'group_call_participant',
  customParticipantId = '',
}) {
  const cleanAccountId = sanitizeCredential(accountId, 128);
  const cleanAppId = sanitizeCredential(appId, 128);
  const cleanToken = sanitizeCredential(token, 512, { stripBearer: true });
  const cleanMeetingId = sanitizeCredential(meetingId, 128);
  const missingEnv = [];
  if (!cleanAccountId) missingEnv.push('REALTIMEKIT_ACCOUNT_ID');
  if (!cleanAppId) missingEnv.push('REALTIMEKIT_APP_ID');
  if (!cleanToken) missingEnv.push('REALTIMEKIT_API_TOKEN');
  if (missingEnv.length > 0) {
    return {
      ok: false,
      error: 'realtimekit_not_configured',
      missing_env: missingEnv,
    };
  }
  if (!cleanMeetingId) {
    return {
      ok: false,
      error: 'missing_meeting_id',
    };
  }
  const cleanPreset = sanitizeCredential(presetName, 64) || 'group_call_participant';
  const cleanCustomId = sanitizeCredential(customParticipantId, 80);
  const body = {
    name: text(name, 120) || 'Participant',
    preset_name: cleanPreset,
    ...(cleanCustomId ? { custom_participant_id: cleanCustomId } : {}),
  };
  return {
    ok: true,
    url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/realtime/kit/${encodeURIComponent(cleanAppId)}/meetings/${encodeURIComponent(cleanMeetingId)}/participants`,
    headers: { authorization: `Bearer ${cleanToken}`, 'content-type': 'application/json' },
    body,
  };
}

// White-labeled participant join error mapping: never exposes tokens, IDs, or vendor names.
export function sanitizeClassroomJoinError({ status = 0 } = {}) {
  const httpStatus = Number(status) || 0;
  if (httpStatus === 404) {
    return {
      code: 'classroom_not_found',
      message: 'This live class session is no longer available or has ended.',
    };
  }
  if (httpStatus === 429) {
    return {
      code: 'classroom_busy',
      message: 'The live classroom is busy right now. Please wait a moment and try again.',
    };
  }
  return {
    code: 'classroom_unavailable',
    message: 'Could not connect to the live classroom right now. Please try again shortly.',
  };
}

// Clean setup state used when Stream / RealtimeKit env vars are absent.
export const R2_DIRECT_UPLOAD_ENV = Object.freeze([
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_NAME',
]);

export function r2DirectUploadMissingEnv(env = {}) {
  return R2_DIRECT_UPLOAD_ENV.filter((name) => !text(env[name], 256));
}

export function isR2DirectUploadConfigured(env = {}) {
  return r2DirectUploadMissingEnv(env).length === 0;
}

// Global platform feature flag for Adaptive Streaming (Cloudflare Stream).
// Defaults strictly to false (OFF) until the owner enables it in the Admin panel.
export const EDTECH_STREAM_FLAG_KV_KEY = 'feature:edtech_stream_enabled';

export function parseEdtechStreamFlag(raw) {
  if (raw === true) return true;
  if (raw === false || raw === null || raw === undefined) return false;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || trimmed === 'false' || trimmed === '0' || trimmed === 'off') return false;
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'on') return true;
    try {
      const parsed = JSON.parse(raw);
      return parsed === true || parsed?.enabled === true;
    } catch {
      return false;
    }
  }
  if (typeof raw === 'object') return raw.enabled === true;
  return false;
}

export async function readEdtechStreamEnabled(env = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  try {
    const raw = await kv?.get(EDTECH_STREAM_FLAG_KV_KEY);
    return parseEdtechStreamFlag(raw);
  } catch {
    return false;
  }
}

export async function saveEdtechStreamEnabled(env = {}, enabled = false, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.put !== 'function') {
    return { ok: false, error: 'kv_not_configured', enabled: false };
  }
  const next = enabled === true || enabled === 'true';
  try {
    await kv.put(
      EDTECH_STREAM_FLAG_KV_KEY,
      JSON.stringify({ enabled: next, updated_at: new Date(now).toISOString() }),
    );
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160), enabled: false };
  }
  return { ok: true, error: '', enabled: next };
}

export function integrationState(env = {}, options = {}) {
  const streamAccount = text(env.STREAM_ACCOUNT_ID, 64);
  const streamToken = text(env.STREAM_API_TOKEN, 200);
  const rtkAccount = text(env.REALTIMEKIT_ACCOUNT_ID || env.STREAM_ACCOUNT_ID, 64);
  const rtkApp = text(env.REALTIMEKIT_APP_ID, 64);
  const rtkToken = text(env.REALTIMEKIT_API_TOKEN, 200);
  const r2Missing = r2DirectUploadMissingEnv(env);
  const hasExplicitFlag = typeof options?.streamEnabled === 'boolean';
  const streamFeatureEnabled = hasExplicitFlag ? options.streamEnabled : false;
  const streamReady = Boolean(streamAccount && streamToken);
  return {
    stream: {
      configured: streamReady,
      feature_enabled: streamFeatureEnabled,
      signed_playback: isStreamSigningConfigured(env),
      state: hasExplicitFlag && !streamFeatureEnabled
        ? 'coming_soon'
        : (streamReady ? 'ready' : 'clean_setup'),
      required_env: ['STREAM_ACCOUNT_ID', 'STREAM_API_TOKEN'],
      signing_env: ['STREAM_SIGNING_KEY_ID', 'STREAM_SIGNING_JWK'],
    },
    realtimekit: {
      configured: Boolean(rtkAccount && rtkApp && rtkToken),
      state: rtkAccount && rtkApp && rtkToken ? 'ready' : 'clean_setup',
      required_env: ['REALTIMEKIT_ACCOUNT_ID', 'REALTIMEKIT_APP_ID', 'REALTIMEKIT_API_TOKEN'],
    },
    r2: {
      configured: true,
      direct_upload_configured: r2Missing.length === 0,
      worker_proxy_max_bytes: 100 * 1024 * 1024,
      required_direct_upload_env: [...R2_DIRECT_UPLOAD_ENV],
      missing_direct_upload_env: r2Missing,
      path: '{brand_unique_code}/{course_id}/thumbnails/... and {brand_unique_code}/{course_id}/notes/...',
    },
  };
}

// ---------- Live class retry + media presets ----------
//
// EdTech live class keeps Camera + Audio + Screen Share enabled (a full RealtimeKit
// SFU room), while the separate `support-call-worker` uses an audio-only preset.
// A concurrent / 429 / 5xx answer from RealtimeKit is retried 3 times with a 2 second
// gap; only then the page shows "লাইন ব্যস্ত, কিছুক্ষণ পর চেষ্টা করুন".

export const CALL_RETRY_POLICY = Object.freeze({ attempts: 3, delay_ms: 2000 });

export const EDTECH_MEDIA_PRESET = Object.freeze({
  audio: true,
  video: true,
  screen_share: true,
  preset_name: 'group_call_host',
  audio_only: false,
});

export const SUPPORT_MEDIA_PRESET = Object.freeze({
  audio: true,
  video: false,
  screen_share: false,
  preset_name: 'audio_only',
  audio_only: true,
});

export const LINE_BUSY_MESSAGE = 'লাইন ব্যস্ত, কিছুক্ষণ পর চেষ্টা করুন।';

export function isRetryableCallStatus(status) {
  const code = Number(status);
  return code === 409 || code === 429 || (code >= 500 && code <= 599);
}

export function isRetryableCallError(error) {
  if (!error) return false;
  if (typeof error === 'object') {
    if (isRetryableCallStatus(error.status)) return true;
    const message = String(error.message || error.error || '').toLowerCase();
    return message.includes('concurrent') || message.includes('rate limit') || message.includes('timeout');
  }
  const message = String(error).toLowerCase();
  return message.includes('concurrent') || message.includes('rate limit') || message.includes('timeout');
}

// Same contract as support-call-worker: only retryable failures are retried, and
// `busy: true` means every attempt failed with a retryable error.
export async function withCallRetry(fn, {
  attempts = CALL_RETRY_POLICY.attempts,
  delayMs = CALL_RETRY_POLICY.delay_ms,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isRetryable = isRetryableCallError,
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

// ---------- Enrollment, Live Class Attendance & Video Progress ----------

export const LIVE_HEARTBEAT_MAX_DELTA_SECONDS = 90;
export const LIVE_HEARTBEAT_MIN_GAP_MS = 5 * 1000;
export const LIVE_ACTIVE_WINDOW_MS = 2 * 60 * 1000;
export const LIVE_MAX_SESSIONS = 2000;

export const PROGRESS_MIN_GAP_MS = 5 * 1000;
export const PROGRESS_MAX_DELTA_SECONDS = 60;
export const PROGRESS_MAX_DURATION_SECONDS = 86400;
export const PROGRESS_COMPLETION_PERCENT = 90;
export const ENROLLMENT_MAX_LIST = 5000;

export function normalizeStudentId(raw) {
  return String(raw || '').trim().toLowerCase().slice(0, 160);
}

export function normalizeLiveClassId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return cleaned ? cleaned.slice(0, 64) : 'live-1';
}

export function normalizeLessonId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return cleaned ? cleaned.slice(0, 80) : '';
}

export function emptyLiveAttendance(courseId = '', liveClassId = 'live-1') {
  return {
    course_id: String(courseId || ''),
    live_class_id: normalizeLiveClassId(liveClassId),
    sessions: {},
    total_participant_seconds: 0,
    upfront_billed_minutes: 0,
    billed_minutes: 0,
    ended: false,
    ended_at: 0,
    updated_at: '',
  };
}

export function applyLiveAttendanceEvent(rawDoc, {
  courseId = '',
  liveClassId = 'live-1',
  studentId = '',
  event = 'heartbeat',
  nowMs = Date.now(),
} = {}) {
  const sid = normalizeStudentId(studentId);
  if (!sid) return { ok: false, error: 'missing_student_id' };
  const lid = normalizeLiveClassId(liveClassId);
  const act = ['join', 'heartbeat', 'leave', 'end'].includes(String(event || '').toLowerCase())
    ? String(event).toLowerCase()
    : 'heartbeat';
  const base = rawDoc && typeof rawDoc === 'object' ? rawDoc : emptyLiveAttendance(courseId, lid);
  const sessions = base.sessions && typeof base.sessions === 'object' ? { ...base.sessions } : {};
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const prev = sessions[sid] && typeof sessions[sid] === 'object' ? sessions[sid] : null;
  let totalSec = Math.max(0, Math.floor(Number(base.total_participant_seconds) || 0));
  const upfrontBilled = Math.max(0, Math.floor(Number(base.upfront_billed_minutes) || 0));
  const prevBilled = Math.max(0, Math.floor(Number(base.billed_minutes) || 0));
  const wasEnded = base.ended === true;
  let ended = wasEnded;
  let endedAt = Number(base.ended_at) || 0;
  let deltaSec = 0;
  let rateLimited = false;

  // Ghost/late heartbeats or joins after the room ended must never bill additional minutes.
  if (wasEnded && (act === 'heartbeat' || act === 'join')) {
    const state = {
      course_id: String(courseId || base.course_id || ''),
      live_class_id: lid,
      sessions,
      total_participant_seconds: totalSec,
      upfront_billed_minutes: upfrontBilled,
      billed_minutes: prevBilled,
      ended: true,
      ended_at: endedAt,
      updated_at: String(base.updated_at || new Date(now).toISOString()),
    };
    return {
      ok: true,
      state,
      room_ended: true,
      delta_seconds: 0,
      rate_limited: false,
      billable_minutes_delta: 0,
      summary: liveAttendanceSummary(state, now),
    };
  }

  if (act === 'join') {
    if (!prev && Object.keys(sessions).length >= LIVE_MAX_SESSIONS) {
      return { ok: false, error: 'session_limit_reached' };
    }
    sessions[sid] = {
      first_joined_at: prev ? (Number(prev.first_joined_at) || now) : now,
      last_ping_at: now,
      watched_seconds: prev ? Math.max(0, Math.floor(Number(prev.watched_seconds) || 0)) : 0,
      active: true,
    };
  } else if (act === 'heartbeat') {
    if (!prev) {
      if (Object.keys(sessions).length >= LIVE_MAX_SESSIONS) {
        return { ok: false, error: 'session_limit_reached' };
      }
      sessions[sid] = {
        first_joined_at: now,
        last_ping_at: now,
        watched_seconds: 0,
        active: true,
      };
    } else {
      const lastPing = Number(prev.last_ping_at) || now;
      const gapMs = Math.max(0, now - lastPing);
      if (prev.active && gapMs < LIVE_HEARTBEAT_MIN_GAP_MS) {
        rateLimited = true;
      } else {
        deltaSec = prev.active
          ? Math.min(Math.floor(gapMs / 1000), LIVE_HEARTBEAT_MAX_DELTA_SECONDS)
          : 0;
        const nextWatched = Math.max(0, Math.floor(Number(prev.watched_seconds) || 0)) + deltaSec;
        totalSec += deltaSec;
        sessions[sid] = {
          ...prev,
          last_ping_at: now,
          watched_seconds: nextWatched,
          active: true,
        };
      }
    }
  } else if (act === 'leave') {
    if (prev) {
      const lastPing = Number(prev.last_ping_at) || now;
      const gapMs = Math.max(0, now - lastPing);
      deltaSec = prev.active
        ? Math.min(Math.floor(gapMs / 1000), LIVE_HEARTBEAT_MAX_DELTA_SECONDS)
        : 0;
      const nextWatched = Math.max(0, Math.floor(Number(prev.watched_seconds) || 0)) + deltaSec;
      totalSec += deltaSec;
      sessions[sid] = {
        ...prev,
        last_ping_at: now,
        left_at: now,
        watched_seconds: nextWatched,
        active: false,
      };
    }
  } else {
    // end: close the caller's session and mark the entire room ended so ghost pings stop billing
    ended = true;
    endedAt = endedAt || now;
    if (prev && !wasEnded) {
      const lastPing = Number(prev.last_ping_at) || now;
      const gapMs = Math.max(0, now - lastPing);
      deltaSec = prev.active
        ? Math.min(Math.floor(gapMs / 1000), LIVE_HEARTBEAT_MAX_DELTA_SECONDS)
        : 0;
      const nextWatched = Math.max(0, Math.floor(Number(prev.watched_seconds) || 0)) + deltaSec;
      totalSec += deltaSec;
      sessions[sid] = {
        ...prev,
        last_ping_at: now,
        left_at: now,
        watched_seconds: nextWatched,
        active: false,
      };
    }
    for (const key of Object.keys(sessions)) {
      const item = sessions[key];
      if (item && typeof item === 'object' && item.active === true) {
        sessions[key] = { ...item, active: false, left_at: item.left_at || now };
      }
    }
  }

  const totalMins = Math.floor(totalSec / 60);
  const coveredMins = upfrontBilled + prevBilled;
  const billableMinutesDelta = Math.max(0, totalMins - coveredMins);
  const nextBilled = prevBilled + billableMinutesDelta;

  const state = {
    course_id: String(courseId || base.course_id || ''),
    live_class_id: lid,
    sessions,
    total_participant_seconds: totalSec,
    upfront_billed_minutes: upfrontBilled,
    billed_minutes: nextBilled,
    ended,
    ended_at: endedAt,
    updated_at: new Date(now).toISOString(),
  };

  return {
    ok: true,
    state,
    ...(ended ? { room_ended: true } : {}),
    delta_seconds: deltaSec,
    rate_limited: rateLimited,
    billable_minutes_delta: billableMinutesDelta,
    summary: liveAttendanceSummary(state, now),
  };
}

export function liveAttendanceSummary(rawDoc, nowMs = Date.now()) {
  const doc = rawDoc && typeof rawDoc === 'object' ? rawDoc : emptyLiveAttendance();
  const sessions = doc.sessions && typeof doc.sessions === 'object' ? doc.sessions : {};
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const entries = Object.values(sessions).filter((item) => item && typeof item === 'object');
  const uniqueJoined = entries.length;
  const currentlyActive = doc.ended === true
    ? 0
    : entries.filter((item) => {
      if (item.active !== true) return false;
      const lastPing = Number(item.last_ping_at) || 0;
      return lastPing > 0 && (now - lastPing) <= LIVE_ACTIVE_WINDOW_MS;
    }).length;
  const totalSec = Math.max(0, Math.floor(Number(doc.total_participant_seconds) || 0));
  return {
    live_class_id: normalizeLiveClassId(doc.live_class_id || 'live-1'),
    unique_joined: uniqueJoined,
    currently_active: currentlyActive,
    total_participant_seconds: totalSec,
    total_participant_minutes: Math.round((totalSec / 60) * 10) / 10,
    upfront_billed_minutes: Math.max(0, Math.floor(Number(doc.upfront_billed_minutes) || 0)),
    billed_minutes: Math.max(0, Math.floor(Number(doc.billed_minutes) || 0)),
    ended: doc.ended === true,
  };
}

export function emptyStudentCourseProgress(studentId = '', courseId = '') {
  return {
    student_id: normalizeStudentId(studentId),
    course_id: String(courseId || ''),
    lessons: {},
    total_watched_seconds: 0,
    completed_count: 0,
    updated_at: '',
  };
}

export function applyLessonProgressUpdate(rawDoc, {
  studentId = '',
  courseId = '',
  lessonId = '',
  watchedSeconds = 0,
  durationSeconds = 0,
  positionSeconds = 0,
  ended = false,
  nowMs = Date.now(),
} = {}) {
  const sid = normalizeStudentId(studentId);
  const lid = normalizeLessonId(lessonId);
  if (!lid) return { ok: false, error: 'invalid_lesson_id' };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const base = rawDoc && typeof rawDoc === 'object' ? rawDoc : emptyStudentCourseProgress(sid, courseId);
  const lessons = base.lessons && typeof base.lessons === 'object' ? { ...base.lessons } : {};
  const prev = lessons[lid] && typeof lessons[lid] === 'object'
    ? lessons[lid]
    : {
        watched_seconds: 0,
        duration_seconds: 0,
        percent: 0,
        completed: false,
        last_position_seconds: 0,
        last_ping_at: 0,
        updated_at: '',
      };

  const incomingDuration = Number.isFinite(Number(durationSeconds))
    ? Math.min(Math.max(Math.floor(Number(durationSeconds)), 0), PROGRESS_MAX_DURATION_SECONDS)
    : 0;
  const duration = Math.max(Math.max(0, Math.floor(Number(prev.duration_seconds) || 0)), incomingDuration);

  const prevPing = Number(prev.last_ping_at) || 0;
  const prevWatched = Math.max(0, Math.floor(Number(prev.watched_seconds) || 0));
  const isEnded = ended === true;

  if (prevPing > 0 && (now - prevPing) < PROGRESS_MIN_GAP_MS && !isEnded) {
    return {
      ok: true,
      rate_limited: true,
      state: {
        ...base,
        student_id: sid || base.student_id || '',
        course_id: String(courseId || base.course_id || ''),
        lessons,
      },
      lesson: prev,
    };
  }

  const elapsedSec = prevPing > 0 ? Math.max(0, Math.floor((now - prevPing) / 1000)) : 0;
  const maxDelta = prevPing > 0
    ? Math.min(elapsedSec * 2 + 15, PROGRESS_MAX_DELTA_SECONDS)
    : PROGRESS_MAX_DELTA_SECONDS;

  const rawWatched = Number.isFinite(Number(watchedSeconds))
    ? Math.max(0, Math.floor(Number(watchedSeconds)))
    : prevWatched;
  let nextWatched = Math.max(prevWatched, Math.min(rawWatched, prevWatched + maxDelta));
  if (duration > 0) {
    nextWatched = Math.min(nextWatched, duration);
  }

  const rawPos = Number.isFinite(Number(positionSeconds))
    ? Math.max(0, Math.floor(Number(positionSeconds)))
    : nextWatched;
  const nextPos = duration > 0 ? Math.min(rawPos, duration) : rawPos;

  const percent = duration > 0 ? Math.min(100, Math.round((nextWatched / duration) * 100)) : 0;
  const completed = prev.completed === true
    || percent >= PROGRESS_COMPLETION_PERCENT
    || (isEnded && duration > 0 && percent >= 80);

  const updatedAt = new Date(now).toISOString();
  const lessonEntry = {
    watched_seconds: nextWatched,
    duration_seconds: duration,
    percent,
    completed,
    last_position_seconds: nextPos,
    last_ping_at: now,
    updated_at: updatedAt,
  };
  lessons[lid] = lessonEntry;

  let totalWatchedSeconds = 0;
  let completedCount = 0;
  for (const row of Object.values(lessons)) {
    if (!row || typeof row !== 'object') continue;
    totalWatchedSeconds += Math.max(0, Math.floor(Number(row.watched_seconds) || 0));
    if (row.completed === true) completedCount += 1;
  }

  const state = {
    student_id: sid || base.student_id || '',
    course_id: String(courseId || base.course_id || ''),
    lessons,
    total_watched_seconds: totalWatchedSeconds,
    completed_count: completedCount,
    updated_at: updatedAt,
  };

  return {
    ok: true,
    rate_limited: false,
    delta_seconds: nextWatched - prevWatched,
    state,
    lesson: lessonEntry,
  };
}

export function buildCourseAnalyticsSummary(rawAnalytics, enrolledStudents = 0) {
  const doc = rawAnalytics && typeof rawAnalytics === 'object' ? rawAnalytics : {};
  const students = doc.students && typeof doc.students === 'object' ? doc.students : {};
  let totalWatchedSeconds = 0;
  let totalCompletions = 0;
  for (const entry of Object.values(students)) {
    if (!entry || typeof entry !== 'object') continue;
    totalWatchedSeconds += Math.max(0, Math.floor(Number(entry.watched_seconds) || 0));
    totalCompletions += Math.max(0, Math.floor(Number(entry.completed_lessons) || 0));
  }
  return {
    enrolled_students: Math.max(0, Math.floor(Number(enrolledStudents) || 0)),
    total_watched_seconds: totalWatchedSeconds,
    total_watched_minutes: Math.round((totalWatchedSeconds / 60) * 10) / 10,
    total_completions: totalCompletions,
  };
}

export default {
  CALL_RETRY_POLICY,
  EDTECH_MEDIA_PRESET,
  SUPPORT_MEDIA_PRESET,
  LINE_BUSY_MESSAGE,
  isRetryableCallStatus,
  isRetryableCallError,
  withCallRetry,
};



