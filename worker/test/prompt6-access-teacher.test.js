// Prompt 6 targeted tests: TeleSales granular fields / Full Invoice / Self-Desk,
// Teacher course+subject scope & features (KV-only reads, 403 money routes),
// Student AI Exam Report routing to exact-scope teachers, Sub-Admin 403 guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleRequest } from '../accessmaintainworker/src/index.js';
import {
  INVOICE_FIELDS,
  canTelesalesAction,
  filterInvoiceFields,
  fullInvoiceGrant,
  normalizeTelesalesGrant,
  teacherHasFeature,
  teacherScopeAllows,
  telesalesAccessView,
} from '../accessmaintainworker/src/rbac.js';
import {
  applyExamReportReview,
  examReportIndexKey,
  finalExamMark,
  normalizeExamReport,
  teacherScopeLookupKeys,
} from '../middle-worker/src/exam.js';
import {
  BRAND_ID,
  CLIENT_ID,
  accessDb,
  authToken,
  baseEnv,
  fakeDb,
  makeKv,
  request,
  roleRow,
} from '../accessmaintainworker/test/helpers.js';

const OWNER = { brand_id: BRAND_ID, client_id: CLIENT_ID, email: 'owner@example.com', name: 'Owner' };
const BRAND_CODE = 'acme-brand';

function emailHash(email) {
  return createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');
}

function telesalesRow(overrides = {}) {
  return {
    id: 'ts-1',
    brand_id: BRAND_ID,
    member_email: 'member@example.com',
    page_access: 'none',
    allowed_fields: ['invoice_number', 'customer_name', 'total_amount'],
    allowed_actions: ['mark_failed'],
    capabilities: ['mark_failed', 'call_log'],
    call_log: true,
    status: 'active',
    granted_by_email: 'owner@example.com',
    updated_at: '',
    ...overrides,
  };
}

function invoice() {
  return {
    id: 'inv-1',
    invoice_number: 'INV-1001',
    product_name: 'Course',
    customer_name: 'Buyer',
    customer_phone: '01XXXXXXXXX',
    customer_email: 'buyer@example.com',
    customer_address: 'Dhaka',
    sender_number: '01800000000',
    gateway_used: 'sslcommerz',
    trx_id: 'TRX123',
    amount: 1000,
    total_amount: 1200,
    status: 'pending',
    tele_sales_cod_status: 'pending',
    secret_meta: 'must-never-leak',
  };
}

// KV that also supports list() (teacher class reads) — values stay JSON strings.
function listKv(records = {}) {
  const kv = makeKv(records);
  kv.list = async ({ prefix = '' } = {}) => {
    const keys = [...kv.store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name }));
    return { keys, list_complete: true };
  };
  return kv;
}

// ---------- Part 1: TeleSales stripping / Full Invoice / capabilities ----------

test('server strips every ungranted invoice column (incl. secrets)', () => {
  const out = filterInvoiceFields(invoice(), telesalesRow());
  assert.deepEqual(Object.keys(out).sort(), ['customer_name', 'id', 'invoice_number', 'total_amount']);
  assert.equal(out.customer_phone, undefined);
  assert.equal(out.sender_number, undefined);
  assert.equal(out.trx_id, undefined);
  assert.equal(out.secret_meta, undefined);
  assert.equal(JSON.stringify(out).includes('must-never-leak'), false);
});

test('Full Invoice toggle grants every field + action + call log', () => {
  const grant = fullInvoiceGrant();
  assert.deepEqual([...grant.allowed_fields].sort(), [...INVOICE_FIELDS].sort());
  assert.equal(grant.call_log, true);
  const normalized = normalizeTelesalesGrant({ fullInvoice: true, pageAccess: 'view' });
  assert.equal(normalized.ok, true);
  const out = filterInvoiceFields(invoice(), telesalesRow({
    page_access: 'view',
    allowed_fields: [],
    allowed_actions: [],
    capabilities: [],
  }));
  // page_access view exposes the full page regardless of the stored field list.
  assert.equal(out.customer_phone, '01XXXXXXXXX');
  assert.equal(out.total_amount, 1200);
  assert.equal(out.secret_meta, undefined);
});

test('granular aliases map to stored fields/actions and call_log gates separately', () => {
  const normalized = normalizeTelesalesGrant({
    pageAccess: 'none',
    allowedFields: ['invoice_no', 'phone', 'total', 'payment_status', 'delivery_status'],
    capabilities: ['status_update', 'confirm', 'cancel', 'call_log'],
  });
  assert.equal(normalized.ok, true);
  assert.deepEqual(normalized.value.allowed_fields, ['invoice_number', 'customer_phone', 'total_amount', 'status', 'tele_sales_cod_status']);
  assert.deepEqual(normalized.value.allowed_actions, ['mark_failed', 'confirm_full_cod', 'cancel_invoice']);
  assert.equal(normalized.value.call_log, true);
  const view = telesalesAccessView(telesalesRow());
  assert.equal(canTelesalesAction(view, 'call_log'), true);
  assert.equal(canTelesalesAction(view, 'status_update'), true);
  assert.equal(canTelesalesAction(view, 'confirm'), false);
});

// ---------- Part 1/2: router-level KV mirror reads + Self-Desk vs owner ----------

test('TeleSales member reads access from the KV mirror only (zero Neon query)', async () => {
  const memberKv = makeKv();
  await memberKv.put(
    `telesales:access:${BRAND_ID}:${emailHash('member@example.com')}`,
    JSON.stringify(telesalesRow()),
  );
  const db = accessDb({ owner: OWNER, telesales: telesalesRow() });
  const env = baseEnv(db, { SOCIAL_AGENT_WEBSITE_SERVICE_KV: memberKv });
  const response = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken('member@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.access.member_email, 'member@example.com');
  assert.deepEqual(json.access.allowed_fields, ['invoice_number', 'customer_name', 'total_amount']);
  assert.equal(json.access.call_log, true);
  // KV hit: no tele_sales_action_access SQL was issued for this read.
  assert.equal(db.queries.some((q) => q.sql.toLowerCase().includes('tele_sales_action_access')), false);
});

test('owner gets the full owner view, a member never gets the member list', async () => {
  const db = accessDb({ owner: OWNER, telesales: telesalesRow() });
  const env = baseEnv(db);
  const ownerResp = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken('owner@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(ownerResp.status, 200);
  const ownerJson = await ownerResp.json();
  assert.equal(ownerJson.access.page_access, 'edit');
  assert.equal(ownerJson.access.call_log, true);

  const memberList = await handleRequest(
    request(`/api/access/telesales?brand_id=${BRAND_ID}`, { token: authToken('member@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(memberList.status, 403);
});

// ---------- Part 2: Teacher scope / features / KV-only / 403 ----------

test('teacher scope allows exact course+subject only; All Courses uses *', () => {
  const scope = [
    { course_id: 'math-101', subjects: ['Algebra', 'Geometry'] },
    { course_id: 'eng-201', subjects: [] },
  ];
  assert.equal(teacherScopeAllows(scope, 'math-101', 'Algebra'), true);
  assert.equal(teacherScopeAllows(scope, 'math-101', 'Biology'), false);
  assert.equal(teacherScopeAllows(scope, 'eng-201', 'Anything'), true);
  assert.equal(teacherScopeAllows(scope, 'chem-301', ''), false);
  assert.equal(teacherScopeAllows([{ course_id: '*', subjects: [] }], 'chem-301', 'Organic'), true);
});

test('live_class_join and live_class_create are independent toggles', () => {
  assert.equal(teacherHasFeature(['live_class_join'], 'live_class_join'), true);
  assert.equal(teacherHasFeature(['live_class_join'], 'live_class_create'), false);
  assert.equal(teacherHasFeature(['live_class_create'], 'exam_khata_review'), false);
});

test('Teacher Self-Panel reads KV only and teachers are blocked from money routes', async () => {
  const brandKv = listKv();
  const socialKv = listKv();
  await brandKv.put(`teacher:access:${emailHash('teacher@example.com')}`, JSON.stringify({
    email: 'teacher@example.com',
    role: 'teacher',
    brands: [{ brand_id: BRAND_ID, brand_unique_code: BRAND_CODE, brand_name: 'Acme' }],
    scope: [{ course_id: 'math-101', subjects: ['Algebra'] }],
    features: ['live_class_join', 'syllabus_view', 'exam_khata_review'],
  }));
  await socialKv.put(`teacher:access:${emailHash('teacher@example.com')}`, JSON.stringify({
    email: 'teacher@example.com',
    role: 'teacher',
    brands: [{ brand_id: BRAND_ID, brand_unique_code: BRAND_CODE, brand_name: 'Acme' }],
    scope: [{ course_id: 'math-101', subjects: ['Algebra'] }],
    features: ['live_class_join', 'syllabus_view', 'exam_khata_review'],
  }));
  const db = accessDb({ owner: OWNER, role: roleRow('teacher', [], 'active', 'teacher@example.com') });
  const env = baseEnv(db, { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: socialKv });

  const me = await handleRequest(request('/api/access/teacher/me', { token: authToken('teacher@example.com', CLIENT_ID) }), env);
  assert.equal(me.status, 200);
  const meJson = await me.json();
  assert.equal(meJson.teacher.email, 'teacher@example.com');
  assert.deepEqual(meJson.teacher.scope, [{ course_id: 'math-101', subjects: ['Algebra'] }]);
  // KV hit: the teacher membership SQL never ran for this read.
  assert.equal(db.queries.some((q) => q.sql.toLowerCase().includes('teacher_email')), false);

  // Money routes stay 403 for teachers (invoices + telesales access).
  const invoices = await handleRequest(
    request(`/api/access/telesales/invoices?brand_id=${BRAND_ID}`, { token: authToken('teacher@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(invoices.status, 403);
  const memberAccess = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken('teacher@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(memberAccess.status, 403);
});

test('teacher without live_class_create cannot create a class link (403)', async () => {
  const brandKv = listKv();
  const socialKv = listKv();
  const mirrorDoc = JSON.stringify({
    email: 'teacher@example.com',
    role: 'teacher',
    brands: [{ brand_id: BRAND_ID, brand_unique_code: BRAND_CODE, brand_name: 'Acme' }],
    scope: [{ course_id: 'math-101', subjects: [] }],
    features: ['live_class_join'],
  });
  await brandKv.put(`teacher:access:${emailHash('teacher@example.com')}`, mirrorDoc);
  await socialKv.put(`teacher:access:${emailHash('teacher@example.com')}`, mirrorDoc);
  const db = accessDb({ owner: OWNER, role: roleRow('teacher', [], 'active', 'teacher@example.com') });
  const env = baseEnv(db, { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: socialKv });
  const response = await handleRequest(
    request('/api/access/teacher/join-link', {
      method: 'POST',
      token: authToken('teacher@example.com', CLIENT_ID),
      body: { course_id: 'math-101', mode: 'create' },
    }),
    env,
  );
  assert.equal(response.status, 403);
});

// ---------- Part 2: AI Exam Report routing + review flow ----------

test('exam report normalizes to pending and review overrides the final mark', () => {
  const report = normalizeExamReport({
    brand_code: BRAND_CODE,
    course_id: 'math-101',
    subject_id: 'Algebra',
    exam_id: 'exam-1',
    ai_mark: 62,
    reason: 'Q3 was marked wrong by AI',
  }, { studentId: 'student@example.com' });
  assert.equal(report.status, 'pending');
  assert.equal(report.student_id, 'student@example.com');
  assert.equal(finalExamMark(report), 62);

  const reviewed = applyExamReportReview(report, { feedback: 'Q3 is correct.', reviewedMark: 70, status: 'reviewed', by: 'teacher@example.com' });
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(finalExamMark(reviewed), 70);
  const resolved = applyExamReportReview(reviewed, { feedback: 'Done', status: 'resolved', by: 'teacher@example.com' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(finalExamMark(resolved), 70);
  // A reason is mandatory.
  assert.equal(normalizeExamReport({ brand_code: BRAND_CODE, course_id: 'math-101', exam_id: 'exam-1', reason: ' ' }), null);
});

test('report routes ONLY to teachers of the exact course+subject (KV scope index)', async () => {
  const brandKv = listKv();
  // Exact-scope teacher + whole-course teacher; another subject must not match.
  await brandKv.put('teacher:scope:acme-brand:math-101:Algebra', JSON.stringify({ teacher_email: 'algebra@example.com' }));
  await brandKv.put('teacher:scope:acme-brand:math-101:*', JSON.stringify({ teacher_email: 'whole@example.com' }));
  await brandKv.put('teacher:scope:acme-brand:math-101:Biology', JSON.stringify({ teacher_email: 'biology@example.com' }));

  const routed = new Set();
  for (const key of teacherScopeLookupKeys(BRAND_CODE, 'math-101', 'Algebra')) {
    const hit = JSON.parse((await brandKv.get(key)) || 'null');
    if (hit?.teacher_email) routed.add(hit.teacher_email);
  }
  assert.deepEqual([...routed].sort(), ['algebra@example.com', 'whole@example.com']);
  assert.equal(routed.has('biology@example.com'), false);
  assert.equal(
    examReportIndexKey(BRAND_CODE, 'math-101', 'Algebra'),
    'exam_reports:acme-brand:math-101:Algebra',
  );
});

test('teacher exam-report endpoints: assigned teacher reviews, others get 403', async () => {
  const brandKv = listKv();
  const studentKv = listKv();
  const report = normalizeExamReport({
    brand_code: BRAND_CODE,
    course_id: 'math-101',
    subject_id: 'Algebra',
    exam_id: 'exam-1',
    student_id: 'student@example.com',
    ai_mark: 62,
    reason: 'Please recheck Q3',
  });
  await brandKv.put(examReportIndexKey(BRAND_CODE, 'math-101', 'Algebra'), JSON.stringify({ reports: [report] }));
  await brandKv.put('teacher:scope:acme-brand:math-101:Algebra', JSON.stringify({ teacher_email: 'algebra@example.com' }));
  await studentKv.put(
    `exam_reports:${BRAND_CODE}:math-101:Algebra`,
    JSON.stringify({ reports: [report] }),
  );
  const teacherMirror = (email, subjects = ['Algebra']) => JSON.stringify({
    email,
    role: 'teacher',
    brands: [{ brand_id: BRAND_ID, brand_unique_code: BRAND_CODE, brand_name: 'Acme' }],
    scope: [{ course_id: 'math-101', subjects }],
    features: ['exam_khata_review'],
  });
  await brandKv.put(`teacher:access:${emailHash('algebra@example.com')}`, teacherMirror('algebra@example.com'));
  await studentKv.put(`teacher:access:${emailHash('algebra@example.com')}`, teacherMirror('algebra@example.com'));
  await brandKv.put(`teacher:access:${emailHash('biology@example.com')}`, teacherMirror('biology@example.com', ['Biology']));
  await studentKv.put(`teacher:access:${emailHash('biology@example.com')}`, teacherMirror('biology@example.com', ['Biology']));

  const db = accessDb({ owner: OWNER, role: roleRow('teacher', [], 'active', 'algebra@example.com') });
  const env = baseEnv(db, { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: studentKv });

  const list = await handleRequest(
    request(`/api/access/teacher/exam-reports?brand_code=${BRAND_CODE}&course_id=math-101&subject_id=Algebra`, { token: authToken('algebra@example.com', CLIENT_ID) }),
    env,
  );
  assert.equal(list.status, 200);
  const listJson = await list.json();
  assert.equal(listJson.reports.length, 1);
  assert.equal(listJson.reports[0].status, 'pending');

  const review = await handleRequest(
    request('/api/access/teacher/exam-reports/review', {
      method: 'POST',
      token: authToken('algebra@example.com', CLIENT_ID),
      body: {
        brand_code: BRAND_CODE,
        course_id: 'math-101',
        subject_id: 'Algebra',
        exam_id: 'exam-1',
        report_id: report.report_id,
        teacher_feedback: 'Q3 is correct.',
        reviewed_mark: 70,
        status: 'resolved',
      },
    }),
    env,
  );
  assert.equal(review.status, 200);
  const reviewJson = await review.json();
  assert.equal(reviewJson.report.status, 'resolved');
  assert.equal(reviewJson.report.reviewed_mark, 70);

  // A teacher of another subject cannot review this report.
  const otherDb = accessDb({ owner: OWNER, role: roleRow('teacher', [], 'active', 'biology@example.com') });
  const otherEnv = baseEnv(otherDb, { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: studentKv });
  const denied = await handleRequest(
    request('/api/access/teacher/exam-reports/review', {
      method: 'POST',
      token: authToken('biology@example.com', CLIENT_ID),
      body: {
        brand_code: BRAND_CODE,
        course_id: 'math-101',
        subject_id: 'Algebra',
        exam_id: 'exam-1',
        report_id: report.report_id,
        teacher_feedback: 'nope',
      },
    }),
    otherEnv,
  );
  assert.equal(denied.status, 403);
});

// ---------- Part 3: Sub-Admin button-level 403 ----------

test('sub_admin without the exact permission key gets 403 on gated actions', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com') }));
  const token = authToken('sub@example.com', CLIENT_ID);

  const payMethods = await handleRequest(request('/api/access/pay-methods', { token }), env);
  assert.equal(payMethods.status, 403);
  assert.equal((await payMethods.json()).error, 'permission_denied');

  const mfs = await handleRequest(request('/api/access/mfs-providers', { token }), env);
  assert.equal(mfs.status, 403);

  const subadmins = await handleRequest(request('/api/access/subadmins', { token }), env);
  assert.equal(subadmins.status, 403);
});

test('fakeDb import is wired (helper sanity)', () => {
  assert.equal(typeof fakeDb, 'function');
});
