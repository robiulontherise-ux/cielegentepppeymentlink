import { createHash, createHmac } from 'node:crypto';

export function emailHash(email) {
  return createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
}

export const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
export const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
export const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
export const BRAND_ID = '22222222-2222-4222-8222-222222222222';

export function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function authToken(email = 'owner@example.com', clientId = CLIENT_ID) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: email,
    client_id: clientId,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

export function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

// Injects a fake pg Client through the test-only `__testDbClient` hook in db.js.
export function fakeDb(handler) {
  const queries = [];
  class FakeClient {
    constructor(options) {
      this.options = options;
    }

    async connect() {}

    async end() {}

    async query(sql, params) {
      queries.push({ sql: String(sql), params: params || [] });
      return handler(String(sql), params || [], queries);
    }
  }
  return { queries, FakeClient };
}

export function baseEnv(db, extra = {}) {
  return {
    JWT_Secret: JWT_SECRET,
    HMAC_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    accessmaintain: { connectionString: 'postgres://test-hyperdrive' },
    ...(db ? { __testDbClient: db.FakeClient } : {}),
    ...extra,
  };
}

export function request(path, { method = 'GET', token = '', body = null, headers = {} } = {}) {
  return new Request(`https://socialagent.site${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

// A `public.profiles` row as `findRole()` / `listRoles()` read it. The role itself
// is derived from the existing columns (is_super_admin / is_sub_admin / permissions
// / brand_memberships / influencer_profiles) — there is no role table.
export function roleRow(role = 'super_admin', permissions = [], status = 'active', email = 'admin@example.com') {
  return {
    email,
    status,
    is_super_admin: role === 'super_admin',
    is_sub_admin: role === 'sub_admin',
    is_teacher: role === 'teacher',
    is_influencer: role === 'influencer',
    permissions,
    created_at: '',
    updated_at: '',
  };
}

export const PROFILE_ID = '44444444-4444-4444-8444-444444444444';

// Minimal SQL router for the fake client: profiles role lookup, brand owner,
// TeleSales grant and teacher memberships.
export function accessDb({
  role = null,
  owner = null,
  telesales = null,
  roles = [],
  teachers = [],
} = {}) {
  return fakeDb(async (sql) => {
    const text = sql.toLowerCase();
    if (text.startsWith('begin') || text.startsWith('commit') || text.startsWith('rollback')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('set_config')) return { rows: [], rowCount: 0 };
    if (text.includes('from public.brands b')) {
      return { rows: owner ? [owner] : [], rowCount: owner ? 1 : 0 };
    }
    if (text.includes('from public.tele_sales_action_access')) {
      return { rows: telesales ? [telesales] : [], rowCount: telesales ? 1 : 0 };
    }
    if (text.includes('teacher_email')) {
      return { rows: teachers, rowCount: teachers.length };
    }
    if (text.includes('from public.profiles p')) {
      if (text.includes('order by p.updated_at')) {
        const rows = roles.length ? roles : (role ? [role] : []);
        return { rows, rowCount: rows.length };
      }
      return { rows: role ? [role] : [], rowCount: role ? 1 : 0 };
    }
    if (text.includes('select id from public.profiles')) {
      return { rows: [{ id: PROFILE_ID }], rowCount: 1 };
    }
    if (text.includes('from public.invoices i')) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  });
}

export async function seedRoleMirror(kv, email, {
  role = 'super_admin',
  permissions = [],
  status = 'active',
  access_version = 1,
  granted_by_email = 'admin@example.com',
} = {}) {
  const normalized = String(email || '').trim().toLowerCase();
  const now = new Date().toISOString();
  await kv.put(`role:access:${emailHash(normalized)}`, JSON.stringify({
    email: normalized,
    role,
    status,
    permissions: status === 'revoked' ? [] : permissions,
    granted_by_email,
    access_version,
    created_at: '',
    updated_at: now,
    mirrored_at: now,
    ...(status === 'revoked' ? { revoked_at: now } : {}),
  }));
}

export async function seedTelesalesMirror(kv, brandId, email, overrides = {}) {
  const normalized = String(email || '').trim().toLowerCase();
  const now = new Date().toISOString();
  const status = overrides.status || 'active';
  await kv.put(`telesales:access:${String(brandId).trim()}:${emailHash(normalized)}`, JSON.stringify({
    id: overrides.id || 'ts-1',
    brand_id: String(brandId).trim(),
    client_id: overrides.client_id || CLIENT_ID,
    member_email: normalized,
    page_access: overrides.page_access || 'none',
    allowed_fields: status === 'revoked' ? [] : (overrides.allowed_fields || []),
    allowed_actions: status === 'revoked' ? [] : (overrides.allowed_actions || []),
    capabilities: status === 'revoked' ? [] : (overrides.capabilities || []),
    call_log: status === 'revoked' ? false : Boolean(overrides.call_log),
    status,
    granted_by_email: overrides.granted_by_email || 'owner@example.com',
    access_version: Number(overrides.access_version) || 1,
    updated_at: now,
    mirrored_at: now,
    ...(status === 'revoked' ? { revoked_at: now } : {}),
  }));
}

export async function seedTeacherMirror(kv, email, overrides = {}) {
  const normalized = String(email || '').trim().toLowerCase();
  const now = new Date().toISOString();
  const status = overrides.status || 'active';
  await kv.put(`teacher:access:${emailHash(normalized)}`, JSON.stringify({
    email: normalized,
    role: 'teacher',
    status,
    brands: status === 'revoked' ? [] : (overrides.brands || []),
    scope: status === 'revoked' ? [] : (overrides.scope || []),
    features: status === 'revoked' ? [] : (overrides.features || ['live_class_join', 'syllabus_view']),
    access_version: Number(overrides.access_version) || 1,
    updated_at: now,
    mirrored_at: now,
    ...(status === 'revoked' ? { revoked_at: now } : {}),
  }));
}
