// EmailInboxObject — the single searchable inbox index for report@ / info@ / support@.
//
//   inbox_messages    : one row per incoming mail (folder, sender, subject, message-id,
//                       unread flag, R2 keys for raw MIME + parsed body)
//   inbox_attachments : one row per attachment (private R2 key, never public)
//
// The raw MIME, parsed body and attachment bytes live in the PRIVATE R2 bucket
// (`EMAIL_INBOX_BUCKET`). Nothing is written to Neon. Large bodies/attachments are
// never kept in SQLite unless R2 is unavailable, in which case only the parsed body
// text is kept in the row (`body_storage = 'do'`).

import { DurableObject } from 'cloudflare:workers';
import {
  FOLDER_ADDRESSES,
  FOLDER_KEYS,
  MAX_LIST_LIMIT,
  normalizeFolder,
} from './inbox-core.js';

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function text(value, max = 500) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function messageView(row) {
  return {
    message_key: row.message_key,
    folder: row.folder,
    recipient_email: row.recipient_email,
    sender_email: row.sender_email,
    header_from: row.header_from || '',
    subject: row.subject || '',
    message_id: row.message_id || '',
    received_at: row.received_at,
    security_status: row.security_status || '',
    dmarc_pass: Number(row.dmarc_pass) === 1,
    raw_size: int(row.raw_size),
    preview: row.preview || '',
    attachment_count: int(row.attachment_count),
    unread: Number(row.unread) === 1,
    replied_at: row.replied_at || '',
  };
}

export class EmailInboxObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS inbox_messages (
      message_key TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      sender_email TEXT NOT NULL,
      header_from TEXT,
      subject TEXT,
      message_id TEXT,
      in_reply_to TEXT,
      references_header TEXT,
      received_at TEXT NOT NULL,
      security_status TEXT NOT NULL,
      authserv_id TEXT NOT NULL,
      dmarc_pass INTEGER NOT NULL DEFAULT 0,
      raw_size INTEGER NOT NULL DEFAULT 0,
      raw_key TEXT,
      body_key TEXT,
      body_text TEXT,
      body_html TEXT,
      body_storage TEXT NOT NULL DEFAULT 'r2',
      preview TEXT,
      attachment_count INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 1,
      replied_at TEXT,
      reply_message_id TEXT
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS inbox_attachments (
      message_key TEXT NOT NULL,
      idx INTEGER NOT NULL,
      filename TEXT,
      content_type TEXT,
      size INTEGER,
      r2_key TEXT,
      content_id TEXT,
      PRIMARY KEY (message_key, idx)
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS idx_inbox_messages_folder_time ON inbox_messages(folder, received_at)');
    sql.exec('CREATE INDEX IF NOT EXISTS idx_inbox_messages_unread ON inbox_messages(folder, unread)');
  }

  async store({ message = {}, attachments = [] } = {}) {
    const key = text(message.message_key, 80).trim();
    const folder = normalizeFolder(message.folder);
    if (!key) return { ok: false, error: 'missing_message_key' };
    if (!folder) return { ok: false, error: 'invalid_folder' };
    const existing = this.ctx.storage.sql.exec('SELECT message_key FROM inbox_messages WHERE message_key = ?', key).toArray();
    if (existing.length) return { ok: true, already: true, message_key: key };
    this.ctx.storage.sql.exec(
      `INSERT INTO inbox_messages (
        message_key, folder, recipient_email, sender_email, header_from, subject,
        message_id, in_reply_to, references_header, received_at, security_status,
        authserv_id, dmarc_pass, raw_size, raw_key, body_key, body_text, body_html,
        body_storage, preview, attachment_count, unread
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      key,
      folder,
      text(message.recipient_email, 254),
      text(message.sender_email, 254),
      text(message.header_from, 254),
      text(message.subject, 500),
      text(message.message_id, 300),
      text(message.in_reply_to, 300),
      text(message.references_header, 2000),
      text(message.received_at, 40),
      text(message.security_status, 20) || 'quarantined',
      text(message.authserv_id, 40) || 'unavailable',
      Number(message.dmarc_pass) === 1 ? 1 : 0,
      int(message.raw_size),
      text(message.raw_key, 400),
      text(message.body_key, 400),
      text(message.body_text, 512 * 1024),
      text(message.body_html, 512 * 1024),
      message.body_storage === 'do' ? 'do' : 'r2',
      text(message.preview, 280),
      int(message.attachment_count),
      message.unread === 0 ? 0 : 1,
    );
    for (const attachment of Array.isArray(attachments) ? attachments : []) {
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO inbox_attachments
          (message_key, idx, filename, content_type, size, r2_key, content_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        key,
        int(attachment.idx),
        text(attachment.filename, 160),
        text(attachment.content_type, 120),
        int(attachment.size),
        text(attachment.r2_key, 400),
        text(attachment.content_id, 300),
      );
    }
    return { ok: true, already: false, message_key: key };
  }

  async counts() {
    const rows = this.ctx.storage.sql
      .exec('SELECT folder, COUNT(*) AS total, COALESCE(SUM(unread), 0) AS unread FROM inbox_messages GROUP BY folder')
      .toArray();
    const folders = {};
    for (const folder of FOLDER_KEYS) {
      folders[folder] = { folder, address: FOLDER_ADDRESSES[folder], total: 0, unread: 0 };
    }
    let total = 0;
    let unread = 0;
    for (const row of rows) {
      const entry = folders[row.folder];
      if (!entry) continue;
      entry.total = int(row.total);
      entry.unread = int(row.unread);
      total += entry.total;
      unread += entry.unread;
    }
    return { ok: true, folders, total, unread };
  }

  async list({ folder = '', limit = 50, unreadOnly = false, before = '' } = {}) {
    const key = normalizeFolder(folder);
    if (!key) return { ok: false, error: 'invalid_folder' };
    const max = Math.min(Math.max(int(limit, 50), 1), MAX_LIST_LIMIT);
    let sql = `SELECT message_key, folder, recipient_email, sender_email, header_from,
      subject, message_id, received_at, security_status, dmarc_pass, raw_size,
      preview, attachment_count, unread, replied_at
      FROM inbox_messages WHERE folder = ?`;
    const params = [key];
    if (unreadOnly === true) sql += ' AND unread = 1';
    if (before) {
      sql += ' AND received_at < ?';
      params.push(text(before, 40));
    }
    sql += ' ORDER BY received_at DESC LIMIT ?';
    params.push(max);
    const messages = this.ctx.storage.sql.exec(sql, ...params).toArray().map(messageView);
    return { ok: true, folder: key, messages, limit: max };
  }

  async get({ messageKey = '', markRead = true } = {}) {
    const key = text(messageKey, 80).trim();
    if (!key) return { ok: false, error: 'invalid_message' };
    const rows = this.ctx.storage.sql.exec('SELECT * FROM inbox_messages WHERE message_key = ?', key).toArray();
    if (!rows.length) return { ok: false, error: 'message_not_found' };
    const row = rows[0];
    const attachments = this.ctx.storage.sql
      .exec('SELECT idx, filename, content_type, size, content_id FROM inbox_attachments WHERE message_key = ? ORDER BY idx', key)
      .toArray()
      .map((entry) => ({
        idx: int(entry.idx),
        filename: entry.filename || '',
        content_type: entry.content_type || 'application/octet-stream',
        size: int(entry.size),
        content_id: entry.content_id || '',
      }));
    if (markRead !== false) {
      this.ctx.storage.sql.exec('UPDATE inbox_messages SET unread = 0 WHERE message_key = ? AND unread = 1', key);
    }
    return {
      ok: true,
      message: {
        ...messageView({ ...row, unread: markRead !== false ? 0 : row.unread }),
        in_reply_to: row.in_reply_to || '',
        references_header: row.references_header || '',
        body_storage: row.body_storage || 'r2',
        body_key: row.body_key || '',
        body_text: row.body_text || '',
        body_html: row.body_html || '',
        raw_key: row.raw_key || '',
      },
      attachments,
    };
  }

  async setUnread({ messageKey = '', unread = true } = {}) {
    const key = text(messageKey, 80).trim();
    if (!key) return { ok: false, error: 'invalid_message' };
    this.ctx.storage.sql.exec('UPDATE inbox_messages SET unread = ? WHERE message_key = ?', unread === false ? 0 : 1, key);
    return { ok: true, message_key: key, unread: unread !== false };
  }

  async markReplied({ messageKey = '', replyMessageId = '', at = '' } = {}) {
    const key = text(messageKey, 80).trim();
    if (!key) return { ok: false, error: 'invalid_message' };
    this.ctx.storage.sql.exec(
      'UPDATE inbox_messages SET replied_at = ?, reply_message_id = ?, unread = 0 WHERE message_key = ?',
      text(at, 40) || new Date().toISOString(),
      text(replyMessageId, 300),
      key,
    );
    return { ok: true, message_key: key };
  }

  async attachment({ messageKey = '', idx = 0 } = {}) {
    const key = text(messageKey, 80).trim();
    const row = this.ctx.storage.sql
      .exec('SELECT idx, filename, content_type, size, r2_key, content_id FROM inbox_attachments WHERE message_key = ? AND idx = ?', key, int(idx))
      .toArray()[0];
    if (!row) return { ok: false, error: 'attachment_not_found' };
    return {
      ok: true,
      attachment: {
        idx: int(row.idx),
        filename: row.filename || 'attachment',
        content_type: row.content_type || 'application/octet-stream',
        size: int(row.size),
        r2_key: row.r2_key || '',
        content_id: row.content_id || '',
      },
    };
  }

  async stats() {
    const counts = await this.counts();
    const latest = this.ctx.storage.sql.exec('SELECT MAX(received_at) AS latest FROM inbox_messages').toArray()[0];
    return { ...counts, latest_received_at: latest?.latest || '' };
  }
}

export default { EmailInboxObject };
