// support-report-worker: sharded report storage, `1 invoice = max 1 report`, the
// 3-distinct-invoice auto-pause and the Unpause "remaining lifetime" math.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PAUSE_THRESHOLD,
  DEFAULT_SHARD_MAX_BYTES,
  brandPauseState,
  commitReport,
  emptyReportState,
  listReports,
  normalizeInvoiceId,
  normalizeReportState,
  pauseBrand,
  planReport,
  resolveReport,
  shardNameFor,
  unpauseBrand,
} from '../support-report-worker/src/report-core.js';
import { applyExpiryExtension, normalizeBrandPause, pauseDurationMs } from '../shared/brandPause.js';

const BRAND = 'brand-a';

function submit(state, invoiceId, now = Date.now(), extra = {}) {
  const plan = planReport(state, {
    invoiceId,
    brandUniqueCode: BRAND,
    description: 'Payment was taken but the order was not confirmed.',
    now,
    ...extra,
  });
  return { plan, committed: commitReport(state, plan, { now, ...extra }) };
}

test('500+ small reports stay in report-shard-1 until SQLite databaseSize reaches 8 GB', () => {
  assert.equal(DEFAULT_SHARD_MAX_BYTES, 8 * 1024 * 1024 * 1024);
  let state = emptyReportState();
  let last = null;
  for (let index = 1; index <= 520; index += 1) {
    const { committed } = submit(state, `PL-2026-${index}`, Date.now(), {
      shardBytes: index * 1024,
    });
    assert.equal(committed.ok, true);
    state = committed.state;
    last = committed;
  }
  assert.equal(last.report.shard, shardNameFor(1));
  assert.equal(state.shards.length, 1);
  assert.equal(state.shards[0].name, shardNameFor(1));
  assert.equal(state.shards[0].count, 520);
  assert.equal(state.shards[0].size_bytes, 520 * 1024);
  assert.equal(state.active_shard, shardNameFor(1));

  // Crossing the 8 GB threshold rolls to report-shard-2 while keeping shard 1 readable.
  const rollover = submit(state, 'PL-2026-521', Date.now(), {
    shardBytes: DEFAULT_SHARD_MAX_BYTES,
  });
  assert.equal(rollover.committed.ok, true);
  assert.equal(rollover.committed.report.shard, shardNameFor(1));
  assert.equal(rollover.committed.active_shard, shardNameFor(2));
  assert.equal(rollover.committed.state.shards.length, 2);
  assert.equal(rollover.committed.state.shards[0].size_bytes, DEFAULT_SHARD_MAX_BYTES);
  assert.equal(rollover.committed.state.shards[1].name, shardNameFor(2));
  assert.equal(rollover.committed.state.shards[1].count, 0);
  assert.equal(rollover.committed.state.shards[1].size_bytes, 0);

  const afterRollover = submit(rollover.committed.state, 'PL-2026-522', Date.now(), {
    shardBytes: 2048,
  });
  assert.equal(afterRollover.committed.report.shard, shardNameFor(2));
  assert.equal(afterRollover.committed.state.shards[1].count, 1);
  assert.equal(afterRollover.committed.state.shards[1].size_bytes, 2048);
  assert.equal(listReports(afterRollover.committed.state, { limit: 500 }).length, 500);
  assert.equal(
    afterRollover.committed.state.reports[afterRollover.committed.state.invoice_index['PL-2026-1']].shard,
    shardNameFor(1),
  );
});

test('legacy shard entries without size_bytes remain backwards-compatible', () => {
  const legacy = normalizeReportState({
    version: 1,
    shards: [{ name: 'report-shard-1', count: 500 }, { name: 'report-shard-2', count: 12 }],
    active_shard: 'report-shard-2',
    invoice_index: {},
    reports: {},
    brands: {},
  });
  assert.equal(legacy.shards[0].size_bytes, 0);
  assert.equal(legacy.shards[1].size_bytes, 0);
  assert.equal(legacy.active_shard, 'report-shard-2');

  const next = submit(legacy, 'PL-2026-LEG1', Date.now(), {
    shardMaxBytes: 4096,
    shardBytes: 4096,
  });
  assert.equal(next.committed.report.shard, 'report-shard-2');
  assert.equal(next.committed.active_shard, 'report-shard-3');
  assert.equal(next.committed.state.shards.length, 3);
  assert.equal(next.committed.state.shards[1].count, 13);
});

test('1 invoice_id = max 1 report count (a repeat never adds a brand count)', () => {
  let state = emptyReportState();
  const first = submit(state, 'PL-2026-ABC123');
  state = first.committed.state;
  assert.equal(first.committed.duplicate, false);
  assert.equal(brandPauseState(state, BRAND).count, 1);

  const duplicatePlan = planReport(state, {
    invoiceId: 'PL-2026-ABC123',
    brandUniqueCode: BRAND,
    description: 'reported again',
  });
  assert.equal(duplicatePlan.ok, true);
  assert.equal(duplicatePlan.duplicate, true);
  const duplicateCommit = commitReport(state, duplicatePlan, {});
  assert.equal(duplicateCommit.duplicate, true);
  assert.equal(brandPauseState(duplicateCommit.state, BRAND).count, 1);
  assert.equal(duplicateCommit.state.shards[0].count, 1);
});

test('3 distinct valid invoices auto-pause the brand; Unpause keeps the remaining lifetime', () => {
  const start = Date.parse('2026-12-01T00:00:00.000Z');
  let state = emptyReportState();
  let paused = false;
  for (let index = 1; index <= DEFAULT_PAUSE_THRESHOLD; index += 1) {
    const { committed } = submit(state, `PL-2026-P${index}`, start + index * 1000);
    state = committed.state;
    paused = committed.paused === true;
  }
  assert.equal(paused, true, 'the 3rd distinct invoice pauses the brand');
  const brand = brandPauseState(state, BRAND);
  assert.equal(brand.payment_paused, true);
  assert.equal(brand.count, DEFAULT_PAUSE_THRESHOLD);
  assert.equal(brand.paused_at, new Date(start + 3000).toISOString());

  // A 4th report from an already-reported invoice must NOT extend the pause.
  const duplicate = planReport(state, { invoiceId: 'PL-2026-P1', brandUniqueCode: BRAND });
  assert.equal(duplicate.duplicate, true);

  const pausedAt = Date.parse(brand.paused_at);
  assert.equal(pauseDurationMs({ pausedAt: brand.paused_at, now: pausedAt + 3_600_000 }), 3_600_000);

  const resume = pausedAt + 3_600_000;
  const unpaused = unpauseBrand(state, BRAND, { now: resume });
  assert.equal(unpaused.ok, true);
  assert.equal(unpaused.added_ms, 3_600_000);
  const after = brandPauseState(unpaused.state, BRAND);
  assert.equal(after.payment_paused, false);
  assert.equal(after.expiry_extension_ms, 3_600_000);

  // expires_at += (now - paused_at): the brand keeps its remaining lifetime.
  const expiry = '2027-01-01T00:00:00.000Z';
  assert.equal(
    applyExpiryExtension(expiry, after.expiry_extension_ms),
    new Date(Date.parse(expiry) + 3_600_000).toISOString(),
  );

  // A second pause/unpause adds up instead of resetting.
  const pausedAgain = pauseBrand(unpaused.state, BRAND, { now: resume });
  const unpausedAgain = unpauseBrand(pausedAgain.state, BRAND, { now: resume + 60_000 });
  assert.equal(brandPauseState(unpausedAgain.state, BRAND).expiry_extension_ms, 3_660_000);
});

test('manual Pause / Unpause is idempotent and survives a state round-trip', () => {
  const state = emptyReportState();
  const first = pauseBrand(state, BRAND, { now: Date.parse('2026-12-02T00:00:00.000Z') });
  assert.equal(first.ok, true);
  assert.equal(first.already, false);
  const second = pauseBrand(first.state, BRAND);
  assert.equal(second.already, true);
  const roundTripped = normalizeReportState(JSON.parse(JSON.stringify(first.state)));
  assert.equal(brandPauseState(roundTripped, BRAND).payment_paused, true);
  const unpaused = unpauseBrand(roundTripped, BRAND, { now: Date.parse('2026-12-02T00:10:00.000Z') });
  assert.equal(unpaused.added_ms, 600_000);
  assert.equal(unpauseBrand(unpaused.state, BRAND).already, true);
});

test('invoice id + brand pause KV mirror are validated', () => {
  assert.equal(normalizeInvoiceId('PL-2026-AB12CD34'), 'PL-2026-AB12CD34');
  assert.equal(normalizeInvoiceId('bad id'), '');
  assert.equal(normalizeInvoiceId('<script>'), '');
  const mirror = normalizeBrandPause({ payment_paused: 'yes', distinct_reported_invoices: '4' }, BRAND);
  assert.equal(mirror.payment_paused, false, 'only a strict true pauses a brand');
  assert.equal(mirror.distinct_reported_invoices, 4);
  assert.equal(mirror.brand_unique_code, BRAND);
});

test('resolveReport toggles open -> resolved -> open idempotently', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const first = submit(emptyReportState(), 'PL-2026-RES1', now);
  const reportId = first.committed.report.report_id;
  assert.equal(first.committed.report.status, 'open');

  const resolved = resolveReport(first.committed.state, reportId, {
    now: now + 5000,
    byEmail: 'admin@example.com',
    resolved: true,
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.already, false);
  assert.equal(resolved.report.status, 'resolved');
  assert.equal(resolved.report.resolved_by, 'admin@example.com');
  assert.equal(resolved.report.resolved_at, new Date(now + 5000).toISOString());

  const repeat = resolveReport(resolved.state, reportId, { resolved: true });
  assert.equal(repeat.already, true);

  const reopened = resolveReport(resolved.state, reportId, { resolved: false });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.report.status, 'open');
  assert.equal(reopened.report.resolved_at, '');
  assert.equal(reopened.report.resolved_by, '');
});
