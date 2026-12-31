// Pure report state machine for support-report-worker (no Cloudflare imports, so it
// runs under plain `node --test`).
//
// One `ReportIndexObject` keeps:
//   invoice_index : invoice_id -> report_id   (1 invoice = max 1 report)
//   reports       : report_id  -> summary (which shard holds the body)
//   brands        : brand      -> distinct reported invoices + pause state
//   shards        : [{ name, count, size_bytes }] + active_shard (rolls at `shard_max_bytes`, default 8 GB)
//
// The full report body (description + R2 proof key) lives in a sharded
// `ReportShardObject` (`report-shard-1`, `report-shard-2`, ...). A shard is never
// deleted; it only stops receiving new rows after the rollover.

export const REPORT_SHARD_PREFIX = 'report-shard-';
export const DEFAULT_SHARD_MAX_BYTES = 8 * 1024 * 1024 * 1024;
export const DEFAULT_SHARD_LIMIT = 500;
export const DEFAULT_PAUSE_THRESHOLD = 3;
export const MAX_REPORTS_PER_BRAND_LIST = 5000;

const INVOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,127}$/;

function text(value, max = 160) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export function normalizeInvoiceId(value) {
  const raw = text(value, 128);
  return INVOICE_ID_RE.test(raw) ? raw : '';
}

export function shardNameFor(index) {
  return `${REPORT_SHARD_PREFIX}${Math.max(1, int(index, 1))}`;
}

export function newReportId(now = Date.now()) {
  const random = Math.random().toString(36).slice(2, 8);
  return `RPT-${now.toString(36).toUpperCase()}-${random.toUpperCase()}`;
}

export function emptyReportState() {
  return {
    version: 1,
    shards: [{ name: shardNameFor(1), count: 0, size_bytes: 0 }],
    active_shard: shardNameFor(1),
    invoice_index: {},
    reports: {},
    brands: {},
  };
}

function emptyBrand(brand) {
  return {
    brand_unique_code: brand,
    invoice_ids: [],
    count: 0,
    payment_paused: false,
    paused_at: '',
    unpaused_at: '',
    expiry_extension_ms: 0,
    updated_at: '',
  };
}

export function normalizeBrandState(raw, brand = '') {
  const source = raw && typeof raw === 'object' ? raw : {};
  const invoiceIds = Array.isArray(source.invoice_ids)
    ? source.invoice_ids.map((id) => text(id, 128)).filter(Boolean).slice(0, MAX_REPORTS_PER_BRAND_LIST)
    : [];
  return {
    brand_unique_code: text(source.brand_unique_code, 64) || brand,
    invoice_ids: invoiceIds,
    count: invoiceIds.length,
    payment_paused: source.payment_paused === true,
    paused_at: text(source.paused_at, 40),
    unpaused_at: text(source.unpaused_at, 40),
    expiry_extension_ms: int(source.expiry_extension_ms, 0),
    updated_at: text(source.updated_at, 40),
  };
}


export function normalizeReportState(raw) {
  const base = emptyReportState();
  const source = raw && typeof raw === 'object' ? raw : {};
  const shards = (Array.isArray(source.shards) ? source.shards : [])
    .map((entry, index) => ({
      name: text(entry?.name, 64) || shardNameFor(index + 1),
      count: int(entry?.count, 0),
      size_bytes: int(entry?.size_bytes, 0),
    }))
    .filter((entry) => entry.name.startsWith(REPORT_SHARD_PREFIX));
  const reports = {};
  for (const [reportId, entry] of Object.entries(source.reports && typeof source.reports === 'object' ? source.reports : {})) {
    const id = text(reportId, 80);
    const invoiceId = normalizeInvoiceId(entry?.invoice_id);
    if (!id || !invoiceId) continue;
    reports[id] = {
      report_id: id,
      invoice_id: invoiceId,
      brand_unique_code: text(entry?.brand_unique_code, 64),
      shard: text(entry?.shard, 64) || base.active_shard,
      created_at: text(entry?.created_at, 40),
      description_length: int(entry?.description_length, 0),
      status: entry?.status === 'resolved' ? 'resolved' : 'open',
      resolved_at: text(entry?.resolved_at, 40),
      resolved_by: text(entry?.resolved_by, 200),
      proof: entry?.proof && typeof entry.proof === 'object'
        ? {
          key: text(entry.proof.key, 400),
          name: text(entry.proof.name, 200),
          type: text(entry.proof.type, 80),
          size: int(entry.proof.size, 0),
        }
        : null,
    };
  }
  const invoiceIndex = {};
  for (const [invoiceId, reportId] of Object.entries(source.invoice_index && typeof source.invoice_index === 'object' ? source.invoice_index : {})) {
    const id = normalizeInvoiceId(invoiceId);
    const rid = text(reportId, 80);
    if (id && rid && reports[rid]) invoiceIndex[id] = rid;
  }
  const brands = {};
  for (const [brand, entry] of Object.entries(source.brands && typeof source.brands === 'object' ? source.brands : {})) {
    const code = text(brand, 64);
    if (!code) continue;
    brands[code] = normalizeBrandState(entry, code);
  }
  const next = {
    version: 1,
    shards: shards.length ? shards : base.shards,
    active_shard: '',
    invoice_index: invoiceIndex,
    reports,
    brands,
  };
  const active = text(source.active_shard, 64);
  next.active_shard = next.shards.some((entry) => entry.name === active) ? active : next.shards[next.shards.length - 1].name;
  return next;
}

export function brandPauseState(state, brand) {
  const code = text(brand, 64);
  if (!code) return emptyBrand('');
  return normalizeBrandState(state?.brands?.[code], code);
}


// Decides where the next report goes. A duplicate invoice (already reported) returns
// `duplicate: true` and the existing report id, so the brand counter never grows.
export function planReport(state, {
  invoiceId,
  brandUniqueCode,
  description = '',
  proof = null,
  now = Date.now(),
  shardMaxBytes = DEFAULT_SHARD_MAX_BYTES,
  pauseThreshold = DEFAULT_PAUSE_THRESHOLD,
} = {}) {
  const normalized = normalizeReportState(state);
  const invoice = normalizeInvoiceId(invoiceId);
  const brand = text(brandUniqueCode, 64);
  if (!invoice) return { ok: false, error: 'invalid_invoice_id' };
  if (!brand) return { ok: false, error: 'missing_brand_unique_code' };

  const existingId = normalized.invoice_index[invoice];
  if (existingId && normalized.reports[existingId]) {
    return {
      ok: true,
      duplicate: true,
      report: normalized.reports[existingId],
      brand: normalizeBrandState(normalized.brands[brand], brand),
      state: normalized,
    };
  }

  const shard = normalized.active_shard;
  const report = {
    report_id: newReportId(now),
    invoice_id: invoice,
    brand_unique_code: brand,
    shard,
    created_at: new Date(now).toISOString(),
    description_length: text(description, 4000).length,
    status: 'open',
    resolved_at: '',
    resolved_by: '',
    proof: proof
      ? {
        key: text(proof.key, 400),
        name: text(proof.name, 200),
        type: text(proof.type, 80),
        size: int(proof.size, 0),
      }
      : null,
  };
  return {
    ok: true,
    duplicate: false,
    report,
    shard,
    shard_max_bytes: Math.max(int(shardMaxBytes, DEFAULT_SHARD_MAX_BYTES), 1),
    pause_threshold: Math.max(int(pauseThreshold, DEFAULT_PAUSE_THRESHOLD), 1),
    brand: normalizeBrandState(normalized.brands[brand], brand),
    state: normalized,
  };
}

// Applies a planned report to the index state: invoice index, brand counters,
// auto-pause at `pauseThreshold` distinct invoices, and the shard rollover.
export function commitReport(state, plan, {
  now = Date.now(),
  shardMaxBytes,
  shardBytes = 0,
  pauseThreshold = DEFAULT_PAUSE_THRESHOLD,
} = {}) {
  const normalized = normalizeReportState(state);
  if (!plan || plan.ok !== true) return { ok: false, error: plan?.error || 'invalid_plan', state: normalized };
  if (plan.duplicate === true) {
    return {
      ok: true,
      duplicate: true,
      state: normalized,
      report: plan.report,
      brand: brandPauseState(normalized, plan.report?.brand_unique_code),
      paused: false,
    };
  }
  const report = plan.report;
  const brandCode = report.brand_unique_code;
  const brand = normalizeBrandState(normalized.brands[brandCode], brandCode);
  const invoiceIds = brand.invoice_ids.includes(report.invoice_id)
    ? brand.invoice_ids.slice()
    : [...brand.invoice_ids, report.invoice_id];
  const threshold = Math.max(int(pauseThreshold, DEFAULT_PAUSE_THRESHOLD), 1);

  normalized.reports[report.report_id] = report;
  normalized.invoice_index[report.invoice_id] = report.report_id;

  let paused = false;
  if (!brand.payment_paused && invoiceIds.length >= threshold) {
    brand.payment_paused = true;
    brand.paused_at = new Date(now).toISOString();
    paused = true;
  }
  brand.invoice_ids = invoiceIds.slice(-MAX_REPORTS_PER_BRAND_LIST);
  brand.count = brand.invoice_ids.length;
  brand.updated_at = new Date(now).toISOString();
  normalized.brands[brandCode] = brand;

  // Shard row counter + size-based rollover (report-shard-1 -> report-shard-2 -> ...).
  // Rolls when the shard's SQLite `databaseSize` reaches `shardMaxBytes` (default 8 GB).
  const maxBytes = Math.max(int(shardMaxBytes ?? plan.shard_max_bytes, DEFAULT_SHARD_MAX_BYTES), 1);
  const measuredBytes = int(shardBytes, 0);
  const shardIndex = normalized.shards.findIndex((entry) => entry.name === report.shard);
  if (shardIndex >= 0) {
    const current = normalized.shards[shardIndex];
    const nextSizeBytes = measuredBytes > 0 ? measuredBytes : int(current.size_bytes, 0);
    normalized.shards[shardIndex] = {
      ...current,
      count: current.count + 1,
      size_bytes: nextSizeBytes,
    };
    if (nextSizeBytes >= maxBytes) {
      const nextName = shardNameFor(normalized.shards.length + 1);
      if (!normalized.shards.some((entry) => entry.name === nextName)) {
        normalized.shards.push({ name: nextName, count: 0, size_bytes: 0 });
      }
      normalized.active_shard = nextName;
    }
  }

  return {
    ok: true,
    duplicate: false,
    state: normalized,
    report,
    brand,
    paused,
    active_shard: normalized.active_shard,
  };
}

// Pause / Unpause. Unpause keeps the brand's remaining lifetime intact:
// `expiry_extension_ms += (now - paused_at)`.
export function pauseBrand(state, brandUniqueCode, { now = Date.now(), byEmail = '' } = {}) {
  const normalized = normalizeReportState(state);
  const code = text(brandUniqueCode, 64);
  if (!code) return { ok: false, error: 'missing_brand_unique_code', state: normalized };
  const brand = normalizeBrandState(normalized.brands[code], code);
  if (brand.payment_paused) return { ok: true, already: true, brand, state: normalized };
  brand.payment_paused = true;
  brand.paused_at = new Date(now).toISOString();
  brand.updated_at = brand.paused_at;
  brand.paused_by = text(byEmail, 200);
  normalized.brands[code] = brand;
  return { ok: true, already: false, brand, state: normalized };
}

export function unpauseBrand(state, brandUniqueCode, { now = Date.now(), byEmail = '' } = {}) {
  const normalized = normalizeReportState(state);
  const code = text(brandUniqueCode, 64);
  if (!code) return { ok: false, error: 'missing_brand_unique_code', state: normalized };
  const brand = normalizeBrandState(normalized.brands[code], code);
  if (!brand.payment_paused) return { ok: true, already: true, brand, state: normalized, added_ms: 0 };
  const started = Date.parse(brand.paused_at);
  const added = Number.isFinite(started) ? Math.max(now - started, 0) : 0;
  brand.payment_paused = false;
  brand.unpaused_at = new Date(now).toISOString();
  brand.paused_at = '';
  brand.expiry_extension_ms = brand.expiry_extension_ms + added;
  brand.updated_at = brand.unpaused_at;
  brand.unpaused_by = text(byEmail, 200);
  normalized.brands[code] = brand;
  return { ok: true, already: false, brand, state: normalized, added_ms: added };
}

export function resolveReport(state, reportId, { now = Date.now(), byEmail = '', resolved = true } = {}) {
  const normalized = normalizeReportState(state);
  const id = text(reportId, 80);
  const existing = normalized.reports[id];
  if (!existing) return { ok: false, error: 'report_not_found', state: normalized };
  const targetStatus = resolved === false ? 'open' : 'resolved';
  if (existing.status === targetStatus) {
    return { ok: true, already: true, report: existing, state: normalized };
  }
  const updated = {
    ...existing,
    status: targetStatus,
    resolved_at: targetStatus === 'resolved' ? new Date(now).toISOString() : '',
    resolved_by: targetStatus === 'resolved' ? text(byEmail, 200) : '',
  };
  normalized.reports[id] = updated;
  return { ok: true, already: false, report: updated, state: normalized };
}

export function listReports(state, { brandUniqueCode = '', limit = 100 } = {}) {
  const normalized = normalizeReportState(state);
  const brand = text(brandUniqueCode, 64);
  const max = Math.min(Math.max(int(limit, 100), 1), 500);
  return Object.values(normalized.reports)
    .filter((entry) => (brand ? entry.brand_unique_code === brand : true))
    .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))
    .slice(0, max);
}

export function findReport(state, reportId) {
  const normalized = normalizeReportState(state);
  return normalized.reports[text(reportId, 80)] || null;
}

export function reportByInvoice(state, invoiceId) {
  const normalized = normalizeReportState(state);
  const invoice = normalizeInvoiceId(invoiceId);
  if (!invoice) return null;
  const reportId = normalized.invoice_index[invoice];
  return reportId ? normalized.reports[reportId] || null : null;
}

export default {
  REPORT_SHARD_PREFIX,
  DEFAULT_SHARD_MAX_BYTES,
  DEFAULT_SHARD_LIMIT,
  DEFAULT_PAUSE_THRESHOLD,
  normalizeInvoiceId,
  shardNameFor,
  newReportId,
  emptyReportState,
  normalizeReportState,
  normalizeBrandState,
  brandPauseState,
  planReport,
  commitReport,
  pauseBrand,
  unpauseBrand,
  resolveReport,
  listReports,
  findReport,
  reportByInvoice,
};
