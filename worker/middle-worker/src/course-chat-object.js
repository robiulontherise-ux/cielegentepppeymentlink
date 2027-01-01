// CourseChatObject — one SQLite-backed Durable Object per (brand_code, course_id).
// Uses the WebSocket Hibernation API so idle course community groups stay inexpensive.
// Never imported from `src/index.js` so unit tests stay free of `cloudflare:workers`.

import { DurableObject } from 'cloudflare:workers';
import {
  COURSE_CHAT_DISABLED_MESSAGE,
  addCourseChatComment,
  applyCourseChatMessage,
  applyCourseChatSettings,
  checkCourseChatRateLimit,
  deleteCourseChatComment,
  deleteCourseChatMessage,
  muteCourseChatUser,
  normalizeCourseChatState,
  publicChatStateView,
  publicCommentView,
  publicMessageView,
  sanitizeAvatarUrl,
  summarizeReactions,
  toggleCourseChatReaction,
  unmuteCourseChatUser,
  updateCourseChatProfile,
  validateCommunityDisplayName,
} from './courseChat.js';

const STATE_KEY = 'state';

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function parseMetaFromHeaders(request) {
  const role = request.headers.get('x-chat-role') === 'teacher' ? 'teacher' : 'student';
  const userKey = String(request.headers.get('x-chat-user-key') || '').trim();
  const displayName = String(request.headers.get('x-chat-display-name') || '').trim();
  const avatarUrl = String(request.headers.get('x-chat-avatar-url') || '').trim();
  const courseId = String(request.headers.get('x-chat-course-id') || '').trim().toLowerCase();
  const courseTitle = String(request.headers.get('x-chat-course-title') || '').trim();
  return { role, userKey, displayName, avatarUrl, courseId, courseTitle };
}

export class CourseChatObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.rateBuckets = new Map();
  }

  async loadState(courseTitle = '') {
    const raw = await this.ctx.storage.get(STATE_KEY);
    return normalizeCourseChatState(raw, courseTitle);
  }

  async saveState(state) {
    await this.ctx.storage.put(STATE_KEY, state);
  }

  broadcast(payloadBuilder) {
    const sockets = typeof this.ctx.getWebSockets === 'function' ? this.ctx.getWebSockets() : [];
    for (const ws of sockets) {
      let meta = { role: 'student', user_key: '' };
      try {
        const attached = ws.deserializeAttachment();
        if (attached && typeof attached === 'object') meta = attached;
      } catch {
        // ignore detached socket metadata errors
      }
      const isTeacher = meta.role === 'teacher';
      try {
        const payload = typeof payloadBuilder === 'function' ? payloadBuilder({ isTeacher, meta }) : payloadBuilder;
        if (payload) ws.send(JSON.stringify(payload));
      } catch {
        try {
          ws.close(1011, 'Send failed');
        } catch {
          // ignore close error
        }
      }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const meta = parseMetaFromHeaders(request);

    // WebSocket upgrade (Hibernation API)
    if (url.pathname === '/ws' || (request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
      const state = await this.loadState(meta.courseTitle);
      if (meta.role !== 'teacher' && !state.settings.enabled) {
        return json({ ok: false, code: 'chat_disabled', message: COURSE_CHAT_DISABLED_MESSAGE }, 403);
      }
      let safeName = meta.role === 'teacher' ? 'Instructor' : '';
      if (meta.displayName) {
        const check = validateCommunityDisplayName(meta.displayName);
        if (check.ok) safeName = check.escaped;
      }
      const safeAvatar = sanitizeAvatarUrl(meta.avatarUrl);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        role: meta.role,
        user_key: meta.userKey,
        display_name: safeName,
        avatar_url: safeAvatar,
        course_id: meta.courseId,
        course_title: meta.courseTitle,
      });
      try {
        server.send(JSON.stringify({
          type: 'chat:init',
          ...publicChatStateView(state, {
            role: meta.role,
            userKey: meta.userKey,
            courseId: meta.courseId,
            courseTitle: meta.courseTitle,
          }),
        }));
      } catch {
        // ignore initial send failure
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === 'GET' && url.pathname === '/state') {
      const state = await this.loadState(meta.courseTitle);
      return json(publicChatStateView(state, {
        role: meta.role,
        userKey: meta.userKey,
        courseId: meta.courseId,
        courseTitle: meta.courseTitle,
      }));
    }

    if (request.method === 'POST' && url.pathname === '/profile') {
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = updateCourseChatProfile(state, {
        user_key: meta.userKey,
        sender_role: meta.role,
        display_name: body.display_name,
        avatar_url: body.avatar_url,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      return json({ ok: true, profile: res.profile });
    }

    if (request.method === 'POST' && url.pathname === '/message') {
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      if (meta.role !== 'teacher') {
        const rl = checkCourseChatRateLimit(this.rateBuckets, meta.userKey || 'anon');
        if (!rl.ok) return json({ ok: false, code: rl.code, message: rl.message }, 429);
      }
      const res = applyCourseChatMessage(state, {
        sender_role: meta.role,
        user_key: meta.userKey,
        display_name: body.display_name !== undefined ? body.display_name : meta.displayName,
        avatar_url: body.avatar_url !== undefined ? body.avatar_url : undefined,
        text: body.text,
        is_notice: body.is_notice === true,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher, meta: sockMeta }) => ({
        type: 'chat:message',
        message: publicMessageView(res.message, { isTeacher, viewerUserKey: sockMeta.user_key || '' }),
      }));
      return json({
        ok: true,
        message: publicMessageView(res.message, { isTeacher: meta.role === 'teacher', viewerUserKey: meta.userKey }),
      }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/react') {
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = toggleCourseChatReaction(state, {
        message_id: body.message_id || body.post_id,
        reaction: body.reaction,
        user_key: meta.userKey,
        sender_role: meta.role,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      const counts = summarizeReactions(res.message.reactions);
      this.broadcast(({ meta: sockMeta }) => ({
        type: 'chat:reaction',
        post_id: res.message.id,
        message_id: res.message.id,
        reaction_counts: counts,
        my_reaction: sockMeta.user_key && res.message.reactions[sockMeta.user_key] ? res.message.reactions[sockMeta.user_key] : '',
      }));
      return json({
        ok: true,
        post_id: res.message.id,
        message_id: res.message.id,
        reaction_counts: res.reaction_counts,
        my_reaction: res.my_reaction,
      });
    }

    if (request.method === 'POST' && url.pathname === '/comment') {
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      if (meta.role !== 'teacher') {
        const rl = checkCourseChatRateLimit(this.rateBuckets, meta.userKey || 'anon');
        if (!rl.ok) return json({ ok: false, code: rl.code, message: rl.message }, 429);
      }
      const res = addCourseChatComment(state, {
        message_id: body.message_id || body.post_id,
        sender_role: meta.role,
        user_key: meta.userKey,
        display_name: body.display_name !== undefined ? body.display_name : meta.displayName,
        avatar_url: body.avatar_url !== undefined ? body.avatar_url : undefined,
        text: body.text,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher }) => ({
        type: 'chat:comment',
        post_id: res.message_id,
        message_id: res.message_id,
        comment: publicCommentView(res.comment, { isTeacher }),
      }));
      return json({
        ok: true,
        post_id: res.message_id,
        message_id: res.message_id,
        comment: publicCommentView(res.comment, { isTeacher: meta.role === 'teacher' }),
      }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/comment/delete') {
      if (meta.role !== 'teacher') return json({ ok: false, message: 'Teacher access required.' }, 403);
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = deleteCourseChatComment(state, body.message_id || body.post_id, body.comment_id, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast({
        type: 'chat:comment_deleted',
        post_id: res.message_id,
        message_id: res.message_id,
        comment_id: res.deleted_comment_id,
      });
      return json({
        ok: true,
        post_id: res.message_id,
        message_id: res.message_id,
        comment_id: res.deleted_comment_id,
        deleted_comment_id: res.deleted_comment_id,
      });
    }

    if (request.method === 'POST' && url.pathname === '/settings') {
      if (meta.role !== 'teacher') return json({ ok: false, message: 'Teacher access required.' }, 403);
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = applyCourseChatSettings(state, body, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast({ type: 'chat:settings', settings: res.settings });
      if (res.settings.enabled === false) {
        this.broadcast(({ isTeacher }) => (isTeacher ? null : {
          type: 'chat:disabled',
          message: COURSE_CHAT_DISABLED_MESSAGE,
        }));
      }
      return json({ ok: true, settings: res.settings });
    }

    if (request.method === 'POST' && url.pathname === '/delete') {
      if (meta.role !== 'teacher') return json({ ok: false, message: 'Teacher access required.' }, 403);
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = deleteCourseChatMessage(state, body.message_id, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast({ type: 'chat:deleted', message_id: res.deleted_id });
      return json({ ok: true, deleted_id: res.deleted_id });
    }

    if (request.method === 'POST' && url.pathname === '/mute') {
      if (meta.role !== 'teacher') return json({ ok: false, message: 'Teacher access required.' }, 403);
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = muteCourseChatUser(state, {
        user_key: body.user_key,
        display_name: body.display_name,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher, meta: sockMeta }) => {
        if (isTeacher) return { type: 'chat:muted_users', muted_users: res.muted_users };
        if (sockMeta.user_key && sockMeta.user_key === body.user_key) {
          return { type: 'chat:muted', is_muted: true };
        }
        return null;
      });
      return json({ ok: true, muted_users: res.muted_users });
    }

    if (request.method === 'POST' && url.pathname === '/unmute') {
      if (meta.role !== 'teacher') return json({ ok: false, message: 'Teacher access required.' }, 403);
      const body = await request.json().catch(() => ({}));
      const state = await this.loadState(meta.courseTitle);
      const res = unmuteCourseChatUser(state, body.user_key, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher, meta: sockMeta }) => {
        if (isTeacher) return { type: 'chat:muted_users', muted_users: res.muted_users };
        if (sockMeta.user_key && sockMeta.user_key === body.user_key) {
          return { type: 'chat:muted', is_muted: false };
        }
        return null;
      });
      return json({ ok: true, muted_users: res.muted_users });
    }

    return json({ ok: false, message: 'Not found.' }, 404);
  }

  async webSocketMessage(ws, message) {
    let data = null;
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
      data = JSON.parse(text);
    } catch {
      try {
        ws.send(JSON.stringify({ type: 'chat:error', code: 'invalid_json', message: 'Invalid message payload.' }));
      } catch {
        // ignore
      }
      return;
    }

    let meta = { role: 'student', user_key: '', display_name: '', avatar_url: '', course_id: '', course_title: '' };
    try {
      const attached = ws.deserializeAttachment();
      if (attached && typeof attached === 'object') meta = { ...meta, ...attached };
    } catch {
      // ignore
    }

    const sendErr = (code, msg) => {
      try {
        ws.send(JSON.stringify({ type: 'chat:error', code, message: msg }));
      } catch {
        // ignore
      }
    };

    if (data && data.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        // ignore
      }
      return;
    }

    if (!data || typeof data !== 'object') return;

    if (data.type === 'react') {
      const state = await this.loadState(meta.course_title);
      const res = toggleCourseChatReaction(state, {
        message_id: data.message_id || data.post_id,
        reaction: data.reaction,
        user_key: meta.user_key,
        sender_role: meta.role,
      }, { courseTitle: meta.course_title });
      if (!res.ok) return sendErr(res.code, res.message);
      await this.saveState(res.state);
      const counts = summarizeReactions(res.message.reactions);
      this.broadcast(({ meta: sockMeta }) => ({
        type: 'chat:reaction',
        message_id: res.message.id,
        post_id: res.message.id,
        reaction_counts: counts,
        my_reaction: sockMeta.user_key && res.message.reactions[sockMeta.user_key] ? res.message.reactions[sockMeta.user_key] : '',
      }));
      return;
    }

    if (data.type === 'comment') {
      if (meta.role !== 'teacher') {
        const rl = checkCourseChatRateLimit(this.rateBuckets, meta.user_key || 'anon');
        if (!rl.ok) return sendErr(rl.code, rl.message);
      }
      const state = await this.loadState(meta.course_title);
      const res = addCourseChatComment(state, {
        message_id: data.message_id || data.post_id,
        sender_role: meta.role,
        user_key: meta.user_key,
        display_name: data.display_name !== undefined ? data.display_name : meta.display_name,
        avatar_url: data.avatar_url !== undefined ? data.avatar_url : undefined,
        text: data.text,
      }, { courseTitle: meta.course_title });
      if (!res.ok) return sendErr(res.code, res.message);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher }) => ({
        type: 'chat:comment',
        message_id: res.message_id,
        post_id: res.message_id,
        comment_id: res.comment.id,
        comment: publicCommentView(res.comment, { isTeacher }),
      }));
      return;
    }

    if (data.type !== 'send') return;

    if (meta.role !== 'teacher') {
      const rl = checkCourseChatRateLimit(this.rateBuckets, meta.user_key || 'anon');
      if (!rl.ok) return sendErr(rl.code, rl.message);
    }

    const state = await this.loadState(meta.course_title);
    const chosenName = data.display_name !== undefined ? data.display_name : meta.display_name;
    const res = applyCourseChatMessage(state, {
      sender_role: meta.role,
      user_key: meta.user_key,
      display_name: chosenName,
      avatar_url: data.avatar_url !== undefined ? data.avatar_url : undefined,
      text: data.text,
      is_notice: data.is_notice === true,
    }, { courseTitle: meta.course_title });

    if (!res.ok) return sendErr(res.code, res.message);

    // Remember validated display name & avatar on the socket attachment.
    if (res.message.display_name !== meta.display_name || res.message.avatar_url !== meta.avatar_url) {
      try {
        ws.serializeAttachment({
          ...meta,
          display_name: res.message.display_name,
          avatar_url: res.message.avatar_url || '',
        });
      } catch {
        // ignore
      }
    }

    await this.saveState(res.state);
    this.broadcast(({ isTeacher, meta: sockMeta }) => ({
      type: 'chat:message',
      message: publicMessageView(res.message, { isTeacher, viewerUserKey: sockMeta.user_key || '' }),
    }));
  }

  async webSocketClose(ws, code, reason) {
    try {
      ws.close(code || 1000, typeof reason === 'string' ? reason : 'Normal Closure');
    } catch {
      // ignore already closed socket
    }
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // ignore
    }
  }
}
