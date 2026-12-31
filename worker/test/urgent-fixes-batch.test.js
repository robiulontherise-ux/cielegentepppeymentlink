import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SITE_PAYMENT_REQUIRED_MESSAGE,
  buildRealtimeKitRoomRequest,
  checkSitePaymentGate,
  formatRealtimeKitError,
} from '../middle-worker/src/edtech.js';
import {
  canAccessOfflineExamPdf,
  sessionTimeState,
} from '../middle-worker/src/exam.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('RealtimeKit request trims quotes/whitespace and strips duplicate Bearer prefix', () => {
  const req = buildRealtimeKitRoomRequest({
    accountId: ' "acc_12345" ',
    appId: " 'app_67890' ",
    token: ' "Bearer secret_tok_abc123" ',
    title: 'Physics Live Class #1',
  });
  assert.equal(req.ok, true);
  assert.equal(
    req.url,
    'https://api.cloudflare.com/client/v4/accounts/acc_12345/realtime/kit/app_67890/meetings',
  );
  assert.equal(req.headers.authorization, 'Bearer secret_tok_abc123');
  assert.equal(req.body.title, 'Physics Live Class #1');
});

test('formatRealtimeKitError returns safe upstream diagnostics without leaking tokens', () => {
  const err401 = formatRealtimeKitError({
    status: 401,
    data: { errors: [{ code: 10000, message: 'Authentication error' }] },
  });
  assert.equal(err401.code, 'realtimekit_auth_failed');
  assert.equal(err401.upstream_status, 401);
  assert.equal(err401.upstream_code, '10000');
  assert.match(err401.message, /realtimekit_auth_failed: HTTP 401 code 10000/);

  const err403 = formatRealtimeKitError({
    status: 403,
    data: { errors: [{ code: 9109, message: 'Forbidden' }] },
  });
  assert.equal(err403.code, 'realtimekit_forbidden');
  assert.match(err403.message, /realtimekit_forbidden: HTTP 403 code 9109/);
});

test('Offline PDF exam enforces server-side start lock and auto-hide timeout', () => {
  const startedAt = 1_700_000_000_000;
  const durationMins = 30;
  const graceMins = 10;
  const session = {
    started_at: startedAt,
    deadline_at: startedAt + durationMins * 60_000,
    grace_deadline_at: startedAt + (durationMins + graceMins) * 60_000,
  };

  // Not started yet -> 403
  const beforeStart = canAccessOfflineExamPdf(null, startedAt);
  assert.equal(beforeStart.allowed, false);
  assert.equal(beforeStart.status, 403);
  assert.equal(beforeStart.code, 'exam_not_started');

  // Inside live exam window -> allowed & timestamps returned
  const during = canAccessOfflineExamPdf(session, startedAt + 60_000);
  assert.equal(during.allowed, true);
  assert.equal(during.time_state.phase, 'live');
  assert.equal(during.time_state.started_at, startedAt);
  assert.equal(during.time_state.deadline_at, session.deadline_at);
  assert.equal(during.time_state.grace_deadline_at, session.grace_deadline_at);

  // Exact timeout -> blocked (grace phase starts for answer uploads only)
  const atTimeout = canAccessOfflineExamPdf(session, session.deadline_at);
  assert.equal(atTimeout.allowed, false);
  assert.equal(atTimeout.status, 403);
  assert.equal(atTimeout.code, 'exam_time_up');
  assert.equal(atTimeout.time_state.phase, 'grace');

  // After grace window -> blocked (expired)
  const afterGrace = canAccessOfflineExamPdf(session, session.grace_deadline_at + 1);
  assert.equal(afterGrace.allowed, false);
  assert.equal(afterGrace.status, 403);
  assert.equal(afterGrace.code, 'exam_time_up');
  assert.equal(afterGrace.time_state.phase, 'expired');

  const ts = sessionTimeState(session, startedAt + 120_000);
  assert.equal(ts.deadline_at, session.deadline_at);
  assert.equal(ts.grace_deadline_at, session.grace_deadline_at);
});

test('site_payment gate blocks website-only accounts while leaving legacy clients unaffected', () => {
  const now = 1_800_000_000_000;
  const future = new Date(now + 86_400_000).toISOString();
  const past = new Date(now - 86_400_000).toISOString();

  // Legacy / empty accounts stay allowed
  assert.equal(checkSitePaymentGate(null, now).allowed, true);
  assert.equal(checkSitePaymentGate({}, now).allowed, true);
  assert.equal(checkSitePaymentGate({ services: {} }, now).allowed, true);

  // Active site_payment -> allowed
  assert.equal(
    checkSitePaymentGate({ services: { nocode_website: { status: 'on', expires_at: future }, site_payment: { status: 'on', expires_at: future } } }, now).allowed,
    true,
  );

  // Website-only (nocode_website on, no site_payment) -> blocked
  const webOnly = checkSitePaymentGate({ services: { nocode_website: { status: 'on', expires_at: future } } }, now);
  assert.equal(webOnly.allowed, false);
  assert.equal(webOnly.code, 'site_payment_required');
  assert.equal(webOnly.message, SITE_PAYMENT_REQUIRED_MESSAGE);

  // Expired site_payment -> blocked
  const expiredPay = checkSitePaymentGate({ services: { site_payment: { status: 'on', expires_at: past } } }, now);
  assert.equal(expiredPay.allowed, false);
  assert.equal(expiredPay.code, 'site_payment_required');
  assert.equal(expiredPay.message, SITE_PAYMENT_REQUIRED_MESSAGE);
});

test('Wave animation keyframe is synced across CSS, mediaUtils, and clientTemplate', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/tailwind.css'), 'utf8');
  const mediaUtils = fs.readFileSync(path.join(ROOT, 'src/mysite/lib/mediaUtils.ts'), 'utf8');
  const clientTpl = fs.readFileSync(path.join(ROOT, 'worker/middle-worker/src/clientTemplate.js'), 'utf8');

  assert.match(css, /@keyframes\s+sa-wave-kf/);
  assert.match(css, /\.sa-anim-wave/);
  assert.match(css, /prefers-reduced-motion[\s\S]*\.sa-anim-wave/);

  assert.match(mediaUtils, /id:\s*'wave'[\s\S]*className:\s*'sa-anim-wave'/);

  assert.match(clientTpl, /@keyframes\s+sa-wave-kf/);
  assert.match(clientTpl, /\.sa-anim-wave/);
  assert.match(clientTpl, /prefers-reduced-motion[\s\S]*\.sa-anim-wave/);
});

test('ServerSideTrackingSettings removes per-platform day buttons and shows unified monthly quota note', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/my-site/ServerSideTrackingSettings.tsx'), 'utf8');
  assert.doesNotMatch(src, /handleExtendDuration/);
  assert.doesNotMatch(src, /Add Days:/);
  assert.match(src, /100K events \/ 30 days/);
  assert.match(src, /Social CAPI/);
});
