import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeCouponRecord, validateCoupon } from '../shared/coupons.js';
import { integrationState, r2DirectUploadMissingEnv } from '../middle-worker/src/edtech.js';
import { SITE_BUILDER_READ_ROUTES } from '../shared/sectionSite.js';

test('single-post coupon link_id scoping is enforced server-side while global coupons work everywhere', () => {
  const globalCoupon = normalizeCouponRecord({ code: 'GLOBAL10', type: 'percent', value: 10 }, 'GLOBAL10');
  assert.equal(globalCoupon.link_id, '');
  assert.equal(validateCoupon(globalCoupon, { subtotal: 500, linkId: 'post-a' }).ok, true);
  assert.equal(validateCoupon(globalCoupon, { subtotal: 500, linkId: 'post-b' }).ok, true);

  const scoped = normalizeCouponRecord({ code: 'COURSE20', type: 'percent', value: 20, link_id: 'hsc-math-2026' }, 'COURSE20');
  assert.equal(scoped.link_id, 'hsc-math-2026');
  assert.equal(validateCoupon(scoped, { subtotal: 1000, linkId: 'hsc-math-2026' }).ok, true);
  assert.equal(validateCoupon(scoped, { subtotal: 1000, linkId: 'other-product' }).error, 'coupon_wrong_product');
  assert.equal(validateCoupon(scoped, { subtotal: 1000, linkId: '' }).error, 'coupon_wrong_product');
});

test('integrationState honestly reports direct R2 upload capability and missing env secrets', () => {
  const missing = r2DirectUploadMissingEnv({});
  assert.deepEqual(missing, ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']);
  const offState = integrationState({});
  assert.equal(offState.r2.direct_upload_configured, false);
  assert.equal(offState.r2.worker_proxy_max_bytes, 100 * 1024 * 1024);

  const onState = integrationState({
    R2_ACCOUNT_ID: 'acc',
    R2_ACCESS_KEY_ID: 'key',
    R2_SECRET_ACCESS_KEY: 'secret',
    R2_BUCKET_NAME: 'bucket',
  });
  assert.equal(onState.r2.direct_upload_configured, true);
  assert.deepEqual(onState.r2.missing_direct_upload_env, []);
});

test('/nc-admin/media-proxy enforces auth and blocks non-https / private SSRF hosts', async () => {
  const route = SITE_BUILDER_READ_ROUTES.find((r) => r.path === '/nc-admin/media-proxy');
  assert.ok(route, 'media-proxy route must be registered');

  const unauth = await route.handler({ url: new URL('https://app.test/nc-admin/media-proxy?url=https://example.com/a.png'), auth: null });
  assert.equal(unauth.status, 401);

  const httpBlocked = await route.handler({ url: new URL('https://app.test/nc-admin/media-proxy?url=http://example.com/a.png'), auth: { token: 't' } });
  assert.equal(httpBlocked.status, 400);

  const loopbackBlocked = await route.handler({ url: new URL('https://app.test/nc-admin/media-proxy?url=https://127.0.0.1/secret'), auth: { token: 't' } });
  assert.equal(loopbackBlocked.status, 403);

  const metaBlocked = await route.handler({ url: new URL('https://app.test/nc-admin/media-proxy?url=https://169.254.169.254/latest/meta-data'), auth: { token: 't' } });
  assert.equal(metaBlocked.status, 403);
});

test('source invariants: title fallback only, login-gated course checkout, and CORS-clean Crop loader', () => {
  const middle = readFileSync(new URL('../middle-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(middle, /require_login:\s*record\.product_category\s*===\s*'edtech'\s*\|\|\s*Boolean\(record\.course_id\)/);
  assert.match(middle, /authenticity_type:\s*record\.authenticity_type\s*\|\|\s*''/);
  assert.match(middle, /\/api\/nc\/v1\/admin\/edtech\/r2-presign/);

  const template = readFileSync(new URL('../middle-worker/src/clientTemplate.js', import.meta.url), 'utf8');
  assert.match(template, /!hasBodyContent && post\.title \? '<h1>'/);
  assert.match(template, /Sign In to Buy \/ Access Course/);
  assert.match(template, /data-live-local-time/);

  const shaper = readFileSync(new URL('../../src/components/my-site/ShapeShifterUploader.jsx', import.meta.url), 'utf8');
  assert.match(shaper, /mode:\s*'cors'/);
  assert.match(shaper, /\/api\/site\/read\/nc-admin\/media-proxy\?url=/);
  assert.match(shaper, /URL\.createObjectURL/);
});
