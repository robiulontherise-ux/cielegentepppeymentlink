// GuestWebChatShardObject — SQLite Durable Object for anonymous (guest) Web AI chat.
//
//   * 8 FIXED hash shards per brand: shard = hash(guest_session_id) % 8, so every
//     brand uses exactly the same eight DO instances (`webchat:{brand}:shard-{n}`).
//   * last 30 messages per guest session, 2,000-char cap per message.
//   * 8 GB prune guard: at >= 8 GB of SQLite the oldest 500 rows are dropped on
//     write, so a hot shard can never hard-fail. NO alarm, NO background job.
//   * rows are always scoped by (brand_code, guest_session_id) — a session id from
//     one brand can never read another brand's history.

import { DurableObject } from 'cloudflare:workers';
import {
  GUEST_WEB_CHAT_SHARDS,
  GUEST_WEB_CHAT_MAX_MESSAGES,
  GUEST_WEB_CHAT_MAX_CHARS,
  GUEST_WEB_CHAT_PRUNE_BYTES,
  GUEST_WEB_CHAT_PRUNE_ROWS,
  normalizeGuestText,
  normalizeGuestEntry,
  guestShardIndex,
  guestChatObjectName,
} from '../../shared/guestWebChat.js';

export {
  GUEST_WEB_CHAT_SHARDS,
  GUEST_WEB_CHAT_MAX_MESSAGES,
  GUEST_WEB_CHAT_MAX_CHARS,
  GUEST_WEB_CHAT_PRUNE_BYTES,
  GUEST_WEB_CHAT_PRUNE_ROWS,
  normalizeGuestText,
  normalizeGuestEntry,
  guestShardIndex,
  guestChatObjectName,
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class GuestWebChatShardObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.schemaReady = false;
  }

  get sql() {
    return this.ctx.storage.sql;
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.sql.exec(`create table if not exists guest_messages (
      id integer primary key autoincrement,
      brand_code text not null,
      guest_session_id text not null,
      role text not null,
      content text not null,
      created_at integer not null
    )`);
    this.sql.exec('create index if not exists guest_messages_thread_idx on guest_messages (brand_code, guest_session_id, created_at)');
    this.schemaReady = true;
  }

  databaseSize() {
    try {
      const size = Number(this.ctx.storage.sql?.databaseSize);
      return Number.isFinite(size) && size > 0 ? size : 0;
    } catch {
      return 0;
    }
  }

  // 8 GB guard: drop the oldest 500 rows so a hot shard can never hard-fail on writes.
  pruneIfNeeded() {
    if (this.databaseSize() < GUEST_WEB_CHAT_PRUNE_BYTES) return 0;
    try {
      this.sql.exec(
        'delete from guest_messages where id in (select id from guest_messages order by created_at asc limit ?)',
        GUEST_WEB_CHAT_PRUNE_ROWS,
      );
      return GUEST_WEB_CHAT_PRUNE_ROWS;
    } catch {
      return 0;
    }
  }

  // Keeps only the newest 30 rows for one guest session (deleted immediately on write).
  trimThread(brandCode, guestSessionId) {
    try {
      this.sql.exec(
        `delete from guest_messages
          where brand_code = ? and guest_session_id = ?
            and id not in (
              select id from guest_messages
               where brand_code = ? and guest_session_id = ?
               order by created_at desc, id desc
               limit ?
            )`,
        brandCode, guestSessionId,
        brandCode, guestSessionId,
        GUEST_WEB_CHAT_MAX_MESSAGES,
      );
    } catch {
      // a trim failure must never lose the just-written turn
    }
  }

  async append({ brand_code = '', guest_session_id = '', messages = [] } = {}) {
    const brandCode = normalizeGuestText(brand_code, 64).toLowerCase();
    const sessionId = normalizeGuestText(guest_session_id, 120);
    if (!brandCode || !sessionId) return { ok: false, error: 'missing_thread' };
    const entries = (Array.isArray(messages) ? messages : [messages]).map(normalizeGuestEntry).filter(Boolean);
    if (!entries.length) return { ok: false, error: 'empty_messages' };

    this.ensureSchema();
    this.pruneIfNeeded();
    const now = Date.now();
    for (const entry of entries) {
      try {
        this.sql.exec(
          'insert into guest_messages (brand_code, guest_session_id, role, content, created_at) values (?, ?, ?, ?, ?)',
          brandCode, sessionId, entry.role, entry.content.slice(0, GUEST_WEB_CHAT_MAX_CHARS), now,
        );
      } catch (error) {
        return { ok: false, error: 'write_failed', message: String(error?.message || '').slice(0, 120) };
      }
    }
    this.trimThread(brandCode, sessionId);
    return { ok: true, written: entries.length, kept: GUEST_WEB_CHAT_MAX_MESSAGES };
  }

  async history({ brand_code = '', guest_session_id = '', limit = GUEST_WEB_CHAT_MAX_MESSAGES } = {}) {
    const brandCode = normalizeGuestText(brand_code, 64).toLowerCase();
    const sessionId = normalizeGuestText(guest_session_id, 120);
    if (!brandCode || !sessionId) return { ok: false, error: 'missing_thread', messages: [] };
    this.ensureSchema();
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || GUEST_WEB_CHAT_MAX_MESSAGES, 1), GUEST_WEB_CHAT_MAX_MESSAGES);
    const rows = [];
    try {
      const cursor = this.sql.exec(
        `select role, content, created_at from guest_messages
          where brand_code = ? and guest_session_id = ?
          order by created_at desc, id desc limit ?`,
        brandCode, sessionId, max,
      );
      for (const row of cursor) rows.push({ role: row.role, content: row.content, created_at: row.created_at });
    } catch {
      return { ok: false, error: 'read_failed', messages: [] };
    }
    return { ok: true, messages: rows.reverse() };
  }

  async listSessions({ brand_code = '', limit = 100 } = {}) {
    const brandCode = normalizeGuestText(brand_code, 64).toLowerCase();
    if (!brandCode) return { ok: false, error: 'missing_brand', sessions: [] };
    this.ensureSchema();
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 500);
    const rows = [];
    try {
      const cursor = this.sql.exec(
        `select guest_session_id,
                count(*) as n,
                min(created_at) as first_at,
                max(created_at) as last_at
           from guest_messages
          where brand_code = ?
          group by guest_session_id
          order by last_at desc
          limit ?`,
        brandCode, max,
      );
      for (const row of cursor) {
        rows.push({
          guest_session_id: row.guest_session_id,
          messages: Math.trunc(Number(row.n)) || 0,
          first_at: row.first_at ? new Date(Number(row.first_at)).toISOString() : '',
          last_at: row.last_at ? new Date(Number(row.last_at)).toISOString() : '',
        });
      }
    } catch {
      return { ok: false, error: 'read_failed', sessions: [] };
    }
    return { ok: true, sessions: rows };
  }

  async stats() {
    this.ensureSchema();
    let rows = 0;
    try {
      const cursor = [...this.sql.exec('select count(*) as n from guest_messages')];
      rows = Math.max(Math.trunc(Number(cursor[0]?.n)) || 0, 0);
    } catch {
      rows = 0;
    }
    return { ok: true, rows, databaseSize: this.databaseSize(), shards: GUEST_WEB_CHAT_SHARDS };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/stats')) return jsonResponse(await this.stats());
    if (url.pathname.endsWith('/history')) {
      return jsonResponse(await this.history({
        brand_code: url.searchParams.get('brand_code') || '',
        guest_session_id: url.searchParams.get('guest_session_id') || '',
        limit: url.searchParams.get('limit') || GUEST_WEB_CHAT_MAX_MESSAGES,
      }));
    }
    if (url.pathname.endsWith('/sessions')) {
      return jsonResponse(await this.listSessions({
        brand_code: url.searchParams.get('brand_code') || '',
        limit: url.searchParams.get('limit') || 100,
      }));
    }
    if (url.pathname.endsWith('/append') && request.method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object') return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
      return jsonResponse(await this.append(body));
    }
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
}

export default GuestWebChatShardObject;
