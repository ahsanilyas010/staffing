-- ============================================================
-- 010: One phone format, and one way to move a candidate's stage
-- ============================================================
-- Build plan Step 2. This file does NOT depend on 009 and is meant to be
-- applied BEFORE it (see MIGRATIONS.md). It only needs 001-007.
--
-- A. public.normalize_phone(text)
--    Turns a phone number as people type it into E.164 (+923001234567).
--    Numbers without a country code are read as Pakistani. Returns null when
--    the number cannot be understood, so a bad number is never dialled.
--    The same rule lives in hrm/src/lib/phone.ts. Change both together.
--
-- B. candidates.phone_e164
--    A generated column: Postgres fills it from candidates.phone on every
--    insert and update. Nothing writes it, so it cannot drift from the number
--    HR sees. To correct it, correct candidates.phone.
--
-- C. public.move_candidate_stage(candidate, stage)
--    Moves the candidate AND their application in one transaction. Until now
--    the pipeline board and the candidate profile wrote candidates.stage_id
--    only, which is how 7 applications drifted (fixed by
--    oneoff/2026-12_reconcile_stage_drift.sql). The app calls this function
--    from now on (hrm/src/lib/stages.ts). A trigger also copies any other
--    change of an application's stage onto its candidate, so the two cannot
--    drift whichever code makes the change.
--
-- D. advance_candidate_stage (from 001) could be called by anyone, signed in
--    or not, and changed a stage without checking a role. Nothing in the app
--    calls it. Only the server keeps the right to run it.
--
-- Changes no existing data. Idempotent: safe to re-run.
-- ============================================================

begin;

-- ── A. Phone normalisation ──────────────────────────────────────────────
create or replace function public.normalize_phone(p text)
returns text
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  d text;
begin
  if p is null then
    return null;
  end if;

  -- Urdu and Arabic digits become 0-9, then everything except digits and "+" goes.
  d := translate(p,
         U&'\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9',
         '01234567890123456789');
  d := regexp_replace(d, '[^0-9+]', '', 'g');
  if d = '' then
    return null;
  end if;

  if left(d, 1) = '+' then
    -- written with a country code: +92 300 1234567, +1 202 555 0123
    d := replace(d, '+', '');
  elsif left(d, 2) = '00' then
    -- 0092 300 1234567
    d := substr(replace(d, '+', ''), 3);
  else
    d := replace(d, '+', '');
    if d ~ '^0[1-9][0-9]{8,9}$' then
      d := '92' || substr(d, 2);          -- 0300 1234567, 051 1234567
    elsif d ~ '^92[0-9]{9,11}$' then
      null;                               -- 92 300 1234567, the plus left out
    elsif d ~ '^3[0-9]{9}$' then
      d := '92' || d;                     -- 300 1234567
    else
      return null;                        -- no country code and not a Pakistani shape
    end if;
  end if;

  -- Pakistan: a trunk zero written after the country code (+92 0300 ...)
  if d ~ '^920' then
    d := '92' || substr(d, 4);
  end if;

  if left(d, 2) = '92' then
    -- mobile: 92 3xx xxxxxxx. Landline: 92, area code 2x-9x, 9 or 10 digits in all.
    if d ~ '^923[0-9]{9}$' or d ~ '^92[24-9][0-9]{8,9}$' then
      return '+' || d;
    end if;
    return null;
  end if;

  -- any other country: E.164 allows 8 to 15 digits
  if d ~ '^[1-9][0-9]{7,14}$' then
    return '+' || d;
  end if;
  return null;
end;
$$;

comment on function public.normalize_phone(text) is
  'Phone number as typed -> E.164, Pakistan assumed when no country code. Null if not understood. Mirror of hrm/src/lib/phone.ts.';

-- ── B. candidates.phone_e164 ────────────────────────────────────────────
alter table public.candidates
  add column if not exists phone_e164 text
  generated always as (public.normalize_phone(phone)) stored;

comment on column public.candidates.phone_e164 is
  'candidates.phone in E.164, filled by Postgres. Read-only: fix candidates.phone to change it. Null = number not usable for calls or SMS.';

create index if not exists idx_candidates_phone_e164
  on public.candidates (phone_e164)
  where phone_e164 is not null;

-- ── C. One way to move a stage ──────────────────────────────────────────
-- Runs with the caller's own rights (security invoker), so the existing
-- row-level rules still decide who may update candidates and applications.
-- Returns how many applications moved.
create or replace function public.move_candidate_stage(
  p_candidate_id uuid,
  p_stage_id     uuid
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_moved integer;
begin
  if not public.hr_can_write() then
    raise exception using errcode = '42501',
      message = 'Your role cannot move candidates.';
  end if;

  if not exists (select 1 from public.pipeline_stages s where s.id = p_stage_id) then
    raise exception using errcode = '23503',
      message = 'That stage does not exist.';
  end if;

  update public.candidates c
     set stage_id = p_stage_id,
         last_activity_at = now()
   where c.id = p_candidate_id;
  if not found then
    raise exception using errcode = 'P0002',
      message = 'Candidate not found.';
  end if;

  -- The candidate's open applications. If none is open, the most recent one,
  -- so the board and the application never disagree.
  update public.applications a
     set stage_id = p_stage_id
   where a.candidate_id = p_candidate_id
     and a.stage_id is distinct from p_stage_id
     and (
       a.status = 'active'
       or (
         not exists (select 1 from public.applications x
                     where x.candidate_id = p_candidate_id and x.status = 'active')
         and a.id = (select y.id from public.applications y
                     where y.candidate_id = p_candidate_id
                     order by y.applied_at desc, y.id desc
                     limit 1)
       )
     );
  get diagnostics v_moved = row_count;

  return v_moved;
end;
$$;

comment on function public.move_candidate_stage(uuid, uuid) is
  'Move a candidate and their application to a stage together. HR writers only. Called from hrm/src/lib/stages.ts.';

revoke execute on function public.move_candidate_stage(uuid, uuid) from public, anon;
grant  execute on function public.move_candidate_stage(uuid, uuid) to authenticated, service_role;

-- Anything else that changes an application's stage (the server routes for
-- scheduling, offers and onboarding, or SQL run by hand) is mirrored onto the
-- candidate, so the board always shows the application's stage.
create or replace function public.applications_mirror_stage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.stage_id is not null
     and (new.status = 'active'
          or not exists (select 1 from public.applications x
                         where x.candidate_id = new.candidate_id and x.status = 'active')) then
    update public.candidates c
       set stage_id = new.stage_id
     where c.id = new.candidate_id
       and c.stage_id is distinct from new.stage_id;
  end if;
  return null;
end;
$$;

revoke execute on function public.applications_mirror_stage() from public, anon, authenticated;

drop trigger if exists trg_applications_mirror_stage on public.applications;
create trigger trg_applications_mirror_stage
  after update of stage_id on public.applications
  for each row
  when (old.stage_id is distinct from new.stage_id)
  execute function public.applications_mirror_stage();

-- ── D. Close the old, unchecked stage function ──────────────────────────
do $$
begin
  if to_regprocedure('public.advance_candidate_stage(uuid, uuid)') is not null then
    revoke execute on function public.advance_candidate_stage(uuid, uuid)
      from public, anon, authenticated;
  end if;
end $$;

commit;

-- Verify after running:
--   select phone, phone_e164 from public.candidates where phone is not null limit 5;   -- HR eyes only
--   select count(*) filter (where phone is not null and phone_e164 is null) as not_usable,
--          count(*) filter (where phone_e164 is not null)                  as usable
--   from public.candidates;
--   select has_function_privilege('anon', 'public.advance_candidate_stage(uuid, uuid)', 'execute');  -- false
