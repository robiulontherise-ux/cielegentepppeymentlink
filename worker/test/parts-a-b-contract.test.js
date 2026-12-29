// Part A & Part B unit tests + frontend/backend contract verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  detectBrandTransitions,
  hasProcessingBrands,
  isBrandFailed,
  isBrandProcessing,
  isBrandSelectable,
  pickReadyBrandId,
  readBrandsCache,
  writeBrandsCache,
} from '../../src/lib/brandSelection.js';
import {
  REVOKED_MESSAGE,
  deriveVisibleInvoiceFields,
  filterInvoicesClientSide,
  isRevokedResponse,
  resolveTeleSalesRoute,
  shouldApplyAccessVersion,
} from '../../src/components/payment-hub/telesalesViewModel.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const repoPath = (...parts) => join(REPO_ROOT, ...parts);

function makeLocalStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// ---------- Part A: Brand Create Animation + Single Shared `brands` State ----------

test('brandSelection cache hydrates and persists per user email', () => {
  const storage = makeLocalStorage();
  const sample = [{ id: 'b-1', name: 'Alpha', status: 'completed' }];
  writeBrandsCache('Owner@Example.com', sample, storage);
  assert.deepEqual(readBrandsCache('owner@example.com', storage), sample);
  assert.deepEqual(readBrandsCache('other@example.com', storage), []);
});

test('processing and failed brands are disabled with clear labels and ready brand auto-syncs', () => {
  const processing = { request_id: 'req-1', id: null, name: 'Nova', status: 'processing' };
  const failed = { request_id: 'req-2', id: null, name: 'Bad', status: 'failed', error: 'Conflict' };
  const ready = { id: 'brand-42', name: 'Alpha', status: 'completed' };

  assert.equal(isBrandProcessing(processing), true);
  assert.equal(isBrandSelectable(processing), false);
  assert.equal(brandOptionLabel(processing), 'Nova (Creating…)');
  assert.equal(brandOptionValue(processing), '');
  assert.equal(brandOptionKey(processing), 'req-1');

  assert.equal(isBrandFailed(failed), true);
  assert.equal(isBrandSelectable(failed), false);
  assert.equal(brandOptionLabel(failed), 'Bad (Failed)');

  assert.equal(isBrandSelectable(ready), true);
  assert.equal(brandOptionLabel(ready), 'Alpha');
  assert.equal(brandOptionValue(ready), 'brand-42');
  assert.equal(hasProcessingBrands([processing, ready]), true);
  assert.equal(hasProcessingBrands([ready, failed]), false);

  assert.equal(pickReadyBrandId([processing, ready], ''), 'brand-42');
  assert.equal(pickReadyBrandId([processing, ready], 'brand-42'), 'brand-42');
  assert.equal(pickReadyBrandId([processing, ready], 'stale-id'), 'brand-42');
});

test('detectBrandTransitions emits completed success and failed error notices', () => {
  const prev = [
    { id: null, request_id: 'r1', name: 'Zen', status: 'processing' },
    { id: null, request_id: 'r2', name: 'Dup', status: 'processing' },
  ];
  const next = [
    { id: 'b-99', request_id: 'r1', name: 'Zen', status: 'completed' },
    { id: null, request_id: 'r2', name: 'Dup', status: 'failed', error: 'Brand name already exists' },
  ];
  const notices = detectBrandTransitions(prev, next);
  assert.ok(notices.some((n) => n.type === 'completed' && n.message === 'Brand created successfully!'));
  assert.ok(notices.some((n) => n.type === 'failed' && /already exists/i.test(n.message)));
});

test('BrandTab.jsx never contains the word "queued" and renders progressive pending steps', () => {
  const brandTab = readFileSync(repoPath('src/components/my-section/BrandTab.jsx'), 'utf8');
  assert.equal(/queued/i.test(brandTab), false, 'BrandTab.jsx must not contain the word "queued"');
  assert.match(brandTab, /Checking your brand name for conflicts/);
  assert.match(brandTab, /Creating your brand/);
  assert.match(brandTab, /Brand created successfully!/);
});

test('no component outside Dashboard.jsx calls myApi.listBrands() or GET /api/brands', () => {
  const files = walkFiles(repoPath('src/components')).filter((f) => /\.(js|jsx|ts|tsx)$/.test(f));
  for (const file of files) {
    const code = stripComments(readFileSync(file, 'utf8'));
    assert.equal(code.includes('listBrands('), false, `Unexpected listBrands() in ${file}`);
    // BrandTab.jsx is allowed to POST/PUT /api/brands, never GET /api/brands.
    if (!file.endsWith('BrandTab.jsx')) {
      assert.equal(code.includes('/api/brands'), false, `Unexpected /api/brands call in ${file}`);
    }
  }
  const dashboard = readFileSync(repoPath('src/pages/Dashboard.jsx'), 'utf8');
  assert.match(dashboard, /\/api\/brands/);
});

// ---------- Part B: TeleSales Self-Service Dashboard + Role Routing ----------

test('resolveTeleSalesRoute isolates manager, telesales, revoked, teacher, and influencer views', () => {
  assert.equal(resolveTeleSalesRoute({ meData: { role: { role: 'super_admin' } } }).view, 'manager');
  assert.equal(
    resolveTeleSalesRoute({ meData: { role: { role: 'sub_admin' }, permissions: ['invoices.view'] } }).view,
    'manager',
  );
  assert.equal(
    resolveTeleSalesRoute({
      meData: { role: null },
      accessResult: { ok: true, data: { access: { granted_by_email: 'o@x.co', member_email: 'o@x.co', status: 'active' } } },
    }).view,
    'manager',
  );
  assert.equal(
    resolveTeleSalesRoute({
      meData: { role: null },
      accessResult: { ok: true, data: { access: { id: 'ts-1', granted_by_email: 'o@x.co', member_email: 'a@x.co', status: 'active' } } },
    }).view,
    'telesales',
  );
  assert.equal(
    resolveTeleSalesRoute({
      meData: { role: null },
      accessResult: { ok: false, status: 403, data: { revoked: true } },
    }).view,
    'revoked',
  );
  assert.equal(resolveTeleSalesRoute({ meData: { role: { role: 'teacher' } } }).view, 'denied');
  assert.equal(resolveTeleSalesRoute({ meData: { role: { role: 'influencer' } } }).view, 'denied');
});

test('telesalesViewModel enforces monotonic access_version, strict backend columns, and revoked detection', () => {
  assert.equal(shouldApplyAccessVersion(3, 2), false);
  assert.equal(shouldApplyAccessVersion(3, 3), true);
  assert.equal(shouldApplyAccessVersion(3, 4), true);

  assert.equal(isRevokedResponse({ status: 403 }), true);
  assert.equal(isRevokedResponse({ status: 200, data: { access: { status: 'revoked' } } }), true);
  assert.equal(isRevokedResponse({ status: 200, data: { revoked: true } }), true);
  assert.equal(isRevokedResponse({ status: 200, data: { access: { status: 'active' } } }), false);
  assert.equal(REVOKED_MESSAGE, 'Your TeleSales access is no longer active.');

  const rows = [
    { id: '1', invoice_number: 'INV-1', amount: 500, status: 'pending', created_at: '2026-12-20T00:00:00Z' },
    { id: '2', invoice_number: 'INV-2', amount: 900, status: 'paid', created_at: '2026-12-25T00:00:00Z' },
  ];
  assert.deepEqual(deriveVisibleInvoiceFields(rows), ['invoice_number', 'amount', 'status', 'created_at']);
  assert.equal(filterInvoicesClientSide(rows, { search: 'INV-2' }).length, 1);
  assert.equal(filterInvoicesClientSide(rows, { statusFilter: 'pending' }).length, 1);
  assert.equal(filterInvoicesClientSide(rows, { dateFilter: '2026-12-25' }).length, 1);
});

test('TeleSalesSelfServiceDashboard matches backend accessClient contract verbatim', () => {
  const selfDash = stripComments(readFileSync(repoPath('src/components/payment-hub/TeleSalesSelfServiceDashboard.jsx'), 'utf8'));
  const accessClient = readFileSync(repoPath('src/components/payment-hub/accessClient.js'), 'utf8');
  assert.match(accessClient, /x-requested-with.*sa-access/i);
  assert.match(accessClient, /\/telesales\/call-logs/);
  assert.match(accessClient, /\/telesales\/invoices/);
  assert.match(accessClient, /\/telesales\/actions/);
  assert.match(selfDash, /REVOKED_MESSAGE|Your TeleSales access is no longer active\./);
  assert.match(selfDash, /useInvoiceLiveSync/);
  assert.match(selfDash, /saveTeleSalesCallLog/);
  assert.equal(selfDash.includes('/api/brands'), false);
});
