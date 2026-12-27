// RizonPaymentMailObject — READ-ONLY log of every `rizon@socialagent.site` payment mail.
//
// The payment verification itself stays in `src/index.js` (`verifyPaymentEmail` →
// billingworker `/internal/pay/email`). This object only records what the verifier
// decided, so the Super Admin can see time / sender / subject / match status.
//
// Nothing sensitive is stored: no raw MIME, no signature, no secret. No Neon row.

import { DurableObject } from 'cloudflare:workers';

const MAX_LIST_LIMIT = 200;

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function text(value, max = 300) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

export class RizonPaymentMailObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS rizon_payment_mail (
      id TEXT PRIMARY KEY,
      received_at TEXT NOT NULL,
      sender_email TEXT NOT NULL,
      subject TEXT,
      method TEXT,
      amount REAL,
      status TEXT NOT NULL,
      reason TEXT,
      invoice_no TEXT,
      http_status INTEGER,
      trx_id TEXT
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS idx_rizon_payment_mail_received ON rizon_payment_mail(received_at)');
    sql.exec('CREATE INDEX IF NOT EXISTS idx_rizon_payment_mail_status ON rizon_payment_mail(status)');
  }

  async record({ entry = {} } = {}) {
    const id = text(entry.id, 80) || crypto.randomUUID();
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO rizon_payment_mail
        (id, received_at, sender_email, subject, method, amount, status, reason, invoice_no, http_status, trx_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      text(entry.received_at, 40) || new Date().toISOString(),
      text(entry.sender_email, 254),
      text(entry.subject, 200),
      text(entry.method, 24),
      Number(entry.amount) || 0,
      text(entry.status, 20) || 'unmatched',
      text(entry.reason, 200),
      text(entry.invoice_no, 120),
      int(entry.http_status),
      text(entry.trx_id, 120),
    );
    return { ok: true, id };
  }

  async list({ limit = 100 } = {}) {
    const max = Math.min(Math.max(int(limit, 100), 1), MAX_LIST_LIMIT);
    const messages = this.ctx.storage.sql.exec(
      `SELECT id, received_at, sender_email, subject, method, amount, status, reason,
        invoice_no, http_status, trx_id
       FROM rizon_payment_mail ORDER BY received_at DESC LIMIT ?`,
      max,
    ).toArray().map((row) => ({
      id: row.id,
      received_at: row.received_at,
      sender_email: row.sender_email,
      subject: row.subject || '',
      method: row.method || '',
      amount: Number(row.amount) || 0,
      status: row.status,
      reason: row.reason || '',
      invoice_no: row.invoice_no || '',
      http_status: int(row.http_status),
      trx_id: row.trx_id || '',
    }));
    return { ok: true, messages, limit: max };
  }

  async stats() {
    const rows = this.ctx.storage.sql
      .exec('SELECT status, COUNT(*) AS total FROM rizon_payment_mail GROUP BY status')
      .toArray();
    const statuses = {};
    let total = 0;
    for (const row of rows) {
      statuses[row.status] = int(row.total);
      total += int(row.total);
    }
    const latest = this.ctx.storage.sql.exec('SELECT MAX(received_at) AS latest FROM rizon_payment_mail').toArray()[0];
    return { ok: true, total, statuses, latest_received_at: latest?.latest || '' };
  }
}

export default { RizonPaymentMailObject };
