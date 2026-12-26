// Auto-sharding rollover + live WebSocket sync.
//
// A fake Durable Object namespace stands in for `INVOICE_STORE` / `INVENTORY_STORE`
// so `node --test` covers the real `writeShardRecord` / `readShardRecords` /
// `broadcastLive` code paths (the DO class itself only wraps SQLite).

import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import {
  activeShard,
  mergeShardRows,
  needsRollover,
  shardIndexes,
  shardName,
  shardStats,
} from '../src/shard-store-core.js';
import { readManifest, readShardRecords, writeShardRecord } from '../src/shard-registry.js';
import { invoiceLiveRecord, pushInvoiceLive } from '../src/live-sync.js';
import { CLIENT_ID, JWT_SECRET, makeKv, signTestJwt } from './fixtures.js';

// In-memory stand-in for a sharded DO: stats() / put() / list() / broadcast().
function makeNamespace() {
  const shards = new Map();
  const events = [];
  const nameOf = (name) => {
    if (!shards.has(name)) shards.set(name, { rows: new Map(), databaseSize: 0 });
    return shards.get(name);
  };
  return {
    shards,
    events,
    idFromName: (name) => name,
    get: (name) => {
      const shard = nameOf(name);
      return {
        async stats() {
          return { ok: true, rows: shard.rows.size, databaseSize: shard.databaseSize };
        },
        async put({ record }) {
          shard.rows.set(record.id, record);
          return { ok: true, id: record.id, rows: shard.rows.size, databaseSize: shard.databaseSize };
        },
        async list({ brandId = '', limit = 100 } = {}) {
          const rows = [...shard.rows.values()]
            .filter((row) => !brandId || row.brand_id === brandId)
            .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
            .slice(0, limit);
          return { ok: true, rows };
        },
        async broadcast(event) {
          events.push({ name, event });
          return { ok: true, sent: 1 };
        },
      };
    },
  };
}

function makeEnv(extra = {}) {
  const invoiceStore = makeNamespace();
  const inventoryStore = makeNamespace();
  const env = {
    HMAC_SECRET: 'hmac-secret-with-at-least-32-characters-long',
    JWT_Secret: JWT_SECRET,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    INVOICE_STORE: invoiceStore,
    INVENTORY_STORE: inventoryStore,
    MAX_ROWS_PER_SHARD: '2',
    ...extra,
  };
  return { env, invoiceStore, inventoryStore };
}

function invoice(id, updatedAt = '2026-12-26T10:00:00.000Z') {
  return { id, invoice_no: `INV-${id}`, brand_id: 'brand-1', status: 'pending', updated_at: updatedAt };
}

test('invoice_store_1 fills up and invoice_store_2 is created automatically', async () => {
  const { env, invoiceStore } = makeEnv();

  const first = await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice('i1') });
  const second = await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice('i2') });
  assert.equal(first.shard, 'invoice_store_1');
  assert.equal(second.shard, 'invoice_store_1');
  assert.equal(first.rolled, false);

  // shard 1 now holds MAX_ROWS_PER_SHARD (2) rows -> the next write rolls over.
  const third = await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice('i3') });
  assert.equal(third.rolled, true);
  assert.equal(third.shard, 'invoice_store_2');
  assert.equal(third.shard_index, 2);

  const manifest = await readManifest(env, 'invoice', CLIENT_ID);
  assert.deepEqual(shardIndexes(manifest), [1, 2]);
  assert.equal(activeShard(manifest).index, 2);
  assert.equal(shardStats(manifest).sealed[0], 1);
  assert.equal(invoiceStore.shards.get(`${shardName('invoice', 1)}:${CLIENT_ID}`).rows.size, 2);
  assert.equal(invoiceStore.shards.get(`${shardName('invoice', 2)}:${CLIENT_ID}`).rows.size, 1);
});

test('both shards stay readable after the rollover (nothing is lost)', async () => {
  const { env } = makeEnv();
  for (const id of ['i1', 'i2', 'i3', 'i4']) {
    await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice(id) });
  }
  const manifest = await readManifest(env, 'invoice', CLIENT_ID);
  assert.deepEqual(shardIndexes(manifest), [1, 2]);

  const read = await readShardRecords(env, { kind: 'invoice', clientId: CLIENT_ID, limit: 10 });
  assert.equal(read.ok, true);
  assert.deepEqual(read.rows.map((row) => row.id).sort(), ['i1', 'i2', 'i3', 'i4']);
  // New writes always go to the LATEST shard; the old ones are sealed and untouched.
  // shard 2 is now full (2 rows) too, so i5 opens invoice_store_3.
  const next = await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice('i5') });
  assert.equal(next.shard_index, 3);
  assert.equal(next.rows, 1);

  const after = await readShardRecords(env, { kind: 'invoice', clientId: CLIENT_ID, limit: 10 });
  assert.deepEqual(after.rows.map((row) => row.id).sort(), ['i1', 'i2', 'i3', 'i4', 'i5']);
  assert.deepEqual(shardIndexes(await readManifest(env, 'invoice', CLIENT_ID)), [1, 2, 3]);
});

test('the 80% SQLite size threshold also triggers a rollover', () => {
  const manifest = {
    kind: 'invoice',
    active_index: 1,
    max_rows_per_shard: 5000,
    sqlite_limit_bytes: 1000,
    shards: [{ index: 1, sealed: false, rows: 3, created_at: '' }],
  };
  assert.equal(needsRollover(manifest, { rows: 3, databaseSize: 700 }), false);
  assert.equal(needsRollover(manifest, { rows: 3, databaseSize: 800 }), true);
  assert.equal(needsRollover(manifest, { rows: 5000, databaseSize: 0 }), true);
});

test('invoice and inventory shards are completely separate', async () => {
  const { env } = makeEnv();
  await writeShardRecord(env, { kind: 'invoice', clientId: CLIENT_ID, record: invoice('i1') });
  await writeShardRecord(env, {
    kind: 'inventory',
    clientId: CLIENT_ID,
    record: { id: 'sku-1', brand_id: 'brand-1', stock: 5 },
  });

  const invoiceManifest = await readManifest(env, 'invoice', CLIENT_ID);
  const inventoryManifest = await readManifest(env, 'inventory', CLIENT_ID);
  assert.equal(invoiceManifest.kind, 'invoice');
  assert.equal(inventoryManifest.kind, 'inventory');
  assert.equal(inventoryManifest.active_index, 1);

  const inventory = await readShardRecords(env, { kind: 'inventory', clientId: CLIENT_ID });
  assert.deepEqual(inventory.rows.map((row) => row.id), ['sku-1']);
  const invoices = await readShardRecords(env, { kind: 'invoice', clientId: CLIENT_ID });
  assert.deepEqual(invoices.rows.map((row) => row.id), ['i1']);
});

test('mergeShardRows keeps the newest copy of a duplicate id and sorts newest-first', () => {
  const merged = mergeShardRows([
    { rows: [{ id: 'a', updated_at: '2026-01-01' }, { id: 'b', updated_at: '2026-01-03' }] },
    { rows: [{ id: 'a', updated_at: '2026-01-05' }] },
  ]);
  assert.deepEqual(merged.map((row) => row.id), ['a', 'b']);
  assert.equal(merged[0].updated_at, '2026-01-05');
});

test('a paid invoice is written to the shard AND broadcast to open screens', async () => {
  const { env, invoiceStore } = makeEnv();
  const result = await pushInvoiceLive(env, {
    clientId: CLIENT_ID,
    invoice: {
      invoice_no: 'INV-77',
      brand_unique_code: '12-000012',
      status: 'paid',
      amount: 900,
      product_type: 'physical_full_cod',
      trx_id: 'TRX-9',
      updated_at: '2026-12-26T11:00:00.000Z',
    },
    type: 'paid',
  });
  assert.equal(result.ok, true);
  assert.equal(result.shard, 'invoice_store_1');
  assert.equal(invoiceStore.events.length, 1);
  const broadcast = invoiceStore.events[0];
  assert.equal(broadcast.name, `${shardName('invoice', 1)}:${CLIENT_ID}`);
  assert.equal(broadcast.event.type, 'invoice.paid');
  assert.equal(broadcast.event.status, 'paid');
  assert.equal(broadcast.event.record.trx_id, 'TRX-9');
});

test('invoiceLiveRecord keeps only the dashboard-safe summary fields', () => {
  const record = invoiceLiveRecord({
    invoice_no: 'INV-1',
    brand_unique_code: '12-000012',
    status: 'Pending',
    amount: 500,
    customer_phone: '01700000000',
    updated_at: '2026-12-26T10:00:00.000Z',
    secret: 'never-store-me',
  });
  assert.equal(record.id, 'INV-1');
  assert.equal(record.status, 'pending');
  assert.equal(record.customer_phone, '01700000000');
  assert.equal('secret' in record, false);
});

test('/ws/live rejects an unsigned socket and a client mismatch', async () => {
  const { env } = makeEnv();
  const unsigned = await handleRequest(
    new Request(`https://checkout.socialagent.site/ws/live?client_id=${CLIENT_ID}`),
    env,
  );
  assert.equal(unsigned.status, 401);

  const token = await signTestJwt({ client_id: 'another-client' });
  const mismatch = await handleRequest(
    new Request(`https://checkout.socialagent.site/ws/live?client_id=${CLIENT_ID}&token=${token}`),
    env,
  );
  assert.equal(mismatch.status, 403);
  assert.equal((await mismatch.json()).error, 'client_mismatch');
});

test('/internal/store/invoice rejects an unsigned write', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/store/invoice', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: CLIENT_ID, record: invoice('i1') }),
    }),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_signature');
});


