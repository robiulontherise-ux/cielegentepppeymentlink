// InvoiceStoreObject / InventoryStoreObject — the per-client auto-sharded stores.
//
// One Durable Object per `<kind>_store_<n>:<client_id>` (SQLite backed). Each one
// owns its own rows; the shard list and the active index live in the KV manifest
// (see shard-registry.js). A sealed shard keeps serving reads but rejects writes,
// so a rollover can never lose a record.
//
// Every shard also answers the Hibernatable WebSocket `/ws/live`, but the live
// control channel is always opened on shard 1 (never deleted), so a rollover
// never disconnects an open dashboard / checkout screen.

import { DurableObject } from 'cloudflare:workers';
import { normalizeKind } from './shard-store-core.js';

const MAX_ID_LENGTH = 128;
const MAX_BRAND_ID_LENGTH = 120;
const MAX_INVOICE_NO_LENGTH = 128;
const MAX_PAYLOAD_BYTES = 96 * 1024;
const MAX_ROWS_PER_QUERY = 500;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function text(value, max) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function parseFrame(message) {
  try {
    const raw = typeof message === 'string' ? message : new TextDecoder().decode(message);
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function clampLimit(value) {
  const numeric = Math.trunc(Number(value));
  if (!Number.isFinite(numeric) || numeric <= 0) return 100;
  return Math.min(numeric, MAX_ROWS_PER_QUERY);
}

// Shared implementation; the two exported classes only pin the `kind`.
class ShardStoreObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.schemaReady = false;
  }

  get kind() {
    return 'invoice';
  }

  get sql() {
    return this.ctx.storage.sql;
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.sql.exec(`create table if not exists records (
      id text primary key,
      brand_id text,
      invoice_no text,
      status text,
      payload text not null,
      created_at text not null,
      updated_at text not null
    )`);
    this.sql.exec('create index if not exists records_brand_idx on records (brand_id, updated_at desc)');
    this.sql.exec('create index if not exists records_invoice_idx on records (invoice_no)');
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

  rowCount() {
    try {
      const rows = [...this.sql.exec('select count(*) as n from records')];
      return Math.max(Math.trunc(Number(rows[0]?.n)) || 0, 0);
    } catch {
      return 0;
    }
  }

  // A record is the invoice / inventory summary the dashboard renders. `id` and
  // `updated_at` are mandatory, everything else is stored as JSON.
  normalizeRecord(record) {
    if (!record || typeof record !== 'object') return { ok: false, error: 'invalid_record' };
    const id = text(record.id, MAX_ID_LENGTH);
    if (!id) return { ok: false, error: 'missing_id' };
    const now = new Date().toISOString();
    const updatedAt = text(record.updated_at, 40) || now;
    const payload = { ...record, id, updated_at: updatedAt, kind: this.kind };
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_PAYLOAD_BYTES) return { ok: false, error: 'record_too_large' };
    return {
      ok: true,
      value: {
        id,
        brand_id: text(record.brand_id, MAX_BRAND_ID_LENGTH),
        invoice_no: text(record.invoice_no || record.invoice_number, MAX_INVOICE_NO_LENGTH),
        status: text(record.status, 40).toLowerCase(),
        payload: serialized,
        created_at: text(record.created_at, 40) || now,
        updated_at: updatedAt,
      },
    };
  }

  async put({ record } = {}) {
    const normalized = this.normalizeRecord(record);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    this.ensureSchema();
    const row = normalized.value;
    try {
      this.sql.exec(
        `insert into records (id, brand_id, invoice_no, status, payload, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           brand_id = excluded.brand_id,
           invoice_no = excluded.invoice_no,
           status = excluded.status,
           payload = excluded.payload,
           updated_at = excluded.updated_at`,
        row.id,
        row.brand_id,
        row.invoice_no,
        row.status,
        row.payload,
        row.created_at,
        row.updated_at,
      );
    } catch (error) {
      return { ok: false, error: 'write_failed', message: String(error?.message || '').slice(0, 120) };
    }
    return { ok: true, id: row.id, rows: this.rowCount(), databaseSize: this.databaseSize(), kind: this.kind };
  }

  async list({ brandId = '', limit = 100 } = {}) {
    this.ensureSchema();
    const brand = text(brandId, MAX_BRAND_ID_LENGTH);
    const rows = [];
    try {
      const cursor = brand
        ? this.sql.exec('select payload from records where brand_id = ? order by updated_at desc limit ?', brand, clampLimit(limit))
        : this.sql.exec('select payload from records order by updated_at desc limit ?', clampLimit(limit));
      for (const entry of cursor) {
        try {
          rows.push(JSON.parse(entry.payload));
        } catch {
          // a corrupt payload must not break the whole shard read
        }
      }
    } catch {
      return { ok: false, error: 'read_failed', rows: [] };
    }
    return { ok: true, rows, kind: this.kind };
  }

  async stats() {
    this.ensureSchema();
    return {
      ok: true,
      kind: this.kind,
      rows: this.rowCount(),
      databaseSize: this.databaseSize(),
    };
  }

  // Dashboard delete (invoice list / inventory list). A sealed shard stays readable but
  // the registry only ever targets shards that still exist, so this is safe everywhere.
  async remove({ ids = [] } = {}) {
    this.ensureSchema();
    const wanted = (Array.isArray(ids) ? ids : []).map((id) => text(id, MAX_ID_LENGTH)).filter(Boolean);
    if (!wanted.length) return { ok: false, error: 'missing_ids', removed: 0 };
    let removed = 0;
    try {
      for (const id of wanted) {
        const cursor = [...this.sql.exec('select id from records where id = ?', id)];
        if (!cursor.length) continue;
        this.sql.exec('delete from records where id = ?', id);
        removed += 1;
      }
    } catch (error) {
      return { ok: false, error: 'delete_failed', message: String(error?.message || '').slice(0, 120), removed };
    }
    return { ok: true, removed, rows: this.rowCount(), kind: this.kind };
  }

  // ---------- live WebSocket (Hibernation API) ----------

  broadcast(event) {
    const payload = typeof event === 'string' ? event : JSON.stringify(event || {});
    let sent = 0;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment?.() || null;
      if (attachment?.kind !== 'live') continue;
      try {
        socket.send(payload);
        sent += 1;
      } catch {
        // a closed socket is cleaned up by hibernation
      }
    }
    return { ok: true, sent };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get('upgrade') || '').toLowerCase();

    if (url.pathname.endsWith('/stats')) {
      return jsonResponse(await this.stats());
    }
    if (url.pathname.endsWith('/list')) {
      return jsonResponse(await this.list({
        brandId: url.searchParams.get('brand_id') || '',
        limit: url.searchParams.get('limit') || 100,
      }));
    }
    if (!url.pathname.startsWith('/ws/live')) {
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }
    if (upgrade !== 'websocket') {
      return jsonResponse({ ok: false, error: 'websocket_required' }, 400);
    }

    const scope = text(url.searchParams.get('scope'), 24) || 'all';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      kind: 'live',
      scope,
      client_id: text(url.searchParams.get('client_id'), 120),
    });
    try {
      server.send(JSON.stringify({ type: 'hello', ok: true, scope }));
    } catch {
      // ignore
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment?.() || null;
    if (attachment?.kind !== 'live') {
      try { ws.close(1008, 'not_a_live_socket'); } catch { /* already closed */ }
      return;
    }
    const frame = parseFrame(message);
    if (!frame) {
      try { ws.send(JSON.stringify({ type: 'error', error: 'invalid_json' })); } catch { /* ignore */ }
      return;
    }
    if (String(frame.type || '').toLowerCase() === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong', at: new Date().toISOString() })); } catch { /* ignore */ }
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'socket_error'); } catch { /* already closed */ }
  }
}

export class InvoiceStoreObject extends ShardStoreObject {
  get kind() {
    return 'invoice';
  }
}

export class InventoryStoreObject extends ShardStoreObject {
  get kind() {
    return 'inventory';
  }
}

export default ShardStoreObject;


