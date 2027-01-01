// CourseChatObject — one SQLite-backed Durable Object per (brand_code, course_id).
// Uses the WebSocket Hibernation API so idle course chat rooms stay inexpensive.
// Never imported from `src/index.js` so unit tests stay free of `cloudflare:workers`.

import { DurableObject } from 'cloudflare:workers';
import {
  COURSE_CHAT_DISABLED_MESSAGE,
  applyCourseChatMessage,
  applyCourseChatSettings,
  checkCourseChatRateLimit,
  deleteCourseChatMessage,
  muteCourseChatUser,
  normalizeCourseChatState,
  publicChatStateView,
  publicMessageView,
  unmuteCourseChatUser,
} from './courseChat.js';
import { validateLiveDisplayName } from './edtech.js';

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
  const courseId = String(request.headers.get('x-chat-course-id') || '').trim().toLowerCase();
  const courseTitle = String(request.headers.get('x-chat-course-title') || '').trim();
  return { role, userKey, displayName, courseId, courseTitle };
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
        const check = validateLiveDisplayName(meta.displayName);
        if (check.ok) safeName = check.escaped;
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        role: meta.role,
        user_key: meta.userKey,
        display_name: safeName,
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
        display_name: body.display_name || meta.displayName,
        text: body.text,
        is_notice: body.is_notice === true,
      }, { courseTitle: meta.courseTitle });
      if (!res.ok) return json({ ok: false, code: res.code, message: res.message }, res.status || 400);
      await this.saveState(res.state);
      this.broadcast(({ isTeacher }) => ({
        type: 'chat:message',
        message: publicMessageView(res.message, { isTeacher }),
      }));
      return json({
        ok: true,
        message: publicMessageView(res.message, { isTeacher: meta.role === 'teacher' }),
      }, 201);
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

    let meta = { role: 'student', user_key: '', display_name: '', course_id: '', course_title: '' };
    try {
      const attached = ws.deserializeAttachment();
      if (attached && typeof attached === 'object') meta = { ...meta, ...attached };
    } catch {
      // ignore
    }

    if (data && data.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        // ignore
      }
      return;
    }

    if (!data || data.type !== 'send') return;

    if (meta.role !== 'teacher') {
      const rl = checkCourseChatRateLimit(this.rateBuckets, meta.user_key || 'anon');
      if (!rl.ok) {
        try {
          ws.send(JSON.stringify({ type: 'chat:error', code: rl.code, message: rl.message }));
        } catch {
          // ignore
        }
        return;
      }
    }

    const state = await this.loadState(meta.course_title);
    const chosenName = data.display_name || meta.display_name;
    const res = applyCourseChatMessage(state, {
      sender_role: meta.role,
      user_key: meta.user_key,
      display_name: chosenName,
      text: data.text,
      is_notice: data.is_notice === true,
    }, { courseTitle: meta.course_title });

    if (!res.ok) {
      try {
        ws.send(JSON.stringify({ type: 'chat:error', code: res.code, message: res.message }));
      } catch {
        // ignore
      }
      return;
    }

    // Remember validated display name on the socket attachment for subsequent messages.
    if (res.message.display_name && res.message.display_name !== meta.display_name) {
      try {
        ws.serializeAttachment({ ...meta, display_name: res.message.display_name });
      } catch {
        // ignore
      }
    }

    await this.saveState(res.state);
    this.broadcast(({ isTeacher }) => ({
      type: 'chat:message',
      message: publicMessageView(res.message, { isTeacher }),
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
