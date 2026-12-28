// SocialChatShardObject — sharded SQLite Durable Object holding one brand's Social chat
// history (Messenger / Instagram / Telegram). Follows the proven pattern in
// checkoutworker's `shard-store-object.js`.
//
//   binding  SOCIAL_CHAT_STORE   (class SocialChatShardObject)
//   object   `chat_store_${n}:${brand_code}`  (8 fixed shards per brand)
//   schema   messages(id, brand_code, platform, chat_id, role, content, created_at)
//
// Bounded by design:
//   * keep the newest 10 messages per (brand_code, platform, chat_id) — older rows are
//     deleted immediately on write (no alarm, no background job)
//   * 2,000-char cap per stored message
//   * size guard: at 8 GB of SQLite the oldest 500 rows are pruned on write

import { DurableObject } from 'cloudflare:workers';
import {
  SOCIAL_CHAT_MAX_CHARS,
  SOCIAL_CHAT_MAX_MESSAGES,
  SOCIAL_CHAT_PRUNE_BYTES,
  SOCIAL_CHAT_PRUNE_ROWS,
  normalizeChatEntry,
  normalizeChatText,
} from './social-chat-core.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class SocialChatShardObject extends DurableObject {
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
    this.sql.exec(`create table if not exists messages (
      id integer primary key autoincrement,
      brand_code text not null,
      platform text not null,
      chat_id text not null,
      role text not null,
      content text not null,
      created_at integer not null
    )`);
    this.sql.exec('create index if not exists messages_thread_idx on messages (brand_code, platform, chat_id, created_at)');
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
    if (this.databaseSize() < SOCIAL_CHAT_PRUNE_BYTES) return 0;
    try {
      this.sql.exec(
        'delete from messages where id in (select id from messages order by created_at asc limit ?)',
        SOCIAL_CHAT_PRUNE_ROWS,
      );
      return SOCIAL_CHAT_PRUNE_ROWS;
    } catch {
      return 0;
    }
  }

  // Keeps only the newest N rows for one thread (delete older rows immediately).
  trimThread(brandCode, platform, chatId) {
    try {
      this.sql.exec(
        `delete from messages
          where brand_code = ? and platform = ? and chat_id = ?
            and id not in (
              select id from messages
               where brand_code = ? and platform = ? and chat_id = ?
               order by created_at desc, id desc
               limit ?
            )`,
        brandCode, platform, chatId,
        brandCode, platform, chatId,
        SOCIAL_CHAT_MAX_MESSAGES,
      );
    } catch {
      // a trim failure must never lose the just-written turn
    }
  }

  async append({ brand_code = '', platform = '', chat_id = '', messages = [] } = {}) {
    const brandCode = normalizeChatText(brand_code, 64);
    const channel = normalizeChatText(platform, 20).toLowerCase();
    const thread = normalizeChatText(chat_id, 120);
    if (!brandCode || !channel || !thread) return { ok: false, error: 'missing_thread' };
    const entries = (Array.isArray(messages) ? messages : [messages]).map(normalizeChatEntry).filter(Boolean);
    if (!entries.length) return { ok: false, error: 'empty_messages' };

    this.ensureSchema();
    this.pruneIfNeeded();
    const now = Date.now();
    for (const entry of entries) {
      try {
        this.sql.exec(
          'insert into messages (brand_code, platform, chat_id, role, content, created_at) values (?, ?, ?, ?, ?, ?)',
          brandCode, channel, thread, entry.role, entry.content.slice(0, SOCIAL_CHAT_MAX_CHARS), now,
        );
      } catch (error) {
        return { ok: false, error: 'write_failed', message: String(error?.message || '').slice(0, 120) };
      }
    }
    this.trimThread(brandCode, channel, thread);
    return { ok: true, written: entries.length, kept: SOCIAL_CHAT_MAX_MESSAGES };
  }

  async history({ brand_code = '', platform = '', chat_id = '', limit = SOCIAL_CHAT_MAX_MESSAGES } = {}) {
    const brandCode = normalizeChatText(brand_code, 64);
    const channel = normalizeChatText(platform, 20).toLowerCase();
    const thread = normalizeChatText(chat_id, 120);
    if (!brandCode || !channel || !thread) return { ok: false, error: 'missing_thread', messages: [] };
    this.ensureSchema();
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || SOCIAL_CHAT_MAX_MESSAGES, 1), 50);
    const rows = [];
    try {
      const cursor = this.sql.exec(
        `select role, content, created_at from messages
          where brand_code = ? and platform = ? and chat_id = ?
          order by created_at desc, id desc limit ?`,
        brandCode, channel, thread, max,
      );
      for (const row of cursor) rows.push({ role: row.role, content: row.content, created_at: row.created_at });
    } catch {
      return { ok: false, error: 'read_failed', messages: [] };
    }
    return { ok: true, messages: rows.reverse() };
  }

  async stats() {
    this.ensureSchema();
    let rows = 0;
    try {
      const cursor = [...this.sql.exec('select count(*) as n from messages')];
      rows = Math.max(Math.trunc(Number(cursor[0]?.n)) || 0, 0);
    } catch {
      rows = 0;
    }
    return { ok: true, rows, databaseSize: this.databaseSize(), shards: 8 };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/stats')) return jsonResponse(await this.stats());
    if (url.pathname.endsWith('/history')) {
      return jsonResponse(await this.history({
        brand_code: url.searchParams.get('brand_code') || '',
        platform: url.searchParams.get('platform') || '',
        chat_id: url.searchParams.get('chat_id') || '',
        limit: url.searchParams.get('limit') || SOCIAL_CHAT_MAX_MESSAGES,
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

export default SocialChatShardObject;
