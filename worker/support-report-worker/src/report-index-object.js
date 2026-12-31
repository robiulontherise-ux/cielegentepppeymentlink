// ReportIndexObject — the single report index for the whole platform.
//
//   invoice_id -> report_id   (1 invoice = max 1 report; a repeat never adds a count)
//   brand_id   -> distinct_reported_invoices[] + payment_paused / paused_at
//   active_shard + shards[]   (report-shard-1 .. report-shard-N)
//
// The full report body lives in a `ReportShardObject`; this object only keeps the
// routing summary. Every pause / unpause is mirrored into BRAND_KV
// (`brand:pause:{brand}`) so checkoutworker can block new payments with a clean
// message without ever calling this Durable Object.

import { DurableObject } from 'cloudflare:workers';
import {
  DEFAULT_PAUSE_THRESHOLD,
  DEFAULT_SHARD_MAX_BYTES,
  brandPauseState,
  commitReport,
  findReport,
  listReports,
  normalizeInvoiceId,
  normalizeReportState,
  pauseBrand,
  planReport,
  reportByInvoice,
  resolveReport,
  unpauseBrand,
} from './report-core.js';
import { writeBrandPause } from '../../shared/brandPause.js';

const STATE_KEY = 'report_state';

function int(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

export class ReportIndexObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async loadState() {
    return normalizeReportState(await this.ctx.storage.get(STATE_KEY));
  }

  async saveState(state) {
    const safe = normalizeReportState(state);
    await this.ctx.storage.put(STATE_KEY, safe);
    return safe;
  }

  shardLimits() {
    return {
      shardMaxBytes: int(this.env?.REPORT_SHARD_MAX_BYTES, DEFAULT_SHARD_MAX_BYTES),
      pauseThreshold: int(this.env?.PAUSE_REPORT_THRESHOLD, DEFAULT_PAUSE_THRESHOLD),
    };
  }

  shardStub(name) {
    return this.env.REPORT_SHARD.get(this.env.REPORT_SHARD.idFromName(name));
  }

  async mirrorPause(brand) {
    const state = brandPauseState(await this.loadState(), brand);
    await writeBrandPause(this.env, brand, {
      brand_unique_code: brand,
      payment_paused: state.payment_paused,
      paused_at: state.paused_at,
      unpaused_at: state.unpaused_at,
      distinct_reported_invoices: state.count,
      expiry_extension_ms: state.expiry_extension_ms,
    }).catch(() => ({ ok: false }));
    return state;
  }

  // ---------- RPC ----------

  async submit({ invoiceId = '', brandUniqueCode = '', description = '', proof = null } = {}) {
    const invoice = normalizeInvoiceId(invoiceId);
    if (!invoice) return { ok: false, error: 'invalid_invoice_id' };
    const limits = this.shardLimits();
    const state = await this.loadState();
    const plan = planReport(state, {
      invoiceId: invoice,
      brandUniqueCode,
      description,
      proof,
      ...limits,
    });
    if (!plan.ok) return plan;
    if (plan.duplicate) {
      return {
        ok: true,
        duplicate: true,
        report: plan.report,
        brand: plan.brand,
        payment_paused: plan.brand.payment_paused,
      };
    }

    const stored = await this.shardStub(plan.shard).append({
      report: { ...plan.report, description: String(description || '').slice(0, 4000) },
    });
    if (!stored || stored.ok !== true) return { ok: false, error: 'shard_write_failed' };

    const committed = commitReport(state, plan, {
      ...limits,
      shardBytes: Number(stored?.database_size_bytes) || 0,
    });
    if (!committed.ok) return committed;
    await this.saveState(committed.state);
    const brand = await this.mirrorPause(committed.report.brand_unique_code);
    return {
      ok: true,
      duplicate: false,
      report: committed.report,
      brand,
      payment_paused: brand.payment_paused,
      paused_now: committed.paused === true,
      active_shard: committed.active_shard,
    };
  }

  async reportForInvoice({ invoiceId = '' } = {}) {
    const state = await this.loadState();
    const report = reportByInvoice(state, invoiceId);
    return report ? { ok: true, report } : { ok: false, error: 'report_not_found' };
  }

  async reportById({ reportId = '' } = {}) {
    const state = await this.loadState();
    const report = findReport(state, reportId);
    return report ? { ok: true, report } : { ok: false, error: 'report_not_found' };
  }

  async list({ brandUniqueCode = '', limit = 100 } = {}) {
    const state = await this.loadState();
    return {
      ok: true,
      reports: listReports(state, { brandUniqueCode, limit }),
      shards: state.shards,
      active_shard: state.active_shard,
    };
  }

  async pause({ brandUniqueCode = '', byEmail = '' } = {}) {
    const result = pauseBrand(await this.loadState(), brandUniqueCode, { byEmail });
    if (!result.ok) return result;
    if (!result.already) await this.saveState(result.state);
    const brand = await this.mirrorPause(brandUniqueCode);
    return { ok: true, already: result.already, brand };
  }

  async unpause({ brandUniqueCode = '', byEmail = '' } = {}) {
    const result = unpauseBrand(await this.loadState(), brandUniqueCode, { byEmail });
    if (!result.ok) return result;
    if (!result.already) await this.saveState(result.state);
    const brand = await this.mirrorPause(brandUniqueCode);
    return { ok: true, already: result.already, brand, added_ms: result.added_ms || 0 };
  }

  async pauseState({ brandUniqueCode = '' } = {}) {
    return { ok: true, brand: brandPauseState(await this.loadState(), brandUniqueCode) };
  }

  async resolve({ reportId = '', byEmail = '', resolved = true } = {}) {
    const result = resolveReport(await this.loadState(), reportId, { byEmail, resolved });
    if (!result.ok) return result;
    if (!result.already) {
      await this.saveState(result.state);
      try {
        const shard = this.shardStub(result.report.shard);
        if (shard && typeof shard.setStatus === 'function') {
          await shard.setStatus({
            reportId: result.report.report_id,
            status: result.report.status,
            resolvedAt: result.report.resolved_at,
            resolvedBy: result.report.resolved_by,
          });
        }
      } catch {
        // index summary is canonical; keep resolve idempotent even if shard mirror hiccups
      }
    }
    return { ok: true, already: result.already, report: result.report };
  }

  async stats() {
    const state = await this.loadState();
    return {
      ok: true,
      reports: Object.keys(state.reports).length,
      brands: Object.keys(state.brands).length,
      shards: state.shards,
      active_shard: state.active_shard,
    };
  }
}

export default { ReportIndexObject };
