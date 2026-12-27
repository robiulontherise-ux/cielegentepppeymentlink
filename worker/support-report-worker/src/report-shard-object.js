// ReportShardObject — sharded report bodies (`report-shard-1`, `report-shard-2`, ...).
//
// One object holds up to `REPORT_SHARD_LIMIT` (default 500) full report bodies. The
// index object creates `report-shard-<n+1>` as soon as the active shard is full; the
// old shard is never deleted and stays readable (read-only after the rollover).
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
    if (existing) return { ok: true, already: true, count: Number(await this.ctx.storage.get(COUNT_KEY)) || 0 };
    await this.ctx.storage.put(reportKey(reportId), report);
    const count = (Number(await this.ctx.storage.get(COUNT_KEY)) || 0) + 1;
    await this.ctx.storage.put(COUNT_KEY, count);
    return { ok: true, already: false, count };
  }

  async get({ reportId = '' } = {}) {
    const record = await this.ctx.storage.get(reportKey(reportId));
    return record || null;
  }

  async count() {
    return Number(await this.ctx.storage.get(COUNT_KEY)) || 0;
  }

  async list({ limit = 50 } = {}) {
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), MAX_LIST);
    const map = await this.ctx.storage.list({ prefix: REPORT_PREFIX, limit: max });
    return [...map.values()].sort((a, b) => Date.parse(b?.created_at || 0) - Date.parse(a?.created_at || 0));
  }
}

export default { ReportShardObject };
