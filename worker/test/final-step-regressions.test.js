import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  gradeMcq,
  normalizeExamGroup,
  normalizeMcqQuestion,
  isExamFieldReleased,
} from '../middle-worker/src/exam.js';
import { handleAdminUploadExamPdf, handleExamStart, handleExamSubmit } from '../middle-worker/src/index.js';
import { folderForRecipient, isRoutedRecipient } from '../email-routing-worker/src/inbox-core.js';
import { isAllowedSender, methodForSender } from '../rizon-email-worker/src/core.js';
import { isAllowedEmailSender } from '../billing-worker/src/payment-core.js';
import {
  incrementAdminCouponUsage,
  normalizeBillingSettings,
  readFreeGrantFor,
  revokeFreeGrant,
  saveBillingSettings,
  saveFreeGrant,
  validateAdminCoupon,
  writeAdminCoupon,
} from '../shared/influencerCoupons.js';
import { enablePurchasedServices, sanitizeBillingState, createBillingState } from '../billing-worker/src/pricing-core.js';
import { invoicePage } from '../billing-worker/src/pages.js';

const JWT_SECRET = 'final-step-regression-jwt-secret-32chars!';
const BRAND = '2-000002';
const COURSE = 'course1';
const OWNER_EMAIL = 'teacher@example.com';

async function signJwt(payload, secret = JWT_SECRET) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(sig).toString('base64url')}`;
}

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function makeEnv(extra = {}) {
  return {
    JWT_Secret: JWT_SECRET,
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'on' }),
      [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'active' }),
      [`course:${BRAND}:${COURSE}`]: JSON.stringify({ course_id: COURSE, title: 'Course 1', state: 'active' }),
      [`course_exam:${BRAND}:${COURSE}`]: JSON.stringify({
        course_id: COURSE,
        groups: [{
          id: 'ex1',
          title: 'MCQ Test',
          mode: 'mcq',
          status: 'published',
          duration_mins: 20,
          negative_mark: 0.5,
          questions: [
            { id: 'q1', text: 'Q1', options: ['A', 'B', 'C', 'D'], correct_index: 1, marks: 2, negative: 0 },
            { id: 'q2', text: 'Q2', options: ['A', 'B', 'C', 'D'], correct_index: 2, marks: 2, negative: 0.5 },
          ],
        }],
      }),
    }),
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER_EMAIL,
        client_id: 'c1',
        hostname: 'demo.socialagent.site',
        status: 'active',
      }),
    }),
    ...extra,
  };
}

test('gradeMcq applies exam negativeMark when question omits negative and honors explicit 0 override', () => {
  const questions = [
    { id: 'q1', text: 'Inherit exam neg', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 2 },
    { id: 'q2', text: 'Explicit 0 override', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 2, negative: 0 },
    { id: 'q3', text: 'Blank question', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 2 },
  ];
  const res = gradeMcq(questions, [1, 1, null], { negativeMark: 0.5 });
  assert.equal(res.wrong, 2);
  assert.equal(res.unanswered, 1);
  assert.equal(res.per_question[0].marks_awarded, -0.5);
  assert.equal(res.per_question[1].marks_awarded, 0);
  assert.equal(res.per_question[2].marks_awarded, 0);
  assert.equal(res.total_marks, -0.5);
});

test('handleExamStart hides correct_index from MCQ questions sent to students', async () => {
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const fakeStub = {
    async startSession() {
      return {
        official: true,
        reused: false,
        attempt: { attempt_id: 'a1', status: 'in_progress' },
        time_state: { phase: 'live' },
      };
    },
  };
  const env = makeEnv({
    EXAM_SESSION: {
      idFromName: (name) => name,
      get: () => fakeStub,
    },
  });
  const res = await handleExamStart(new Request('https://nc-middle.socialagent.site/api/nc/v1/exams/start', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${jwt}`,
      'x-brand-code': BRAND,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ course_id: COURSE, exam_id: 'ex1' }),
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.exam.questions.length, 2);
  for (const q of body.exam.questions) {
    assert.equal('correct_index' in q, false);
  }
});

test('generated nocode-client-worker routes lesson-level live links through /account/api/course/:id/live-join', () => {
  const generated = readFileSync(new URL('../nocode-client-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(generated, /\/account\/api\/course\/"\+encodeURIComponent\(COURSE_ID\)\+"\/live-join"\+qs/);
  assert.match(generated, /url\.pathname\.endsWith\('\/live-join'\)/);
});

test('handleAdminUploadExamPdf surfaces R2 put errors with HTTP 502 instead of swallowing them', async () => {
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const env = makeEnv({
    EXAM_FILES: {
      async put() {
        throw new Error('R2 write quota exceeded');
      },
    },
  });
  const form = new FormData();
  form.append('course_id', COURSE);
  form.append('exam_id', 'ex1');
  form.append('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'paper.pdf');

  const res = await handleAdminUploadExamPdf(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/exams/pdf-upload', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${jwt}`,
      'x-brand-code': BRAND,
    },
    body: form,
  }), env);
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.message, /Private R2 upload failed:.*R2 write quota exceeded/);
});

test('report@/info@/support@ inbox stays strictly separate from rizon@ payment sender allowlist', () => {
  // General inbox worker owns report@, info@, support@ (and legacy billing@), NOT rizon@.
  assert.equal(folderForRecipient('report@socialagent.site'), 'report');
  assert.equal(folderForRecipient('info@socialagent.site'), 'info');
  assert.equal(folderForRecipient('support@socialagent.site'), 'support');
  assert.equal(folderForRecipient('rizon@socialagent.site'), '');
  assert.equal(isRoutedRecipient('rizon@socialagent.site'), false);

  // Payment email allowlist currently permits rizon.com and redotpay.com only (blocks @gmail.com).
  assert.equal(isAllowedSender('no-reply@rizon.com'), true);
  assert.equal(isAllowedSender('payments@redotpay.com'), true);
  assert.equal(isAllowedSender('someone@gmail.com'), false);
  assert.equal(methodForSender('no-reply@rizon.com'), 'rizon');
  assert.equal(methodForSender('payments@redotpay.com'), 'redotpay');
  assert.equal(isAllowedEmailSender('no-reply@rizon.com'), true);
  assert.equal(isAllowedEmailSender('payments@redotpay.com'), true);
  assert.equal(isAllowedEmailSender('someone@gmail.com'), false);

  // Verify billing-worker REQUIRE_EMAIL_AUTH setting explicitly.
  const billingToml = readFileSync(new URL('../billing-worker/wrangler.toml', import.meta.url), 'utf8');
  assert.match(billingToml, /REQUIRE_EMAIL_AUTH\s*=\s*"false"/);
});

test('exact admin payment test sender allowlist supports env override and none/off kill switch', () => {
  const adminEmail = '  ROBIULHASAN314169254@Gmail.com  ';
  assert.equal(isAllowedSender(adminEmail), true);
  assert.equal(methodForSender(adminEmail), 'rizon');
  assert.equal(isAllowedEmailSender(adminEmail), true);
  assert.equal(isAllowedSender('other.user@gmail.com'), false);
  assert.equal(isAllowedEmailSender('other.user@gmail.com'), false);
  assert.equal(isAllowedSender('robiulhasan314169254+spoof@gmail.com'), false);
  assert.equal(isAllowedSender('robiulhasan314169254@gmail.com', { ADMIN_PAYMENT_TEST_EMAIL: 'none' }), false);
  assert.equal(isAllowedSender('robiulhasan314169254@gmail.com', { ADMIN_PAYMENT_TEST_EMAIL: 'OFF' }), false);
  assert.equal(isAllowedEmailSender('robiulhasan314169254@gmail.com', { ADMIN_PAYMENT_TEST_EMAIL: 'none' }), false);
  assert.equal(methodForSender('robiulhasan314169254@gmail.com', { ADMIN_PAYMENT_TEST_EMAIL: 'off' }), '');
  // Rizon / RedotPay stay allowed even when test sender is disabled.
  assert.equal(isAllowedSender('receipt@mail.rizon.com', { ADMIN_PAYMENT_TEST_EMAIL: 'none' }), true);
  assert.equal(isAllowedEmailSender('notice@redotpay.com', { ADMIN_PAYMENT_TEST_EMAIL: 'off' }), true);
});

test('admin text coupons (50% 5mo, 100% lifetime, NO QR), free grant (৳0), and separate toggles', async () => {
  const kv = makeKv();
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };

  // Separate toggles fallback to legacy show_coupon_box.
  assert.equal(normalizeBillingSettings({ show_coupon_box: false }).show_influencer_coupons, false);
  assert.equal(normalizeBillingSettings({ show_coupon_box: false }).show_admin_coupons, false);
  await saveBillingSettings(env, { show_influencer_coupons: false, show_admin_coupons: true });
  const savedSettings = JSON.parse(await kv.get('platform:billing-settings'));
  assert.equal(savedSettings.show_influencer_coupons, false);
  assert.equal(savedSettings.show_admin_coupons, true);
  assert.equal(savedSettings.show_coupon_box, true);

  // 50% off for 5 months (NO QR).
  const c1 = await writeAdminCoupon(env, {
    code: 'half5m',
    discount_pct: 50,
    duration_type: 'n_months',
    duration_months: 5,
    status: 'active',
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.coupon.code, 'HALF5M');
  assert.equal('qr' in c1.coupon, false);
  assert.equal('qr_url' in c1.coupon, false);
  const v1 = validateAdminCoupon(c1.coupon, { amount: 1000 });
  assert.equal(v1.valid, true);
  assert.equal(v1.discount_amount, 500);
  assert.equal(v1.payable_amount, 500);

  // 100% off lifetime.
  const c2 = await writeAdminCoupon(env, {
    code: 'FULLLIFE',
    discount_pct: 100,
    duration_type: 'lifetime',
    status: 'active',
  });
  const v2 = validateAdminCoupon(c2.coupon, { amount: 1000 });
  assert.equal(v2.valid, true);
  assert.equal(v2.payable_amount, 0);

  // Idempotent redemption marker prevents double-counting.
  await incrementAdminCouponUsage(env, 'HALF5M', 'INV-100');
  const dup = await incrementAdminCouponUsage(env, 'HALF5M', 'INV-100');
  assert.equal(dup.already, true);
  assert.equal(dup.coupon.used_count, 1);

  // Free grant (৳0 / lifetime) by brand and revoke.
  await saveFreeGrant(env, { target_type: 'brand', target_id: '2-000002', note: 'VIP' });
  const foundGrant = await readFreeGrantFor(env, { brandCode: '2-000002' });
  assert.equal(foundGrant.active, true);
  assert.equal(foundGrant.amount, 0);
  assert.equal(foundGrant.duration_type, 'lifetime');
  const now = Date.now();
  const lifetimeEnabled = enablePurchasedServices(sanitizeBillingState(createBillingState()), {
    invoice_no: 'INV-FREE',
    items: [{ service_id: 'social_bot_base', days: 30 }],
    meta: { free_grant: foundGrant },
  }, now);
  assert.ok(Date.parse(lifetimeEnabled.enabled[0].expires_at) > now + 30000 * 24 * 60 * 60 * 1000);
  await revokeFreeGrant(env, { target_type: 'brand', target_id: '2-000002' });
  assert.equal(await readFreeGrantFor(env, { brandCode: '2-000002' }), null);

  // Invoice page renders text coupon input + Apply button with zero coupon QR codes.
  const html = invoicePage({
    invoice: { invoice_no: 'INV-1', status: 'pending', currency: 'BDT', amount: 500, items: [{ service_id: 'social_bot_base', name: 'Bot', price: 500 }] },
    showCouponBox: true,
    applyCouponUrl: '/api/invoices/INV-1/apply-coupon?sig=a&ts=1',
    payUrl: '/api/invoices/INV-1/pay?sig=a&ts=1',
    cancelUrl: '/api/invoices/INV-1/cancel?sig=a&ts=1',
  });
  assert.match(html, /id="couponCode"/);
  assert.match(html, /id="couponApply"/);
  assert.match(html, /Have a coupon code\?/);
});

test('normalizeMcqQuestion preserves omitted negative as null and honors explicit 0 override', () => {
  const qOmitted = normalizeMcqQuestion({ id: 'q1', text: 'A', options: ['1', '2', '3', '4'], correct_index: 0, marks: 2 });
  const qZero = normalizeMcqQuestion({ id: 'q2', text: 'B', options: ['1', '2', '3', '4'], correct_index: 0, marks: 2, negative: 0 });
  const qCustom = normalizeMcqQuestion({ id: 'q3', text: 'C', options: ['1', '2', '3', '4'], correct_index: 0, marks: 2, negative_marks: 0.25 });
  assert.equal(qOmitted.negative, null);
  assert.equal(qZero.negative, 0);
  assert.equal(qCustom.negative, 0.25);
  const res = gradeMcq([qOmitted, qZero, qCustom], [1, 1, 1], { negativeMark: 0.5 });
  assert.equal(res.per_question[0].marks_awarded, -0.5);
  assert.equal(res.per_question[1].marks_awarded, 0);
  assert.equal(res.per_question[2].marks_awarded, -0.25);
  assert.equal(res.total_marks, -0.75);
});

test('handleExamSubmit strips correct_index and scores when release is delayed', async () => {
  const futureEnd = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const group = normalizeExamGroup({
    id: 'ex-delay',
    title: 'Delayed MCQ',
    mode: 'mcq',
    status: 'published',
    negative_mark: 0.5,
    live_window_end: futureEnd,
    release_answers: 'after_deadline',
    release_scores: 'manual',
    questions: [
      { id: 'q1', text: 'Q1', options: ['A', 'B', 'C', 'D'], correct_index: 2, marks: 2 },
    ],
  });
  assert.equal(isExamFieldReleased(group.release_answers, { liveWindowEnd: futureEnd }), false);
  assert.equal(isExamFieldReleased(group.release_scores, { manualReleased: false }), false);
  assert.equal(isExamFieldReleased(group.release_scores, { manualReleased: true }), true);

  const studentEmail = 'student@example.com';
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: studentEmail,
    email: studentEmail,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const env = makeEnv({
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'on' }),
      [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'active' }),
      [`course:${BRAND}:${COURSE}`]: JSON.stringify({ course_id: COURSE, title: 'Course 1', state: 'active' }),
      [`access:${BRAND}:${studentEmail}:${COURSE}`]: JSON.stringify({ email: studentEmail, status: 'active' }),
      [`course_exam:${BRAND}:${COURSE}`]: JSON.stringify({ course_id: COURSE, groups: [group] }),
    }),
    EXAM_SESSION: {
      idFromName: (name) => name,
      get: () => ({
        async submitMcq() {
          const graded = gradeMcq(group.questions, [1], { negativeMark: group.negative_mark });
          return {
            ok: true,
            grade: graded,
            attempt: { attempt_id: 'att-1', student_id: studentEmail, ...graded, status: 'graded' },
          };
        },
      }),
    },
  });
  const res = await handleExamSubmit(new Request('https://nc-middle.socialagent.site/api/nc/v1/exams/submit', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
    body: JSON.stringify({ course_id: COURSE, exam_id: 'ex-delay', answers: [1] }),
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.answers_released, false);
  assert.equal(body.scores_released, false);
  assert.equal('correct_index' in body.grade.per_question[0], false);
  assert.equal('total_marks' in body.grade, false);
  assert.equal('percent' in body.grade, false);
  assert.equal('correct_index' in body.attempt.per_question[0], false);
});

test('handleExamSubmit surfaces offline R2 put failure as HTTP 502 naming the failed file and refunds Exam Credits', async () => {
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const brandKv = makeKv({
    [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'on' }),
    [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'active' }),
    [`course:${BRAND}:${COURSE}`]: JSON.stringify({ course_id: COURSE, title: 'Course 1', state: 'active' }),
    [`course_exam:${BRAND}:${COURSE}`]: JSON.stringify({
      course_id: COURSE,
      groups: [{ id: 'ex-off', title: 'Offline Exam', mode: 'offline', status: 'published', duration_mins: 30 }],
    }),
    [`edtech_exam_wallet:${BRAND}`]: JSON.stringify({ balance_usd: 1.0, updated_at: new Date().toISOString() }),
  });
  const env = makeEnv({
    BRAND_KV: brandKv,
    EXAM_FILES: {
      async put() { throw new Error('R2 write failed'); },
    },
    EXAM_SESSION: {
      idFromName: (name) => name,
      get: () => ({ async submitOffline() { throw new Error('must not be called'); } }),
    },
  });
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0oAAAAASUVORK5CYII=';
  const res = await handleExamSubmit(new Request('https://nc-middle.socialagent.site/api/nc/v1/exams/submit', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
    body: JSON.stringify({ course_id: COURSE, exam_id: 'ex-off', image_base64: [tinyPng] }),
  }), env);
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'upload_failed');
  assert.equal(body.failed_file, 1);
  assert.match(body.message, /file #1/i);
  assert.ok(body.refunded_usd > 0, 'expected failed upload to refund deducted Exam Credits');
  const walletAfter = JSON.parse(await brandKv.get(`edtech_exam_wallet:${BRAND}`));
  assert.equal(walletAfter.balance_usd, 1.0);
  const ledgerAfter = JSON.parse(await brandKv.get(`edtech_exam_ledger:${BRAND}`));
  assert.equal(ledgerAfter[0].kind, 'offline_refund');
});

test('handleExamSubmit still enforces fail-closed 402 insufficient_exam_credits when Exam Wallet is empty', async () => {
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const env = makeEnv({
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'on' }),
      [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'active' }),
      [`course:${BRAND}:${COURSE}`]: JSON.stringify({ course_id: COURSE, title: 'Course 1', state: 'active' }),
      [`course_exam:${BRAND}:${COURSE}`]: JSON.stringify({
        course_id: COURSE,
        groups: [{ id: 'ex-off', title: 'Offline Exam', mode: 'offline', status: 'published', duration_mins: 30 }],
      }),
    }),
    EXAM_FILES: { async put() { throw new Error('must not be called without balance'); } },
    EXAM_SESSION: { idFromName: (name) => name, get: () => ({ async submitOffline() { throw new Error('must not be called'); } }) },
  });
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0oAAAAASUVORK5CYII=';
  const res = await handleExamSubmit(new Request('https://nc-middle.socialagent.site/api/nc/v1/exams/submit', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND, 'content-type': 'application/json' },
    body: JSON.stringify({ course_id: COURSE, exam_id: 'ex-off', image_base64: [tinyPng] }),
  }), env);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, 'insufficient_exam_credits');
});

test('clientTemplate routes lesson-level live links through live-join instead of raw join_url', () => {
  const tpl = readFileSync(new URL('../middle-worker/src/clientTemplate.js', import.meta.url), 'utf8');
  assert.match(tpl, /\/account\/api\/course\/' \+ courseIdEnc \+ '\/live-join\?live_id='/);
  assert.doesNotMatch(tpl, /href="' \+ escHtml\(safeUrl\(lesson\.live\.join_url\)\)/);
});
