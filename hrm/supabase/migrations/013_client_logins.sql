-- ============================================================
-- Assorted Staffing — Migration 013: Client logins
-- Lets a person at a client company sign in to /client, see the
-- candidates put forward to that company and answer about them.
--
-- NOT YET APPLIED TO PRODUCTION (see supabase/MIGRATIONS.md).
--
-- Depends on 008 (a new login must NOT become HR staff) and on
-- 012_clients.sql. Run 012 first.
--
-- What it changes on tables that already exist: ONE nullable column,
-- requisition_candidates.responded_by, and one trigger on that table.
-- No existing row is changed.
--
-- Design rules:
--   • A client login gets NO access to any table. Everything it can see
--     or do goes through the two functions at the end of this file, and
--     each of them works out the caller's company from the login itself.
--     Nothing the browser sends decides which company's data comes back.
--   • The functions hand out a fixed list of fields. Never a phone number,
--     an email address, a CV, a salary or a rate. A candidate's surname is
--     shortened to its first letter until that person is placed.
--   • One login belongs to one client company.
--   • Those two functions are SECURITY DEFINER on purpose: row level
--     security can limit which ROWS a login reads but not which COLUMNS,
--     and a client must never read the candidates table itself. Each one
--     checks the caller first and pins search_path.
-- Wrapped in one transaction. Safe to re-run.
-- ============================================================

begin;

-- ── A. Which login belongs to which client ──────────────────────────────
-- The login itself lives in Supabase Auth. Deleting it there removes the
-- row here, which is how access is taken away.
create table if not exists public.client_users (
  id            uuid        primary key default gen_random_uuid(),
  client_id     uuid        not null references public.clients(id),
  auth_user_id  uuid        not null unique references auth.users(id) on delete cascade,
  email         text        not null check (email = lower(btrim(email)) and email like '_%@_%'),
  created_by    uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_client_users_client on public.client_users (client_id);

alter table public.client_users enable row level security;

-- Any HR role reads. Writers add a login, but never one that is also a
-- staff login. Nobody updates. A row is removed only by deleting the login
-- in Supabase Auth (the cascade above), which the app does for HR writers.
drop policy if exists "hr_read_client_users"   on public.client_users;
drop policy if exists "hr_insert_client_users" on public.client_users;
create policy "hr_read_client_users" on public.client_users
  for select to authenticated using (public.is_hr_user());
create policy "hr_insert_client_users" on public.client_users
  for insert to authenticated
  with check (
    public.hr_can_write()
    and not exists (select 1 from public.hr_users h where h.id = auth_user_id)
  );

revoke all on public.client_users from anon, authenticated;
grant select, insert on public.client_users to authenticated;

-- ── B. Who gave the answer about a candidate ────────────────────────────
-- The email of the login that set the answer: the client's own login when
-- they answered in the portal, a staff login when HR recorded it for them.
-- Set by the database, so no screen has to remember to send it.
alter table public.requisition_candidates
  add column if not exists responded_by text;

create or replace function public.requisition_candidates_stamp_answer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and new.status in ('client_approved', 'client_rejected', 'interview_requested') then
    new.responded_at := now();
    new.responded_by := nullif(lower(auth.jwt() ->> 'email'), '');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_requisition_candidates_stamp_answer on public.requisition_candidates;
create trigger trg_requisition_candidates_stamp_answer
  before update of status on public.requisition_candidates
  for each row execute function public.requisition_candidates_stamp_answer();

revoke execute on function public.requisition_candidates_stamp_answer() from public, anon, authenticated;

-- ── C. What a client login sees ─────────────────────────────────────────
-- One JSON value for the signed-in client login, or NULL when the caller
-- is not a client login (staff, or a login with no access at all).
--   { "client":       { "name" },
--     "requisitions": [ { "id", "title", "headcount", "status", "placed",
--                         "candidates": [ { "id", "name", "role", "experience",
--                                           "skills", "country", "status" } ] } ],
--     "placements":   [ { "id", "name", "title", "start_date", "end_date", "status" } ] }
-- "id" under candidates is the id of the submission (requisition_candidates),
-- which is what client_respond() takes. A candidate's own id is never sent.
create or replace function public.client_portal_overview()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'client', jsonb_build_object('name', c.name),
    'requisitions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id,
               'title', q.title,
               'headcount', q.headcount,
               'status', q.status,
               'placed', (select count(*) from public.placements p
                           where p.requisition_id = q.id and p.status = 'active'),
               'candidates', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', s.id,
                          'name', btrim(coalesce(k.first_name, '')) ||
                                  case
                                    when btrim(coalesce(k.last_name, '')) = '' then ''
                                    when s.status = 'placed' then ' ' || btrim(k.last_name)
                                    else ' ' || upper(left(btrim(k.last_name), 1)) || '.'
                                  end,
                          'role', k.preferred_role,
                          'experience', k.experience_years,
                          'skills', coalesce(to_jsonb(k.skills), '[]'::jsonb),
                          'country', k.country,
                          'status', s.status
                        ) order by s.submitted_at desc, s.id)
                   from public.requisition_candidates s
                   join public.candidates k on k.id = s.candidate_id
                  where s.requisition_id = q.id), '[]'::jsonb)
             ) order by q.created_at desc, q.id)
        from public.requisitions q
       where q.client_id = c.id), '[]'::jsonb),
    'placements', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'name', btrim(coalesce(k.first_name, '') || ' ' || coalesce(k.last_name, '')),
               'title', q.title,
               'start_date', p.start_date,
               'end_date', p.end_date,
               'status', p.status
             ) order by p.start_date desc, p.id)
        from public.placements p
        join public.requisitions q on q.id = p.requisition_id
        join public.candidates k on k.id = p.candidate_id
       where q.client_id = c.id), '[]'::jsonb)
  )
  from public.client_users u
  join public.clients c on c.id = u.client_id
  where u.auth_user_id = (select auth.uid());
$$;

comment on function public.client_portal_overview() is
  'Everything the signed-in client login may see, as one JSON value; NULL for any other caller. Fixed list of fields, no contact details or rates. Called from /client.';

-- ── D. A client answers about a candidate put forward to them ───────────
-- Only for a submission on one of the caller's own company's requisitions.
-- A submission of another company gives the same "not found" as one that
-- does not exist. 'placed' is only ever set by place_candidate().
create or replace function public.client_respond(
  p_submission_id uuid,
  p_status        text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if p_status is null
     or p_status not in ('client_approved', 'client_rejected', 'interview_requested') then
    raise exception using errcode = '22023',
      message = 'The answer must be approve, request an interview or pass.';
  end if;

  -- The row lock makes a second click wait for the first.
  select s.status into v_status
    from public.requisition_candidates s
    join public.requisitions q on q.id = s.requisition_id
    join public.client_users u on u.client_id = q.client_id
   where s.id = p_submission_id
     and u.auth_user_id = (select auth.uid())
     for update of s;
  if not found then
    raise exception using errcode = 'P0002', message = 'Candidate not found.';
  end if;
  if v_status = 'placed' then
    raise exception using errcode = '23505', message = 'This candidate is already placed.';
  end if;

  -- The trigger in section B records when and by whom.
  update public.requisition_candidates s
     set status = p_status
   where s.id = p_submission_id;
end;
$$;

comment on function public.client_respond(uuid, text) is
  'A client login answers about a candidate put forward to its own company. Called from /api/client/submissions/[id]/respond.';

revoke execute on function public.client_portal_overview(),
                           public.client_respond(uuid, text)
  from public, anon;
grant  execute on function public.client_portal_overview(),
                           public.client_respond(uuid, text)
  to authenticated;

commit;

-- Tell the API layer about the new table and functions straight away.
notify pgrst, 'reload schema';

-- Verify after running:
--   select count(*) from pg_policies where tablename = 'client_users';                              -- 2
--   select has_table_privilege('anon', 'public.client_users', 'select');                             -- false
--   select has_table_privilege('authenticated', 'public.client_users', 'delete');                    -- false
--   select has_function_privilege('anon', 'public.client_portal_overview()', 'execute');             -- false
--   select has_function_privilege('anon', 'public.client_respond(uuid, text)', 'execute');           -- false
--   select count(*) from public.client_users;                                                        -- 0
