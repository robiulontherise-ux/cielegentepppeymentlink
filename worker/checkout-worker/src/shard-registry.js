// Shard registry + read/write orchestration for checkoutworker.
//
// The manifest lives in KV (`do:shard:<kind>:<client_id>`) and lists every shard
// index ([1, 2, ...]) plus which one is active. Each shard is a Durable Object
// named `<kind>_store_<n>:<client_id>` (e.g. `invoice_store_1:<uuid>`).
//
// Write order is rollover-safe: the manifest is updated BEFORE the record is
// written to the new shard, so a record can never land in a shard the registry
// does not know about. Reads always fan out over every shard and merge, so a
// sealed shard stays readable forever.

import {
  activeShard,
  manifestKey,
  mergeShardRows,
  needsRollover,
  normalizeKind,
  normalizeManifest,
  rollover,
  shardIndexes,
  shardName,
  shardStats,
  withRows,
} from './shard-store-core.js';

export const SHARD_KV_BINDING = 'SOCIAL_AGENT_WEBSITE_SERVICE_KV';

function clampLimit(value, fallback = 100, max = 500) {
  const numeric = Math.trunc(Number(value));
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.min(numeric, max);
}

function namespaceFor(env, kind) {
  return kind === 'inventory' ? env?.INVENTORY_STORE : env?.INVOICE_STORE;
}

// `invoice_store_1:<client_id>` — the class is InvoiceStoreObject / InventoryStoreObject.
export function shardStub(env, kind, clientId, index) {
  const safeKind = normalizeKind(kind);
  const client = String(clientId || '').trim().slice(0, 120);
  if (!safeKind || !client) return null;
  const ns = namespaceFor(env, safeKind);
  if (!ns || typeof ns.idFromName !== 'function' || typeof ns.get !== 'function') return null;
  try {
    return ns.get(ns.idFromName(`${shardName(safeKind, index)}:${client}`));
  } catch {
    return null;
  }
}

// The live WebSocket control channel always lives on shard 1: it is never deleted,
// so a rollover can never drop an open dashboard screen.
export function liveStub(env, kind, clientId) {
  return shardStub(env, kind, clientId, 1);
}

export async function readManifest(env, kind, clientId, options = {}) {
  const safeKind = normalizeKind(kind);
  const kv = env?.[SHARD_KV_BINDING];
  let raw = null;
  if (kv && typeof kv.get === 'function') {
    try {
      raw = await kv.get(manifestKey(safeKind, clientId));
    } catch {
      raw = null;
    }
  }
  let stored = null;
  if (typeof raw === 'string' && raw) {
    try {
      stored = JSON.parse(raw);
    } catch {
      stored = null;
    }
  } else if (raw && typeof raw === 'object') {
    stored = raw;
  }
  return normalizeManifest(stored, safeKind, {
    maxRowsPerShard: env?.MAX_ROWS_PER_SHARD,
    sqliteLimitBytes: env?.DO_SQLITE_LIMIT_BYTES,
  });
}

export async function writeManifest(env, kind, clientId, manifest) {
  const kv = env?.[SHARD_KV_BINDING];
  if (!kv || typeof kv.put !== 'function') return false;
  try {
    await kv.put(manifestKey(kind, clientId), JSON.stringify(manifest));
    return true;
  } catch {
    return false;
  }
}

// Writes one record to the ACTIVE shard, rolling over first when it is full.
export async function writeShardRecord(env, { kind, clientId, record, now } = {}) {
  const safeKind = normalizeKind(kind);
  if (!safeKind) return { ok: false, error: 'invalid_kind' };
  const client = String(clientId || '').trim();
  if (!client) return { ok: false, error: 'missing_client_id' };
  const id = String(record?.id || '').trim();
  if (!id) return { ok: false, error: 'missing_id' };

  let manifest = await readManifest(env, safeKind, client);
  let index = activeShard(manifest).index;
  let stub = shardStub(env, safeKind, client, index);
  if (!stub) return { ok: false, error: 'shard_unavailable' };

  let stats = null;
  try {
    stats = await stub.stats();
  } catch {
    stats = null;
  }

  let rolled = false;
  if (stats && needsRollover(manifest, stats)) {
    manifest = rollover(manifest, { rows: stats.rows, now });
    // The new shard must be registered before anything is written into it.
    await writeManifest(env, safeKind, client, manifest);
    index = manifest.active_index;
    stub = shardStub(env, safeKind, client, index);
    if (!stub) return { ok: false, error: 'shard_unavailable' };
    rolled = true;
  }

  const result = await stub.put({ record: { ...record, id } });
  if (!result?.ok) return { ok: false, error: result?.error || 'write_failed' };

  manifest = withRows(manifest, index, Number(result.rows) || 0, now);
  await writeManifest(env, safeKind, client, manifest);
  return {
    ok: true,
    shard_index: index,
    shard: shardName(safeKind, index),
    rows: Number(result.rows) || 0,
    rolled,
    stats: shardStats(manifest),
  };
}

// Reads EVERY shard (sealed ones included) and merges newest-first.
export async function readShardRecords(env, { kind, clientId, brandId = '', limit = 100 } = {}) {
  const safeKind = normalizeKind(kind);
  if (!safeKind) return { ok: false, error: 'invalid_kind', rows: [] };
  const client = String(clientId || '').trim();
  if (!client) return { ok: false, error: 'missing_client_id', rows: [] };
  const manifest = await readManifest(env, safeKind, client);
  const results = [];
  for (const index of shardIndexes(manifest)) {
    const stub = shardStub(env, safeKind, client, index);
    if (!stub) continue;
    try {
      results.push(await stub.list({ brandId, limit: clampLimit(limit) }));
    } catch {
      // One broken/sealed shard must never hide the records of the others.
    }
  }
  return {
    ok: true,
    rows: mergeShardRows(results).slice(0, clampLimit(limit)),
    manifest: shardStats(manifest),
  };
}

// Deletes records from every shard (dashboard "delete invoices"). A missing record is
// not an error: the shard reports how many rows it actually removed.
export async function deleteShardRecords(env, { kind, clientId, ids = [] } = {}) {
  const safeKind = normalizeKind(kind);
  if (!safeKind) return { ok: false, error: 'invalid_kind', removed: 0 };
  const client = String(clientId || '').trim();
  const wanted = (Array.isArray(ids) ? ids : []).map((id) => String(id || '').trim()).filter(Boolean);
  if (!client || !wanted.length) return { ok: false, error: 'missing_params', removed: 0 };
  const manifest = await readManifest(env, safeKind, client);
  let removed = 0;
  let lastRows = 0;
  for (const index of shardIndexes(manifest)) {
    const stub = shardStub(env, safeKind, client, index);
    if (!stub || typeof stub.remove !== 'function') continue;
    try {
      const result = await stub.remove({ ids: wanted });
      if (result?.ok) {
        removed += Number(result.removed) || 0;
        lastRows = Number(result.rows) || lastRows;
      }
    } catch {
      // a sealed/broken shard must not block the other shards
    }
  }
  if (removed > 0) {
    await writeManifest(env, safeKind, client, withRows(manifest, activeShard(manifest).index, lastRows));
  }
  return { ok: true, removed, rows: lastRows };
}

// Pushes a live event to every open dashboard / checkout socket of that client.
export async function broadcastLive(env, { kind, clientId, event } = {}) {
  const stub = liveStub(env, kind, clientId);
  if (!stub || typeof stub.broadcast !== 'function') return 0;
  try {
    const result = await stub.broadcast(event);
    return Number(result?.sent) || 0;
  } catch {
    return 0;
  }
}

export default {
  SHARD_KV_BINDING,
  shardStub,
  liveStub,
  readManifest,
  writeManifest,
  writeShardRecord,
  readShardRecords,
  deleteShardRecords,
  broadcastLive,
};

