// Part C tests: instant Neon -> KV mirror with monotonic access_version,
// revoked tombstones, fail-closed 503 on KV errors, and strictly KV-only self-reads
// across all 5 roles: super_admin, sub_admin, influencer, telesales, teacher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import {
  BRAND_ID,
  CLIENT_ID,
  accessDb,
  authToken,
  baseEnv,
  emailHash,
  fakeDb,
  makeKv,
  request,
  roleRow,
  seedRoleMirror,
  seedTeacherMirror,
  seedTelesalesMirror,
} from './helpers.js';

const OWNER = { brand_id: BRAND_ID, client_id: CLIENT_ID, email: 'owner@example.com', name: 'Owner', brand_unique_code: 'acme' };

function listKv(records = {}) {
  const kv = makeKv(records);
  kv.list = async ({ prefix = '' } = {}) => ({
    keys: [...kv.store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
    list_complete: true,
  });
  return kv;
}

function throwingKv(failOnPut = true) {
  const kv = listKv();
  const origPut = kv.put.bind(kv);
  kv.put = async (key, value) => {
    if (failOnPut) throw new Error('KV write failed');
    return origPut(key, value);
  };
  return kv;
}

function strictNoDb() {
  return fakeDb(async (sql) => {
    throw new Error(`Unexpected Neon query during KV-only self-read: ${sql}`);
  });
}

test('all 5 roles read strictly from KV on /api/access/me (zero Neon query)', async () => {
  const env = baseEnv(strictNoDb());
  const cases = [
    ['super_admin', ['pricing.edit', 'pricing.visibility', 'qr.manage', 'influencers.manage', 'coupons.quota', 'subadmins.manage', 'invoices.view', 'invoices.audit', 'support_calls.manage']],
    ['sub_admin', ['qr.manage']],
    ['influencer', []],
    ['teacher', []],
  ];
  for (const [role, permissions] of cases) {
    const email = `${role}@example.com`;
    await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, email, {
      role,
      permissions: role === 'super_admin' ? [] : permissions,
      status: 'active',
      access_version: 4,
    });
    const res = await handleRequest(request('/api/access/me', { token: authToken(email) }), env);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.source, 'kv');
    assert.equal(json.role.role, role);
    assert.deepEqual(json.role.permissions, permissions);
    assert.equal(json.access_version, 4);
    assert.equal(json.revoked, false);
  }

  // TeleSales member with a cached `status: 'none'` sentinel gets role: null with zero Neon query.
  await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put(
    `role:access:${emailHash('telesales@example.com')}`,
    JSON.stringify({ email: 'telesales@example.com', role: null, status: 'none', permissions: [], access_version: 1 }),
  );
  const tsRes = await handleRequest(request('/api/access/me', { token: authToken('telesales@example.com') }), env);
  assert.equal(tsRes.status, 200);
  const tsJson = await tsRes.json();
  assert.equal(tsJson.source, 'kv');
  assert.equal(tsJson.role, null);
});

test('cold-miss for existing Neon super_admin backfills KV once; 2nd call hits KV ONLY', async () => {
  const email = 'founder@example.com';
  const db = accessDb({ role: roleRow('super_admin', [], 'active', email) });
  const env = baseEnv(db);
  const key = `role:access:${emailHash(email)}`;
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(key), false);

  // 1st call: cold miss -> reads Neon once, backfills KV with access_version: 1, returns super_admin.
  const first = await handleRequest(request('/api/access/me', { token: authToken(email) }), env);
  assert.equal(first.status, 200);
  const firstJson = await first.json();
  assert.equal(firstJson.role.role, 'super_admin');
  assert.equal(firstJson.access_version, 1);
  assert.equal(firstJson.revoked, false);
  assert.equal(firstJson.source, 'neon_backfill');
  assert.ok(db.queries.length >= 1, 'Expected cold miss to read Neon once');
  const stored = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(key));
  assert.equal(stored.role, 'super_admin');
  assert.equal(stored.status, 'active');
  assert.equal(stored.access_version, 1);

  // 2nd call: strictly KV-only (throws if ANY Neon query runs).
  const secondEnv = baseEnv(strictNoDb(), { SOCIAL_AGENT_WEBSITE_SERVICE_KV: env.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const second = await handleRequest(request('/api/access/me', { token: authToken(email) }), secondEnv);
  assert.equal(second.status, 200);
  const secondJson = await second.json();
  assert.equal(secondJson.role.role, 'super_admin');
  assert.equal(secondJson.access_version, 1);
  assert.equal(secondJson.revoked, false);
  assert.equal(secondJson.source, 'kv');
});

test('cold-miss backfills status: none sentinel and pre-existing active telesales/teacher/influencer once', async () => {
  // 1) User with NO role in Neon -> backfills `status: 'none'`, 2nd call hits KV only.
  const noneEmail = 'plain@example.com';
  const noneEnv = baseEnv(accessDb({ role: null }));
  const n1 = await handleRequest(request('/api/access/me', { token: authToken(noneEmail) }), noneEnv);
  assert.equal(n1.status, 200);
  assert.equal((await n1.json()).role, null);
  const sentinel = JSON.parse(noneEnv.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(`role:access:${emailHash(noneEmail)}`));
  assert.equal(sentinel.status, 'none');
  const n2Env = baseEnv(strictNoDb(), { SOCIAL_AGENT_WEBSITE_SERVICE_KV: noneEnv.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const n2 = await handleRequest(request('/api/access/me', { token: authToken(noneEmail) }), n2Env);
  assert.equal(n2.status, 200);
  const n2Json = await n2.json();
  assert.equal(n2Json.source, 'kv');
  assert.equal(n2Json.role, null);

  // 2) Cold-miss TeleSales active row -> backfills KV once, 2nd call hits KV only.
  const tsEmail = 'legacy-ts@example.com';
  const tsGrant = {
    id: 'ts-legacy',
    brand_id: BRAND_ID,
    member_email: tsEmail,
    page_access: 'view',
    allowed_fields: ['invoice_number', 'amount'],
    allowed_actions: ['verify_manual'],
    capabilities: ['verify_manual'],
    call_log: false,
    status: 'active',
    granted_by_email: 'owner@example.com',
    updated_at: '',
  };
  const tsEnv = baseEnv(accessDb({ owner: OWNER, telesales: tsGrant }));
  const ts1 = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken(tsEmail) }),
    tsEnv,
  );
  assert.equal(ts1.status, 200);
  assert.equal((await ts1.json()).access.member_email, tsEmail);
  const ts2Env = baseEnv(strictNoDb(), { SOCIAL_AGENT_WEBSITE_SERVICE_KV: tsEnv.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const ts2 = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken(tsEmail) }),
    ts2Env,
  );
  assert.equal(ts2.status, 200);
  assert.equal((await ts2.json()).access.member_email, tsEmail);

  // 3) Cold-miss Teacher active row -> backfills KV once, 2nd call hits KV only.
  const teacherEmail = 'legacy-teacher@example.com';
  const brandKv = listKv();
  const teacherEnv = baseEnv(accessDb({
    teachers: [{
      id: 'tm-legacy',
      brand_id: BRAND_ID,
      teacher_email: teacherEmail,
      brand_name: 'Acme',
      brand_unique_code: 'acme',
      teacher_scope: [{ course_id: '*', subjects: [] }],
      teacher_features: ['live_class_join'],
      status: 'active',
      granted_by_email: 'owner@example.com',
    }],
  }), { BRAND_KV: brandKv });
  const t1 = await handleRequest(request('/api/access/teacher/me', { token: authToken(teacherEmail) }), teacherEnv);
  assert.equal(t1.status, 200);
  assert.equal((await t1.json()).teacher.email, teacherEmail);
  const t2Env = baseEnv(strictNoDb(), { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: teacherEnv.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const t2 = await handleRequest(request('/api/access/teacher/me', { token: authToken(teacherEmail) }), t2Env);
  assert.equal(t2.status, 200);
  assert.equal((await t2.json()).teacher.email, teacherEmail);

  // 4) Cold-miss Influencer active row -> backfills role mirror once.
  const infEmail = 'legacy-inf@example.com';
  const infDb = accessDb({ role: roleRow('influencer', [], 'active', infEmail) });
  const infEnv = baseEnv(infDb);
  const i1 = await handleRequest(request('/api/access/influencer/me', { token: authToken(infEmail) }), infEnv);
  assert.equal(i1.status, 200);
  const infMirror = JSON.parse(infEnv.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(`role:access:${emailHash(infEmail)}`));
  assert.equal(infMirror.role, 'influencer');
  assert.equal(infMirror.status, 'active');
  assert.equal(infMirror.access_version, 1);
});

test('revoked tombstones in KV block immediately with ZERO Neon read (never trigger cold-miss backfill)', async () => {
  const env = baseEnv(strictNoDb());
  await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'rev-admin@example.com', {
    role: 'super_admin',
    status: 'revoked',
    access_version: 2,
  });
  await seedRoleMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'rev-inf@example.com', {
    role: 'influencer',
    status: 'revoked',
    access_version: 3,
  });
  await seedTeacherMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'rev-teacher@example.com', {
    status: 'revoked',
    access_version: 4,
  });
  await seedTelesalesMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, BRAND_ID, 'rev-ts@example.com', {
    status: 'revoked',
    access_version: 5,
  });

  const me = await handleRequest(request('/api/access/me', { token: authToken('rev-admin@example.com') }), env);
  assert.equal(me.status, 200);
  const meJson = await me.json();
  assert.equal(meJson.role, null);
  assert.equal(meJson.revoked, true);
  assert.equal(meJson.source, 'kv');

  const inf = await handleRequest(request('/api/access/influencer/me', { token: authToken('rev-inf@example.com') }), env);
  assert.equal(inf.status, 403);
  assert.equal((await inf.json()).revoked, true);

  const teacher = await handleRequest(request('/api/access/teacher/me', { token: authToken('rev-teacher@example.com') }), env);
  assert.equal(teacher.status, 403);
  assert.equal((await teacher.json()).revoked, true);

  const ts = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken('rev-ts@example.com') }),
    env,
  );
  assert.equal(ts.status, 403);
  const tsJson = await ts.json();
  assert.equal(tsJson.revoked, true);
  assert.equal(tsJson.access_version, 5);
});

test('role grant -> update -> revoke writes monotonic access_version and revoked tombstone', async () => {
  let currentRow = roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com');
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.startsWith('begin') || text.startsWith('commit') || text.startsWith('rollback') || text.includes('set_config')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('from public.profiles p') && !text.includes('order by')) {
      return { rows: [roleRow('super_admin', [], 'active', 'admin@example.com')], rowCount: 1 };
    }
    if (text.includes('update public.profiles')) {
      return { rows: [currentRow], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db);
  const adminToken = authToken('admin@example.com');

  // Grant v1
  const g1 = await handleRequest(
    request('/api/access/roles', {
      method: 'POST',
      token: adminToken,
      body: { email: 'sub@example.com', role: 'sub_admin', permissions: ['pricing.edit'] },
    }),
    env,
  );
  assert.equal(g1.status, 200);
  const g1Json = await g1.json();
  assert.equal(g1Json.mirror, 'kv');
  assert.equal(g1Json.access_version, 1);

  // Update v2
  currentRow = roleRow('sub_admin', ['qr.manage'], 'active', 'sub@example.com');
  const g2 = await handleRequest(
    request('/api/access/roles', {
      method: 'POST',
      token: adminToken,
      body: { email: 'sub@example.com', role: 'sub_admin', permissions: ['qr.manage'] },
    }),
    env,
  );
  assert.equal(g2.status, 200);
  const g2Json = await g2.json();
  assert.equal(g2Json.access_version, 2);

  // Revoke v3 -> tombstone preserved (never deleted)
  const r3 = await handleRequest(
    request('/api/access/roles/revoke', {
      method: 'POST',
      token: adminToken,
      body: { email: 'sub@example.com' },
    }),
    env,
  );
  assert.equal(r3.status, 200);
  const r3Json = await r3.json();
  assert.equal(r3Json.mirror, 'kv');
  assert.equal(r3Json.access_version, 3);

  const key = `role:access:${emailHash('sub@example.com')}`;
  const raw = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(key));
  assert.equal(raw.status, 'revoked');
  assert.deepEqual(raw.permissions, []);
  assert.equal(raw.access_version, 3);

  // Self-read immediately sees revoked tombstone with version 3 and zero Neon hit.
  const meEnv = baseEnv(strictNoDb(), { SOCIAL_AGENT_WEBSITE_SERVICE_KV: env.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const me = await handleRequest(request('/api/access/me', { token: authToken('sub@example.com') }), meEnv);
  assert.equal(me.status, 200);
  const meJson = await me.json();
  assert.equal(meJson.revoked, true);
  assert.equal(meJson.access_version, 3);
  assert.equal(meJson.role, null);
  assert.deepEqual(meJson.permissions, []);
});

test('TeleSales grant -> revoke writes tombstone with monotonic access_version and blocks access immediately', async () => {
  const savedRow = {
    id: 'ts-1',
    brand_id: BRAND_ID,
    member_email: 'agent@example.com',
    page_access: 'edit',
    allowed_fields: ['invoice_number', 'amount'],
    allowed_actions: ['verify_manual'],
    capabilities: ['verify_manual', 'call_log'],
    call_log: true,
    status: 'active',
    granted_by_email: 'owner@example.com',
    updated_at: '',
  };
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.startsWith('begin') || text.startsWith('commit') || text.startsWith('rollback') || text.includes('set_config')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('from public.profiles p')) return { rows: [], rowCount: 0 };
    if (text.includes('from public.brands b')) return { rows: [OWNER], rowCount: 1 };
    if (text.includes('into public.tele_sales_action_access')) return { rows: [savedRow], rowCount: 1 };
    if (text.includes('update public.tele_sales_action_access')) {
      return { rows: [{ ...savedRow, status: 'revoked' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db);

  const grant = await handleRequest(
    request('/api/access/telesales', {
      method: 'POST',
      token: authToken('owner@example.com'),
      body: {
        brand_id: BRAND_ID,
        member_email: 'agent@example.com',
        page_access: 'edit',
        allowed_fields: ['invoice_number', 'amount'],
        allowed_actions: ['verify_manual'],
        call_log: true,
      },
    }),
    env,
  );
  assert.equal(grant.status, 201);
  const grantJson = await grant.json();
  assert.equal(grantJson.mirror, 'kv');
  assert.equal(grantJson.access_version, 1);

  const revoke = await handleRequest(
    request('/api/access/telesales/revoke', {
      method: 'POST',
      token: authToken('owner@example.com'),
      body: { brand_id: BRAND_ID, member_email: 'agent@example.com' },
    }),
    env,
  );
  assert.equal(revoke.status, 200);
  const revokeJson = await revoke.json();
  assert.equal(revokeJson.mirror, 'kv');
  assert.equal(revokeJson.access_version, 2);

  const mirrorKey = `telesales:access:${BRAND_ID}:${emailHash('agent@example.com')}`;
  const tombstone = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(mirrorKey));
  assert.equal(tombstone.status, 'revoked');
  assert.equal(tombstone.access_version, 2);
  assert.equal(tombstone.client_id, CLIENT_ID);

  // Immediately 403 on next request with revoked metadata and zero Neon queries.
  const noDbEnv = baseEnv(strictNoDb(), { SOCIAL_AGENT_WEBSITE_SERVICE_KV: env.SOCIAL_AGENT_WEBSITE_SERVICE_KV });
  const denied = await handleRequest(
    request(`/api/access/telesales/invoices?brand_id=${BRAND_ID}`, { token: authToken('agent@example.com') }),
    noDbEnv,
  );
  assert.equal(denied.status, 403);
  const deniedJson = await denied.json();
  assert.equal(deniedJson.error, 'permission_denied');
  assert.equal(deniedJson.revoked, true);
  assert.equal(deniedJson.access_version, 2);
});

test('KV mirror failure fails closed with HTTP 503 kv_mirror_failed and retryable: true', async () => {
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.startsWith('begin') || text.startsWith('commit') || text.startsWith('rollback') || text.includes('set_config')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('from public.profiles p') && !text.includes('order by')) {
      return { rows: [roleRow('super_admin', [], 'active', 'admin@example.com')], rowCount: 1 };
    }
    if (text.includes('update public.profiles')) {
      return { rows: [roleRow('sub_admin', ['qr.manage'], 'active', 'sub@example.com')], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db, { SOCIAL_AGENT_WEBSITE_SERVICE_KV: throwingKv(true) });
  const res = await handleRequest(
    request('/api/access/roles', {
      method: 'POST',
      token: authToken('admin@example.com'),
      body: { email: 'sub@example.com', role: 'sub_admin', permissions: ['qr.manage'] },
    }),
    env,
  );
  assert.equal(res.status, 503);
  const json = await res.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, 'kv_mirror_failed');
  assert.equal(json.retryable, true);
});

test('teacher grant writes scope keys and revoke tombstones + cleans stale teacher:scope:* keys', async () => {
  const brandKv = listKv();
  const socialKv = listKv();
  const membership = {
    id: 'tm-1',
    brand_id: BRAND_ID,
    teacher_email: 'teach@example.com',
    brand_name: 'Acme',
    brand_unique_code: 'acme',
    teacher_scope: [{ course_id: 'math-101', subjects: ['Algebra'] }],
    teacher_features: ['live_class_join', 'exam_khata_review'],
    status: 'active',
    granted_by_email: 'owner@example.com',
    created_at: '',
    updated_at: '',
  };
  let revoked = false;
  const db = fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.startsWith('begin') || text.startsWith('commit') || text.startsWith('rollback') || text.includes('set_config')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('from public.profiles p')) return { rows: [], rowCount: 0 };
    if (text.includes('select id from public.profiles')) return { rows: [{ id: '44444444-4444-4444-8444-444444444444' }], rowCount: 1 };
    if (text.includes('from public.brands b')) return { rows: [OWNER], rowCount: 1 };
    if (text.includes('into public.brand_memberships')) return { rows: [membership], rowCount: 1 };
    if (text.includes('update public.brand_memberships')) {
      return { rows: [revoked ? { ...membership, status: 'revoked' } : membership], rowCount: 1 };
    }
    if (text.includes('teacher_email')) {
      return { rows: revoked ? [] : [membership], rowCount: revoked ? 0 : 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const env = baseEnv(db, { BRAND_KV: brandKv, SOCIAL_AGENT_WEBSITE_SERVICE_KV: socialKv });

  const grant = await handleRequest(
    request('/api/access/teachers', {
      method: 'POST',
      token: authToken('owner@example.com'),
      body: {
        brand_id: BRAND_ID,
        teacher_email: 'teach@example.com',
        scope: [{ course_id: 'math-101', subjects: ['Algebra'] }],
        features: ['live_class_join', 'exam_khata_review'],
      },
    }),
    env,
  );
  assert.equal(grant.status, 201, await grant.clone().text());
  assert.equal(brandKv.store.has('teacher:scope:acme:math-101:Algebra'), true);

  revoked = true;
  const revoke = await handleRequest(
    request('/api/access/teachers/revoke', {
      method: 'POST',
      token: authToken('owner@example.com'),
      body: { brand_id: BRAND_ID, teacher_email: 'teach@example.com' },
    }),
    env,
  );
  assert.equal(revoke.status, 200);
  const revokeJson = await revoke.json();
  assert.equal(revokeJson.mirror, 'kv');
  assert.equal(revokeJson.access_version, 2);

  const raw = JSON.parse(socialKv.store.get(`teacher:access:${emailHash('teach@example.com')}`));
  assert.equal(raw.status, 'revoked');
  assert.equal(raw.access_version, 2);
  assert.equal(brandKv.store.has('teacher:scope:acme:math-101:Algebra'), false);
});

test('management first-load seeds missing KV mirrors automatically', async () => {
  const db = accessDb({
    role: roleRow('super_admin', [], 'active', 'admin@example.com'),
    roles: [roleRow('sub_admin', ['pricing.edit'], 'active', 'sub@example.com')],
  });
  const env = baseEnv(db);
  const res = await handleRequest(request('/api/access/roles', { token: authToken('admin@example.com') }), env);
  assert.equal(res.status, 200);
  const key = `role:access:${emailHash('sub@example.com')}`;
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(key), true);
  const seeded = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(key));
  assert.equal(seeded.role, 'sub_admin');
  assert.deepEqual(seeded.permissions, ['pricing.edit']);
  assert.equal(seeded.access_version, 1);
});

test('seed helpers stay compatible with revoked status checks', async () => {
  const env = baseEnv(strictNoDb());
  await seedTelesalesMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, BRAND_ID, 'rev@example.com', {
    status: 'revoked',
    access_version: 5,
  });
  await seedTeacherMirror(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'revteach@example.com', {
    status: 'revoked',
    access_version: 6,
  });
  const tsRes = await handleRequest(
    request(`/api/access/telesales/access?brand_id=${BRAND_ID}`, { token: authToken('rev@example.com') }),
    env,
  );
  assert.equal(tsRes.status, 403);
  const tsJson = await tsRes.json();
  assert.equal(tsJson.revoked, true);
  assert.equal(tsJson.access_version, 5);

  const teacherRes = await handleRequest(
    request('/api/access/teacher/me', { token: authToken('revteach@example.com') }),
    env,
  );
  assert.equal(teacherRes.status, 403);
});
