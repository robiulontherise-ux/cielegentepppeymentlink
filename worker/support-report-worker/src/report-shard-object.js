// ReportShardObject — sharded report bodies (`report-shard-1`, `report-shard-2`, ...).
//
// One object holds full report bodies until its SQLite `databaseSize` reaches
// `REPORT_SHARD_MAX_BYTES` (default 8 GB). The index object creates
// `report-shard-<n+1>` after rollover; the old shard is never deleted and stays
// readable (read-only after the rollover).
//
// Storage layout:
//   report:{report_id} -> { report_id, invoice_id, brand_unique_code, description,
//                          proof: { key, name, type, size }, created_at }
//   count              -> number

import { DurableObject } from 'cloudflare:workers';

const REPORT_PREFIX = 'report:';
const COUNT_KEY = 'count';
const MAX_LIST = 200;

function reportKey(reportId) {
  return `${REPORT_PREFIX}${String(reportId || '').trim().slice(0, 80)}`;
}

function readDatabaseSizeBytes(ctx) {
  const size = Number(ctx?.storage?.sql?.databaseSize);
  return Number.isFinite(size) && size >= 0 ? Math.trunc(size) : 0;
}

export class ReportShardObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async append({ report = {} } = {}) {
    const reportId = String(report.report_id || '').trim().slice(0, 80);
    if (!reportId) return { ok: false, error: 'missing_report_id' };
    const existing = await this.ctx.storage.get(reportKey(reportId));
    if (existing) {
      return {
        ok: true,
        already: true,
        count: Number(await this.ctx.storage.get(COUNT_KEY)) || 0,
        database_size_bytes: readDatabaseSizeBytes(this.ctx),
      };
    }
    await this.ctx.storage.put(reportKey(reportId), report);
    const count = (Number(await this.ctx.storage.get(COUNT_KEY)) || 0) + 1;
    await this.ctx.storage.put(COUNT_KEY, count);
    return {
      ok: true,
      already: false,
      count,
      database_size_bytes: readDatabaseSizeBytes(this.ctx),
    };
  }

  async get({ reportId = '' } = {}) {
    const record = await this.ctx.storage.get(reportKey(reportId));
    return record || null;
  }

  async setStatus({ reportId = '', status = 'open', resolvedAt = '', resolvedBy = '' } = {}) {
    const key = reportKey(reportId);
    const record = await this.ctx.storage.get(key);
    if (!record || typeof record !== 'object') return { ok: false, error: 'report_not_found' };
    const nextStatus = status === 'resolved' ? 'resolved' : 'open';
    const updated = {
      ...record,
      status: nextStatus,
      resolved_at: nextStatus === 'resolved' ? String(resolvedAt || new Date().toISOString()).slice(0, 40) : '',
      resolved_by: nextStatus === 'resolved' ? String(resolvedBy || '').slice(0, 200) : '',
    };
    await this.ctx.storage.put(key, updated);
    return { ok: true, report: updated, database_size_bytes: readDatabaseSizeBytes(this.ctx) };
  }

  async count() {
    return Number(await this.ctx.storage.get(COUNT_KEY)) || 0;
  }

  async databaseSize() {
    return readDatabaseSizeBytes(this.ctx);
  }

  async list({ limit = 50 } = {}) {
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), MAX_LIST);
    const map = await this.ctx.storage.list({ prefix: REPORT_PREFIX, limit: max });
    return [...map.values()].sort((a, b) => Date.parse(b?.created_at || 0) - Date.parse(a?.created_at || 0));
  }
}

export default { ReportShardObject };
