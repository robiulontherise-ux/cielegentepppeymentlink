// Neon access for accessmaintainworker. Every statement is parameterized.
//
// This module is only reached from an authenticated admin route or an
// HMAC-signed internal route. Customer login, storefront and invoice-payment hot
// paths NEVER call it: TeleSales call history lives inside the client's
// permanent Durable Object (see checkoutworker/src/client-mfs-object.js).

import { withDb, uuidOrNull } from './db.js';
import {
  PERMISSION_KEYS,
  TEACHER_ROLE,
  normalizeEmail,
  normalizePermissions,
  roleFromProfile,
  telesalesAccessView,
  normalizeTeacherFeatures,
  normalizeTeacherScope,
} from './rbac.js';
import { commissionAmount, normalizeCouponCode, normalizeCouponStatus, roundMoney } from './coupons.js';


async function run(env, fn) {
  const outcome = await withDb(env, fn);
  if (!outcome.ok) {
    const error = new Error(outcome.error);
    error.code = outcome.code || 'db_error';
    throw error;
  }
  return outcome.result;
}

function clampLimit(value, fallback = 100, max = 200) {
  const numeric = Math.trunc(Number(value));
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.min(numeric, max);
}

// Additive-migration guard: returns the column names that actually exist on a
// table, so grants keep working before migration 0007 is applied (the new
// columns are simply skipped until then; the KV mirror still records them).
async function existingColumns(client, table) {
  try {
    const result = await client.query(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = $1`,
      [table],
    );
    return new Set(result.rows.map((row) => row.column_name));
  } catch {
    return new Set();
  }
}

// ---------- roles: `profiles` is the single source of truth ----------
//
// There is no `platform_roles` table. One row of `public.profiles` plus two EXISTS
// flags is the whole role model, so `is_super_admin`, `is_sub_admin`,
// `influencer_profiles` and `brand_memberships` keep their existing meaning and
// no data is duplicated.
//
// `to_jsonb(p) -> 'permissions'` is deliberate: the column is added by migration
// 0004, and a missing column must degrade to `[]` instead of a SQL error, so the
// API keeps answering before the migration is applied.

const PROFILE_ROLE_SELECT = `
  select lower(p.email) as email,
         p.is_super_admin,
         p.is_sub_admin,
         coalesce(to_jsonb(p) -> 'permissions', '[]'::jsonb) as permissions,
         exists (
           select 1 from public.brand_memberships bm
            where bm.client_id = p.id
              and bm.membership_role = 'teacher'
              and bm.status = 'active'
         ) as is_teacher,
         exists (
           select 1 from public.influencer_profiles ip
            where ip.user_id = p.id
              and lower(coalesce(ip.status, '')) = 'active'
         ) as is_influencer,
         p.created_at,
         p.updated_at
    from public.profiles p`;

const HAS_ANY_ROLE = `(p.is_super_admin
   or p.is_sub_admin
   or exists (select 1 from public.brand_memberships bm
               where bm.client_id = p.id and bm.membership_role = 'teacher' and bm.status = 'active')
   or exists (select 1 from public.influencer_profiles ip
               where ip.user_id = p.id and lower(coalesce(ip.status, '')) = 'active'))`;

async function profileIdByEmail(client, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const found = await client.query(
    'select id from public.profiles where lower(email) = lower($1) limit 1',
    [normalized],
  );
  return found.rows[0]?.id || null;
}

// Creates the profile row for an admin-supplied email (never for a customer).
async function ensureProfileId(client, email) {
  const existing = await profileIdByEmail(client, email);
  if (existing) return existing;
  const created = await client.query(
    `insert into public.profiles (email) values (lower($1))
     on conflict (email) do update set updated_at = now()
     returning id`,
    [normalizeEmail(email)],
  );
  return created.rows[0]?.id || null;
}

// Lets the `sync_profile_admin_permissions` trigger write the real auditor into
// `profile_admin_permissions.granted_by` inside the SAME transaction.
async function setActor(client, actorId) {
  if (!actorId) return;
  await client.query("select set_config('app.actor_profile_id', $1, true)", [String(actorId)]);
}

export async function findRole(env, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const result = await run(env, (client) => client.query(
    `${PROFILE_ROLE_SELECT} where lower(p.email) = lower($1) limit 1`,
    [normalized],
  ));
  return roleFromProfile(result.rows[0]);
}

export async function listRoles(env, role = '') {
  const wanted = typeof role === 'string' ? role.trim().toLowerCase() : '';
  const result = await run(env, (client) => client.query(
    `${PROFILE_ROLE_SELECT}
      where ${HAS_ANY_ROLE}
      order by p.updated_at desc nulls last
      limit 500`,
  ));
  return result.rows
    .map((row) => roleFromProfile(row))
    .filter(Boolean)
    .filter((row) => !wanted || row.role === wanted);
}

// Writes the role into `profiles` (or `brand_memberships` / `influencer_profiles`),
// then returns the freshly read role view. Never inserts a duplicate role table.
export async function upsertRole(env, {
  email,
  role,
  status = 'active',
  permissions = [],
  grantedByEmail = '',
  brandId = '',
}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const active = status === 'active';

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const profileId = await ensureProfileId(client, normalized);
      if (!profileId) {
        await client.query('rollback');
        return null;
      }
      await setActor(client, await profileIdByEmail(client, grantedByEmail));

      if (role === 'super_admin') {
        await client.query(
          `update public.profiles
              set is_super_admin = $2,
                  is_sub_admin = false,
                  permissions = case when $2 then $3::jsonb else '[]'::jsonb end,
                  updated_at = now()
            where id = $1`,
          [profileId, active, JSON.stringify([...PERMISSION_KEYS])],
        );
      } else if (role === 'sub_admin') {
        await client.query(
          `update public.profiles
              set is_sub_admin = $2,
                  is_super_admin = false,
                  permissions = $3::jsonb,
                  updated_at = now()
            where id = $1`,
          [profileId, active, JSON.stringify(active ? normalizePermissions(permissions) : [])],
        );
      } else if (role === TEACHER_ROLE) {
        await writeTeacherMembership(client, {
          brandId,
          teacherProfileId: profileId,
          status: active ? 'active' : 'ended',
          grantedByProfileId: await profileIdByEmail(client, grantedByEmail),
        });
      } else if (role === 'influencer') {
        await client.query(
          `insert into public.influencer_profiles (user_id, status)
           values ($1, $2)
           on conflict (user_id) do update set status = excluded.status, updated_at = now()`,
          [profileId, active ? 'active' : 'paused'],
        );
      } else {
        await client.query('rollback');
        return null;
      }

      const row = await client.query(`${PROFILE_ROLE_SELECT} where p.id = $1 limit 1`, [profileId]);
      await client.query('commit');
      return roleFromProfile(row.rows[0]);
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

// Revoking never deletes a row: the flag is cleared, the teacher membership is
// ended and the Sub-Admin grants are closed (the audit trail is preserved).
export async function deleteRole(env, email, { role = '', brandId = '' } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const wanted = typeof role === 'string' ? role.trim().toLowerCase() : '';

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const profileId = await profileIdByEmail(client, normalized);
      if (!profileId) {
        await client.query('rollback');
        return false;
      }
      let changed = 0;
      if (!wanted || wanted === 'super_admin') {
        const cleared = await client.query(
          'update public.profiles set is_super_admin = false, updated_at = now() where id = $1 and is_super_admin returning id',
          [profileId],
        );
        changed += cleared.rowCount;
      }
      if (!wanted || wanted === 'sub_admin') {
        const cleared = await client.query(
          `update public.profiles
              set is_sub_admin = false, permissions = '[]'::jsonb, updated_at = now()
            where id = $1 and is_sub_admin
            returning id`,
          [profileId],
        );
        changed += cleared.rowCount;
      }
      if (!wanted || wanted === TEACHER_ROLE) {
        const ended = await client.query(
          `update public.brand_memberships
              set status = 'ended', ended_at = coalesce(ended_at, now()), updated_at = now()
            where client_id = $1
              and membership_role = 'teacher'
              and status = 'active'
              and ($2::uuid is null or brand_id = $2::uuid)
            returning id`,
          [profileId, uuidOrNull(brandId)],
        );
        changed += ended.rowCount;
      }
      if (!wanted || wanted === 'influencer') {
        const paused = await client.query(
          `update public.influencer_profiles
              set status = 'paused', updated_at = now()
            where user_id = $1 and lower(coalesce(status, '')) = 'active'
            returning id`,
          [profileId],
        );
        changed += paused.rowCount;
      }
      await client.query('commit');
      return changed > 0;
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

// ---------- profiles / brand ownership ----------

export async function findProfile(env, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const result = await run(env, (client) => client.query(
    'select id, name, email from public.profiles where lower(email) = lower($1) limit 1',
    [normalized],
  ));
  return result.rows[0] || null;
}

export async function brandOwner(env, brandId) {
  const id = uuidOrNull(brandId);
  if (!id) return null;
  const result = await run(env, (client) => client.query(
    `select b.id as brand_id, p.id as client_id, lower(p.email) as email, p.name
       from public.brands b
       join public.profiles p on p.id = b.user_id
      where b.id = $1
      limit 1`,
    [id],
  ));
  return result.rows[0] || null;
}

export async function isBrandOwner(env, brandId, email) {
  const owner = await brandOwner(env, brandId);
  return Boolean(owner) && normalizeEmail(owner.email) === normalizeEmail(email);
}

// ---------- TeleSales access (EMAIL ONLY, existing tele_sales_action_access) ----------
//
// One row per (client, brand, member, action_key='invoice_panel') holds the whole
// panel grant:
//   page_access     none | view | edit
//   allowed_fields  19 invoice field keys (JSONB array)
//   allowed_actions 4 button keys        (JSONB array)
// The existing UNIQUE (client_id, brand_id, member_id, action_key) makes the
// upsert idempotent. Revoking only flips `status`, so no history is deleted and
// `tele_sales_action_logs` keeps its FK to the same member profile.

const TELESALES_PANEL_ACTION_KEY = 'invoice_panel';

const TELESALES_SELECT = `
  select t.id,
         t.brand_id,
         t.member_id,
         coalesce(t.member_email, lower(p.email)) as member_email,
         t.page_access,
         t.allowed_fields,
         t.allowed_actions,
         coalesce(to_jsonb(t) -> 'capabilities', '[]'::jsonb) as capabilities,
         coalesce(to_jsonb(t) -> 'call_log', 'false'::jsonb) as call_log,
         t.status,
         lower(coalesce(g.email, '')) as granted_by_email,
         t.updated_at
    from public.tele_sales_action_access t
    join public.profiles p on p.id = t.member_id
    left join public.profiles g on g.id = t.granted_by
   where t.action_key = '${TELESALES_PANEL_ACTION_KEY}'`;

export async function listTelesales(env, brandId) {
  const id = uuidOrNull(brandId);
  if (!id) return [];
  const result = await run(env, (client) => client.query(
    `${TELESALES_SELECT}
       and t.brand_id = $1
       and t.status in ('active', 'suspended')
     order by t.updated_at desc`,
    [id],
  ));
  return result.rows.map((row) => telesalesAccessView(row)).filter(Boolean);
}

export async function getTelesalesAccess(env, brandId, email) {
  const id = uuidOrNull(brandId);
  const member = normalizeEmail(email);
  if (!id || !member) return null;
  const result = await run(env, (client) => client.query(
    `${TELESALES_SELECT}
       and t.brand_id = $1
       and lower(coalesce(t.member_email, p.email)) = lower($2)
     order by t.updated_at desc
     limit 1`,
    [id, member],
  ));
  return result.rows[0] ? telesalesAccessView(result.rows[0]) : null;
}

export async function upsertTelesales(env, {
  clientId,
  brandId,
  memberEmail,
  pageAccess,
  allowedFields,
  allowedActions,
  capabilities = [],
  callLog = false,
  grantedByEmail,
}) {
  const brand = uuidOrNull(brandId);
  if (!brand) throw Object.assign(new Error('invalid_brand_id'), { code: 'invalid_brand_id' });
  const member = normalizeEmail(memberEmail);
  if (!member) throw Object.assign(new Error('invalid_email'), { code: 'invalid_email' });

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const memberId = await ensureProfileId(client, member);
      const grantedBy = await profileIdByEmail(client, grantedByEmail);
      const columns = await existingColumns(client, 'tele_sales_action_access');
      const hasCapabilities = columns.has('capabilities');
      const hasCallLog = columns.has('call_log');
      const capabilityList = Array.isArray(capabilities) ? capabilities : [];
      const result = await client.query(
        `insert into public.tele_sales_action_access
           (client_id, brand_id, member_id, member_email, action_key,
            page_access, allowed_fields, allowed_actions, status, granted_by, granted_at, updated_at
            ${hasCapabilities ? ', capabilities' : ''}
            ${hasCallLog ? ', call_log' : ''})
         values ($1, $2, $3, lower($4), $5, $6, $7::jsonb, $8::jsonb, 'active', $9, now(), now()
            ${hasCapabilities ? ', $10::jsonb' : ''}
            ${hasCallLog ? ', $11::boolean' : ''})
         on conflict (client_id, brand_id, member_id, action_key) do update
           set member_email = excluded.member_email,
               page_access = excluded.page_access,
               allowed_fields = excluded.allowed_fields,
               allowed_actions = excluded.allowed_actions,
               status = 'active',
               revoked_at = null,
               granted_by = excluded.granted_by,
               updated_at = now()
               ${hasCapabilities ? ', capabilities = excluded.capabilities' : ''}
               ${hasCallLog ? ', call_log = excluded.call_log' : ''}
         returning id, brand_id, member_id, member_email, page_access, allowed_fields,
                   allowed_actions, status, updated_at`,
        [
          uuidOrNull(clientId),
          brand,
          memberId,
          member,
          TELESALES_PANEL_ACTION_KEY,
          pageAccess,
          JSON.stringify(Array.isArray(allowedFields) ? allowedFields : []),
          JSON.stringify(Array.isArray(allowedActions) ? allowedActions : []),
          grantedBy,
          ...(hasCapabilities ? [JSON.stringify(capabilityList)] : []),
          ...(hasCallLog ? [callLog === true] : []),
        ],
      );
      await client.query('commit');
      const row = result.rows[0];
      return row ? telesalesAccessView({ ...row, capabilities: capabilityList, call_log: callLog === true, granted_by_email: grantedByEmail || '' }) : null;
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

export async function revokeTelesales(env, brandId, memberEmail) {
  const brand = uuidOrNull(brandId);
  const member = normalizeEmail(memberEmail);
  if (!brand || !member) return false;
  const result = await run(env, (client) => client.query(
    `update public.tele_sales_action_access t
        set status = 'revoked', revoked_at = coalesce(t.revoked_at, now()), updated_at = now()
      where t.brand_id = $1
        and t.action_key = '${TELESALES_PANEL_ACTION_KEY}'
        and t.status = 'active'
        and lower(coalesce(t.member_email, (select p.email from public.profiles p where p.id = t.member_id), '')) = lower($2)
      returning t.id`,
    [brand, member],
  ));
  return result.rowCount > 0;
}

// ---------- Teacher live-class access (EMAIL ONLY, brand_memberships) ----------
//
// `client_id` holds the TEACHER's profile id and `membership_role` is 'teacher'.
// Reusing brand_memberships keeps brand_id / granted_by FKs intact and gives the
// teacher zero access to invoices, payments or orders (see rbac.canSeePayments).

async function writeTeacherMembership(client, {
  brandId,
  teacherProfileId,
  status = 'active',
  grantedByProfileId = null,
  scope = [],
  features = [],
}) {
  const brand = uuidOrNull(brandId);
  if (!brand || !teacherProfileId) {
    throw Object.assign(new Error('brand_required'), { code: 'brand_required' });
  }
  const columns = await existingColumns(client, 'brand_memberships');
  const hasScope = columns.has('teacher_scope');
  const hasFeatures = columns.has('teacher_features');
  const scopeJson = JSON.stringify(normalizeTeacherScope(scope));
  const featuresJson = JSON.stringify(normalizeTeacherFeatures(features));
  const updated = await client.query(
    `update public.brand_memberships
        set status = $3,
            ended_at = case when $3 = 'active' then null else coalesce(ended_at, now()) end,
            granted_by = coalesce($4, granted_by),
            ${hasScope ? 'teacher_scope = $5::jsonb,' : ''}
            ${hasFeatures ? 'teacher_features = $6::jsonb,' : ''}
            updated_at = now()
      where brand_id = $1 and client_id = $2 and membership_role = 'teacher' and status = 'active'
      returning id`,
    [brand, teacherProfileId, status, grantedByProfileId, scopeJson, featuresJson],
  );
  if (updated.rowCount > 0) return updated.rows[0].id;
  const inserted = await client.query(
    `insert into public.brand_memberships
       (brand_id, client_id, membership_role, status, granted_by, started_at, created_at, updated_at
        ${hasScope ? ', teacher_scope' : ''}
        ${hasFeatures ? ', teacher_features' : ''})
     values ($1, $2, 'teacher', $3, $4, now(), now(), now()
        ${hasScope ? ', $5::jsonb' : ''}
        ${hasFeatures ? ', $6::jsonb' : ''})
     returning id`,
    [brand, teacherProfileId, status, grantedByProfileId, scopeJson, featuresJson],
  );
  return inserted.rows[0]?.id || '';
}

const TEACHER_SELECT = `
  select bm.id,
         bm.brand_id,
         lower(p.email) as teacher_email,
         b.name as brand_name,
         b.brand_unique_code,
         bm.status,
         coalesce(to_jsonb(bm) -> 'teacher_scope', '[]'::jsonb) as teacher_scope,
         coalesce(to_jsonb(bm) -> 'teacher_features', '[]'::jsonb) as teacher_features,
         lower(coalesce(g.email, '')) as granted_by_email,
         bm.created_at,
         bm.updated_at
    from public.brand_memberships bm
    join public.profiles p on p.id = bm.client_id
    join public.brands b on b.id = bm.brand_id
    left join public.profiles g on g.id = bm.granted_by
   where bm.membership_role = 'teacher'`;

export async function listTeachers(env, brandId) {
  const brand = uuidOrNull(brandId);
  if (!brand) return [];
  const result = await run(env, (client) => client.query(
    `${TEACHER_SELECT} and bm.brand_id = $1
     order by bm.updated_at desc`,
    [brand],
  ));
  return result.rows;
}

export async function upsertTeacher(env, {
  clientId,
  brandId,
  teacherEmail,
  status = 'active',
  scope = [],
  features = [],
  grantedByEmail = '',
}) {
  const brand = uuidOrNull(brandId);
  if (!brand) throw Object.assign(new Error('invalid_brand_id'), { code: 'invalid_brand_id' });
  const teacher = normalizeEmail(teacherEmail);
  if (!teacher) throw Object.assign(new Error('invalid_email'), { code: 'invalid_email' });

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const teacherProfileId = await ensureProfileId(client, teacher);
      const grantedBy = await profileIdByEmail(client, grantedByEmail);
      const membershipId = await writeTeacherMembership(client, {
        brandId: brand,
        teacherProfileId,
        status: status === 'active' ? 'active' : 'ended',
        grantedByProfileId: grantedBy,
        scope,
        features,
      });
      const row = await client.query(`${TEACHER_SELECT} and bm.id = $1 limit 1`, [membershipId]);
      await client.query('commit');
      return row.rows[0] || {
        id: membershipId,
        brand_id: brand,
        teacher_email: teacher,
        status: status === 'active' ? 'active' : 'ended',
        teacher_scope: normalizeTeacherScope(scope),
        teacher_features: normalizeTeacherFeatures(features),
        granted_by_email: normalizeEmail(grantedByEmail),
      };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

export async function revokeTeacher(env, brandId, teacherEmail) {
  const brand = uuidOrNull(brandId);
  const teacher = normalizeEmail(teacherEmail);
  if (!brand || !teacher) return false;
  const result = await run(env, (client) => client.query(
    `update public.brand_memberships bm
        set status = 'ended', ended_at = coalesce(bm.ended_at, now()), updated_at = now()
       from public.profiles p
      where p.id = bm.client_id
        and bm.brand_id = $1
        and bm.membership_role = 'teacher'
        and bm.status = 'active'
        and lower(p.email) = lower($2)
      returning bm.id`,
    [brand, teacher],
  ));
  return result.rowCount > 0;
}

// Every brand this teacher may see (live class + syllabus only).
export async function teacherBrands(env, email) {
  const teacher = normalizeEmail(email);
  if (!teacher) return [];
  const result = await run(env, (client) => client.query(
    `${TEACHER_SELECT} and bm.status = 'active' and lower(p.email) = lower($1)
     order by b.name asc`,
    [teacher],
  ));
  return result.rows;
}

// Hot-path shape for the Teacher Self-Panel: every active brand row with its
// scope + features, plus merged unions. Used on grant (mirror source) only —
// daily reads come from the KV mirror written right after this.
export async function getTeacherAccessByEmail(env, email) {
  const rows = await teacherBrands(env, email);
  const scope = [];
  const features = [];
  for (const row of rows) {
    for (const entry of normalizeTeacherScope(row.teacher_scope)) {
      const existing = scope.find((item) => item.course_id === entry.course_id);
      if (existing) {
        for (const subject of entry.subjects) {
          if (!existing.subjects.includes(subject)) existing.subjects.push(subject);
        }
      } else {
        scope.push(entry);
      }
    }
    for (const feature of normalizeTeacherFeatures(row.teacher_features)) {
      if (!features.includes(feature)) features.push(feature);
    }
  }
  return { brands: rows, scope, features };
}

// ---------- invoices (read + the 4 action buttons) ----------

const INVOICE_SELECT = `
  select i.id, i.brand_id, i.invoice_number, i.product_name, i.product_type,
         i.customer_name, i.customer_phone, i.customer_email, i.customer_address,
         i.sender_number, i.gateway_used, coalesce(i.trx_id, i.transaction_id) as trx_id,
         i.amount, i.total_amount, i.product_price, i.status, i.created_at,
         coalesce((i.metadata->>'is_full_cod') in ('true', 't', '1'), false) as is_full_cod,
         i.advance_amount, i.tele_sales_cod_status,
         i.metadata->>'authenticity_type' as authenticity_type
    from public.invoices i`;

export async function listInvoices(env, brandId, limit = 100) {
  const brand = uuidOrNull(brandId);
  if (!brand) return [];
  const result = await run(env, (client) => client.query(
    `${INVOICE_SELECT} where i.brand_id = $1 order by i.created_at desc limit $2`,
    [brand, clampLimit(limit)],
  ));
  return result.rows;
}

export async function getInvoice(env, brandId, invoiceId) {
  const brand = uuidOrNull(brandId);
  const invoice = uuidOrNull(invoiceId);
  if (!brand || !invoice) return null;
  const result = await run(env, (client) => client.query(
    `${INVOICE_SELECT} where i.id = $1 and i.brand_id = $2 limit 1`,
    [invoice, brand],
  ));
  return result.rows[0] || null;
}

const FINAL_STATUSES = new Set(['paid', 'cancelled', 'expired', 'failed', 'refunded']);

export async function applyInvoiceAction(env, {
  brandId,
  invoiceId,
  actionKey,
  memberEmail = '',
  actionNote = '',
  trxId = '',
}) {
  const brand = uuidOrNull(brandId);
  const invoice = uuidOrNull(invoiceId);
  if (!brand || !invoice) return { ok: false, error: 'invalid_invoice' };

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const locked = await client.query(
        `select i.id, i.status, i.tele_sales_cod_status,
                coalesce((i.metadata->>'is_full_cod') in ('true', 't', '1'), false) as is_full_cod,
                b.user_id as client_id
           from public.invoices i
           join public.brands b on b.id = i.brand_id
          where i.id = $1 and i.brand_id = $2
          for update of i`,
        [invoice, brand],
      );
      const current = locked.rows[0];
      if (!current) {
        await client.query('rollback');
        return { ok: false, error: 'invoice_not_found' };
      }

      const status = String(current.status || '').toLowerCase();
      const codStatus = String(current.tele_sales_cod_status || '').toLowerCase();
      let setSql = '';
      let newStatus = current.status;
      let newCodStatus = current.tele_sales_cod_status;
      let already = false;
      let params = [];

      if (actionKey === 'verify_manual') {
        if (status === 'paid') already = true;
        else if (FINAL_STATUSES.has(status)) return { ok: false, error: 'invoice_closed' };
        else {
          setSql = `status = 'paid', paid_at = coalesce(paid_at, now()), trx_id = coalesce(trx_id, $3)`;
          newStatus = 'paid';
          params = [String(trxId || '').slice(0, 80)];
        }
      } else if (actionKey === 'cancel_invoice') {
        if (status === 'paid') return { ok: false, error: 'already_paid' };
        if (FINAL_STATUSES.has(status)) already = true;
        else {
          setSql = `status = 'cancelled'`;
          newStatus = 'cancelled';
        }
      } else if (actionKey === 'mark_failed') {
        if (status === 'paid') return { ok: false, error: 'already_paid' };
        if (status === 'failed') already = true;
        else {
          setSql = `status = 'failed'`;
          newStatus = 'failed';
        }
      } else if (actionKey === 'confirm_full_cod') {
        if (!current.is_full_cod) return { ok: false, error: 'not_full_cod' };
        if (codStatus === 'confirmed') already = true;
        else {
          const member = memberEmail
            ? await client.query('select id from public.profiles where lower(email) = lower($1) limit 1', [memberEmail])
            : { rows: [] };
          setSql = `tele_sales_cod_status = 'confirmed',
                    tele_sales_cod_confirmed_at = now(),
                    tele_sales_cod_confirmed_by = $3,
                    tele_sales_cod_note = coalesce($4, tele_sales_cod_note)`;
          newCodStatus = 'confirmed';
          params = [member.rows[0]?.id || null, String(actionNote || '').slice(0, 500) || null];
        }
      } else {
        await client.query('rollback');
        return { ok: false, error: 'invalid_action' };
      }

      if (already) {
        await client.query('commit');
        return {
          ok: true,
          already: true,
          action_key: actionKey,
          invoice_id: invoice,
          status: newStatus,
          tele_sales_cod_status: newCodStatus,
        };
      }

      const updated = await client.query(
        `update public.invoices set ${setSql} where id = $1 and brand_id = $2 returning id, status, tele_sales_cod_status`,
        [invoice, brand, ...params],
      );
      const member = memberEmail
        ? await client.query('select id from public.profiles where lower(email) = lower($1) limit 1', [memberEmail])
        : { rows: [] };
      await client.query(
        `insert into public.tele_sales_action_logs
           (client_id, brand_id, invoice_id, member_id, action_key,
            old_invoice_status, new_invoice_status, old_cod_status, new_cod_status, action_note)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          uuidOrNull(current.client_id),
          brand,
          invoice,
          member.rows[0]?.id || null,
          actionKey,
          current.status,
          updated.rows[0]?.status || newStatus,
          current.tele_sales_cod_status,
          updated.rows[0]?.tele_sales_cod_status || newCodStatus,
          String(actionNote || '').slice(0, 500),
        ],
      );

      await client.query('commit');
      return {
        ok: true,
        already: false,
        action_key: actionKey,
        invoice_id: invoice,
        status: updated.rows[0]?.status || newStatus,
        tele_sales_cod_status: updated.rows[0]?.tele_sales_cod_status || newCodStatus,
      };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

// ---------- influencer coupons ----------

export async function findCoupon(env, code) {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return null;
  const result = await run(env, (client) => client.query(
    `select id, influencer_profile_id, coalesce(code, coupon_code) as code, influencer_email,
            discount_pct, commission_pct, max_uses, used_count, status, valid_from, valid_until, updated_at
       from public.influencer_coupons
      where upper(coalesce(code, coupon_code)) = upper($1)
      limit 1`,
    [normalized],
  ));
  return result.rows[0] || null;
}

// Idempotent by `invoice_no`: a retried PAID callback never double-counts.
export async function redeemCoupon(env, {
  code,
  invoiceNo,
  buyerEmail = '',
  grossAmount = 0,
  netPaidAmount = 0,
  discountAmount: discountIn = 0,
  currency = 'BDT',
}) {
  const normalized = normalizeCouponCode(code);
  const invoice = typeof invoiceNo === 'string' ? invoiceNo.trim().slice(0, 128) : '';
  if (!normalized || !invoice) return { ok: false, error: 'invalid_input' };

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const found = await client.query(
        `select id, influencer_profile_id, coalesce(code, coupon_code) as code, influencer_email,
                discount_pct, commission_pct, max_uses, used_count, status, valid_from, valid_until
           from public.influencer_coupons
          where upper(coalesce(code, coupon_code)) = upper($1)
          for update`,
        [normalized],
      );
      const coupon = found.rows[0];
      if (!coupon) {
        await client.query('rollback');
        return { ok: false, error: 'coupon_not_found' };
      }
      if (normalizeCouponStatus(coupon.status) !== 'active') {
        await client.query('rollback');
        return { ok: false, error: 'coupon_inactive' };
      }
      const maxUses = coupon.max_uses === null || coupon.max_uses === undefined ? null : Math.trunc(Number(coupon.max_uses));
      const used = Math.trunc(Number(coupon.used_count)) || 0;
      if (maxUses === null) {
        await client.query('rollback');
        return { ok: false, error: 'quota_not_set' };
      }
      if (maxUses <= 0) {
        await client.query('rollback');
        return { ok: false, error: 'coupon_blocked' };
      }
      if (used >= maxUses) {
        await client.query('rollback');
        return { ok: false, error: 'coupon_exhausted' };
      }

      const gross = roundMoney(grossAmount);
      const net = roundMoney(netPaidAmount);
      const discount = roundMoney(discountIn);
      const commission = commissionAmount(net, coupon.commission_pct ?? coupon.commission_percent);
      const inserted = await client.query(
        `insert into public.influencer_conversions
           (influencer_profile_id, coupon_id, invoice_id, customer_id, order_amount,
            discount_amount, commission_amount, order_status, payout_status, used_at,
            invoice_no, buyer_email, gross_amount, net_paid_amount, currency)
         values ($1, $2, null, null, $3, $4, $5, 'paid', 'pending', now(), $6, $7, $8, $9, $10)
         on conflict (invoice_no) where invoice_no is not null do nothing
         returning id`,
        [
          coupon.influencer_profile_id,
          coupon.id,
          gross,
          discount,
          commission,
          invoice,
          normalizeEmail(buyerEmail),
          gross,
          net,
          String(currency || 'BDT').trim().toUpperCase().slice(0, 8) || 'BDT',
        ],
      );
      const already = inserted.rowCount === 0;
      if (already) {
        const existing = await client.query(
          'select id, commission_amount from public.influencer_conversions where invoice_no = $1 limit 1',
          [invoice],
        );
        await client.query('commit');
        return {
          ok: true,
          already: true,
          conversion_id: existing.rows[0]?.id || '',
          code: normalizeCouponCode(coupon.code),
          commission_amount: Number(existing.rows[0]?.commission_amount || commission),
          gross_amount: gross,
          net_paid_amount: net,
          discount_amount: discount,
          currency: String(currency || 'BDT').toUpperCase(),
        };
      }
      await client.query(
        'update public.influencer_coupons set used_count = used_count + 1, updated_at = now() where id = $1',
        [coupon.id],
      );
      await client.query('commit');
      return {
        ok: true,
        already: false,
        conversion_id: inserted.rows[0]?.id || '',
        code: normalizeCouponCode(coupon.code),
        commission_amount: commission,
        gross_amount: gross,
        net_paid_amount: net,
        discount_amount: discount,
        currency: String(currency || 'BDT').toUpperCase(),
      };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      throw error;
    }
  });
}

// ---------- influencer dashboard / admin management ----------

export async function influencerDashboard(env, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return [];
  const result = await run(env, (client) => client.query(
    `select c.id, coalesce(c.code, c.coupon_code) as code, c.discount_pct, c.commission_pct,
            c.max_uses, c.used_count, c.status, c.valid_from, c.valid_until, c.updated_at,
            (select count(*) from public.influencer_conversions v where v.coupon_id = c.id) as conversions,
            (select coalesce(sum(v.gross_amount), 0) from public.influencer_conversions v where v.coupon_id = c.id) as gross_sales,
            (select coalesce(sum(v.net_paid_amount), 0) from public.influencer_conversions v where v.coupon_id = c.id) as net_sales,
            (select coalesce(sum(v.commission_amount), 0) from public.influencer_conversions v where v.coupon_id = c.id) as commission_earned
       from public.influencer_coupons c
      where lower(coalesce(c.influencer_email, '')) = lower($1)
         or c.influencer_profile_id in (
              select ip.id from public.influencer_profiles ip
              join public.profiles p on p.id = ip.user_id
             where lower(p.email) = lower($1))
      order by c.updated_at desc`,
    [normalized],
  ));
  return result.rows;
}

export async function listInfluencers(env) {
  const coupons = await run(env, (client) => client.query(
    `select c.id, coalesce(c.code, c.coupon_code) as code,
            coalesce(c.influencer_email, p.email) as influencer_email,
            c.discount_pct, c.commission_pct, c.max_uses, c.used_count, c.status, c.updated_at,
            (select count(*) from public.influencer_conversions v where v.coupon_id = c.id) as conversions,
            (select coalesce(sum(v.commission_amount), 0) from public.influencer_conversions v where v.coupon_id = c.id) as commission_earned
       from public.influencer_coupons c
       left join public.influencer_profiles ip on ip.id = c.influencer_profile_id
       left join public.profiles p on p.id = ip.user_id
      order by c.updated_at desc
      limit 200`,
  ));
  const roles = await listRoles(env, 'influencer');
  return { coupons: coupons.rows, roles };
}

export async function upsertInfluencer(env, {
  email,
  status = 'active',
  code = '',
  discountPct = 10,
  commissionPct = 40,
  maxUses,
  grantedByEmail = '',
}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { ok: false, error: 'invalid_email' };
  const quotaProvided = maxUses !== undefined;
  const quotaValue = quotaProvided ? (maxUses === null ? null : Math.max(Math.trunc(Number(maxUses)) || 0, 0)) : null;
  const couponStatus = status === 'suspended' ? 'paused' : 'active';
  const profileStatus = status === 'suspended' ? 'paused' : 'active';

  return run(env, async (client) => {
    await client.query('begin');
    try {
      const profile = await client.query(
        `insert into public.profiles (email)
         values (lower($1))
         on conflict (email) do update set updated_at = now()
         returning id`,
        [normalized],
      );
      const profileId = profile.rows[0]?.id;
      if (!profileId) {
        await client.query('rollback');
        return { ok: false, error: 'profile_failed' };
      }
      const influencer = await client.query(
        `insert into public.influencer_profiles (user_id, status)
         values ($1, $2)
         on conflict (user_id) do update set status = excluded.status, updated_at = now()
         returning id`,
        [profileId, profileStatus],
      );
      const influencerProfileId = influencer.rows[0]?.id;
      let coupon = null;
      if (code) {
        const existing = await client.query(
          'select id from public.influencer_coupons where influencer_profile_id = $1 limit 1',
          [influencerProfileId],
        );
        if (existing.rows[0]?.id) {
          const updated = await client.query(
            `update public.influencer_coupons
                set coupon_code = $2, code = $2, influencer_email = $3,
                    discount_pct = $4, commission_pct = $5,
                    customer_discount_percent = $4, commission_percent = $5,
                    max_uses = case when $6::boolean then $7::int else max_uses end,
                    status = $8, updated_at = now()
              where influencer_profile_id = $1
              returning id, coalesce(code, coupon_code) as code, max_uses, used_count, status`,
            [influencerProfileId, code, normalized, discountPct, commissionPct, quotaProvided, quotaValue, couponStatus],
          );
          coupon = updated.rows[0] || null;
        } else {
          const inserted = await client.query(
            `insert into public.influencer_coupons
               (influencer_profile_id, coupon_code, customer_discount_percent, commission_percent,
                status, code, influencer_email, discount_pct, commission_pct, max_uses, used_count)
             values ($1, $2, $3, $4, $5, $2, $6, $3, $4, $7, 0)
             returning id, coalesce(code, coupon_code) as code, max_uses, used_count, status`,
            [influencerProfileId, code, discountPct, commissionPct, couponStatus, normalized, quotaValue],
          );
          coupon = inserted.rows[0] || null;
        }
      }
      await client.query('commit');
      return { ok: true, profile_id: profileId, influencer_profile_id: influencerProfileId, coupon };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      if (error?.code === '23505') return { ok: false, error: 'code_taken' };
      throw error;
    }
  });
}

export async function setCouponQuota(env, code, maxUses) {

  const normalized = normalizeCouponCode(code);
  if (!normalized) return { ok: false, error: 'invalid_code' };
  const value = maxUses === null ? null : Math.max(Math.trunc(Number(maxUses)) || 0, 0);
  const result = await run(env, (client) => client.query(
    `update public.influencer_coupons
        set max_uses = $2, updated_at = now()
      where upper(coalesce(code, coupon_code)) = upper($1)
      returning id, coalesce(code, coupon_code) as code, max_uses, used_count`,
    [normalized, value],
  ));
  return result.rows[0] ? { ok: true, coupon: result.rows[0] } : { ok: false, error: 'coupon_not_found' };
}

// Super Admin: edit discount / commission / quota / status in ONE statement.
// The existing `sync_influencer_coupon_percents` trigger keeps the legacy
// `customer_discount_percent` / `commission_percent` pair identical, so both are set here.
// No row is ever deleted and `used_count` is never rewritten.
export async function updateCouponTerms(env, code, { discountPct, commissionPct, maxUses, status }) {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return { ok: false, error: 'invalid_code' };
  const hasQuota = maxUses !== undefined;
  const quota = hasQuota ? (maxUses === null ? null : Math.max(Math.trunc(Number(maxUses)) || 0, 0)) : null;
  const couponStatus = status ? normalizeCouponStatus(status) : null;
  const result = await run(env, (client) => client.query(
    `update public.influencer_coupons
        set discount_pct = $2,
            commission_pct = $3,
            customer_discount_percent = $2,
            commission_percent = $3,
            max_uses = case when $4::boolean then $5::int else max_uses end,
            status = coalesce($6, status),
            updated_at = now()
      where upper(coalesce(code, coupon_code)) = upper($1)
      returning id, influencer_profile_id, coalesce(code, coupon_code) as code, influencer_email,
                discount_pct, commission_pct, max_uses, used_count, status, valid_from, valid_until, updated_at`,
    [normalized, discountPct, commissionPct, hasQuota, quota, couponStatus],
  ));
  return result.rows[0] ? { ok: true, coupon: result.rows[0] } : { ok: false, error: 'coupon_not_found' };
}

export async function renameCoupon(env, email, code) {
  const normalized = normalizeEmail(email);
  const next = normalizeCouponCode(code);
  if (!normalized || !next) return { ok: false, error: 'invalid_code' };
  try {
    const result = await run(env, (client) => client.query(
      `update public.influencer_coupons c
          set coupon_code = $2, code = $2, updated_at = now()
        where lower(coalesce(c.influencer_email, '')) = lower($1)
           or c.influencer_profile_id in (
                select ip.id from public.influencer_profiles ip
                join public.profiles p on p.id = ip.user_id
               where lower(p.email) = lower($1))
        returning c.id, coalesce(c.code, c.coupon_code) as code`,
      [normalized, next],
    ));
    return result.rows[0] ? { ok: true, coupon: result.rows[0] } : { ok: false, error: 'coupon_not_found' };
  } catch (error) {
    if (error?.code === '23505') return { ok: false, error: 'code_taken' };
    throw error;
  }
}
