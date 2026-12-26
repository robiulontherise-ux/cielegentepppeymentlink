// Pure auto-sharding logic for the checkoutworker Durable Object stores.
//
// Two independent stores per client (never mixed):
//   invoice_store_1, invoice_store_2, ...      (invoices + call history)
//   inventory_store_1, inventory_store_2, ...  (stock + movements)
//
// A shard is rolled over when EITHER
//   * it holds MAX_ROWS_PER_SHARD records (configurable), or
//   * its SQLite `databaseSize` reaches SHARD_FILL_THRESHOLD (80%) of the limit.
//
// The old shard is then SEALED: it stays fully readable forever and never accepts
// another write. The manifest keeps every index ([1, 2, ...]) so a read always
// fans out over all shards — no record can be lost on a rollover.
//
// This module has no Cloudflare imports, so `node --test` covers the rollover and
// the merge without a Workers runtime.

export const SHARD_KINDS = Object.freeze(['invoice', 'inventory']);
export const DEFAULT_MAX_ROWS_PER_SHARD = 5000;
export const SHARD_FILL_THRESHOLD = 0.8;
// Durable Object SQLite storage ceiling used for the 80% check. Configurable per
// deployment through `DO_SQLITE_LIMIT_BYTES`.
export const DEFAULT_SQLITE_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GiB

export function normalizeKind(value) {
  const kind = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return SHARD_KINDS.includes(kind) ? kind : '';
}

export function normalizeShardIndex(value) {
  const numeric = Math.trunc(Number(value));
  if (!Number.isFinite(numeric) || numeric < 1) return 1;
  return Math.min(numeric, 9999);
}

export function shardName(kind, index) {
  const safeKind = normalizeKind(kind) || 'invoice';
  return `${safeKind}_store_${normalizeShardIndex(index)}`;
}

export function positiveInt(value, fallback) {
  const numeric = Math.trunc(Number(value));
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

export function manifestKey(kind, clientId) {
  const safeKind = normalizeKind(kind) || 'invoice';
  const id = String(clientId || '').trim().slice(0, 120);
  return `do:shard:${safeKind}:${id}`;
}

export function emptyManifest(kind, options = {}) {
  const safeKind = normalizeKind(kind) || 'invoice';
  const now = options.now || new Date().toISOString();
  return {
    kind: safeKind,
    active_index: 1,
    max_rows_per_shard: positiveInt(options.maxRowsPerShard, DEFAULT_MAX_ROWS_PER_SHARD),
    sqlite_limit_bytes: positiveInt(options.sqliteLimitBytes, DEFAULT_SQLITE_LIMIT_BYTES),
    fill_threshold: SHARD_FILL_THRESHOLD,
    shards: [{ index: 1, sealed: false, rows: 0, created_at: now }],
    updated_at: now,
  };
}

export function normalizeManifest(value, kind, options = {}) {
  const base = emptyManifest(kind, options);
  if (!value || typeof value !== 'object') return base;
  const shards = (Array.isArray(value.shards) ? value.shards : [])
    .map((entry) => ({
      index: normalizeShardIndex(entry?.index),
      sealed: entry?.sealed === true,
      rows: Math.max(Math.trunc(Number(entry?.rows)) || 0, 0),
      created_at: typeof entry?.created_at === 'string' ? entry.created_at : base.updated_at,
    }));
  const unique = [];
  for (const shard of shards.sort((a, b) => a.index - b.index)) {
    if (unique.some((entry) => entry.index === shard.index)) continue;
    unique.push(shard);
  }
  if (!unique.length) unique.push(base.shards[0]);
  const active = normalizeShardIndex(value.active_index);
  const highest = unique[unique.length - 1].index;
  return {
    kind: base.kind,
    active_index: unique.some((entry) => entry.index === active) ? active : highest,
    max_rows_per_shard: positiveInt(value.max_rows_per_shard, base.max_rows_per_shard),
    sqlite_limit_bytes: positiveInt(value.sqlite_limit_bytes, base.sqlite_limit_bytes),
    fill_threshold: SHARD_FILL_THRESHOLD,
    shards: unique,
    updated_at: typeof value.updated_at === 'string' ? value.updated_at : base.updated_at,
  };
}

export function shardIndexes(manifest) {
  return normalizeManifest(manifest, manifest?.kind).shards.map((entry) => entry.index);
}

export function activeShard(manifest) {
  const safe = normalizeManifest(manifest, manifest?.kind);
  return safe.shards.find((entry) => entry.index === safe.active_index) || safe.shards[safe.shards.length - 1];
}

export function isSealed(manifest, index) {
  const safe = normalizeManifest(manifest, manifest?.kind);
  const wanted = normalizeShardIndex(index);
  const shard = safe.shards.find((entry) => entry.index === wanted);
  return Boolean(shard && shard.sealed);
}

// `stats` = { rows, databaseSize } of the ACTIVE shard.
export function needsRollover(manifest, stats = {}) {
  const safe = normalizeManifest(manifest, manifest?.kind);
  const rows = Math.max(Math.trunc(Number(stats.rows)) || 0, 0);
  const size = Math.max(Number(stats.databaseSize) || 0, 0);
  if (rows >= safe.max_rows_per_shard) return true;
  return size > 0 && size >= safe.sqlite_limit_bytes * safe.fill_threshold;
}

// Seals the full shard and appends the next one. Never removes an index.
export function rollover(manifest, options = {}) {
  const safe = normalizeManifest(manifest, manifest?.kind, options);
  const now = options.now || new Date().toISOString();
  const rows = Math.max(Math.trunc(Number(options.rows)) || 0, 0);
  const nextIndex = safe.shards[safe.shards.length - 1].index + 1;
  const shards = safe.shards.map((entry) => (
    entry.index === safe.active_index ? { ...entry, sealed: true, rows } : entry
  ));
  shards.push({ index: nextIndex, sealed: false, rows: 0, created_at: now });
  return { ...safe, shards, active_index: nextIndex, updated_at: now };
}

// Keeps the manifest row counts in sync with the active shard (no rollover).
export function withRows(manifest, index, rows, now = new Date().toISOString()) {
  const safe = normalizeManifest(manifest, manifest?.kind);
  const wanted = normalizeShardIndex(index);
  const count = Math.max(Math.trunc(Number(rows)) || 0, 0);
  return {
    ...safe,
    shards: safe.shards.map((entry) => (entry.index === wanted ? { ...entry, rows: count } : entry)),
    updated_at: now,
  };
}

// Fans a read over every shard. Newest `updated_at` wins on a duplicate id, and
// the merged list is sorted newest-first, so a sealed shard is never shadowed.
export function mergeShardRows(results) {
  const byId = new Map();
  for (const result of Array.isArray(results) ? results : []) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.id || '');
      if (!id) continue;
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, row);
        continue;
      }
      if (String(row.updated_at || '') >= String(existing.updated_at || '')) byId.set(id, row);
    }
  }
  return [...byId.values()].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

export function shardStats(manifest) {
  const safe = normalizeManifest(manifest, manifest?.kind);
  const active = activeShard(safe);
  return {
    kind: safe.kind,
    active_index: safe.active_index,
    shards: safe.shards.map((entry) => entry.index),
    sealed: safe.shards.filter((entry) => entry.sealed).map((entry) => entry.index),
    rows: safe.shards.reduce((total, entry) => total + entry.rows, 0),
    active_rows: active ? active.rows : 0,
    max_rows_per_shard: safe.max_rows_per_shard,
    fill_threshold: safe.fill_threshold,
  };
}

export default {
  SHARD_KINDS,
  DEFAULT_MAX_ROWS_PER_SHARD,
  SHARD_FILL_THRESHOLD,
  DEFAULT_SQLITE_LIMIT_BYTES,
  normalizeKind,
  normalizeShardIndex,
  shardName,
  manifestKey,
  emptyManifest,
  normalizeManifest,
  shardIndexes,
  activeShard,
  isSealed,
  needsRollover,
  rollover,
  withRows,
  mergeShardRows,
  shardStats,
};

