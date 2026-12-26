# Access, Roles, Coupons & DO Sharding — verified design

Live verification date: 2026-12-26. Everything below was read **read-only** from the
production `neondb` (43 tables) with `default_transaction_read_only = on`.

## 1. What actually exists in `neondb` (public schema)

| Table | Rows | Purpose |
|---|---|---|
| `profiles` | 1 | identity: `is_super_admin`, `is_sub_admin`, `hmac_secret`, … |
| `brands` | 0 | `user_id -> profiles.id` (brand owner) |
| `invoices` | 0 | `brand_id -> brands.id`, `user_id -> profiles.id` |
| `influencer_profiles` | 0 | `user_id -> profiles.id` (UNIQUE) |
| `influencer_coupons` | 0 | `influencer_profile_id -> influencer_profiles.id` |
| `influencer_conversions` | 0 | `coupon_id`, `influencer_profile_id`, `invoice_id` |
| `influencer_payouts` | 0 | `influencer_profile_id` |
| `tele_sales_action_access` | 0 | `brand_id`, `client_id`, `member_id`, `granted_by` (UNIQUE client+brand+member+action_key) |
| `tele_sales_inventory_access` | 0 | same shape, per inventory item |
| `tele_sales_action_logs` / `tele_sales_call_logs` / `tele_sales_email_logs` | 0 | audit (invoice_id, member_id) |
| `client_resource_access` | 0 | generic resource grants (`actions text[]`) |
| `brand_memberships` | 0 | `brand_id`, `client_id -> profiles.id`, `membership_role` |
| `profile_admin_permissions` | 0 | `profile_id`, `permission_id -> admin_permission_catalog.id`, `granted_by` |
| `admin_permission_catalog` | 0 | `permission_key`, `page_key`, `action_key`, `label` |
| `admin_permission_audit` | 0 | `target_profile_id`, `actor_profile_id` |

`platform_roles` and `telesales_access` **do not exist** — migration `0004` was never
applied, and the previous version of `0004` would have created them as duplicates.

## 2. Role resolution (single source of truth)

| Role | Source |
|---|---|
| `super_admin` | `profiles.is_super_admin = true` |
| `sub_admin` | `profiles.is_sub_admin = true` + `profiles.permissions` (8 keys, mirrored into `profile_admin_permissions`) |
| `teacher` | `brand_memberships.membership_role = 'teacher' AND status = 'active'` (brand scoped) |
| `influencer` | `influencer_profiles.status = 'active'` |

Precedence: `super_admin > sub_admin > teacher > influencer`.

## 3. TeleSales grant shape (email only, no Telegram)

One row in the existing `tele_sales_action_access` per
`(client_id, brand_id, member_id, action_key='invoice_panel')`:

```
page_access     : none | view | edit
allowed_fields  : jsonb array of the 19 invoice fields (product_type + authenticity_type included)
allowed_actions : jsonb array of the 4 buttons (verify_manual, cancel_invoice, mark_failed, confirm_full_cod)
status          : active | suspended | revoked     (revoking only flips this column)
```

`member_email` is added as a mirror of `profiles.email` for lookups; `member_id`
stays the FK so `tele_sales_action_logs` keeps working.

## 4. Migration status

`worker/migrations/0004_access_maintain_roles_coupons.sql` is **updated but NOT run**.
It only adds columns/indexes/triggers and backfills NULLs — no `DROP`, no `DELETE`,
no rename. Apply with:

```bash
psql "$NEON_DATABASE_URL" -f worker/migrations/0004_access_maintain_roles_coupons.sql
```

## 5. ER diagram (text) — duplicate-free relationships

```
+--------------------------+
| admin_permission_catalog |   id (PK), permission_key UNIQUE  <- the 8 button keys
+------------+-------------+
             ^ permission_id
+------------+----------------------+
| profile_admin_permissions         |  profile_id (FK -> profiles.id, CASCADE)
| granted_by (FK -> profiles.id)    |  status / revoked_at
+-----------------------------------+
             ^ profile_id  (same transaction: trg_profiles_sync_admin_permissions)

+----------------------------------+
| profiles                         |
| id (PK)                          |
| email UNIQUE                     |
| is_super_admin / is_sub_admin    |
| permissions jsonb (8 keys)       |
+--+------------+-------------+----+
   |            |             |
   | user_id    | user_id     | user_id (brand owner)
   |            |             |
   |            |             +-----------------------------> brands.id (PK)
   |            |                                                   |
   |            |                                                   | brand_id
   |            |                                        +----------+-------------+
   |            |                                        | invoices               |
   |            |                                        | id (PK)                |
   |            |                                        | brand_id (FK)          |
   |            |                                        | tele_sales_cod_status  |
   |            |                                        | metadata->>'authenticity_type'
   |            |                                        +----+-------------------+
   |            |                                             ^ invoice_id
   |            |                                             |
   |            |   +-----------------------------------------+---------------+
   |            |   | tele_sales_action_logs (audit)                           |
   |            |   +----------------------------------------------------------+
   |            |
   |            +--> influencer_profiles (id PK, user_id UNIQUE, status)
   |                       |
   |                       +--> influencer_coupons   (code, discount_pct 10, commission_pct 40,
   |                       |                           max_uses admin-only, used_count)
   |                       |        ^ coupon_id
   |                       |        |
   |                       |   influencer_conversions (invoice_no UNIQUE = idempotency,
   |                       |                           invoice_id -> invoices.id)
   |                       +--> influencer_payouts
   |
   +--> brand_memberships (brand_id -> brands.id, client_id -> profiles.id,
                           membership_role = 'teacher', status active|ended)
   |
   +--> tele_sales_action_access (brand_id -> brands.id, member_id -> profiles.id,
                                  granted_by -> profiles.id,
                                  page_access / allowed_fields jsonb / allowed_actions jsonb)
```

## 6. Invoice / inventory Durable Object auto-sharding

```
checkoutworker
  POST/GET /internal/store/<invoice|inventory>   (HMAC: store|<METHOD>|<client_id>|<kind>|<ts>)
  GET      /ws/live?client_id=&token=&scope=invoice|inventory
        |
        v
  shard-registry.js  --KV manifest-->  do:shard:invoice:<client_id>
        |                              { active_index: 2,
        |                                shards: [ {1, sealed:true, rows:5000},
        |                                          {2, sealed:false, rows:37} ] }
        |
        +--> INVOICE_STORE   DO `invoice_store_1:<client_id>`   (sealed, read-only, never deleted)
        +--> INVOICE_STORE   DO `invoice_store_2:<client_id>`   (ACTIVE: all new writes)
        +--> INVENTORY_STORE DO `inventory_store_1:<client_id>` (separate manifest + rows)

Rollover trigger (checked BEFORE the write):
  rows >= MAX_ROWS_PER_SHARD (default 5000)
  OR sqlite databaseSize >= 80% of DO_SQLITE_LIMIT_BYTES (default 1 GiB)

Read path: fan out over EVERY shard index, merge by id (newest updated_at wins).
Live path: sockets always live on `<kind>_store_1`, so a rollover never disconnects.
```

Live events pushed to every open screen:

| Event | When |
|---|---|
| `invoice.created` | Step 1 → Step 2 invoice created |
| `invoice.paid` | Personal MFS / manual verify confirms payment |
| `invoice.cancelled` / `invoice.failed` | cancel / mark_failed |
| `invoice.cod_confirmed` | Full COD confirmed |
| `invoice.call_log` | TeleSales call log saved (stored in ClientMfsObject) |
| `inventory.updated` | stock change |

## 7. Teacher access

```
POST /api/access/teachers        { brand_id, teacher_email }      owner / super admin
POST /api/access/teachers/revoke { brand_id, teacher_email }
GET  /api/access/teacher/me      -> brands + live classes + syllabus ONLY
POST /api/access/teacher/join-link { brand_id?, course_id, role? } -> signed host link
```

A teacher is refused on every money route with `403 teacher_payment_denied`
(`authorizeBrand(..., { denyTeacher: true })`), even if a TeleSales row exists for
the same email. The 1-click guest Teacher Join Link in `nocode-middle-worker`
(`POST /api/nc/v1/admin/live/teacher-link`, `GET /api/nc/v1/live/join?token=`) is
unchanged and uses the exact same HMAC token format.

