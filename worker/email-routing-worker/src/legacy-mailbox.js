// Legacy per-sender mailbox — copied verbatim from the live `email-routing-worker`.
//
// It is kept exported and bound as `EMAIL_MAILBOX` so the historical rows (and the
// exact store behaviour) never change. The new `EmailInboxObject` is the inbox the
// dashboard reads; this class is only the backwards-compatible copy.

import { DurableObject } from 'cloudflare:workers';
import { MAX_RAW_BYTES } from './inbox-core.js';

const CHUNK_BYTES = 6 * 1024 * 1024;

export class EmailMailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS email_messages (
      message_key TEXT PRIMARY KEY,
      sender_email TEXT NOT NULL,
      header_from TEXT,
      recipient_email TEXT NOT NULL,
      envelope_from TEXT,
      received_at TEXT NOT NULL,
      message_id TEXT,
      subject TEXT,
      security_status TEXT NOT NULL,
      authserv_id TEXT NOT NULL,
      dmarc_pass INTEGER NOT NULL,
      raw_size INTEGER NOT NULL,
      chunk_count INTEGER NOT NULL,
      storage_status TEXT NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS email_chunks (
      message_key TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      raw_chunk BLOB NOT NULL,
      PRIMARY KEY (message_key, chunk_index)
    )`);
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_email_messages_received_at ON email_messages(received_at)`);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/store') {
      return new Response('Not found', { status: 404 });
    }
    const metadata = Object.fromEntries(url.searchParams.entries());
    const raw = new Uint8Array(await request.arrayBuffer());
    if (!metadata.key || !metadata.sender_email || !metadata.recipient_email || raw.byteLength > MAX_RAW_BYTES) {
      return new Response('Invalid message payload', { status: 400 });
    }
    const chunkCount = Math.ceil(raw.byteLength / CHUNK_BYTES);
    const sql = this.ctx.storage.sql;
    sql.exec(
      `INSERT INTO email_messages (
        message_key, sender_email, header_from, recipient_email, envelope_from, received_at,
        message_id, subject, security_status, authserv_id, dmarc_pass,
        raw_size, chunk_count, storage_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'storing')`,
      metadata.key,
      metadata.sender_email,
      metadata.header_from || '',
      metadata.recipient_email,
      metadata.envelope_from || '',
      metadata.received_at,
      metadata.message_id || '',
      metadata.subject || '',
      metadata.security_status || 'quarantined',
      metadata.authserv_id || 'unavailable',
      metadata.dmarc_pass === 'true' ? 1 : 0,
      raw.byteLength,
      chunkCount,
    );
    for (let i = 0; i < chunkCount; i++) {
      const part = raw.slice(i * CHUNK_BYTES, Math.min((i + 1) * CHUNK_BYTES, raw.byteLength));
      sql.exec('INSERT INTO email_chunks (message_key, chunk_index, raw_chunk) VALUES (?, ?, ?)', metadata.key, i, part);
    }
    sql.exec("UPDATE email_messages SET storage_status = 'stored' WHERE message_key = ?", metadata.key);
    return Response.json({ stored: true, message_key: metadata.key, security_status: metadata.security_status });
  }
}

export default { EmailMailbox };
