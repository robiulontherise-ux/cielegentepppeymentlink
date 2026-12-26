-- 0004_access_maintain_roles_coupons.sql
--
-- SAFE + IDEMPOTENT + NON-DESTRUCTIVE.
--   * It only CREATES missing columns / indexes / triggers and backfills NULLs.
--   * It NEVER drops, truncates or renames an existing table or column, and it
--     never deletes a row. Live `profiles`, `influencer_*`, `tele_sales_*`,
--     `client_resource_access` and `brand_memberships` data stays untouched.
--   * It does NOT create `platform_roles` / `telesales_access`: those would be
--     duplicates of the tables that already exist in `neondb` (see ROLE MODEL).
--
-- Apply manually (never auto-run by a Worker):
--   psql "$NEON_DATABASE_URL" -f worker/migrations/0004_access_maintain_roles_coupons.sql
--
-- ROLE MODEL (single source of truth, zero duplicate tables)
--   super_admin  -> public.profiles.is_super_admin
--   sub_admin    -> public.profiles.is_sub_admin + public.profiles.permissions (8 keys)
--                   mirrored 1:1 into public.profile_admin_permissions
--                   through public.admin_permission_catalog (same transaction)
--   teacher      -> public.brand_memberships.membership_role = 'teacher'
--                   (email -> profiles.id, brand scoped, never sees payments)
--   influencer   -> public.influencer_profiles (status = 'active')
--
-- First Super Admin bootstrap (NO email is hardcoded in code):
--   update public.profiles
--      set is_super_admin = true,
--          permissions = '["pricing.edit","pricing.visibility","qr.manage",
--                          "influencers.manage","coupons.quota","subadmins.manage",
--                          "invoices.view","invoices.audit"]'::jsonb
--    where lower(email) = lower('<YOUR-ADMIN-EMAIL>');
--   insert into public.profiles (email) values (lower('<YOUR-ADMIN-EMAIL>'))
--   on conflict (email) do nothing;

begin;

-- ---------------------------------------------------------------------------
-- 1. profiles: the 8 Sub-Admin button permissions live next to is_sub_admin.
--    `to_jsonb(profiles)->>'permissions'` is how the Worker reads this column
--    safely, so the API keeps answering even before this migration is applied.
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists permissions jsonb not null default '[]'::jsonb;

comment on column public.profiles.permissions is
  'Sub-Admin button permissions (8 keys). Super Admin always has all 8. Kept in sync with profile_admin_permissions by trg_profiles_sync_admin_permissions.';

-- ---------------------------------------------------------------------------
-- 2. admin_permission_catalog: the 8 exact dashboard button keys.
-- ---------------------------------------------------------------------------
create unique index if not exists admin_permission_catalog_permission_key_uidx
  on public.admin_permission_catalog (permission_key);

insert into public.admin_permission_catalog (permission_key, page_key, action_key, label)
values
  ('pricing.edit',        'pricing',    'edit',       'Edit service price'),
  ('pricing.visibility',  'pricing',    'visibility', 'Show / hide a service'),
  ('qr.manage',           'payments',   'qr',         'Payment QR upload'),
  ('influencers.manage',  'influencers','manage',     'Add / edit influencers'),
  ('coupons.quota',       'coupons',    'quota',      'Set coupon max_uses'),
  ('subadmins.manage',    'subadmins',  'manage',     'Grant / revoke sub-admins'),
  ('invoices.view',       'invoices',   'view',       'View invoices'),
  ('invoices.audit',      'invoices',   'audit',      'Audit invoice actions')
on conflict (permission_key) do update
  set page_key = excluded.page_key,
      action_key = excluded.action_key,
      label = excluded.label;

-- ---------------------------------------------------------------------------
-- 3. profile_admin_permissions: one active row per (profile, permission).
--    Existing rows are preserved; only the index and the sync trigger are new.
-- ---------------------------------------------------------------------------
create unique index if not exists profile_admin_permissions_active_uidx
  on public.profile_admin_permissions (profile_id, permission_id)
  where status = 'active';

create or replace function public.sync_profile_admin_permissions()
returns trigger
language plpgsql
as $$
declare
  actor uuid;
  wanted jsonb;
begin
  -- The Worker sets `app.actor_profile_id` inside its transaction; a manual SQL
  -- edit falls back to the profile itself. Never NULL (granted_by is NOT NULL).
  begin
    actor := nullif(current_setting('app.actor_profile_id', true), '')::uuid;
  exception when others then
    actor := null;
  end;
  if actor is null then
    actor := new.id;
  end if;

  if new.is_sub_admin is not true then
    -- Demotion: keep the audit trail, only close the active grants.
    update public.profile_admin_permissions
       set status = 'revoked', revoked_at = coalesce(revoked_at, now())
     where profile_id = new.id and status = 'active';
    return new;
  end if;

  wanted := case
    when jsonb_typeof(coalesce(new.permissions, '[]'::jsonb)) = 'array'
      then coalesce(new.permissions, '[]'::jsonb)
    else '[]'::jsonb
  end;

  -- Every requested key must exist in the catalog before it can be granted.
  insert into public.admin_permission_catalog (permission_key, page_key, action_key, label)
  select pkey,
         split_part(pkey, '.', 1),
         split_part(pkey, '.', 2),
         initcap(replace(pkey, '.', ' '))
    from jsonb_array_elements_text(wanted) as k(pkey)
  on conflict (permission_key) do nothing;

  -- Grant the keys that are present now.
  insert into public.profile_admin_permissions (profile_id, permission_id, granted_by, status)
  select new.id, c.id, actor, 'active'
    from public.admin_permission_catalog c
   where c.permission_key in (select jsonb_array_elements_text(wanted))
  on conflict (profile_id, permission_id) where status = 'active' do nothing;

  -- Revoke the keys that were removed from the JSONB list.
  update public.profile_admin_permissions p
     set status = 'revoked', revoked_at = coalesce(p.revoked_at, now())
    from public.admin_permission_catalog c
   where p.permission_id = c.id
     and p.profile_id = new.id
     and p.status = 'active'
     and c.permission_key not in (select jsonb_array_elements_text(wanted));

  return new;
end;
$$;
drop trigger if exists trg_profiles_sync_admin_permissions on public.profiles;
create trigger trg_profiles_sync_admin_permissions
  after insert or update of is_sub_admin, permissions on public.profiles
  for each row execute function public.sync_profile_admin_permissions();



-- ---------------------------------------------------------------------------
-- 4. influencer_coupons: reuse the live table, add the missing columns only.
--    `influencer_profile_id` / `coupon_code` / `customer_discount_percent` /
--    `commission_percent` already exist and stay the source of truth for the
--    existing dashboard. The new columns are the accessmaintainworker view of
--    the SAME row (10% buyer discount, 40% commission) and are mirrored by a
--    trigger so the two spellings can never drift apart.
-- ---------------------------------------------------------------------------
alter table public.influencer_coupons add column if not exists code text;
alter table public.influencer_coupons add column if not exists influencer_email text;
alter table public.influencer_coupons add column if not exists discount_pct numeric not null default 10;
alter table public.influencer_coupons add column if not exists commission_pct numeric not null default 40;
alter table public.influencer_coupons add column if not exists max_uses integer;
alter table public.influencer_coupons add column if not exists used_count integer not null default 0;

update public.influencer_coupons
   set code = upper(coupon_code)
 where code is null and coupon_code is not null;

update public.influencer_coupons
   set discount_pct = customer_discount_percent
 where discount_pct is distinct from customer_discount_percent
   and customer_discount_percent > 0;

update public.influencer_coupons
   set commission_pct = commission_percent
 where commission_pct is distinct from commission_percent
   and commission_percent > 0;

update public.influencer_coupons c
   set influencer_email = lower(p.email)
  from public.influencer_profiles ip
  join public.profiles p on p.id = ip.user_id
 where c.influencer_profile_id = ip.id
   and c.influencer_email is null;

create unique index if not exists influencer_coupons_code_upper_uidx
  on public.influencer_coupons (upper(coalesce(code, coupon_code)))
  where coalesce(code, coupon_code) is not null;

create index if not exists influencer_coupons_email_lower_idx
  on public.influencer_coupons (lower(influencer_email));

-- discount_pct/commission_pct <-> customer_discount_percent/commission_percent
-- stay in sync in the SAME transaction, whichever column the dashboard writes.
create or replace function public.sync_influencer_coupon_percents()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    -- The old dashboard writes customer_discount_percent / commission_percent,
    -- the new one writes discount_pct / commission_pct. Both stay identical.
    new.discount_pct := coalesce(nullif(new.customer_discount_percent, 0), new.discount_pct, 10);
    new.customer_discount_percent := new.discount_pct;
    new.commission_pct := coalesce(nullif(new.commission_percent, 0), new.commission_pct, 40);
    new.commission_percent := new.commission_pct;
    new.code := coalesce(new.code, upper(new.coupon_code));
    new.coupon_code := coalesce(new.coupon_code, new.code);
  else
    if new.discount_pct is distinct from old.discount_pct then
      new.customer_discount_percent := new.discount_pct;
    else
      new.discount_pct := new.customer_discount_percent;
    end if;
    if new.commission_pct is distinct from old.commission_pct then
      new.commission_percent := new.commission_pct;
    else
      new.commission_pct := new.commission_percent;
    end if;
    if new.code is distinct from old.code then
      new.coupon_code := upper(new.code);
    elsif new.coupon_code is distinct from old.coupon_code then
      new.code := upper(new.coupon_code);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_influencer_coupons_percents on public.influencer_coupons;
create trigger trg_influencer_coupons_percents
  before insert or update on public.influencer_coupons
  for each row execute function public.sync_influencer_coupon_percents();

-- ---------------------------------------------------------------------------
-- 5. influencer_conversions: reuse the live table, add invoice_no + amounts.
--    `invoice_no` is the idempotency key (billingworker invoice numbers), so a
--    retried PAID callback can never double-count a commission.
--    Existing FKs stay as-is: coupon_id -> influencer_coupons.id,
--    influencer_profile_id -> influencer_profiles.id, invoice_id -> invoices.id.
-- ---------------------------------------------------------------------------
alter table public.influencer_conversions add column if not exists invoice_no text;
alter table public.influencer_conversions add column if not exists buyer_email text;
alter table public.influencer_conversions add column if not exists gross_amount numeric;
alter table public.influencer_conversions add column if not exists net_paid_amount numeric;
alter table public.influencer_conversions add column if not exists currency text default 'BDT';

update public.influencer_conversions
   set invoice_no = invoice_id::text
 where invoice_no is null and invoice_id is not null;

update public.influencer_conversions
   set gross_amount = coalesce(gross_amount, order_amount)
 where gross_amount is null;

update public.influencer_conversions
   set net_paid_amount = coalesce(net_paid_amount, order_amount - coalesce(discount_amount, 0))
 where net_paid_amount is null;

create unique index if not exists influencer_conversions_invoice_no_uidx
  on public.influencer_conversions (invoice_no)
  where invoice_no is not null;

create index if not exists influencer_conversions_coupon_idx
  on public.influencer_conversions (coupon_id, used_at desc);

-- ---------------------------------------------------------------------------
-- 6. TeleSales access — EMAIL ONLY (no Telegram chat id, no Telegram UI).
--    The live table is `tele_sales_action_access` (one row per action today,
--    FK brand_id -> brands.id, client_id/member_id/granted_by -> profiles.id).
--    It is EMPTY in production, so the panel grant is stored as ONE row per
--    (brand, member) with:
--        page_access    = none | view | edit          (invoice page)
--        allowed_fields = 19 invoice field keys       (JSONB array)
--        allowed_actions= 4 button keys               (JSONB array)
--    `action_key` is kept NOT NULL for compatibility and holds 'invoice_panel'.
--    No row is deleted: revoking only flips status/revoked_at.
-- ---------------------------------------------------------------------------
alter table public.tele_sales_action_access add column if not exists member_email text;
alter table public.tele_sales_action_access add column if not exists page_access text not null default 'none';
alter table public.tele_sales_action_access add column if not exists allowed_fields jsonb not null default '[]'::jsonb;
alter table public.tele_sales_action_access add column if not exists allowed_actions jsonb not null default '[]'::jsonb;

update public.tele_sales_action_access t
   set member_email = lower(p.email)
  from public.profiles p
 where p.id = t.member_id
   and t.member_email is null;

create index if not exists tele_sales_action_access_member_email_idx
  on public.tele_sales_action_access (lower(member_email));

-- Lookup index for "one panel grant per brand + member". The existing UNIQUE
-- (client_id, brand_id, member_id, action_key) is what the Worker upserts on, so
-- no new unique constraint (and no risk for pre-existing history rows) is added.
create index if not exists tele_sales_action_access_brand_member_idx
  on public.tele_sales_action_access (brand_id, member_id, action_key);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'tele_sales_action_access_page_access_check'
  ) then
    alter table public.tele_sales_action_access
      add constraint tele_sales_action_access_page_access_check
      check (page_access in ('none', 'view', 'edit'));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Teacher live-class access — EMAIL ONLY, brand scoped.
--    Reuses `brand_memberships` (FK brand_id -> brands.id, client_id -> profiles.id,
--    granted_by -> profiles.id). `client_id` holds the TEACHER's profile id and
--    `membership_role = 'teacher'`. A teacher therefore never gets an invoice,
--    payment or order route: those only accept the brand owner or a TeleSales grant.
-- ---------------------------------------------------------------------------
create index if not exists brand_memberships_role_idx
  on public.brand_memberships (membership_role, status);

create unique index if not exists brand_memberships_teacher_active_uidx
  on public.brand_memberships (brand_id, client_id)
  where membership_role = 'teacher' and status = 'active';

comment on table public.brand_memberships is
  'Brand membership. membership_role = teacher -> EdTech live class / syllabus access only (no payments).';

commit;

-- ---------------------------------------------------------------------------
-- Verification (read-only, run after the migration):
-- ---------------------------------------------------------------------------
-- select column_name, data_type from information_schema.columns
--  where table_schema='public' and table_name='profiles' and column_name='permissions';
-- select permission_key from public.admin_permission_catalog order by permission_key;
-- select p.email, p.is_sub_admin, p.permissions,
--        (select count(*) from public.profile_admin_permissions x
--          where x.profile_id = p.id and x.status='active') as active_grants
--   from public.profiles p where p.is_sub_admin;
-- select t.brand_id, t.member_email, t.page_access, t.allowed_fields, t.allowed_actions, t.status
--   from public.tele_sales_action_access t where t.status='active';
-- select b.brand_id, p.email as teacher_email, b.status
--   from public.brand_memberships b join public.profiles p on p.id = b.client_id
--  where b.membership_role='teacher';


