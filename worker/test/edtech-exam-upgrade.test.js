import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyOfflineNegativeMarking,
  buildAnalytics,
  buildAnswerSheetJson,
  buildCourseLeaderboard,
  buildExamEvalJob,
  computeNegativePenalty,
  gradeMcq,
  normalizeExamGroup,
  parseVisionEvaluation,
  safeStudentDisplayName,
  sanitizeLeaderboardForStudent,
  visionEvalPrompt,
} from '../middle-worker/src/exam.js';
import {
  handleAccountResults,
  handleAdminUploadExamPdf,
  handleExamLeaderboard,
  handleExamResult,
} from '../middle-worker/src/index.js';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';

const JWT_SECRET = 'edtech-exam-upgrade-jwt-secret-32chars!';
const BRAND = '2-000099';
const COURSE = 'physics-hsc';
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

function makeEnv(extra = {}, kvSeed = {}) {
  return {
    JWT_Secret: JWT_SECRET,
    BRAND_KV: makeKv({
      [`brand:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'on' }),
      [`site:${BRAND}`]: JSON.stringify({ brand_unique_code: BRAND, owner_email: OWNER_EMAIL, client_id: 'c1', status: 'active' }),
      [`course:${BRAND}:${COURSE}`]: JSON.stringify({
        course_id: COURSE,
        title: 'HSC Physics',
        state: 'active',
        subjects: [
          { id: 'motion', name: 'Motion' },
          { id: 'optics', name: 'Optics' },
        ],
      }),
      ...kvSeed,
    }),
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER_EMAIL,
        client_id: 'c1',
        hostname: 'academy.socialagent.site',
        status: 'active',
      }),
    }),
    ...extra,
  };
}

test('negative marking: per_wrong and per_n_wrong deterministic math, explicit 0 override, and no -0', () => {
  assert.equal(computeNegativePenalty({ wrongCount: 5, rule: 'per_wrong', negativeMark: 0.25, examType: 'online_mcq' }), 1.25);
  assert.equal(computeNegativePenalty({ wrongCount: 5, rule: 'per_n_wrong', wrongCountStep: 3, penaltyMarks: 1, examType: 'online_mcq' }), 1);
  assert.equal(computeNegativePenalty({ wrongCount: 6, rule: 'per_n_wrong', wrongCountStep: 3, penaltyMarks: 1, examType: 'offline_omr' }), 2);
  assert.equal(computeNegativePenalty({ wrongCount: 10, rule: 'per_wrong', negativeMark: 1, examType: 'offline_cq' }), 0);

  const questions = [
    { id: 'q1', text: 'Q1', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1, negative: null },
    { id: 'q2', text: 'Q2', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1, negative: 0 },
    { id: 'q3', text: 'Q3', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1, negative: null },
  ];
  const g1 = gradeMcq(questions, [1, 1, null], {
    negativeEnabled: true,
    negativeRule: 'per_wrong',
    negativeMark: 0.5,
  });
  assert.equal(g1.correct_count, 0);
  assert.equal(g1.wrong_count, 2);
  assert.equal(g1.skipped_count, 1);
  assert.equal(g1.negative_deducted, 0.5);
  assert.equal(g1.total_marks, -0.5);
  assert.equal(Object.is(g1.per_question[1].negative_applied, -0), false);
  assert.equal(g1.per_question[1].negative_applied, 0);

  const g2 = gradeMcq(
    [
      { id: 'q1', text: 'Q1', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1 },
      { id: 'q2', text: 'Q2', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1 },
      { id: 'q3', text: 'Q3', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1 },
      { id: 'q4', text: 'Q4', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1 },
      { id: 'q5', text: 'Q5', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 1 },
    ],
    [0, 1, 1, 1, 1],
    {
      negativeEnabled: true,
      negativeRule: 'per_n_wrong',
      negativeWrongCount: 2,
      negativePenaltyMarks: 0.5,
    },
  );
  // 1 right, 4 wrong -> floor(4 / 2) * 0.5 = 1 deducted -> 0 (never -0)
  assert.equal(g2.negative_deducted, 1);
  assert.equal(Object.is(g2.total_marks, -0), false);
  assert.equal(g2.total_marks, 0);
});

test('offline_omr applies deterministic negative penalty while offline_cq forces negative OFF', () => {
  const cqGroup = normalizeExamGroup({
    id: 'cq-1',
    title: 'CQ Written',
    exam_type: 'offline_cq',
    negative_enabled: true,
    negative_rule: 'per_wrong',
    negative_mark: 0.5,
    negative_wrong_count: 3,
    negative_penalty_marks: 1,
    question_pdf_name: 'cq-q.pdf',
    ideal_answer_key: 'exam_pdfs/ideal.pdf',
    ideal_answer_name: 'cq-ideal.pdf',
  });
  assert.equal(cqGroup.mode, 'offline');
  assert.equal(cqGroup.exam_type, 'offline_cq');
  assert.equal(cqGroup.negative_enabled, false);
  assert.equal(cqGroup.negative_rule, 'none');
  assert.equal(cqGroup.negative_mark, 0);
  assert.equal(cqGroup.negative_penalty_marks, 0);
  assert.equal(cqGroup.question_pdf_name, 'cq-q.pdf');
  assert.equal(cqGroup.ideal_answer_key, 'exam_pdfs/ideal.pdf');
  assert.equal(cqGroup.ideal_answer_name, 'cq-ideal.pdf');

  const cqResult = applyOfflineNegativeMarking(
    { total_marks: 18, max_marks: 25, correct_count: 2, wrong_count: 3, skipped_count: 0, per_question: [] },
    { examType: 'offline_cq', maxMarks: 25, negativeEnabled: true, negativeRule: 'per_wrong', negativeMark: 1 },
  );
  assert.equal(cqResult.negative_deducted, 0);
  assert.equal(cqResult.total_marks, 18);

  const omrResult = applyOfflineNegativeMarking(
    {
      total_marks: 12,
      max_marks: 20,
      correct_count: 12,
      wrong_count: 7,
      skipped_count: 1,
      per_question: [
        { number: 1, status: 'correct', marks_awarded: 1, max_marks: 1 },
        { number: 2, status: 'wrong', marks_awarded: 0, max_marks: 1 },
      ],
    },
    {
      examType: 'offline_omr',
      maxMarks: 20,
      negativeEnabled: true,
      negativeRule: 'per_n_wrong',
      negativeWrongCount: 3,
      negativePenaltyMarks: 1,
    },
  );
  assert.equal(omrResult.negative_deducted, 2);
  assert.equal(omrResult.total_marks, 10);

  const cqJob = buildExamEvalJob({
    brand: BRAND,
    courseId: COURSE,
    examId: 'cq-1',
    examType: 'offline_cq',
    negativeEnabled: true,
    negativeRule: 'per_wrong',
    negativeMark: 0.5,
  });
  assert.equal(cqJob.negative_enabled, false);
  assert.equal(cqJob.negative_rule, 'none');
  assert.equal(cqJob.negative_mark, 0);

  assert.match(visionEvalPrompt({ examType: 'offline_omr', hasIdealAnswerPdf: true }), /STRICT JSON/);
  assert.match(visionEvalPrompt({ examType: 'offline_omr', hasIdealAnswerPdf: true }), /Do NOT calculate negative penalties/);
});

test('handleAdminUploadExamPdf stores question and ideal_answer PDFs tagged with exam_type and keeps 502 on R2 failure', async () => {
  const jwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const stored = [];
  const env = makeEnv({
    EXAM_FILES: {
      async put(key, _buf, opts) { stored.push({ key, opts }); },
    },
  });

  const qForm = new FormData();
  qForm.append('course_id', COURSE);
  qForm.append('exam_id', 'omr1');
  qForm.append('doc_type', 'question');
  qForm.append('exam_type', 'offline_omr');
  qForm.append('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'omr-q.pdf');
  const qRes = await handleAdminUploadExamPdf(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/exams/pdf-upload', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND },
    body: qForm,
  }), env);
  assert.equal(qRes.status, 201);
  const qBody = await qRes.json();
  assert.equal(qBody.doc_type, 'question');
  assert.equal(qBody.exam_type, 'offline_omr');
  assert.match(qBody.pdf_key, /question-/);

  const aForm = new FormData();
  aForm.append('course_id', COURSE);
  aForm.append('exam_id', 'omr1');
  aForm.append('doc_type', 'ideal_answer');
  aForm.append('exam_type', 'offline_omr');
  aForm.append('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'omr-ideal.pdf');
  const aRes = await handleAdminUploadExamPdf(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/exams/pdf-upload', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND },
    body: aForm,
  }), env);
  assert.equal(aRes.status, 201);
  const aBody = await aRes.json();
  assert.equal(aBody.doc_type, 'ideal_answer');
  assert.equal(aBody.exam_type, 'offline_omr');
  assert.match(aBody.ideal_answer_key, /ideal-answer-/);
  assert.equal(stored.length, 2);
  assert.equal(stored[1].opts.customMetadata.doc_type, 'ideal_answer');
  assert.equal(stored[1].opts.customMetadata.exam_type, 'offline_omr');

  const failEnv = makeEnv({
    EXAM_FILES: { async put() { throw new Error('boom'); } },
  });
  const failForm = new FormData();
  failForm.append('course_id', COURSE);
  failForm.append('exam_id', 'omr1');
  failForm.append('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'q.pdf');
  const failRes = await handleAdminUploadExamPdf(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/exams/pdf-upload', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'x-brand-code': BRAND },
    body: failForm,
  }), failEnv);
  assert.equal(failRes.status, 502);
  assert.match((await failRes.json()).message, /Private R2 upload failed:/);
});

test('answer sheet JSON strips HTML tags and strictly gates released vs hidden scores/answers', () => {
  const parsed = parseVisionEvaluation(
    '```json\n{"total_marks":10,"correct_count":1,"wrong_count":1,"per_question":[{"number":1,"question":"<b>Q1</b><script>alert(1)</script>","status":"wrong","student_answer":"<img src=x onerror=1>A","ideal_answer":"B","marks":0,"max_marks":5,"feedback":"<i>Check formula</i>"}],"explanation":"<script>x</script>Done"}\n```',
    { maxMarks: 20 },
  );
  assert.equal(parsed.ok, true);
  assert.doesNotMatch(parsed.per_question[0].question, /<script|<b>/);
  assert.doesNotMatch(parsed.per_question[0].student_answer, /<img/);
  assert.doesNotMatch(parsed.explanation, /<script/);

  const hidden = buildAnswerSheetJson({
    exam: { title: 'Test', exam_type: 'online_mcq', max_marks: 10 },
    attempt: { status: 'submitted', total_marks: 8, max_marks: 10, per_question: parsed.per_question },
    answersReleased: false,
    scoresReleased: false,
  });
  assert.equal(hidden.summary.total_marks, null);
  assert.equal(hidden.summary.percentage, null);
  assert.equal(hidden.summary.explanation, '');
  assert.equal(hidden.items[0].status, 'hidden');
  assert.equal(hidden.items[0].ideal_answer, '');
  assert.equal(hidden.items[0].mistake_note, '');
});

test('privacy-safe display names, leaderboard aggregation, and analytics summaries never leak private IDs/emails/phones', () => {
  assert.equal(safeStudentDisplayName('alice.smith@example.com'), 'al***');
  assert.equal(safeStudentDisplayName('+8801712345678'), 'Student');
  assert.equal(safeStudentDisplayName('Rahim Uddin'), 'Rahim U.');

  const attempts = [
    { exam_id: 'e1', subject_id: 'motion', student_id: 'alice@example.com', student_name: 'Alice Rahman', official: true, status: 'submitted', total_marks: 9, max_marks: 10, negative_deducted: 0.5, submitted_at: '2026-12-01T10:00:00Z' },
    { exam_id: 'e2', subject_id: 'optics', student_id: 'alice@example.com', student_name: 'Alice Rahman', official: true, status: 'evaluated', total_marks: 16, max_marks: 20, negative_deducted: 0, submitted_at: '2026-12-02T10:00:00Z' },
    { exam_id: 'e1', subject_id: 'motion', student_id: 'bob@example.com', student_name: '01711223344', official: true, status: 'submitted', total_marks: 5, max_marks: 10, negative_deducted: 1, submitted_at: '2026-12-01T11:00:00Z' },
    { exam_id: 'e1', subject_id: 'motion', student_id: 'bob@example.com', student_name: '01711223344', official: false, status: 'submitted', total_marks: 10, max_marks: 10, negative_deducted: 0, submitted_at: '2026-12-01T12:00:00Z' },
  ];

  const courseLb = buildCourseLeaderboard(attempts, { viewerId: 'bob@example.com' });
  assert.equal(courseLb.total, 2);
  assert.equal(courseLb.leaderboard[0].display_name, 'Alice R.');
  assert.equal(courseLb.leaderboard[0].is_me, false);
  assert.equal(courseLb.leaderboard[1].display_name, 'Student');
  assert.equal(courseLb.leaderboard[1].is_me, true);
  assert.equal(courseLb.my_rank, 2);
  for (const row of courseLb.leaderboard) {
    assert.equal('student_id' in row, false);
    assert.equal('student_email' in row, false);
    assert.doesNotMatch(row.display_name, /@|\d{7,}/);
  }

  const subjLb = buildCourseLeaderboard(attempts, { subjectId: 'motion', viewerId: 'alice@example.com' });
  assert.equal(subjLb.leaderboard[0].exams_count, 1);
  assert.equal(subjLb.my_rank, 1);

  const sanitized = sanitizeLeaderboardForStudent({
    leaderboard: [{ rank: 1, student_id: 'x@y.com', student_name: 'x@y.com', total_marks: 8, max_marks: 10, percent: 80 }],
  }, 'x@y.com');
  assert.equal(sanitized.leaderboard[0].display_name, 'x***');
  assert.equal(sanitized.leaderboard[0].is_me, true);
  assert.equal('student_id' in sanitized.leaderboard[0], false);

  const analytics = buildAnalytics(attempts, [
    { id: 'e1', title: 'Motion MCQ', subject_id: 'motion', subject_name: 'Motion', pass_marks: 6, exam_type: 'online_mcq' },
    { id: 'e2', title: 'Optics CQ', subject_id: 'optics', subject_name: 'Optics', pass_marks: 8, exam_type: 'offline_cq' },
  ]);
  assert.equal(analytics.participation, 2);
  assert.equal(analytics.total_attempts, 3);
  assert.equal(analytics.negative_total, 1.5);
  assert.equal(analytics.pass_rate, 67);
  assert.equal(analytics.subject_wise.length, 2);
  assert.equal(analytics.exam_wise.length, 2);
});

test('endpoints handleAccountResults, handleExamResult, and handleExamLeaderboard enforce privacy and release policy', async () => {
  const ownerJwt = await signJwt({
    iss: 'social-agent',
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const studentEmail = 'bob@example.com';
  const studentJwt = await signJwt({
    iss: 'social-agent',
    sub: studentEmail,
    email: studentEmail,
    name: 'Bob Hasan',
    brand_unique_code: BRAND,
    client_id: 'c1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const stubAttempt = {
    attempt_id: `e1|${studentEmail}|1`,
    exam_id: 'e1',
    status: 'submitted',
    total_marks: 7,
    max_marks: 10,
    correct_count: 7,
    wrong_count: 2,
    skipped_count: 1,
    negative_deducted: 0.5,
    per_question: [
      {
        number: 1,
        question_text: 'Speed formula?',
        status: 'wrong',
        student_answer: 'A) vt',
        ideal_answer: 'B) s/t',
        marks_awarded: -0.5,
        max_marks: 1,
        negative_applied: 0.5,
        mistake_note: 'Distance divided by time.',
      },
    ],
  };
  const fakeDoNamespace = {
    idFromName(name) { return name; },
    get() {
      return {
        async listAttempts() { return [stubAttempt]; },
      };
    },
  };
  const env = makeEnv({
    EXAM_SESSION: fakeDoNamespace,
  }, {
    [`courses_index:${BRAND}`]: JSON.stringify([COURSE]),
    [`access:${BRAND}:${studentEmail}:${COURSE}`]: JSON.stringify({ status: 'active' }),
    [`course_exam:${BRAND}:${COURSE}`]: JSON.stringify({
      course_id: COURSE,
      groups: [{
        id: 'e1',
        title: 'Motion MCQ',
        subject_id: 'motion',
        subject_name: 'Motion',
        exam_type: 'online_mcq',
        status: 'published',
        pass_marks: 5,
        max_marks: 10,
        release_scores: 'manual',
        release_answers: 'manual',
      }],
    }),
    [`exam_results:${BRAND}:${COURSE}:e1`]: JSON.stringify([
      {
        attempt_id: 'e1|alice@example.com|1',
        exam_id: 'e1',
        subject_id: 'motion',
        student_id: 'alice@example.com',
        student_name: 'Alice Rahman',
        display_name: 'Alice R.',
        official: true,
        status: 'submitted',
        total_marks: 9,
        max_marks: 10,
        percent: 90,
        submitted_at: '2026-12-01T10:00:00Z',
      },
      {
        ...stubAttempt,
        student_id: studentEmail,
        student_name: 'Bob Hasan',
        official: true,
        subject_id: 'motion',
        submitted_at: '2026-12-01T11:00:00Z',
      },
    ]),
  });

  const lbRes = await handleExamLeaderboard(
    new Request(`https://nc-middle.socialagent.site/api/nc/v1/exams/leaderboard?course_id=${COURSE}&mode=course`, {
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-brand-code': BRAND },
    }),
    env,
    new URL(`https://nc-middle.socialagent.site/api/nc/v1/exams/leaderboard?course_id=${COURSE}&mode=course`),
  );
  assert.equal(lbRes.status, 200);
  const lbBody = await lbRes.json();
  assert.equal(lbBody.ok, true);
  assert.equal(lbBody.mode, 'course');
  assert.equal(lbBody.total, 2);
  assert.doesNotMatch(JSON.stringify(lbBody), /alice@example\.com|bob@example\.com/);

  // Non-owner cannot bypass release_scores / release_answers gates
  const resRes = await handleExamResult(
    new Request(`https://nc-middle.socialagent.site/api/nc/v1/exams/result?course_id=${COURSE}&exam_id=e1`, {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND },
    }),
    env,
    new URL(`https://nc-middle.socialagent.site/api/nc/v1/exams/result?course_id=${COURSE}&exam_id=e1`),
  );
  assert.equal(resRes.status, 200);
  const resBody = await resRes.json();
  assert.equal(resBody.ok, true);
  assert.equal(resBody.answers_released, false);
  assert.equal(resBody.scores_released, false);
  assert.equal(resBody.answer_sheet.summary.total_marks, null);
  assert.equal(resBody.answer_sheet.items[0].status, 'hidden');
  assert.equal(resBody.answer_sheet.items[0].ideal_answer, '');

  const accRes = await handleAccountResults(
    new Request('https://nc-middle.socialagent.site/api/nc/v1/account/results', {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': BRAND },
    }),
    env,
  );
  assert.equal(accRes.status, 200);
  const accBody = await accRes.json();
  assert.equal(accBody.ok, true);
  assert.equal(accBody.courses.length, 1);
  assert.equal(accBody.results.length, 1);
  assert.equal(accBody.results[0].scores_released, false);
  assert.equal(accBody.results[0].answers_released, false);
  assert.equal(accBody.results[0].score, null);
});

test('rebuilt client worker ships upgraded Results hub, charts, print CSS, pagination, and valid inline JS', async () => {
  const generated = readFileSync(new URL('../nocode-client-worker/src/index.js', import.meta.url), 'utf8');
  for (const token of [
    'Results &amp; Analytics',
    'My Results',
    'Leaderboard &amp; Analytics',
    'Download PDF / Print Answer Sheet',
    'printing-sheet',
    '@media print',
    'chartPie',
    'chartTrend',
    'chartRank',
    'data-cur-pager',
  ]) {
    assert.ok(generated.includes(token), `missing expected token in rebuilt worker: ${token}`);
  }

  // Verify the /account/results inline script parses cleanly in Node without syntax errors
  const src = await buildClientWorkerSource({ design: DEFAULT_DESIGN });
  const resultsStart = src.indexOf("if (url.pathname === '/account/results')");
  assert.ok(resultsStart > 0);
  const mod = await import('../nocode-client-worker/src/index.js');
  const htmlRes = await mod.default.fetch(
    new Request('https://demo.socialagent.site/account/results', {
      headers: { cookie: 'nc_session=fake-session-token' },
    }),
    {
      BRAND_UNIQUE_CODE: BRAND,
      SITE_TYPE: 'edtech',
      MIDDLE_WORKER_URL: '',
      AUTH_WORKER_URL: '',
    },
    { waitUntil() {} },
  );
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const s of scripts) {
    assert.doesNotThrow(() => new Function(s), 'inline script on /account/results must parse cleanly');
  }
});
