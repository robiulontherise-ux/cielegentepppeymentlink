-- 0007_telesales_teacher_scope.sql
--
-- SAFE + IDEMPOTENT + NON-DESTRUCTIVE (additive only, IF NOT EXISTS).
--   * Adds the Prompt 6 columns on the EXISTING tables. Never drops,
--     truncates or renames a table/column, never deletes a row.
--   * The Worker also guards every write with an information_schema check,
--     so grants keep working before this migration is applied (Neon first,
--     KV mirror second — the mirror records the grant either way).
--
-- Apply manually:
--   psql "$NEON_DATABASE_URL" -f worker/migrations/0007_telesales_teacher_scope.sql
--
--   TeleSales  -> public.tele_sales_action_access.capabilities (JSONB array:
--                 call_log + the 4 audit actions), .call_log (boolean flag)
--   Teacher    -> public.brand_memberships.teacher_scope    (JSONB array:
--                 [{course_id, subjects:[...]}]; '*' = All Courses,
--                 empty subjects = whole course)
--                 public.brand_memberships.teacher_features (JSONB array:
--                 live_class_join, live_class_create, syllabus_view,
--                 exam_results_view, exam_khata_review, student_tracking)

begin;

alter table public.tele_sales_action_access
  add column if not exists capabilities jsonb not null default '[]'::jsonb;

alter table public.tele_sales_action_access
  add column if not exists call_log boolean not null default false;

comment on column public.tele_sales_action_access.capabilities is
  'TeleSales capability toggles: call_log plus verify_manual/cancel_invoice/mark_failed/confirm_full_cod. Mirrored to KV telesales:access:{brand_id}:{email_hash}.';

comment on column public.tele_sales_action_access.call_log is
  'True when the TeleSales member may use call history (see capabilities).';

alter table public.brand_memberships
  add column if not exists teacher_scope jsonb not null default '[]'::jsonb;

alter table public.brand_memberships
  add column if not exists teacher_features jsonb not null default '[]'::jsonb;

comment on column public.brand_memberships.teacher_scope is
  'Teacher course/subject scope: [{course_id, subjects[]}]. course_id * = All Courses; empty subjects = whole course. Mirrored to KV teacher:access:{email_hash} + teacher:scope:{brand}:{course}:{subject}.';

comment on column public.brand_memberships.teacher_features is
  'Teacher feature toggles: live_class_join, live_class_create, syllabus_view, exam_results_view, exam_khata_review, student_tracking.';

commit;
