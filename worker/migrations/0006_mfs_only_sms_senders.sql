-- 0006_mfs_only_sms_senders.sql
--
-- SAFE + IDEMPOTENT + ADD-ONLY (no DROP, no DELETE, no column removal).
--
-- MFS-only sender list for the SMS forwarder: the Big 4 mobile wallets only.
--   'bKash | NAGAD | 16216 | upay | Rocket'
-- BRAC Bank / Brack Bank are removed from every saved rule so no bank SMS is ever
-- forwarded. `tap`, `mCash` etc. can still be added later from
-- Super Admin -> SMS Rules (KV `platform:sms-rules`).
--
-- Apply manually (never auto-run by a Worker). Ask the owner first:
--   psql "$NEON_DATABASE_URL" -f worker/migrations/0006_mfs_only_sms_senders.sql
--
-- After this SQL, write the same sender list into KV `platform:sms-rules`
-- (Super Admin -> SMS Rules -> Save), otherwise new devices keep copying the old
-- KV rule. The Worker default (worker/shared/smsRules.js) is already MFS-only.

begin;

update public.sms_forwarder_settings
   set sender_number = 'bKash | NAGAD | 16216 | upay | Rocket',
       updated_at = now()
 where sender_number ilike '%brac%';

-- The seeded brand-less "Default Device" rule (id from 0005) must also be MFS-only.
update public.sms_forwarder_settings
   set sender_number = 'bKash | NAGAD | 16216 | upay | Rocket',
       updated_at = now()
 where device_name = 'Default Device'
   and brand_id is null
   and sender_number <> 'bKash | NAGAD | 16216 | upay | Rocket';

commit;
