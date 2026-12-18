-- ============================================================
-- Phase 5: Staff Augmentation (was migration 011)
-- clients, client_users, requisitions, placements, timesheets
--
-- DRAFT. NOT APPLIED TO PRODUCTION. Not a migration yet: see drafts/README.md.
-- When a build step needs this, copy what it needs into a new numbered file
-- in supabase/migrations/ and rehearse it on a scratch project first.
-- Needs migrations 008_signup_no_auto_hr_user.sql (so that a client login
-- does not become an HR viewer) and 009_phase1_hiring_foundation.sql first.
-- Idempotent — safe to re-run
--
-- 2026-12-17: clients, requisitions, requisition_candidates and placements
-- now live in migrations/012_clients.sql, and client_users in
-- migrations/013_client_logins.sql, each with a different shape. DO NOT RUN
-- THIS FILE before or after 012 or 013. What is still only here: timesheets
-- and their client policies, which need rewriting against those tables first
-- (see drafts/README.md, "Known gaps").
-- ============================================================

create table if not exists public.clients (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique,
  name           text not null,
  contacts       jsonb default '[]',
  payroll_model  text not null default 'assorted_payroll' check (payroll_model in ('assorted_payroll','client_payroll')),
  markup_pct     numeric,
  fixed_fee_pkr  numeric,
  billing_terms  text,
  created_at     timestamptz default now()
);

alter table public.clients enable row level security;

-- Now that clients exists, wire up the FK left nullable in migration 003
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'jobs_client_id_fkey') then
    alter table public.jobs
      add constraint jobs_client_id_fkey foreign key (client_id) references public.clients(id)
      on delete set null;
  end if;
end $$;

create table if not exists public.client_users (
  id            uuid primary key default gen_random_uuid(),
  auth_user_id  uuid not null references auth.users(id) on delete cascade,
  client_id     uuid not null references public.clients(id) on delete cascade,
  full_name     text,
  email         text,
  created_at    timestamptz default now(),
  unique (auth_user_id, client_id)
);

alter table public.client_users enable row level security;

create or replace function public.is_client_user() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.client_users where auth_user_id = auth.uid());
$$;

create or replace function public.client_id_for_current_user() returns uuid
  language sql stable security definer set search_path = public as $$
  -- A login mapped to more than one client is NOT supported by the policies
  -- below: they use this one client only. Ordered so the choice is stable.
  select client_id from public.client_users where auth_user_id = auth.uid()
  order by created_at, id limit 1;
$$;

drop policy if exists "client_read_own" on public.client_users;
create policy "client_read_own" on public.client_users for select to authenticated
  using (auth_user_id = auth.uid());

create table if not exists public.requisitions (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients(id) on delete cascade,
  job_id       uuid references public.jobs(id),
  headcount    int not null default 1,
  location     text,
  start_date   date,
  budget_pkr   numeric,
  status       text not null default 'open' check (status in ('open','filled','cancelled','on_hold')),
  created_by   uuid references public.hr_users(id),
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);

alter table public.requisitions enable row level security;
drop policy if exists "client_read_own_requisitions" on public.requisitions;
create policy "client_read_own_requisitions" on public.requisitions for select to authenticated
  using (is_client_user() and client_id = client_id_for_current_user());

create table if not exists public.placements (
  id                uuid primary key default gen_random_uuid(),
  candidate_id      uuid not null references public.candidates(id),
  requisition_id    uuid not null references public.requisitions(id),
  start_date        date not null,
  end_date          date,
  bill_rate_pkr     numeric,
  pay_rate_pkr      numeric,
  status            text not null default 'active' check (status in ('active','ended','terminated')),
  guarantee_until   date,
  created_at        timestamptz default now()
);

alter table public.placements enable row level security;
drop policy if exists "client_read_own_placements" on public.placements;
create policy "client_read_own_placements" on public.placements for select to authenticated
  using (
    is_client_user() and requisition_id in (
      select id from public.requisitions where client_id = client_id_for_current_user()
    )
  );

create table if not exists public.timesheets (
  id            uuid primary key default gen_random_uuid(),
  placement_id  uuid not null references public.placements(id) on delete cascade,
  week_start    date not null,
  hours         numeric not null default 0,
  submitted_at  timestamptz,
  approved_at   timestamptz,
  approved_by   uuid,
  status        text not null default 'draft' check (status in ('draft','submitted','approved','rejected')),
  token         uuid not null default gen_random_uuid() unique,
  created_at    timestamptz default now(),
  unique (placement_id, week_start)
);

alter table public.timesheets enable row level security;
drop policy if exists "client_read_own_timesheets" on public.timesheets;
create policy "client_read_own_timesheets" on public.timesheets for select to authenticated
  using (
    is_client_user() and placement_id in (
      select p.id from public.placements p
      join public.requisitions r on r.id = p.requisition_id
      where r.client_id = client_id_for_current_user()
    )
  );
drop policy if exists "client_approve_own_timesheets" on public.timesheets;
create policy "client_approve_own_timesheets" on public.timesheets for update to authenticated
  using (
    is_client_user() and placement_id in (
      select p.id from public.placements p
      join public.requisitions r on r.id = p.requisition_id
      where r.client_id = client_id_for_current_user()
    )
  )
  with check (
    is_client_user() and placement_id in (
      select p.id from public.placements p
      join public.requisitions r on r.id = p.requisition_id
      where r.client_id = client_id_for_current_user()
    )
  );

-- Bench flag: auto-set true when AI recommends shortlist but no open job matched
-- (application-level logic sets this; this index supports the /bench search)
create index if not exists candidates_bench on public.candidates(bench) where bench = true;

-- Client leads: public.client_requirements already exists (migration 005,
-- fed by the website's "Hire Talent" popup) with its own RLS. Just add the
-- link to the client record it gets converted into.
alter table public.client_requirements
  add column if not exists converted_client_id uuid references public.clients(id);

-- Candidates submitted to a client against a requisition, before a placement is confirmed
create table if not exists public.requisition_candidates (
  id              uuid primary key default gen_random_uuid(),
  requisition_id  uuid not null references public.requisitions(id) on delete cascade,
  candidate_id    uuid not null references public.candidates(id) on delete cascade,
  similarity      numeric,
  status          text not null default 'submitted' check (status in ('submitted','client_approved','client_rejected','interview_requested','placed')),
  submitted_at    timestamptz default now(),
  responded_at    timestamptz,
  unique (requisition_id, candidate_id)
);

alter table public.requisition_candidates enable row level security;
drop policy if exists "client_read_own_requisition_candidates" on public.requisition_candidates;
create policy "client_read_own_requisition_candidates" on public.requisition_candidates for select to authenticated
  using (
    is_client_user() and requisition_id in (
      select id from public.requisitions where client_id = client_id_for_current_user()
    )
  );
drop policy if exists "client_respond_requisition_candidates" on public.requisition_candidates;
create policy "client_respond_requisition_candidates" on public.requisition_candidates for update to authenticated
  using (
    is_client_user() and requisition_id in (
      select id from public.requisitions where client_id = client_id_for_current_user()
    )
  )
  with check (
    is_client_user() and requisition_id in (
      select id from public.requisitions where client_id = client_id_for_current_user()
    )
  );

-- Every HR user reads; viewers cannot write. Same four-policy pattern as
-- migration 003. A single "for all" policy with using (is_hr_user()) let a
-- viewer delete rows, because DELETE only checks the USING clause.
do $$
declare
  t text;
begin
  foreach t in array array['clients','client_users','requisitions','placements',
                           'timesheets','requisition_candidates']
  loop
    execute format('drop policy if exists %I on public.%I', 'hr_all_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'service_all_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_read_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_insert_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_update_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_delete_' || t, t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_hr_user())',
                   'hr_read_' || t, t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.hr_can_write())',
                   'hr_insert_' || t, t);
    execute format('create policy %I on public.%I for update to authenticated using (public.hr_can_write()) with check (public.hr_can_write())',
                   'hr_update_' || t, t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.hr_can_write())',
                   'hr_delete_' || t, t);
  end loop;
end $$;

-- KNOWN GAP, to close before this is applied: the two client update policies
-- above limit WHICH rows a client may change, not WHICH columns. A client
-- calling the database directly could change a timesheet's hours. Add a
-- before-update trigger that lets a client change only the status fields.

-- Client-safe candidate view: name, summary, scores — no phone/email/CV path
create or replace view public.client_candidate_view
with (security_invoker = true) as
select
  c.id,
  c.first_name,
  c.last_name,
  c.preferred_role,
  c.experience_years,
  c.skills,
  c.country
from public.candidates c;

grant select on public.client_candidate_view to authenticated;
