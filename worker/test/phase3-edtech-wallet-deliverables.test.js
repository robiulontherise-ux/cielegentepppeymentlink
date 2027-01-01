import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_EXAM_RATES,
  chargeOnlineMcqCreation,
  chargeOfflineSubmission,
  countSubmissionPages,
  creditExamWallet,
  parsePdfPageCount,
  readExamWalletState,
  sanitizeCourseDeliverables,
  issueCourseTelegramInvite,
} from '../shared/edtechBilling.js';
import {
  handleAccountCourseDeliverableFile,
  handleAccountCourseTelegram,
} from '../middle-worker/src/index.js';

function makeKv() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    _dump() {
      return store;
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    NC_POOL_STATE_KV: makeKv(),
    TELEGRAM_GROUP_BOT_TOKEN: 'bot-secret-token-never-expose',
    ...overrides,
  };
}

function makeSyntheticPdf(pageCount) {
  const pages = [];
  for (let i = 0; i < pageCount; i += 1) {
    pages.push(`${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n`);
  }
  const text = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [] >>\nendobj\n${pages.join('')}%%EOF\n`;
  return new TextEncoder().encode(text);
}

test('Online MCQ monthly quota: first 10 free, edits free, #11 requires $1.00 prepaid balance', async () => {
  const env = makeEnv();
  const brand = 'brand1';
  const now = Date.UTC(2027, 0, 15, 12, 0, 0);

  for (let i = 1; i <= 10; i += 1) {
    const res = await chargeOnlineMcqCreation(env, { brandCode: brand, courseId: 'c1', examId: `mcq-${i}`, now });
    assert.equal(res.ok, true);
    assert.equal(res.charged, false);
    assert.equal(res.free_used, i);
  }

  // Editing an existing exam must NOT charge.
  const editRes = await chargeOnlineMcqCreation(env, { brandCode: brand, courseId: 'c1', examId: 'mcq-5', isUpdate: true, now });
  assert.equal(editRes.ok, true);
  assert.equal(editRes.charged, false);

  // Re-saving same exam id without isUpdate is also idempotent.
  const dupRes = await chargeOnlineMcqCreation(env, { brandCode: brand, courseId: 'c1', examId: 'mcq-1', now });
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.charged, false);

  // Exam #11 fails closed with HTTP 402 when wallet balance is $0.
  const blocked = await chargeOnlineMcqCreation(env, { brandCode: brand, courseId: 'c1', examId: 'mcq-11', now });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.http_status, 402);
  assert.equal(blocked.error, 'exam_quota_exceeded_topup_required');
  assert.equal(blocked.required_usd, DEFAULT_EXAM_RATES.mcqExtraExamUsd);
  assert.equal(blocked.balance_usd, 0);

  // Top up wallet with $2.50 -> exam #11 succeeds and deducts $1.00 atomically.
  const topup = await creditExamWallet(env, { brandCode: brand, amountUsd: 2.5, note: 'Test topup', reference: 'INV-1' });
  assert.equal(topup.ok, true);
  assert.equal(topup.balance_usd, 2.5);

  const paid = await chargeOnlineMcqCreation(env, { brandCode: brand, courseId: 'c1', examId: 'mcq-11', now });
  assert.equal(paid.ok, true);
  assert.equal(paid.charged, true);
  assert.equal(paid.amount_usd, 1.0);
  assert.equal(paid.balance_usd, 1.5);

  const state = await readExamWalletState(env, brand, now);
  assert.equal(state.free_used, 11);
  assert.equal(state.free_remaining, 0);
  assert.equal(state.balance_usd, 1.5);
  assert.ok(state.ledger.length >= 2);
});

test('PDF/image page counting parses real multi-page PDFs and rejects malformed files', () => {
  const pdf5 = makeSyntheticPdf(5);
  const parsedPdf = parsePdfPageCount(pdf5);
  assert.equal(parsedPdf.ok, true);
  assert.equal(parsedPdf.pages, 5);

  const count = countSubmissionPages([
    { contentType: 'image/jpeg', bytes: new Uint8Array(128).fill(1) },
    { contentType: 'application/pdf', bytes: pdf5 },
  ]);
  assert.equal(count.ok, true);
  assert.equal(count.pages, 6);

  const malformed = countSubmissionPages([
    { contentType: 'application/pdf', bytes: new TextEncoder().encode('not-a-pdf-at-all-just-garbage-bytes-0123456789') },
  ]);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.http_status, 400);
});

test('Offline OMR ($0.02/pg) & CQ ($0.05/pg) fail closed with HTTP 402 and log ledger entries when funded', async () => {
  const env = makeEnv();
  const brand = 'brand2';
  const now = Date.UTC(2027, 0, 15, 12, 0, 0);

  // Insufficient balance -> 402 with pages, rate, required, balance
  const failOmr = await chargeOfflineSubmission(env, {
    brandCode: brand,
    courseId: 'c1',
    examId: 'omr-1',
    examType: 'offline_omr',
    pages: 4,
    studentId: 's@example.com',
    now,
  });
  assert.equal(failOmr.ok, false);
  assert.equal(failOmr.http_status, 402);
  assert.equal(failOmr.error, 'insufficient_exam_credits');
  assert.equal(failOmr.pages, 4);
  assert.equal(failOmr.rate, 0.02);
  assert.equal(failOmr.required, 0.08);
  assert.equal(failOmr.balance, 0);

  // Credit $1.00 and verify OMR + CQ deductions
  await creditExamWallet(env, { brandCode: brand, amountUsd: 1.0, reference: 'INV-2' });

  const okOmr = await chargeOfflineSubmission(env, {
    brandCode: brand,
    courseId: 'c1',
    examId: 'omr-1',
    examType: 'offline_omr',
    pages: 4,
    studentId: 's@example.com',
    now,
  });
  assert.equal(okOmr.ok, true);
  assert.equal(okOmr.charged_usd, 0.08);
  assert.equal(okOmr.balance_usd, 0.92);

  const okCq = await chargeOfflineSubmission(env, {
    brandCode: brand,
    courseId: 'c1',
    examId: 'cq-1',
    examType: 'offline_cq',
    pages: 6,
    studentId: 's@example.com',
    now,
  });
  assert.equal(okCq.ok, true);
  assert.equal(okCq.charged_usd, 0.3);
  assert.equal(okCq.balance_usd, 0.62);

  const wallet = await readExamWalletState(env, brand, now);
  assert.equal(wallet.balance_usd, 0.62);
  assert.equal(wallet.ledger[0].kind, 'offline_cq_eval');
  assert.equal(wallet.ledger[1].kind, 'offline_omr_eval');
});

test('Course Access Deliverables allows optional empty save and rejects unsafe URLs strictly', () => {
  const empty = sanitizeCourseDeliverables({}, null, { strict: true });
  assert.equal(empty.ok, true);
  assert.equal(empty.deliverables.telegram_group_id, '');
  assert.deepEqual(empty.deliverables.study_files, []);
  assert.deepEqual(empty.deliverables.resource_links, []);

  for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'http://insecure.example.com/file']) {
    const res = sanitizeCourseDeliverables({ resource_links: [{ label: 'Bad', url: badUrl }] }, null, { strict: true });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid_resource_url');
  }

  const good = sanitizeCourseDeliverables({
    telegram_group_id: '-1001234567890',
    study_files: [{ label: 'Notes PDF', key: 'brand1/c1/deliverables/notes.pdf', url: '' }],
    resource_links: [{ label: 'Formula Sheet', url: 'https://example.com/formula.pdf' }],
  }, null, { strict: true });
  assert.equal(good.ok, true);
  assert.equal(good.deliverables.telegram_group_id, '-1001234567890');
  assert.equal(good.deliverables.study_files.length, 1);
  assert.equal(good.deliverables.resource_links.length, 1);
});

test('Idempotent 1-use Telegram invite passes member_limit: 1 and caches per (student, course)', async () => {
  const env = makeEnv();
  let calls = 0;
  let lastBody = null;
  let lastUrl = '';

  const fakeFetch = async (url, init) => {
    calls += 1;
    lastUrl = url;
    lastBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      ok: true,
      result: { invite_link: `https://t.me/+oneTimeInvite${calls}` },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const first = await issueCourseTelegramInvite(env, {
    brandCode: 'brand1',
    courseId: 'c1',
    studentId: 'student@example.com',
    chatId: '-100999888777',
    fetchImpl: fakeFetch,
  });
  assert.equal(first.ok, true);
  assert.equal(first.member_limit, 1);
  assert.equal(first.reused, false);
  assert.equal(lastBody.member_limit, 1);
  assert.equal(lastBody.chat_id, '-100999888777');
  assert.ok(lastUrl.includes('/createChatInviteLink'));
  assert.equal(JSON.stringify(first).includes('bot-secret-token'), false);

  // Repeat call for same (student, course) reuses cached invite without calling Bot API again.
  const second = await issueCourseTelegramInvite(env, {
    brandCode: 'brand1',
    courseId: 'c1',
    studentId: 'student@example.com',
    chatId: '-100999888777',
    fetchImpl: fakeFetch,
  });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.invite_link, first.invite_link);
  assert.equal(calls, 1);
});

test('Unauthenticated requests to Telegram invite and deliverable file endpoints fail closed with 401', async () => {
  const env = makeEnv();
  const req1 = new Request('https://example.com/api/nc/v1/account/course/c1/telegram', {
    method: 'POST',
    headers: { 'x-brand-code': 'brand1' },
  });
  const res1 = await handleAccountCourseTelegram(req1, env, 'c1');
  assert.equal(res1.status, 401);

  const req2 = new Request('https://example.com/api/nc/v1/account/course/c1/deliverable-file?key=brand1/c1/deliverables/notes.pdf', {
    method: 'GET',
    headers: { 'x-brand-code': 'brand1' },
  });
  const res2 = await handleAccountCourseDeliverableFile(req2, env, 'c1', new URL(req2.url));
  assert.equal(res2.status, 401);
});

test('No hardcoded book-solution or BUET demo category presets remain in EdTech UI or clientTemplate', () => {
  const files = [
    new URL('../../src/mysite/components/EdTechCoursesPanel.tsx', import.meta.url),
    new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url),
    new URL('../middle-worker/src/clientTemplate.js', import.meta.url),
  ];
  const forbidden = [
    'BUET Admission Math Solution Guide 2026',
    'e.g. BUET Math Solutions',
    'HSC Physics Batch 2026',
    'HSC / Class 12',
    'e.g. buet-math',
  ];
  for (const fileUrl of files) {
    const content = fs.readFileSync(fileUrl, 'utf8');
    for (const phrase of forbidden) {
      assert.equal(content.includes(phrase), false, `Found forbidden preset "${phrase}" in ${fileUrl.pathname}`);
    }
  }
});
