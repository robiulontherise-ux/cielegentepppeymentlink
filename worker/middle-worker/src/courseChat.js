// Pure per-course Group Community logic (no `cloudflare:workers` import, so it is
// fully unit-testable under plain `node --test`).
//
// Privacy invariants:
// - Room key is strictly `course_chat:${brand_code}:${course_id}` (zero cross-brand/course leaks).
// - NO raw emails or numeric Telegram Chat IDs are ever stored in DO state or broadcast.
// - Display names reject emails, numeric Telegram IDs, HTML (`<`, `>`), and control chars (max 40).
// - Avatar URLs are strictly validated `https://` only (no credentials, no javascript:/data:).
// - All post text, comment text, pinned notices, and group names are escaped plain text.

import {
  DISPLAY_NAME_MAX_LENGTH,
  escapePlainText,
  sanitizeLiveDisplayName,
  validateLiveDisplayName,
} from './edtech.js';

export const COURSE_CHAT_MAX_MESSAGES = 500;
export const COURSE_CHAT_MAX_TEXT = 2000;
export const COURSE_CHAT_MAX_COMMENT = 1000;
export const COURSE_CHAT_MAX_COMMENTS_PER_POST = 200;
export const COURSE_CHAT_MAX_NOTICE = 500;
export const COURSE_CHAT_MAX_GROUP_NAME = 80;
export const COURSE_CHAT_MAX_AVATAR_URL = 500;
export const COURSE_CHAT_RATE_WINDOW_MS = 10_000;
export const COURSE_CHAT_RATE_MAX = 6;
export const COURSE_CHAT_DISABLED_MESSAGE = 'Course group chat is currently turned off by the instructor.';
export const COURSE_CHAT_NOTICE_ONLY_MESSAGE = 'Only the instructor can post in notice-only mode.';
export const COURSE_CHAT_MUTED_MESSAGE = 'You have been muted by the instructor.';

const BRAND_CODE_SAFE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const COURSE_ID_SAFE_RE = /^[a-z0-9_-]{1,60}$/;
const USER_KEY_RE = /^u_[a-f0-9]{8,32}$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const HTML_ANGLE_RE = /[<>]/;
const VALID_REACTIONS = new Set(['like', 'love']);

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

export function validateSafeAvatarUrl(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return { ok: true, url: '' };
  if (raw.length > COURSE_CHAT_MAX_AVATAR_URL) {
    return {
      ok: false,
      code: 'invalid_avatar_url',
      message: `Profile picture URL must be ${COURSE_CHAT_MAX_AVATAR_URL} characters or fewer.`,
    };
  }
  if (/[\u0000-\u001F\u007F\s<>]/.test(raw)) {
    return {
      ok: false,
      code: 'invalid_avatar_url',
      message: 'Profile picture URL contains invalid characters.',
    };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      code: 'invalid_avatar_url',
      message: 'Enter a valid https:// profile picture URL.',
    };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'invalid_avatar_url',
      message: 'Profile picture URL must use https:// without embedded credentials.',
    };
  }
  return { ok: true, url: parsed.toString().slice(0, COURSE_CHAT_MAX_AVATAR_URL) };
}

export function sanitizeAvatarUrl(value) {
  const check = validateSafeAvatarUrl(value);
  return check.ok ? check.url : '';
}

export function validateCommunityDisplayName(value) {
  const raw = String(value === null || value === undefined ? '' : value);
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    return {
      ok: false,
      code: 'invalid_display_name',
      message: 'Display name cannot contain control characters.',
    };
  }
  if (HTML_ANGLE_RE.test(raw)) {
    return {
      ok: false,
      code: 'invalid_display_name',
      message: 'Display name cannot contain HTML characters (< or >).',
    };
  }
  const check = validateLiveDisplayName(raw);
  if (!check.ok) {
    return {
      ok: false,
      code: check.error || check.code || 'invalid_display_name',
      message: check.message || `Please enter a valid display name (max ${DISPLAY_NAME_MAX_LENGTH} characters, no emails or numeric IDs).`,
    };
  }
  return {
    ok: true,
    raw: check.name || raw.trim(),
    escaped: check.escaped,
  };
}

export function validateChatText(value, maxLen = COURSE_CHAT_MAX_TEXT, label = 'Post') {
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

function normalizeReactionsMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!USER_KEY_RE.test(k)) continue;
    const type = String(v || '').trim().toLowerCase();
    if (VALID_REACTIONS.has(type)) out[k] = type;
  }
  return out;
}

function normalizeComment(c) {
  if (!c || typeof c !== 'object' || !c.id || !c.text) return null;
  const role = c.sender_role === 'teacher' ? 'teacher' : 'student';
  return {
    id: String(c.id).slice(0, 64),
    sender_role: role,
    user_key: typeof c.user_key === 'string' && USER_KEY_RE.test(c.user_key) ? c.user_key : '',
    display_name: escapePlainText(sanitizeLiveDisplayName(c.display_name, role === 'teacher' ? 'Instructor' : 'Student') || (role === 'teacher' ? 'Instructor' : 'Student')),
    avatar_url: sanitizeAvatarUrl(c.avatar_url),
    text: String(c.text).slice(0, COURSE_CHAT_MAX_COMMENT * 6),
    created_at: typeof c.created_at === 'string' ? c.created_at.slice(0, 40) : new Date(0).toISOString(),
  };
}

export function defaultCourseChatState(courseTitle = '') {
  const fallbackName = sanitizePlainTextField(courseTitle, COURSE_CHAT_MAX_GROUP_NAME) || 'Course Community';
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
    profiles: {},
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
        .map((m) => {
          const role = m.sender_role === 'teacher' ? 'teacher' : 'student';
          const comments = Array.isArray(m.comments)
            ? m.comments.map(normalizeComment).filter(Boolean).slice(-COURSE_CHAT_MAX_COMMENTS_PER_POST)
            : [];
          return {
            id: String(m.id).slice(0, 64),
            sender_role: role,
            user_key: typeof m.user_key === 'string' && USER_KEY_RE.test(m.user_key) ? m.user_key : '',
            display_name: escapePlainText(sanitizeLiveDisplayName(m.display_name, role === 'teacher' ? 'Instructor' : 'Student') || (role === 'teacher' ? 'Instructor' : 'Student')),
            avatar_url: sanitizeAvatarUrl(m.avatar_url),
            text: String(m.text).slice(0, COURSE_CHAT_MAX_TEXT * 6),
            is_notice: m.is_notice === true,
            reactions: normalizeReactionsMap(m.reactions),
            comments,
            created_at: typeof m.created_at === 'string' ? m.created_at.slice(0, 40) : new Date(0).toISOString(),
          };
        })
    : [];
  const muted_users = Array.isArray(src.muted_users)
    ? src.muted_users
        .filter((u) => u && typeof u === 'object' && USER_KEY_RE.test(String(u.user_key || '')))
        .slice(-500)
        .map((u) => ({
          user_key: String(u.user_key),
          display_name: escapePlainText(sanitizeLiveDisplayName(u.display_name, 'Student') || 'Student'),
          muted_at: typeof u.muted_at === 'string' ? u.muted_at.slice(0, 40) : '',
        }))
    : [];
  const profiles = {};
  if (src.profiles && typeof src.profiles === 'object' && !Array.isArray(src.profiles)) {
    const entries = Object.entries(src.profiles).slice(-2000);
    for (const [k, p] of entries) {
      if (!USER_KEY_RE.test(k) || !p || typeof p !== 'object') continue;
      const safeName = escapePlainText(sanitizeLiveDisplayName(p.display_name, '') || '');
      const safeAvatar = sanitizeAvatarUrl(p.avatar_url);
      if (safeName || safeAvatar) {
        profiles[k] = {
          display_name: safeName,
          avatar_url: safeAvatar,
          updated_at: typeof p.updated_at === 'string' ? p.updated_at.slice(0, 40) : '',
        };
      }
    }
  }
  return { settings, messages, muted_users, profiles };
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

export function updateCourseChatProfile(state, input = {}, { courseTitle = '', now = new Date().toISOString() } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const userKey = USER_KEY_RE.test(String(input.user_key || '')) ? String(input.user_key) : '';
  if (!userKey) {
    return { ok: false, status: 400, code: 'invalid_user_key', message: 'A valid member identity is required.' };
  }
  const role = input.sender_role === 'teacher' ? 'teacher' : 'student';
  const existing = current.profiles[userKey] || { display_name: '', avatar_url: '' };

  let nextName = existing.display_name || '';
  if (input.display_name !== undefined) {
    if (role === 'teacher' && !String(input.display_name || '').trim()) {
      nextName = 'Instructor';
    } else {
      const checkName = validateCommunityDisplayName(input.display_name);
      if (!checkName.ok) return { ok: false, status: 400, code: checkName.code, message: checkName.message };
      nextName = checkName.escaped;
    }
  }

  let nextAvatar = existing.avatar_url || '';
  if (input.avatar_url !== undefined) {
    const checkAvatar = validateSafeAvatarUrl(input.avatar_url);
    if (!checkAvatar.ok) return { ok: false, status: 400, code: checkAvatar.code, message: checkAvatar.message };
    nextAvatar = checkAvatar.url;
  }

  const profile = {
    display_name: nextName || (role === 'teacher' ? 'Instructor' : ''),
    avatar_url: nextAvatar,
    updated_at: now,
  };
  return {
    ok: true,
    state: {
      ...current,
      profiles: {
        ...current.profiles,
        [userKey]: profile,
      },
    },
    profile,
  };
}

export function applyCourseChatMessage(state, input = {}, { courseTitle = '', now = new Date().toISOString(), id = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const role = input.sender_role === 'teacher' ? 'teacher' : 'student';
  const userKey = USER_KEY_RE.test(String(input.user_key || '')) ? String(input.user_key) : '';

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

  const savedProfile = (userKey && current.profiles[userKey]) || null;
  const rawName = input.display_name !== undefined && String(input.display_name).trim() !== ''
    ? input.display_name
    : (savedProfile?.display_name || '');

  let safeDisplayName = '';
  if (role === 'teacher' && !String(rawName || '').trim()) {
    safeDisplayName = 'Instructor';
  } else {
    const checkName = validateCommunityDisplayName(rawName);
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

  let safeAvatar = savedProfile?.avatar_url || '';
  if (input.avatar_url !== undefined) {
    const checkAvatar = validateSafeAvatarUrl(input.avatar_url);
    if (!checkAvatar.ok) {
      return { ok: false, status: 400, code: checkAvatar.code, message: checkAvatar.message };
    }
    safeAvatar = checkAvatar.url;
  }

  const checkText = validateChatText(input.text, COURSE_CHAT_MAX_TEXT, 'Post');
  if (!checkText.ok) {
    return { ok: false, status: 400, code: checkText.code, message: checkText.message };
  }

  const messageId = id || `m_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
  const message = {
    id: messageId,
    sender_role: role,
    user_key: userKey,
    display_name: safeDisplayName,
    avatar_url: safeAvatar,
    text: checkText.escaped,
    is_notice: role === 'teacher' && input.is_notice === true,
    reactions: {},
    comments: [],
    created_at: now,
  };

  const nextProfiles = userKey
    ? {
        ...current.profiles,
        [userKey]: {
          display_name: safeDisplayName,
          avatar_url: safeAvatar,
          updated_at: now,
        },
      }
    : current.profiles;

  const nextMessages = [...current.messages, message].slice(-COURSE_CHAT_MAX_MESSAGES);
  return {
    ok: true,
    state: {
      ...current,
      messages: nextMessages,
      profiles: nextProfiles,
    },
    message,
  };
}

export function toggleCourseChatReaction(state, input = {}, { courseTitle = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const role = input.sender_role === 'teacher' ? 'teacher' : 'student';
  const userKey = USER_KEY_RE.test(String(input.user_key || '')) ? String(input.user_key) : '';
  if (!userKey) {
    return { ok: false, status: 400, code: 'invalid_user_key', message: 'A valid member identity is required.' };
  }
  if (role === 'student') {
    if (!current.settings.enabled) {
      return { ok: false, status: 403, code: 'chat_disabled', message: COURSE_CHAT_DISABLED_MESSAGE };
    }
    if (current.muted_users.some((u) => u.user_key === userKey)) {
      return { ok: false, status: 403, code: 'chat_muted', message: COURSE_CHAT_MUTED_MESSAGE };
    }
  }
  const messageId = String(input.message_id || input.post_id || '').trim();
  const reaction = String(input.reaction || '').trim().toLowerCase();
  if (!messageId) {
    return { ok: false, status: 400, code: 'invalid_message_id', message: 'A valid message_id is required.' };
  }
  if (!VALID_REACTIONS.has(reaction)) {
    return { ok: false, status: 400, code: 'invalid_reaction', message: 'Reaction must be like or love.' };
  }
  const idx = current.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) {
    return { ok: false, status: 404, code: 'not_found', message: 'Post not found.' };
  }
  const target = current.messages[idx];
  const nextReactions = { ...(target.reactions || {}) };
  if (nextReactions[userKey] === reaction) {
    delete nextReactions[userKey];
  } else {
    nextReactions[userKey] = reaction;
  }
  const updated = { ...target, reactions: nextReactions };
  const nextMessages = current.messages.slice();
  nextMessages[idx] = updated;
  return {
    ok: true,
    state: {
      ...current,
      messages: nextMessages,
    },
    post_id: messageId,
    message_id: messageId,
    message: updated,
    reaction_counts: summarizeReactions(nextReactions),
    my_reaction: nextReactions[userKey] || '',
  };
}

export function addCourseChatComment(state, input = {}, { courseTitle = '', now = new Date().toISOString(), id = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const role = input.sender_role === 'teacher' ? 'teacher' : 'student';
  const userKey = USER_KEY_RE.test(String(input.user_key || '')) ? String(input.user_key) : '';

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

  const messageId = String(input.message_id || input.post_id || '').trim();
  if (!messageId) {
    return { ok: false, status: 400, code: 'invalid_message_id', message: 'A valid message_id is required.' };
  }
  const idx = current.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) {
    return { ok: false, status: 404, code: 'not_found', message: 'Post not found.' };
  }

  const savedProfile = (userKey && current.profiles[userKey]) || null;
  const rawName = input.display_name !== undefined && String(input.display_name).trim() !== ''
    ? input.display_name
    : (savedProfile?.display_name || '');

  let safeDisplayName = '';
  if (role === 'teacher' && !String(rawName || '').trim()) {
    safeDisplayName = 'Instructor';
  } else {
    const checkName = validateCommunityDisplayName(rawName);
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

  let safeAvatar = savedProfile?.avatar_url || '';
  if (input.avatar_url !== undefined) {
    const checkAvatar = validateSafeAvatarUrl(input.avatar_url);
    if (!checkAvatar.ok) {
      return { ok: false, status: 400, code: checkAvatar.code, message: checkAvatar.message };
    }
    safeAvatar = checkAvatar.url;
  }

  const checkText = validateChatText(input.text, COURSE_CHAT_MAX_COMMENT, 'Comment');
  if (!checkText.ok) {
    return { ok: false, status: 400, code: checkText.code, message: checkText.message };
  }

  const target = current.messages[idx];
  const commentId = id || `c_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
  const comment = {
    id: commentId,
    sender_role: role,
    user_key: userKey,
    display_name: safeDisplayName,
    avatar_url: safeAvatar,
    text: checkText.escaped,
    created_at: now,
  };
  const nextComments = [...(Array.isArray(target.comments) ? target.comments : []), comment]
    .slice(-COURSE_CHAT_MAX_COMMENTS_PER_POST);
  const updated = { ...target, comments: nextComments };
  const nextMessages = current.messages.slice();
  nextMessages[idx] = updated;
  const nextProfiles = userKey
    ? {
        ...current.profiles,
        [userKey]: {
          display_name: safeDisplayName,
          avatar_url: safeAvatar,
          updated_at: now,
        },
      }
    : current.profiles;

  return {
    ok: true,
    state: {
      ...current,
      messages: nextMessages,
      profiles: nextProfiles,
    },
    post_id: messageId,
    message_id: messageId,
    comment,
  };
}

export function deleteCourseChatComment(state, messageId, commentId, { courseTitle = '' } = {}) {
  const current = normalizeCourseChatState(state, courseTitle);
  const targetMsgId = String(messageId || '').trim();
  const targetCommentId = String(commentId || '').trim();
  if (!targetMsgId || !targetCommentId) {
    return { ok: false, status: 400, code: 'invalid_id', message: 'Valid message_id and comment_id are required.' };
  }
  const idx = current.messages.findIndex((m) => m.id === targetMsgId);
  if (idx === -1) {
    return { ok: false, status: 404, code: 'not_found', message: 'Post not found.' };
  }
  const target = current.messages[idx];
  const prevComments = Array.isArray(target.comments) ? target.comments : [];
  const nextComments = prevComments.filter((c) => c.id !== targetCommentId);
  if (nextComments.length === prevComments.length) {
    return { ok: false, status: 404, code: 'not_found', message: 'Comment not found.' };
  }
  const nextMessages = current.messages.slice();
  nextMessages[idx] = { ...target, comments: nextComments };
  return {
    ok: true,
    post_id: targetMsgId,
    message_id: targetMsgId,
    comment_id: targetCommentId,
    deleted_comment_id: targetCommentId,
    state: {
      ...current,
      messages: nextMessages,
    },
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
    return { ok: false, status: 404, code: 'not_found', message: 'Post not found.' };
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
  if (!USER_KEY_RE.test(userKey)) {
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
  if (!USER_KEY_RE.test(userKey)) {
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
    return { ok: false, code: 'rate_limited', message: 'Slow down a moment before posting again.' };
  }
  fresh.push(nowMs);
  buckets.set(userKey, fresh);
  return { ok: true };
}

export function summarizeReactions(reactions) {
  let like = 0;
  let love = 0;
  if (reactions && typeof reactions === 'object') {
    for (const val of Object.values(reactions)) {
      if (val === 'like') like += 1;
      else if (val === 'love') love += 1;
    }
  }
  return { like, love };
}

export function publicCommentView(comment, { isTeacher = false } = {}) {
  const out = {
    id: comment.id,
    sender_role: comment.sender_role,
    display_name: comment.display_name,
    avatar_url: sanitizeAvatarUrl(comment.avatar_url),
    text: comment.text,
    created_at: comment.created_at,
  };
  if (isTeacher && comment.user_key) {
    out.user_key = comment.user_key;
  }
  return out;
}

export function publicMessageView(msg, { isTeacher = false, viewerUserKey = '' } = {}) {
  const reactionsMap = msg.reactions && typeof msg.reactions === 'object' ? msg.reactions : {};
  const comments = Array.isArray(msg.comments) ? msg.comments : [];
  const out = {
    id: msg.id,
    sender_role: msg.sender_role,
    display_name: msg.display_name,
    avatar_url: sanitizeAvatarUrl(msg.avatar_url),
    text: msg.text,
    is_notice: msg.is_notice === true,
    reaction_counts: summarizeReactions(reactionsMap),
    my_reaction: viewerUserKey && reactionsMap[viewerUserKey] ? reactionsMap[viewerUserKey] : '',
    comments: comments.map((c) => publicCommentView(c, { isTeacher })),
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
  const myProfile = (userKey && current.profiles[userKey])
    ? {
        display_name: current.profiles[userKey].display_name || '',
        avatar_url: current.profiles[userKey].avatar_url || '',
      }
    : { display_name: '', avatar_url: '' };
  return {
    ok: true,
    course_id: courseId,
    role: isTeacher ? 'teacher' : 'student',
    settings: current.settings,
    is_muted: isTeacher ? false : isMuted,
    my_profile: myProfile,
    messages: current.messages.map((m) => publicMessageView(m, { isTeacher, viewerUserKey: userKey })),
    ...(isTeacher ? { muted_users: current.muted_users } : {}),
  };
}
