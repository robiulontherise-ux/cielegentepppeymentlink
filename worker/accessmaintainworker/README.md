# accessmaintainworker

Platform roles, Email-only TeleSales access, influencer coupons and Super Admin
pricing/QR configuration for `socialagent.site/api/access/*`.

## Bindings (wrangler.toml)

| Binding | Resource |
|---|---|
| `accessmaintain` | existing Hyperdrive config `f0af09489c1e4f16a1fe60e1e429b233` (neondb) |
| `SOCIAL_AGENT_WEBSITE_SERVICE_KV` | `platform:pricing`, `platform:pay-methods` |
| `BRAND_KV` | second half of the 2-KV service map |
| `SITE_ASSETS` | R2 `mecopay-brand-logos` (real QR uploads) |
| `BILLING_WORKER` / `CHECKOUT_WORKER` | service bindings |

## Required secrets (names only)

- `JWT_Secret` — byte-identical to authworker's `JWT_Secret`
- `HMAC_SECRET` (or the lowercase `hmac_secret` spelling) — byte-identical to
  billingworker / checkoutworker; signs `/internal/coupons/*` and the TeleSales
  call-log proxy

```bash
cd worker/accessmaintainworker
npx wrangler secret put JWT_Secret
npx wrangler secret put HMAC_SECRET
```

Never put a token, database URL or secret in this repository.

## Migration

Apply manually (never auto-run):

```bash
psql "$NEON_DATABASE_URL" -f worker/migrations/0004_access_maintain_roles_coupons.sql
```

The migration is idempotent and only adds missing columns/indexes/triggers. It
never drops, truncates or renames an existing object, and it never deletes a row.
It does **not** create `platform_roles` / `telesales_access` — those would be
duplicates of the tables that already exist (see `worker/docs/ACCESS_ROLES_SHARDING.md`).

First-admin bootstrap (replace the placeholder — no email is hardcoded in code):

```sql
update public.profiles
   set is_super_admin = true,
       permissions = '["pricing.edit","pricing.visibility","qr.manage","influencers.manage",
                       "coupons.quota","subadmins.manage","invoices.view","invoices.audit"]'::jsonb
 where lower(email) = lower('<YOUR-ADMIN-EMAIL>');

insert into public.profiles (email) values (lower('<YOUR-ADMIN-EMAIL>'))
on conflict (email) do nothing;
```

## Routes

| Method + path | Auth | Purpose |
|---|---|---|
| `GET /health`, `/api/access/health` | public | binding/secret booleans (no values) |
| `GET /api/access/me` | JWT | role + permissions from `profiles` |
| `GET/POST /api/access/roles`, `POST /roles/revoke` | `subadmins.manage` | roles (super/sub admin, teacher, influencer) |
| `GET/POST /api/access/telesales`, `POST /telesales/revoke` | brand owner | email-only grants (`tele_sales_action_access`) |
| `GET /api/access/telesales/access`, `/invoices`, `POST /actions`, `GET/POST /call-logs` | owner or granted email | field filtering + 4 buttons + DO call history |
| `GET/POST /api/access/teachers`, `POST /teachers/revoke` | brand owner | teacher by email (`brand_memberships`) |
| `GET /api/access/teacher/me`, `POST /teacher/join-link` | teacher JWT | own live classes + syllabus + signed host link |
| `GET /api/access/pricing`, `PUT /pricing`, `PUT /pricing/visibility` | `pricing.edit` / `pricing.visibility` | PDF prices + Show ON/OFF |
| `GET/PUT /api/access/pay-methods`, `POST /pay-methods/qr` | `qr.manage` | real QR + address config |
| `GET/POST /api/access/influencers`, `POST /influencers/quota` | `influencers.manage` / `coupons.quota` | email-only influencer + admin quota |
| `GET /api/access/influencer/me`, `PATCH /api/access/influencer/coupon` | influencer JWT | dashboard + code-only edit |
| `GET/POST /api/access/subadmins` | `subadmins.manage` | button-level permissions |
| `POST /internal/coupons/validate`, `/internal/coupons/redeem` | HMAC service binding | billingworker only |

TeleSales call history is stored in the client's permanent `ClientMfsObject`
Durable Object (checkoutworker) — no Neon query on call-log reads/writes.
The invoice panel reads `checkoutworker /internal/store/invoice` (sharded
`invoice_store_<n>`) first and only falls back to Neon when the store is empty.
A teacher never reaches any of the money routes (`403 teacher_payment_denied`).
