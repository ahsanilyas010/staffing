-- ============================================================
-- 019: Job call questions
--
-- HR writes the questions that the AI asks for a job. An admin approves them.
-- An approved text never changes: an edit makes a new version. Sales and
-- customer support stay in the app's code and are not copied here.
--
-- Adds two tables: call_scripts and call_script_versions; the functions
-- save_call_script_draft() and approve_call_script_version(); the column
-- script_version_id on phone_calls, screening_sessions and auto_call_requests;
-- and question_results on call_evaluations. reserve_phone_call() is replaced
-- by one that also takes the script version. Changes no existing row.
--
-- Depends on 016 and 017. Does NOT need 009 or 018.
-- Do not run 017 again after this file: it would bring back the old
-- reserve_phone_call() next to the new one.
--
-- Access: HR logins can read scripts. Nobody writes to them with a login: the
-- app's routes check the caller, then write with the service role, and the two
-- functions check the role again. Visitors and client logins have no access.
--
-- One transaction. Safe to run twice.
-- ============================================================

begin;

do $$
begin
  if to_regclass('public.auto_call_requests') is null then
    raise exception 'Apply 016 and 017 first.';
  end if;
end;
$$;

-- ------------------------------------------------------------
-- 1. Scripts and their versions
-- ------------------------------------------------------------
create table if not exists public.call_scripts (
  id                    uuid        primary key default gen_random_uuid(),
  company_id            uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                                    references public.companies(id) on delete restrict,
  -- What applicants see.
  name_en               text        not null check (length(btrim(name_en)) between 2 and 80),
  name_ur               text        not null check (length(btrim(name_ur)) between 2 and 80),
  job_id                uuid        references public.jobs(id) on delete set null,
  is_active             boolean     not null default true,
  offered_to_applicants boolean     not null default false,
  created_by            uuid        references public.hr_users(id) on delete set null,
  created_at            timestamptz not null default now()
);

create unique index if not exists call_scripts_name_en_unique
  on public.call_scripts (company_id, lower(btrim(name_en)));
create unique index if not exists call_scripts_name_ur_unique
  on public.call_scripts (company_id, btrim(name_ur));

-- 2 to 6 questions: [{"key", "question", "good_answer", "follow_up"}]
create or replace function public.call_script_questions_ok(p_questions jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  q    jsonb;
  keys text[] := '{}';
begin
  if jsonb_typeof(p_questions) is distinct from 'array'
     or jsonb_array_length(p_questions) not between 2 and 6 then
    return false;
  end if;
  for q in select value from jsonb_array_elements(p_questions) loop
    if jsonb_typeof(q) is distinct from 'object'
       or jsonb_typeof(q -> 'key') is distinct from 'string'
       or jsonb_typeof(q -> 'question') is distinct from 'string'
       or jsonb_typeof(q -> 'good_answer') is distinct from 'string'
       or jsonb_typeof(q -> 'follow_up') is distinct from 'boolean'
       or (q ->> 'key') !~ '^q[a-z0-9]{1,16}$'
       or (q ->> 'key') = any (keys)
       or length(btrim(q ->> 'question')) not between 5 and 200
       or length(btrim(q ->> 'good_answer')) not between 2 and 300 then
      return false;
    end if;
    keys := keys || (q ->> 'key');
  end loop;
  return true;
end;
$$;

revoke execute on function public.call_script_questions_ok(jsonb) from public, anon, authenticated;
grant execute on function public.call_script_questions_ok(jsonb) to service_role;

create table if not exists public.call_script_versions (
  id              uuid        primary key default gen_random_uuid(),
  script_id       uuid        not null references public.call_scripts(id) on delete restrict,
  version_number  int         not null check (version_number > 0),
  -- Told to the AI. Never shown to applicants.
  job_description text        not null check (length(btrim(job_description)) between 5 and 300),
  questions       jsonb       not null,
  english_matters boolean     not null default true,
  ask_night_shift boolean     not null default false,
  status          text        not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  created_by      uuid        references public.hr_users(id) on delete set null,
  approved_by     uuid        references public.hr_users(id) on delete set null,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint call_script_versions_number unique (script_id, version_number),
  constraint call_script_versions_questions check (public.call_script_questions_ok(questions)),
  constraint call_script_versions_approved check ((status = 'draft') = (approved_at is null))
);

create unique index if not exists call_script_versions_one_approved
  on public.call_script_versions (script_id) where status = 'approved';
create unique index if not exists call_script_versions_one_draft
  on public.call_script_versions (script_id) where status = 'draft';

-- Only a draft can be edited. After that a version can only be retired. The
-- one exception: Postgres clears a person's id when their login is deleted.
create or replace function public.call_script_versions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_ignore text[] := array['status', 'updated_at'];
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception using errcode = '23514', message = 'A new version starts as a draft.';
    end if;
    return new;
  end if;

  if old.status = 'draft' then
    if new.status = 'retired' or new.script_id <> old.script_id
       or new.version_number <> old.version_number then
      raise exception using errcode = '23514', message = 'A draft can only be edited or approved.';
    end if;
  else
    if new.created_by is null then v_ignore := v_ignore || 'created_by'::text; end if;
    if new.approved_by is null then v_ignore := v_ignore || 'approved_by'::text; end if;
    if (to_jsonb(new) - v_ignore) is distinct from (to_jsonb(old) - v_ignore)
       or (new.status <> old.status and not (old.status = 'approved' and new.status = 'retired')) then
      raise exception using errcode = '23514',
        message = 'An approved version never changes. Make a new version.';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

revoke execute on function public.call_script_versions_guard() from public, anon, authenticated;

drop trigger if exists trg_call_script_versions_guard on public.call_script_versions;
create trigger trg_call_script_versions_guard
  before insert or update on public.call_script_versions
  for each row execute function public.call_script_versions_guard();

do $$
declare
  t text;
begin
  foreach t in array array['call_scripts', 'call_script_versions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "hr_read_%s" on public.%I', t, t);
    execute format('create policy "hr_read_%s" on public.%I for select to authenticated using (public.is_hr_user())', t, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end;
$$;

-- ------------------------------------------------------------
-- 2. Which version a request, a call and a screening used
-- ------------------------------------------------------------
-- `restrict`: a version that was used cannot be deleted.
alter table public.phone_calls
  add column if not exists script_version_id uuid references public.call_script_versions(id) on delete restrict;
alter table public.screening_sessions
  add column if not exists script_version_id uuid references public.call_script_versions(id) on delete restrict;
alter table public.auto_call_requests
  add column if not exists script_version_id uuid references public.call_script_versions(id) on delete restrict;

create index if not exists idx_phone_calls_script
  on public.phone_calls (script_version_id) where script_version_id is not null;
create index if not exists idx_screening_sessions_script
  on public.screening_sessions (script_version_id) where script_version_id is not null;
create index if not exists idx_auto_call_requests_script
  on public.auto_call_requests (script_version_id) where script_version_id is not null;

alter table public.phone_calls drop constraint if exists phone_calls_role_track_check;
alter table public.phone_calls add constraint phone_calls_role_track_check
  check (role_track in ('bpo_sales', 'bpo_support', 'general'));
alter table public.phone_calls drop constraint if exists phone_calls_script_when_general;
alter table public.phone_calls add constraint phone_calls_script_when_general
  check ((role_track = 'general') = (script_version_id is not null));

alter table public.screening_sessions drop constraint if exists screening_sessions_role_track_check;
alter table public.screening_sessions add constraint screening_sessions_role_track_check
  check (role_track in ('bpo_sales', 'bpo_support', 'general'));
-- A screening in the browser stays sales or support.
alter table public.screening_sessions drop constraint if exists screening_sessions_script_when_general;
alter table public.screening_sessions add constraint screening_sessions_script_when_general
  check ((role_track = 'general') = (script_version_id is not null)
         and (role_track <> 'general' or question_set_version = 'phone-v1'));

alter table public.auto_call_requests drop constraint if exists auto_call_requests_role_track_check;
alter table public.auto_call_requests add constraint auto_call_requests_role_track_check
  check (role_track in ('bpo_sales', 'bpo_support', 'general'));
alter table public.auto_call_requests drop constraint if exists auto_call_requests_script_when_general;
alter table public.auto_call_requests add constraint auto_call_requests_script_when_general
  check ((role_track is not distinct from 'general') = (script_version_id is not null));

grant select (script_version_id) on public.auto_call_requests to authenticated;

-- A job script is scored per question. The sales and support scores stay empty.
alter table public.call_evaluations add column if not exists question_results jsonb;
alter table public.call_evaluations drop constraint if exists call_evaluations_scored_has_scores;
alter table public.call_evaluations add constraint call_evaluations_scored_has_scores
  check (outcome <> 'scored' or criterion_scores is not null or question_results is not null);

-- ------------------------------------------------------------
-- 3. Writing and approving
-- ------------------------------------------------------------
-- Makes a script, edits its draft, or starts a new version when it has no
-- draft. p_seen_draft_at is the draft's updated_at as the editor loaded it, or
-- null when there was none, so nobody overwrites work they have not seen.
-- Returns {"script_id", "version_id"} or {"reason": text}:
--   not_allowed | not_found | changed | name_taken | name_locked
create or replace function public.save_call_script_draft(
  p_user            uuid,
  p_script_id       uuid,
  p_seen_draft_at   timestamptz,
  p_name_en         text,
  p_name_ur         text,
  p_job_id          uuid,
  p_job_description text,
  p_questions       jsonb,
  p_english_matters boolean,
  p_ask_night_shift boolean,
  p_company_id      uuid default '00000000-0000-4000-8000-000000000001'::uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role    text;
  v_script  public.call_scripts%rowtype;
  v_draft   public.call_script_versions%rowtype;
  v_version uuid;
begin
  select role into v_role from public.hr_users where id = p_user;
  if v_role is null or v_role not in ('admin', 'recruiter') then
    return jsonb_build_object('reason', 'not_allowed');
  end if;

  if p_script_id is null then
    if p_seen_draft_at is not null then return jsonb_build_object('reason', 'not_found'); end if;
    insert into public.call_scripts (company_id, name_en, name_ur, job_id, created_by)
    values (p_company_id, btrim(p_name_en), btrim(p_name_ur), p_job_id, p_user)
    returning * into v_script;
  else
    select * into v_script from public.call_scripts
     where id = p_script_id and company_id = p_company_id for update;
    if not found then return jsonb_build_object('reason', 'not_found'); end if;
  end if;

  select * into v_draft from public.call_script_versions
   where script_id = v_script.id and status = 'draft' for update;
  if v_draft.updated_at is distinct from p_seen_draft_at then
    return jsonb_build_object('reason', 'changed');
  end if;

  -- Applicants see the name, so once approved it is the admin's to change.
  if (v_script.name_en, v_script.name_ur) is distinct from (btrim(p_name_en), btrim(p_name_ur)) then
    if v_role <> 'admin' and exists (
      select 1 from public.call_script_versions where script_id = v_script.id and status <> 'draft'
    ) then
      return jsonb_build_object('reason', 'name_locked');
    end if;
  end if;
  update public.call_scripts
     set name_en = btrim(p_name_en), name_ur = btrim(p_name_ur), job_id = p_job_id
   where id = v_script.id;

  if v_draft.id is not null then
    update public.call_script_versions
       set job_description = p_job_description, questions = p_questions,
           english_matters = p_english_matters, ask_night_shift = p_ask_night_shift
     where id = v_draft.id returning id into v_version;
  else
    insert into public.call_script_versions (
      script_id, version_number, job_description, questions, english_matters, ask_night_shift, created_by
    ) values (
      v_script.id,
      (select coalesce(max(version_number), 0) + 1 from public.call_script_versions where script_id = v_script.id),
      p_job_description, p_questions, p_english_matters, p_ask_night_shift, p_user
    ) returning id into v_version;
  end if;
  return jsonb_build_object('script_id', v_script.id, 'version_id', v_version);
exception when unique_violation then
  return jsonb_build_object('reason', 'name_taken');
end;
$$;

-- Approves a draft and retires the version before it, in one step.
-- p_seen_at is the draft's updated_at in the preview that the admin read.
-- Returns approved | not_allowed | not_found | not_draft | changed
create or replace function public.approve_call_script_version(
  p_version_id uuid,
  p_user       uuid,
  p_seen_at    timestamptz
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_script  uuid;
  v_version public.call_script_versions%rowtype;
begin
  if not exists (select 1 from public.hr_users where id = p_user and role = 'admin') then
    return 'not_allowed';
  end if;
  select script_id into v_script from public.call_script_versions where id = p_version_id;
  if not found then return 'not_found'; end if;

  -- Everyone who changes or uses a script locks the script first.
  perform 1 from public.call_scripts where id = v_script for update;
  select * into v_version from public.call_script_versions where id = p_version_id for update;
  if not found then return 'not_found'; end if;
  if v_version.status <> 'draft' then return 'not_draft'; end if;
  if v_version.updated_at is distinct from p_seen_at then return 'changed'; end if;

  update public.call_script_versions set status = 'retired'
   where script_id = v_script and status = 'approved';
  update public.call_script_versions
     set status = 'approved', approved_by = p_user, approved_at = now()
   where id = p_version_id;
  return 'approved';
end;
$$;

-- ------------------------------------------------------------
-- 4. The only way to start a call. As in 017, plus the script version.
-- ------------------------------------------------------------
-- The old signature goes away, so there is never a second way. An app version
-- that does not send p_script_version_id still works for sales and support.
drop function if exists public.reserve_phone_call(uuid, uuid, text, text, text, uuid, uuid, uuid);

-- Returns {"id": uuid} or {"reason": text}:
--   no_company | daily_limit | weekly_limit | live_call | script_unavailable
--   and for automatic calls: switched_off | auto_daily_limit
--                            | request_not_ready | number_changed
create or replace function public.reserve_phone_call(
  p_candidate_id         uuid,
  p_application_id       uuid,
  p_role_track           text,
  p_phone_e164           text,
  p_trigger_source       text,
  p_created_by           uuid default null,
  p_auto_call_request_id uuid default null,
  p_company_id           uuid default '00000000-0000-4000-8000-000000000001'::uuid,
  p_script_version_id    uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- 5 AM in Pakistan, before any calling hours.
  v_today   timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_company public.companies%rowtype;
  v_request public.auto_call_requests%rowtype;
  v_script  uuid;
  v_id      uuid;
begin
  if p_trigger_source is null or p_trigger_source not in ('hr', 'auto')
     or p_phone_e164 is null
     or (p_trigger_source = 'auto') <> (p_auto_call_request_id is not null)
     or (p_role_track is not distinct from 'general') <> (p_script_version_id is not null) then
    raise exception using errcode = '22023', message = 'Invalid call request.';
  end if;

  select * into v_company from public.companies where id = p_company_id for no key update;
  if not found then return jsonb_build_object('reason', 'no_company'); end if;

  if p_trigger_source = 'auto' then
    if not v_company.auto_calls_enabled or v_company.auto_calls_since is null
       or v_company.status <> 'active' then
      return jsonb_build_object('reason', 'switched_off');
    end if;

    select * into v_request from public.auto_call_requests
     where id = p_auto_call_request_id for update;
    if not found or v_request.status <> 'confirmed' or v_request.claimed_at is null
       or v_request.company_id <> p_company_id
       or v_request.candidate_id <> p_candidate_id
       or v_request.role_track is distinct from p_role_track
       or v_request.script_version_id is distinct from p_script_version_id then
      return jsonb_build_object('reason', 'request_not_ready');
    end if;
    if v_request.phone_e164 <> p_phone_e164 or not exists (
      select 1 from public.candidates where id = p_candidate_id and phone_e164 = p_phone_e164
    ) then
      return jsonb_build_object('reason', 'number_changed');
    end if;
  end if;

  -- The locks make a call wait for an approval or a switch-off that is under
  -- way, and the other way round.
  if p_script_version_id is not null then
    select s.id into v_script
      from public.call_scripts s
     where s.id = (select script_id from public.call_script_versions where id = p_script_version_id)
       and s.company_id = p_company_id and s.is_active
       for share;
    if v_script is not null then
      perform 1 from public.call_script_versions
       where id = p_script_version_id and status = 'approved' for share;
    end if;
    if v_script is null or not found then
      return jsonb_build_object('reason', 'script_unavailable');
    end if;
  end if;

  if p_trigger_source = 'auto' then
    if (select count(*) from public.phone_calls
         where company_id = p_company_id and trigger_source = 'auto' and created_at >= v_today)
       >= v_company.auto_calls_daily_cap then
      return jsonb_build_object('reason', 'auto_daily_limit');
    end if;
  end if;

  if (select count(*) from public.phone_calls
       where company_id = p_company_id and created_at >= v_today)
     >= coalesce((v_company.channel_settings ->> 'dailyCallCap')::int, 30) then
    return jsonb_build_object('reason', 'daily_limit');
  end if;

  if exists (
    select 1 from public.phone_calls
     where company_id = p_company_id and status in ('calling', 'saving')
       and (phone_e164 = p_phone_e164 or candidate_id = p_candidate_id)
  ) then
    return jsonb_build_object('reason', 'live_call');
  end if;

  if (select count(*) from public.phone_calls
       where company_id = p_company_id and created_at >= now() - interval '7 days'
         and (phone_e164 = p_phone_e164 or candidate_id = p_candidate_id)) >= 3 then
    return jsonb_build_object('reason', 'weekly_limit');
  end if;

  begin
    insert into public.phone_calls (
      company_id, candidate_id, application_id, role_track, status, created_by,
      phone_e164, trigger_source, auto_call_request_id, script_version_id
    ) values (
      p_company_id, p_candidate_id, p_application_id, p_role_track, 'calling', p_created_by,
      p_phone_e164, p_trigger_source, p_auto_call_request_id, p_script_version_id
    ) returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('reason', 'live_call');
  end;

  if p_trigger_source = 'auto' then
    update public.auto_call_requests
       set status = 'calling', attempts = attempts + 1, next_attempt_at = null
     where id = p_auto_call_request_id;
  end if;

  return jsonb_build_object('id', v_id);
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.save_call_script_draft(uuid, uuid, timestamptz, text, text, uuid, text, jsonb, boolean, boolean, uuid)',
    'public.approve_call_script_version(uuid, uuid, timestamptz)',
    'public.reserve_phone_call(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid)'
  ] loop
    execute 'revoke execute on function ' || f || ' from public, anon, authenticated';
    execute 'grant execute on function ' || f || ' to service_role';
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
