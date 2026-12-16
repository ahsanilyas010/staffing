-- ============================================================
-- Assorted Staffing — Migration 011 (Step 3: CV Ranking)
-- Append-only cv_evaluations table for structured CV scoring.
--
-- Depends ONLY on migrations 001–007 (candidates, hr_users,
-- is_hr_user(), hr_can_write(), is_hr_admin()). Safe to apply
-- before 009 and safe to re-run (idempotent).
--
-- Design rules:
--   • Append-only: never overwrite a prior run, so results stay
--     immutable and repeat-run drift can be measured.
--   • Criteria are versioned (criteria_version); role weights and
--     bucket cut-offs live in code and are computed on read.
--   • Zero anon access; strict split RLS policies (viewers read
--     only, writers insert as themselves, admins delete).
-- ============================================================

begin;

create table if not exists public.cv_evaluations (
  id                uuid        primary key default gen_random_uuid(),
  candidate_id      uuid        not null references public.candidates(id) on delete cascade,
  criteria_version  text        not null,
  cv_file_path      text        not null,
  cv_file_hash      text,
  outcome           text        not null check (outcome in ('scored', 'unreadable', 'failed')),
  error_text        text,
  schema_version    int         not null default 1,
  criterion_scores  jsonb,
  evidence_quotes   jsonb,
  extracted_signals jsonb,
  parsed_summary    text,
  model_id          text        not null,
  evaluated_by      uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at        timestamptz not null default now(),

  constraint cv_evaluations_scored_has_scores
    check (outcome <> 'scored' or criterion_scores is not null),
  constraint cv_evaluations_non_scored_has_error
    check (outcome = 'scored' or error_text is not null)
);

create index if not exists idx_cv_evaluations_candidate_latest
  on public.cv_evaluations (candidate_id, criteria_version, created_at desc);

create index if not exists idx_cv_evaluations_file_latest
  on public.cv_evaluations (cv_file_path, criteria_version, created_at desc);

alter table public.cv_evaluations enable row level security;

drop policy if exists "hr_read_cv_evaluations" on public.cv_evaluations;
create policy "hr_read_cv_evaluations" on public.cv_evaluations
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_cv_evaluations" on public.cv_evaluations;
create policy "hr_insert_cv_evaluations" on public.cv_evaluations
  for insert to authenticated
  with check (
    public.hr_can_write()
    and (evaluated_by is null or evaluated_by = auth.uid())
  );

drop policy if exists "admin_delete_cv_evaluations" on public.cv_evaluations;
create policy "admin_delete_cv_evaluations" on public.cv_evaluations
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.cv_evaluations from anon;
grant select, insert, delete on public.cv_evaluations to authenticated;

commit;
