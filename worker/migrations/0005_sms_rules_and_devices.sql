-- 0005_sms_rules_and_devices.sql
--
-- SAFE + IDEMPOTENT + ADD-ONLY.
--   * It only CREATES missing columns/indexes and updates the single seeded rule row.
--   * It NEVER drops a table or a column and NEVER deletes a row.
--   * The only removals are two EXACT-DUPLICATE unique artifacts on
--     `sms_forwarder_settings (user_id, device_name)`; the unique key becomes
--     `(user_id, brand_id, device_name)` (see section 1).
--   * `anon_key` stays `''` — a Supabase anon key (or any secret) is never stored here.
--     The per-client `hmac_secret` stays NULL on the rule row: it is issued at runtime by
--     authworker (`whsec_...` in the Durable Object + `public.profiles.hmac_secret`).
--
-- Apply manually (never auto-run by a Worker):
--   psql "$NEON_DATABASE_URL" -f worker/migrations/0005_sms_rules_and_devices.sql
--
-- Live schema this migration was written against (verified read-only on 2026-12-26):
--   sms_forwarder_settings: id, user_id, brand_id(text, null), country(text, 'Bangladesh'),
--     device_name, sender_number, text_filter, headers, json_payload_template,
--     webhook_url, webhook_edge_url, project_url, anon_key, ws_channel,
--     heartbeat_ws_url, heartbeat_edge_url, dashboard_url, hmac_secret, is_active,
--     created_at, updated_at
--   device_status: id, user_id, device_id, connected, last_heartbeat_at, created_at,
--     last_heartbeat, app1_fcm_token, app2_fcm_token   (brand_id / country were MISSING)

begin;

-- ---------------------------------------------------------------------------
-- 1. sms_forwarder_settings — one device per (user, brand, device_name).
--
--    Live state before this migration had TWO unique artifacts on the SAME key
--    `(user_id, device_name)`:
--      * constraint  sms_forwarder_settings_user_device_key
--      * constraint  sms_forwarder_settings_user_id_device_name_key  (exact duplicate,
--                    PostgREST's `<table>_<column>_key` naming)
--    Both are removed so the same device name can exist on two brands, then the
--    composite key is created. `nulls not distinct` (PostgreSQL 15+) keeps the
--    seeded brand-less rule unique — a plain unique index would treat every
--    `brand_id = null` row as distinct and allow duplicates.
--    Only indexes/constraints are touched: no row is read, moved or deleted.
-- ---------------------------------------------------------------------------
alter table public.sms_forwarder_settings
  drop constraint if exists sms_forwarder_settings_user_id_device_name_key;

alter table public.sms_forwarder_settings
  drop constraint if exists sms_forwarder_settings_user_device_key;

-- Defensive: a plain unique index with either legacy name would block the new key too.
drop index if exists public.sms_forwarder_settings_user_id_device_name_key;
drop index if exists public.sms_forwarder_settings_user_device_key;

create unique index if not exists sms_forwarder_settings_user_brand_device_uidx
  on public.sms_forwarder_settings (user_id, brand_id, device_name)
  nulls not distinct;

create index if not exists idx_sms_forwarder_user_brand_device
  on public.sms_forwarder_settings (user_id, brand_id, device_name);

-- Never store a Supabase anon key (or any other secret) in this table.
alter table public.sms_forwarder_settings
  alter column anon_key set default '';

-- ---------------------------------------------------------------------------
-- 2. device_status — per-brand device rows + the device country.
-- ---------------------------------------------------------------------------
alter table public.device_status
  add column if not exists brand_id text;

alter table public.device_status
  add column if not exists country text not null default 'Bangladesh';

create index if not exists idx_device_status_user_brand
  on public.device_status (user_id, brand_id);

-- ---------------------------------------------------------------------------
-- 3. Safe Bangladesh default rule (brand-less "Default Device").
--    ON CONFLICT DO UPDATE makes a re-run harmless. `hmac_secret` stays NULL.
-- ---------------------------------------------------------------------------
insert into public.sms_forwarder_settings (
  user_id,
  brand_id,
  country,
  device_name,
  sender_number,
  text_filter,
  headers,
  json_payload_template,
  webhook_url,
  webhook_edge_url,
  project_url,
  anon_key,
  ws_channel,
  heartbeat_edge_url,
  dashboard_url,
  hmac_secret,
  is_active
)
values (
  'b8bb83ff-3c7e-400e-9259-81cde7d18baa'::uuid,
  null,
  'Bangladesh',
  'Default Device',
  'BRAC Bank | Brack Bank | bKash | NAGAD | 16216 | upay | Rocket',
  '(?i)(?:TrxID|TxnID|TxID)\s*[:\s]\s*([A-Z0-9]+)',
  '{"Content-Type":"application/json"}',
  '{"from":"%from%","text":"%text%","sentStamp":%sentStamp%,"receivedStamp":%receivedStamp%,"sim":"%sim%"}',
  'https://checkout.socialagent.site/api/sms-forwarder',
  'https://checkout.socialagent.site/api/sms-forwarder',
  'socialagent.site',
  '',
  'all_devices',
  'https://checkout.socialagent.site/api/sms-forwarder/heartbeat',
  'https://socialagent.site/dashboard',
  null,
  true
)
on conflict (user_id, brand_id, device_name) do update
  set country               = excluded.country,
      sender_number         = excluded.sender_number,
      text_filter           = excluded.text_filter,
      headers               = excluded.headers,
      json_payload_template = excluded.json_payload_template,
      webhook_url           = excluded.webhook_url,
      webhook_edge_url      = excluded.webhook_edge_url,
      project_url           = excluded.project_url,
      anon_key              = '',
      ws_channel            = excluded.ws_channel,
      heartbeat_edge_url    = excluded.heartbeat_edge_url,
      dashboard_url         = excluded.dashboard_url,
      -- a per-device runtime key is never overwritten by the seed
      hmac_secret           = public.sms_forwarder_settings.hmac_secret,
      is_active             = true,
      updated_at            = now();

commit;
