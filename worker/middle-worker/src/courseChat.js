// Pure per-course Group Chat logic (no `cloudflare:workers` import, so it is
// fully unit-testable under plain `node --test`).
//
// Privacy invariants:
// - Room key is strictly `course_chat:${brand_code}:${course_id}` (zero cross-brand/course leaks).
// - NO raw emails or numeric Telegram Chat IDs are ever stored in DO state or broadcast.
// - Display names reuse Phase 2's `validateLiveDisplayName` / `sanitizeLiveDisplayName` rules.
// - All message text, pinned notices, and group names are escaped plain text.

import {
  DISPLAY_NAME_MAX_LENGTH,
  escapePlainText,
  sanitizeLiveDisplayName,
  validateLiveDisplayName,
} from './edtech.js';

export const COURSE_CHAT_MAX_MESSAGES = 500;
export const COURSE_CHAT_MAX_TEXT = 1000;
export const COURSE_CHAT_MAX_NOTICE = 500;
export const COURSE_CHAT_MAX_GROUP_NAME = 80;
export const COURSE_CHAT_RATE_WINDOW_MS = 10_000;
export const COURSE_CHAT_RATE_MAX = 6;
export const COURSE_CHAT_DISABLED_MESSAGE = 'Course group chat is currently turned off by the instructor.';
export const COURSE_CHAT_NOTICE_ONLY_MESSAGE = 'Only the instructor can post messages in notice-only mode.';
export const COURSE_CHAT_MUTED_MESSAGE = 'You have been muted by the instructor.';

const BRAND_CODE_SAFE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const COURSE_ID_SAFE_RE = /^[a-z0-9_-]{1,60}$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function courseChatDoName(brandCode, courseId) {
  const brand = String(brandCode || '').trim();
  const course = String(courseId || '').trim().toLowerCase();
  if (!BRAND_CODE_SAFE_RE.test(brand) || !COURSE_ID_SAFE_RE.test(course)) return '';
  return `course_chat:${brand}:${course}`;
}

export async function hashCourseChatUserKey(rawIdentity) {
  const clean = String(rawIdentity || '').trim().toLowerCase();
  if (!clean) return 'u_anon';
  const bytes = new TextEncoder().encode(`course_chat_user_v1:${clean}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `u_${hex.slice(0, 20)}`;
}

export function sanitizePlainTextField(value, maxLen = COURSE_CHAT_MAX_TEXT) {
  const clean = String(value === null || value === undefined ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_CHARS_RE, '')
    .trim()
    .slice(0, maxLen);
  return escapePlainText(clean);
}

export function validateChatText(value, maxLen = COURSE_CHAT_MAX_TEXT, label = 'Message') {
  const raw = String(value === null || value === undefined ? '' : value).replace(/\r\n/g, '\n');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw)) {
    return { ok: false, code: 'invalid_text', message: `${label} contains unsupported control characters.` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, code: 'empty_text', message: `${label} cannot be empty.` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, code: 'text_too_long', message: `${label} must be ${maxLen} characters or fewer.` };
  }
  return {
    ok: true,
    raw: trimmed,
    escaped: escapePlainText(trimmed),
  };
}

export function defaultCourseChatState(courseTitle = '') {
  const fallbackName = sanitizePlainTextField(courseTitle, COURSE_CHAT_MAX_GROUP_NAME) || 'Course Group Chat';
  return {
    settings: {
      enabled: false,
      students_can_chat: true,
      pinned_notice: '',
      group_name: fallbackName,
      updated_at: '',
    },
    messages: [],
    muted_users: [],
  };
}

export function normalizeCourseChatState(raw, courseTitle = '') {
  const base = defaultCourseChatState(courseTitle);
  const src = raw && typeof raw === 'object' ? raw : {};
  const s = src.settings && typeof src.settings === 'object' ? src.settings : {};
  const groupName = sanitizePlainTextField(s.group_name, COURSE_CHAT_MAX_GROUP_NAME);
  const pinnedNotice = sanitizePlainTextField(s.pinned_notice, COURSE_CHAT_MAX_NOTICE);
  const settings = {
    enabled: s.enabled === true,
    students_can_chat: s.students_can_chat !== false,
    pinned_notice: pinnedNotice,
    group_name: groupName || base.settings.group_name,
    updated_at: typeof s.updated_at === 'string' ? s.updated_at.slice(0, 40) : '',
  };
  const messages = Array.isArray(src.messages)
    ? src.messages
        .filter((m) => m && typeof m === 'object' && m.id && m.text)
        .slice(-COURSE_CHAT_MAX_MESSAGES)
        .map((m) => ({
          id: String(m.id).slice(0, 64),
          sender_role: m.sender_role === 'teacher' ? 'teacher' : 'student',
          user_key: typeof m.user_key === 'string' && /^u_[a-f0-9]{8,32}$/.test(m.user_key) ? m.user_key : '',
          display_name: escapePlainText(sanitizeLiveDisplayName(m.display_name, m.sender_role === 'teacher' ? 'Instructor' : 'Student') || (m.sender_role === 'teacher' ? 'Instructor' : 'Student')),
          text: String(m.text).slice(0, COURSE_CHAT_MAX_TEXT * 6),
          is_notice: m.is_notice === true,
          created_at: typeof m.created_at === 'string' ? m.created_at.slice(0, 40) : new Date(0).toISOString(),
        }))
    : [];
  const muted_users = Array.isArray(src.muted_users)
    ? src.muted_users
        .filter((u) => u && typeof u === 'object' && /^u_[a-f0-9]{8,32}$/.test(String(u.user_key || '')))
        .slice(-500)
        .map((u) => ({
          user_key: String(u.user_key),
          display_name: escapePlainText(sanitizeLiveDisplayName(u.display_name, 'Student') || 'Student'),
          muted_at: typeof u.muted_at === 'string' ? u.muted_at.slice(0, 40) : '',
        }))
    : [];
  return { settings, messages, muted_users };
}

export function applyCourseChatSettings(state, patch = {}, { courseTitle = '', now = new Date().toISOString() } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const nextSettings = { ...current.settings };
  if (typeof patch.enabled === 'boolean') nextSettings.enabled = patch.enabled;
  if (typeof patch.students_can_chat === 'boolean') nextSettings.students_can_chat = patch.students_can_chat;
  if (patch.group_name !== undefined) {
    const cleanName = sanitizePlainTextField(patch.group_name, COURSE_CHAT_MAX_GROUP_NAME);
    nextSettings.group_name = cleanName || defaultCourseChatState(courseTitle).settings.group_name;
  }
  if (patch.pinned_notice !== undefined) {
    const rawNotice = String(patch.pinned_notice === null ? '' : patch.pinned_notice);
    if (rawNotice.trim().length > COURSE_CHAT_MAX_NOTICE) {
      return {
        ok: false,
        status: 400,
        code: 'notice_too_long',
        message: `Pinned notice must be ${COURSE_CHAT_MAX_NOTICE} characters or fewer.`,
      };
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(rawNotice)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_notice',
        message: 'Pinned notice contains unsupported control characters.',
      };
    }
    nextSettings.pinned_notice = sanitizePlainTextField(rawNotice, COURSE_CHAT_MAX_NOTICE);
  }
  nextSettings.updated_at = now;
  return {
    ok: true,
    state: {
      ...current,
      settings: nextSettings,
    },
    settings: nextSettings,
  };
}

export function applyCourseChatMessage(state, input = {}, { courseTitle = '', now = new Date().toISOString(), id = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const role = input.sender_role === 'teacher' ? 'teacher' : 'student';
  const userKey = /^u_[a-f0-9]{8,32}$/.test(String(input.user_key || '')) ? String(input.user_key) : '';

  if (role === 'student') {
    if (!current.settings.enabled) {
      return { ok: false, status: 403, code: 'chat_disabled', message: COURSE_CHAT_DISABLED_MESSAGE };
    }
    if (!current.settings.students_can_chat) {
      return { ok: false, status: 403, code: 'chat_notice_only', message: COURSE_CHAT_NOTICE_ONLY_MESSAGE };
    }
    if (userKey && current.muted_users.some((u) => u.user_key === userKey)) {
      return { ok: false, status: 403, code: 'chat_muted', message: COURSE_CHAT_MUTED_MESSAGE };
    }
  }

  let safeDisplayName = '';
  if (role === 'teacher' && !String(input.display_name || '').trim()) {
    safeDisplayName = 'Instructor';
  } else {
    const checkName = validateLiveDisplayName(input.display_name);
    if (!checkName.ok) {
      return {
        ok: false,
        status: 400,
        code: checkName.code || 'invalid_display_name',
        message: checkName.message || `Please enter a valid display name (max ${DISPLAY_NAME_MAX_LENGTH} characters, no emails or numeric IDs).`,
      };
    }
    safeDisplayName = checkName.escaped;
  }

  const checkText = validateChatText(input.text, COURSE_CHAT_MAX_TEXT, 'Message');
  if (!checkText.ok) {
    return { ok: false, status: 400, code: checkText.code, message: checkText.message };
  }

  const messageId = id || `m_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
  const message = {
    id: messageId,
    sender_role: role,
    user_key: userKey,
    display_name: safeDisplayName,
    text: checkText.escaped,
    is_notice: role === 'teacher' && input.is_notice === true,
    created_at: now,
  };

  const nextMessages = [...current.messages, message].slice(-COURSE_CHAT_MAX_MESSAGES);
  return {
    ok: true,
    state: {
      ...current,
      messages: nextMessages,
    },
    message,
  };
}

export function deleteCourseChatMessage(state, messageId, { courseTitle = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const target = String(messageId || '').trim();
  if (!target) {
    return { ok: false, status: 400, code: 'invalid_message_id', message: 'A valid message_id is required.' };
  }
  const nextMessages = current.messages.filter((m) => m.id !== target);
  if (nextMessages.length === current.messages.length) {
    return { ok: false, status: 404, code: 'not_found', message: 'Message not found.' };
  }
  return {
    ok: true,
    deleted_id: target,
    state: {
      ...current,
      messages: nextMessages,
    },
  };
}

export function muteCourseChatUser(state, { user_key, display_name = '' } = {}, { courseTitle = '', now = new Date().toISOString() } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const userKey = String(user_key || '').trim();
  if (!/^u_[a-f0-9]{8,32}$/.test(userKey)) {
    return { ok: false, status: 400, code: 'invalid_user_key', message: 'A valid member reference is required.' };
  }
  const safeName = escapePlainText(sanitizeLiveDisplayName(display_name, 'Student') || 'Student');
  const existing = current.muted_users.find((u) => u.user_key === userKey);
  const nextMuted = existing
    ? current.muted_users
    : [...current.muted_users, { user_key: userKey, display_name: safeName, muted_at: now }].slice(-500);
  return {
    ok: true,
    state: {
      ...current,
      muted_users: nextMuted,
    },
    muted_users: nextMuted,
  };
}

export function unmuteCourseChatUser(state, user_key, { courseTitle = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const userKey = String(user_key || '').trim();
  if (!/^u_[a-f0-9]{8,32}$/.test(userKey)) {
    return { ok: false, status: 400, code: 'invalid_user_key', message: 'A valid member reference is required.' };
  }
  const nextMuted = current.muted_users.filter((u) => u.user_key !== userKey);
  return {
    ok: true,
    state: {
      ...current,
      muted_users: nextMuted,
    },
    muted_users: nextMuted,
  };
}

export function checkCourseChatRateLimit(buckets, userKey, nowMs = Date.now()) {
  if (!buckets || !userKey) return { ok: true };
  const prev = Array.isArray(buckets.get(userKey)) ? buckets.get(userKey) : [];
  const fresh = prev.filter((ts) => nowMs - ts < COURSE_CHAT_RATE_WINDOW_MS);
  if (fresh.length >= COURSE_CHAT_RATE_MAX) {
    buckets.set(userKey, fresh);
    return { ok: false, code: 'rate_limited', message: 'Slow down a moment before sending another message.' };
  }
  fresh.push(nowMs);
  buckets.set(userKey, fresh);
  return { ok: true };
}

export function publicMessageView(msg, { isTeacher = false } = {}) {
  const out = {
    id: msg.id,
    sender_role: msg.sender_role,
    display_name: msg.display_name,
    text: msg.text,
    is_notice: msg.is_notice === true,
    created_at: msg.created_at,
  };
  if (isTeacher && msg.user_key) {
    out.user_key = msg.user_key;
  }
  return out;
}

export function publicChatStateView(state, { role = 'student', userKey = '', courseId = '', courseTitle = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const isTeacher = role === 'teacher';
  const isMuted = Boolean(userKey && current.muted_users.some((u) => u.user_key === userKey));
  return {
    ok: true,
    course_id: courseId,
    role: isTeacher ? 'teacher' : 'student',
    settings: current.settings,
    is_muted: isTeacher ? false : isMuted,
    messages: current.messages.map((m) => publicMessageView(m, { isTeacher })),
    ...(isTeacher ? { muted_users: current.muted_users } : {}),
  };
}
