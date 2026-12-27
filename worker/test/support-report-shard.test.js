// support-report-worker: sharded report storage, `1 invoice = max 1 report`, the
// 3-distinct-invoice auto-pause and the Unpause "remaining lifetime" math.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PAUSE_THRESHOLD,
  DEFAULT_SHARD_LIMIT,
  brandPauseState,
  commitReport,
  emptyReportState,
  listReports,
  normalizeInvoiceId,
  normalizeReportState,
  pauseBrand,
  planReport,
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

test('report shard rolls report-shard-1 -> report-shard-2 after 500 reports', () => {
  let state = emptyReportState();
  let last = null;
  for (let index = 1; index <= DEFAULT_SHARD_LIMIT + 1; index += 1) {
    const { committed } = submit(state, `PL-2026-${index}`);
    assert.equal(committed.ok, true);
    state = committed.state;
    last = committed;
  }
  // The 501st report is the first row of shard 2; shard 1 keeps exactly 500 rows.
  assert.equal(last.report.shard, shardNameFor(2));
  assert.equal(state.shards.length, 2);
  assert.equal(state.shards[0].name, shardNameFor(1));
  assert.equal(state.shards[0].count, DEFAULT_SHARD_LIMIT);
  assert.equal(state.active_shard, shardNameFor(2));
  assert.equal(state.shards[1].count, 1);
  // Old shard stays readable: the summary of report #1 still points at shard 1.
  assert.equal(listReports(state, { limit: 500 }).at(-1).shard, shardNameFor(1));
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
