// Profiles-synced RBAC (no duplicate role table) + Teacher live-class isolation.
//
// The role is derived from the tables that already exist in `neondb`:
//   profiles.is_super_admin / is_sub_admin + profiles.permissions
//   brand_memberships (teacher) / influencer_profiles (influencer)

import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import {
  ROLE_KEYS,
  canSeePayments,
  hasPermission,
  isTeacher,
  roleFromProfile,
} from '../src/rbac.js';
import { verifyTeacherJoinToken } from '../../middle-worker/src/edtech.js';
import {
  BRAND_ID,
  HMAC_SECRET,
  accessDb,
  authToken,
  baseEnv,
  request,
  roleRow,
  seedRoleMirror,
  seedTeacherMirror,
} from './helpers.js';

const OWNER = { brand_id: BRAND_ID, client_id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com', name: 'Owner' };
const TEACHER_EMAIL = 'teacher@example.com';

function teacherMembership(overrides = {}) {
  return {
    id: 'membership-1',
    brand_id: BRAND_ID,
    teacher_email: TEACHER_EMAIL,
    brand_name: 'Acme Academy',
    brand_unique_code: 'acme',
    status: 'active',
    granted_by_email: 'owner@example.com',
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

async function teacherEnv(extra = {}) {
  const env = baseEnv(
    accessDb({ role: roleRow('teacher', [], 'active', TEACHER_EMAIL), owner: OWNER, teachers: [teacherMembership()] }),
    {
      BRAND_KV: {
        async list({ prefix }) {
          return { keys: [{ name: `${prefix}math-101` }] };
        },
        async get(_key, type) {
          const record = {
            course_id: 'math-101',
            title: 'Math 101',
            class_name: 'Class 9',
            live_class: {
              title: 'Live Algebra',
              schedule_at: '2026-12-27T10:00:00Z',
              join_url: 'https://live.example.com/room/1',
            },
            subjects: [{ name: 'Algebra', lessons: [1, 2, 3] }],
          };
          return type === 'json' ? record : JSON.stringify(record);
        },
      },
      ...extra,
    },
  );
  await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, TEACHER_EMAIL, {
    role: 'teacher',
    permissions: [],
    status: 'active',
    access_version: 1,
  });
  await seedTeacherMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, TEACHER_EMAIL, {
    brands: [{ brand_id: BRAND_ID, brand_unique_code: 'acme', brand_name: 'Acme Academy' }],
    scope: [{ course_id: '*', subjects: [] }],
    features: ['live_class_join', 'live_class_create', 'syllabus_view'],
    status: 'active',
    access_version: 1,
  });
  return env;
}

test('the role keys are the four existing sources, teacher included', () => {
  assert.deepEqual([...ROLE_KEYS], ['super_admin', 'sub_admin', 'teacher', 'influencer']);
});

test('roleFromProfile prefers super_admin > sub_admin > teacher > influencer', () => {
  assert.equal(roleFromProfile({ email: 'a@b.co', is_super_admin: true, is_sub_admin: true, is_teacher: true }).role, 'super_admin');
  assert.equal(roleFromProfile({ email: 'a@b.co', is_sub_admin: true, is_teacher: true, permissions: ['qr.manage'] }).role, 'sub_admin');
  assert.equal(roleFromProfile({ email: 'a@b.co', is_teacher: true, is_influencer: true }).role, 'teacher');
  assert.equal(roleFromProfile({ email: 'a@b.co', is_influencer: true }).role, 'influencer');
  assert.equal(roleFromProfile({ email: 'a@b.co' }), null);
  assert.equal(roleFromProfile(null), null);
});

test('profiles.permissions drives the Sub-Admin buttons and never the teacher', () => {
  const sub = roleFromProfile({ email: 'sub@example.com', is_sub_admin: true, permissions: ['qr.manage'] });
  assert.equal(hasPermission(sub, 'qr.manage'), true);
  assert.equal(hasPermission(sub, 'pricing.edit'), false);

  const teacher = roleFromProfile({ email: TEACHER_EMAIL, is_teacher: true, permissions: ['qr.manage'] });
  assert.equal(isTeacher(teacher), true);
  assert.deepEqual(teacher.permissions, []);
  assert.equal(hasPermission(teacher, 'invoices.view'), false);
  assert.equal(canSeePayments(teacher), false);
  assert.equal(canSeePayments(sub), true);
});

test('/api/access/me returns the teacher role with no admin permission', async () => {
  const response = await handleRequest(
    request('/api/access/me', { token: authToken(TEACHER_EMAIL) }),
    await teacherEnv(),
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.role.role, 'teacher');
  assert.deepEqual(json.permissions, []);
});

test('a teacher is rejected on the TeleSales invoice panel (403 teacher_payment_denied)', async () => {
  const response = await handleRequest(
    request(`/api/access/telesales/invoices?brand_id=${BRAND_ID}`, { token: authToken(TEACHER_EMAIL) }),
    await teacherEnv(),
  );
  assert.equal(response.status, 403);
  const json = await response.json();
  assert.equal(json.error, 'teacher_payment_denied');
});

test('a teacher is rejected on a TeleSales invoice action', async () => {
  const response = await handleRequest(
    request('/api/access/telesales/actions', {
      method: 'POST',
      token: authToken(TEACHER_EMAIL),
      body: { brand_id: BRAND_ID, invoice_id: '33333333-3333-4333-8333-333333333333', action: 'verify_manual' },
    }),
    await teacherEnv(),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'teacher_payment_denied');
});

test('/api/access/teacher/me returns only live classes + syllabus, never invoice fields', async () => {
  const response = await handleRequest(
    request('/api/access/teacher/me', { token: authToken(TEACHER_EMAIL) }),
    await teacherEnv(),
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.teacher.role, 'teacher');
  assert.equal(json.teacher.can_see_payments, false);
  assert.equal(json.teacher.can_see_invoices, false);
  assert.equal(json.teacher.brands[0].brand_unique_code, 'acme');
  assert.equal(json.class_count, 1);
  const lesson = json.teacher.classes[0];
  assert.equal(lesson.course_id, 'math-101');
  assert.equal(lesson.live_class.join_url, 'https://live.example.com/room/1');
  assert.deepEqual(lesson.syllabus, [{ name: 'Algebra', lessons: 3 }]);
  const serialized = JSON.stringify(json).toLowerCase();
  for (const forbidden of ['invoice_number', 'customer_phone', 'trx_id', 'total_amount', 'payment_status', 'tele_sales_cod_status']) {
    assert.equal(serialized.includes(forbidden), false, `teacher payload leaked ${forbidden}`);
  }
});

test('the teacher self-service join link verifies with the Middle Worker token format', async () => {
  const response = await handleRequest(
    request('/api/access/teacher/join-link', {
      method: 'POST',
      token: authToken(TEACHER_EMAIL),
      body: { course_id: 'math-101' },
    }),
    await teacherEnv(),
  );
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.role, 'host');
  assert.ok(json.join_url.startsWith('https://nc-middle.socialagent.site/api/nc/v1/live/join?token='));
  const verified = await verifyTeacherJoinToken(json.token, HMAC_SECRET);
  assert.equal(verified.ok, true);
  assert.equal(verified.claims.role, 'host');
  assert.equal(verified.claims.brand, 'acme');
  assert.equal(verified.claims.course_id, 'math-101');
  assert.equal(verified.claims.email, TEACHER_EMAIL);
});

test('a brand owner adds a teacher by email only (brand_memberships row)', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', 'owner@example.com'), owner: OWNER }));
  const response = await handleRequest(
    request('/api/access/teachers', {
      method: 'POST',
      token: authToken('owner@example.com'),
      body: { brand_id: BRAND_ID, teacher_email: 'NewTeacher@Example.com' },
    }),
    env,
  );
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.teacher.teacher_email, 'newteacher@example.com');
  assert.equal(json.teacher.status, 'active');
});

test('a teacher cannot grant another teacher (brand access is owner/super-admin only)', async () => {
  const response = await handleRequest(
    request('/api/access/teachers', {
      method: 'POST',
      token: authToken(TEACHER_EMAIL),
      body: { brand_id: BRAND_ID, teacher_email: 'other@example.com' },
    }),
    await teacherEnv(),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'permission_denied');
});

