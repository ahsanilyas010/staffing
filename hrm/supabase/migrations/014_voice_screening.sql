-- ============================================================
-- Assorted Staffing — Migration 014 (Step 4: Browser Voice Screening)
-- Tables: screening_sessions, screening_answers, call_evaluations
--
-- Depends ONLY on migrations 001–007 + 010 (candidates, applications,
-- hr_users, is_hr_user(), hr_can_write(), is_hr_admin()).
-- Does NOT depend on 009, 011, 012, or 013. Safe to re-run (idempotent).
--
-- Design rules:
--   • Zero anon access: all candidate-facing traffic goes through our
--     server after verifying the SHA-256 hash of the session token.
--   • screening_answers enforces one take per task via unique(session_id, task_key)
--     and is append-only (no authenticated UPDATE policy).
--   • call_evaluations is append-only (never overwrites prior runs so
--     repeat-run drift can be measured).
--   • Strict split RLS policies: HR viewers read only, HR writers insert
--     (and update HR review fields on sessions), admins delete.
-- ============================================================

begin;

-- ────────────────────────────────────────────────────────────
-- 1. SCREENING SESSIONS (one invite link per voice screening)
-- ────────────────────────────────────────────────────────────
create table if not exists public.screening_sessions (
  id                   uuid        primary key default gen_random_uuid(),
  candidate_id         uuid        not null references public.candidates(id) on delete cascade,
  application_id       uuid        references public.applications(id) on delete set null,
  role_track           text        not null check (role_track in ('bpo_sales', 'bpo_support')),
  question_set_version text        not null,
  token_hash           text        not null unique,
  expires_at           timestamptz not null,
  status               text        not null default 'invited' check (status in (
    'invited', 'started', 'submitted', 'evaluated', 'expired', 'withdrawn'
  )),
  consented_at         timestamptz,
  consent_version      text,
  invited_by           uuid        default auth.uid() references public.hr_users(id) on delete set null,
  started_at           timestamptz,
  submitted_at         timestamptz,
  evaluated_at         timestamptz,
  hr_rating            int         check (hr_rating is null or (hr_rating >= 0 and hr_rating <= 100)),
  hr_criterion_scores  jsonb,
  hr_notes             text,
  hr_reviewed_by       uuid        references public.hr_users(id) on delete set null,
  hr_reviewed_at       timestamptz,
  audio_purged_at      timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index if not exists idx_screening_sessions_candidate_created
  on public.screening_sessions (candidate_id, created_at desc);

create index if not exists idx_screening_sessions_status
  on public.screening_sessions (status, created_at desc);

create index if not exists idx_screening_sessions_application
  on public.screening_sessions (application_id)
  where application_id is not null;

create or replace function public.screening_sessions_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.screening_sessions_set_updated_at() from public, anon, authenticated;

drop trigger if exists trg_screening_sessions_updated_at on public.screening_sessions;
create trigger trg_screening_sessions_updated_at
  before update on public.screening_sessions
  for each row execute function public.screening_sessions_set_updated_at();

alter table public.screening_sessions enable row level security;

drop policy if exists "hr_read_screening_sessions" on public.screening_sessions;
create policy "hr_read_screening_sessions" on public.screening_sessions
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_screening_sessions" on public.screening_sessions;
create policy "hr_insert_screening_sessions" on public.screening_sessions
  for insert to authenticated
  with check (
    public.hr_can_write()
    and (invited_by is null or invited_by = auth.uid())
    and status = 'invited'
    and consented_at is null
    and consent_version is null
    and started_at is null
    and submitted_at is null
    and evaluated_at is null
    and audio_purged_at is null
  );

drop policy if exists "hr_update_screening_sessions" on public.screening_sessions;
create policy "hr_update_screening_sessions" on public.screening_sessions
  for update to authenticated
  using (public.hr_can_write())
  with check (public.hr_can_write());

drop policy if exists "admin_delete_screening_sessions" on public.screening_sessions;
create policy "admin_delete_screening_sessions" on public.screening_sessions
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.screening_sessions from anon, authenticated;
grant select, insert, delete on public.screening_sessions to authenticated;
-- Column-level UPDATE grant: HR writers may edit review columns only.
-- Consent timestamps, consent_version, token_hash, candidate_id, role_track,
-- question_set_version, and status remain immutable to authenticated writes.
grant update (hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at)
  on public.screening_sessions to authenticated;

-- ────────────────────────────────────────────────────────────
-- 2. SCREENING ANSWERS (one row per recorded task; append-only)
-- ────────────────────────────────────────────────────────────
create table if not exists public.screening_answers (
  id                    uuid         primary key default gen_random_uuid(),
  session_id            uuid         not null references public.screening_sessions(id) on delete cascade,
  task_key              text         not null check (task_key in (
    'intro', 'read_aloud', 'open_question', 'listening',
    'sales_pitch', 'objection', 'practical_facts'
  )),
  storage_path          text         not null unique,
  mime_type             text         not null,
  file_size_bytes       int          not null check (file_size_bytes > 0 and file_size_bytes <= 5242880),
  duration_seconds      numeric(6,1) not null check (duration_seconds >= 0 and duration_seconds <= 300),
  file_hash             text         not null,
  time_to_first_word_ms int          check (time_to_first_word_ms is null or time_to_first_word_ms >= 0),
  silence_ratio         numeric(4,3) check (silence_ratio is null or (silence_ratio >= 0 and silence_ratio <= 1)),
  audio_warnings        jsonb        not null default '[]'::jsonb,
  uploaded_at           timestamptz  not null default now(),

  constraint screening_answers_one_take_per_task unique (session_id, task_key)
);

create index if not exists idx_screening_answers_session
  on public.screening_answers (session_id, uploaded_at);

alter table public.screening_answers enable row level security;

drop policy if exists "hr_read_screening_answers" on public.screening_answers;
create policy "hr_read_screening_answers" on public.screening_answers
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_screening_answers" on public.screening_answers;
create policy "hr_insert_screening_answers" on public.screening_answers
  for insert to authenticated
  with check (public.hr_can_write());

drop policy if exists "admin_delete_screening_answers" on public.screening_answers;
create policy "admin_delete_screening_answers" on public.screening_answers
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.screening_answers from anon;
grant select, insert, delete on public.screening_answers to authenticated;

-- ────────────────────────────────────────────────────────────
-- 3. CALL EVALUATIONS (append-only Gemini + system measurements)
-- ────────────────────────────────────────────────────────────
create table if not exists public.call_evaluations (
  id                   uuid        primary key default gen_random_uuid(),
  session_id           uuid        not null references public.screening_sessions(id) on delete cascade,
  candidate_id         uuid        not null references public.candidates(id) on delete cascade,
  criteria_version     text        not null,
  prompt_version       text        not null,
  schema_version       int         not null default 1,
  model_id             text        not null,
  outcome              text        not null check (outcome in ('scored', 'unscorable', 'failed')),
  error_text           text,
  criterion_scores     jsonb,
  criterion_confidence jsonb,
  evidence             jsonb,
  transcripts          jsonb,
  measured_metrics     jsonb,
  integrity_flags      jsonb,
  practical_facts      jsonb,
  answer_file_hashes   jsonb,
  summary              text,
  evaluated_by         uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at           timestamptz not null default now(),

  constraint call_evaluations_scored_has_scores
    check (outcome <> 'scored' or criterion_scores is not null),
  constraint call_evaluations_non_scored_has_error
    check (outcome = 'scored' or error_text is not null)
);

create index if not exists idx_call_evaluations_session_latest
  on public.call_evaluations (session_id, criteria_version, created_at desc);

create index if not exists idx_call_evaluations_candidate_latest
  on public.call_evaluations (candidate_id, criteria_version, created_at desc);

alter table public.call_evaluations enable row level security;

drop policy if exists "hr_read_call_evaluations" on public.call_evaluations;
create policy "hr_read_call_evaluations" on public.call_evaluations
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_call_evaluations" on public.call_evaluations;
create policy "hr_insert_call_evaluations" on public.call_evaluations
  for insert to authenticated
  with check (
    public.hr_can_write()
    and (evaluated_by is null or evaluated_by = auth.uid())
  );

drop policy if exists "admin_delete_call_evaluations" on public.call_evaluations;
create policy "admin_delete_call_evaluations" on public.call_evaluations
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.call_evaluations from anon;
grant select, insert, delete on public.call_evaluations to authenticated;

commit;
