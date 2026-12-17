-- ============================================================
-- Assorted Staffing — Migration 012: Clients
-- Turn a client requirement into a client, keep its open requests
-- (requisitions), the candidates HR puts forward, and placements.
--
-- NOT YET APPLIED TO PRODUCTION (see supabase/MIGRATIONS.md).
--
-- Depends ONLY on migrations 001–007 (candidates, hr_users, jobs,
-- client_requirements, is_hr_user(), hr_can_write()). It does NOT need
-- 009 and can be applied before or after it.
--
-- What it changes on tables that already exist: ONE nullable column,
-- client_requirements.converted_client_id. No existing row is changed.
--
-- Taken from drafts/phase5_staff_augmentation.sql, cut down to what the
-- HR side needs today. Left in the draft for a later step: client logins
-- (client_users), timesheets, and the client-facing policies and view.
--
-- Design rules:
--   • HR only. Any HR role reads; admin, recruiter and hiring manager
--     write. No policy lets anyone delete, so history is never lost by a
--     click. Visitors and non-HR logins get nothing.
--   • The two multi-step actions (convert a requirement, place a
--     candidate) are single functions, so they either happen completely
--     or not at all. They run with the caller's own rights.
--   • No cascading deletes: a row that other records point to cannot be
--     removed from under them.
-- Wrapped in one transaction. Safe to re-run.
-- ============================================================

begin;

-- ── A. Clients ──────────────────────────────────────────────────────────
create table if not exists public.clients (
  id             uuid        primary key default gen_random_uuid(),
  slug           text        not null unique,
  name           text        not null check (char_length(btrim(name)) between 2 and 150),
  contacts       jsonb       not null default '[]' check (jsonb_typeof(contacts) = 'array'),
  payroll_model  text        not null default 'assorted_payroll'
                             check (payroll_model in ('assorted_payroll', 'client_payroll')),
  markup_pct     numeric     check (markup_pct is null or markup_pct between 0 and 1000),
  fixed_fee_pkr  numeric     check (fixed_fee_pkr is null or fixed_fee_pkr >= 0),
  billing_terms  text,
  created_by     uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at     timestamptz not null default now()
);

-- One place decides what a client's slug is, so two companies whose names
-- differ only in case or punctuation ("Acme Ltd", "ACME LTD.") collide on the
-- unique slug instead of becoming two clients.
create or replace function public.client_slug(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g'), '(^-|-$)', '', 'g');
$$;

create or replace function public.clients_before_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.name := btrim(new.name);
  new.slug := public.client_slug(new.name);
  -- A name with no Latin letters or digits has no slug of its own.
  if new.slug = '' then
    new.slug := 'client-' || left(new.id::text, 8);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clients_before_insert on public.clients;
create trigger trg_clients_before_insert
  before insert on public.clients
  for each row execute function public.clients_before_insert();

revoke execute on function public.clients_before_insert() from public, anon, authenticated;
revoke execute on function public.client_slug(text) from public, anon;
grant  execute on function public.client_slug(text) to authenticated, service_role;

-- ── B. The lead a client came from ──────────────────────────────────────
alter table public.client_requirements
  add column if not exists converted_client_id uuid references public.clients(id) on delete set null;

-- ── C. Requisitions: what a client has asked for ────────────────────────
-- title is the role in the client's own words. job_id is optional and stays
-- empty until the role is also advertised as one of our jobs.
create table if not exists public.requisitions (
  id              uuid        primary key default gen_random_uuid(),
  client_id       uuid        not null references public.clients(id),
  requirement_id  uuid        unique references public.client_requirements(id) on delete set null,
  job_id          uuid        references public.jobs(id) on delete set null,
  title           text        not null check (char_length(btrim(title)) between 2 and 500),
  headcount       int         not null default 1 check (headcount between 1 and 1000),
  location        text,
  start_date      date,
  budget_pkr      numeric     check (budget_pkr is null or budget_pkr >= 0),
  status          text        not null default 'open'
                              check (status in ('open', 'filled', 'cancelled', 'on_hold')),
  filled_at       timestamptz,
  created_by      uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at      timestamptz not null default now()
);

create index if not exists idx_requisitions_client on public.requisitions (client_id, created_at desc);

-- ── D. Candidates put forward for a requisition ─────────────────────────
-- similarity is filled only by the bench search (drafts/phase5_bench_search.sql).
create table if not exists public.requisition_candidates (
  id              uuid        primary key default gen_random_uuid(),
  requisition_id  uuid        not null references public.requisitions(id),
  candidate_id    uuid        not null references public.candidates(id),
  similarity      numeric,
  status          text        not null default 'submitted'
                              check (status in ('submitted', 'client_approved', 'client_rejected',
                                                'interview_requested', 'placed')),
  submitted_by    uuid        default auth.uid() references public.hr_users(id) on delete set null,
  submitted_at    timestamptz not null default now(),
  responded_at    timestamptz,
  unique (requisition_id, candidate_id)
);

create index if not exists idx_requisition_candidates_candidate on public.requisition_candidates (candidate_id);

-- ── E. Placements ───────────────────────────────────────────────────────
-- bill_rate_pkr = what the client pays us per month for this person.
-- pay_rate_pkr  = what the person is paid per month.
create table if not exists public.placements (
  id               uuid        primary key default gen_random_uuid(),
  candidate_id     uuid        not null references public.candidates(id),
  requisition_id   uuid        not null references public.requisitions(id),
  start_date       date        not null,
  end_date         date        check (end_date is null or end_date >= start_date),
  bill_rate_pkr    numeric     check (bill_rate_pkr is null or bill_rate_pkr >= 0),
  pay_rate_pkr     numeric     check (pay_rate_pkr is null or pay_rate_pkr >= 0),
  status           text        not null default 'active'
                               check (status in ('active', 'ended', 'terminated')),
  guarantee_until  date,
  created_by       uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at       timestamptz not null default now()
);

-- The same person cannot be placed twice on the same requisition at once.
create unique index if not exists placements_one_active
  on public.placements (candidate_id, requisition_id)
  where status = 'active';

create index if not exists idx_placements_requisition on public.placements (requisition_id);

-- ── F. Convert a client requirement ─────────────────────────────────────
-- Creates the client (or uses p_client_id), opens a requisition from the
-- requirement and marks the requirement won, all or nothing.
-- Returns one of:
--   {"status":"converted","client_id":…,"requisition_id":…}
--   {"status":"client_exists","client_id":…,"client_name":…}   nothing was changed;
--        call again with p_client_id to add the requirement to that client
--   {"status":"already_converted","client_id":…}               nothing was changed
create or replace function public.convert_requirement(
  p_requirement_id uuid,
  p_client_id      uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_req          public.client_requirements;
  v_client       public.clients;
  v_contact      jsonb;
  v_requisition  uuid;
begin
  if not public.hr_can_write() then
    raise exception using errcode = '42501', message = 'Your role cannot convert requirements.';
  end if;

  -- The row lock makes a double click wait, then see "already converted".
  select * into v_req from public.client_requirements r where r.id = p_requirement_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Requirement not found.';
  end if;

  if v_req.converted_client_id is not null then
    return jsonb_build_object('status', 'already_converted', 'client_id', v_req.converted_client_id);
  end if;

  v_contact := jsonb_build_object('name', v_req.contact_name, 'email', v_req.email, 'phone', v_req.phone);

  if p_client_id is not null then
    select * into v_client from public.clients c where c.id = p_client_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'Client not found.';
    end if;
    -- A new person at a client we already have: keep their details too.
    update public.clients c
       set contacts = c.contacts || v_contact
     where c.id = v_client.id
       and not exists (
         select 1 from jsonb_array_elements(c.contacts) e
         where lower(e->>'email') = lower(v_req.email)
       );
  else
    select * into v_client from public.clients c
     where (public.client_slug(v_req.company_name) <> '' and c.slug = public.client_slug(v_req.company_name))
        or lower(c.name) = lower(btrim(v_req.company_name))
     order by c.created_at
     limit 1;
    if found then
      return jsonb_build_object('status', 'client_exists',
                                'client_id', v_client.id, 'client_name', v_client.name);
    end if;

    insert into public.clients (name, contacts)
    values (v_req.company_name, jsonb_build_array(v_contact))
    returning * into v_client;
  end if;

  insert into public.requisitions (client_id, requirement_id, title, headcount)
  values (v_client.id, v_req.id, v_req.roles, v_req.headcount)
  returning id into v_requisition;

  update public.client_requirements r
     set status = 'won',
         converted_client_id = v_client.id
   where r.id = v_req.id;

  return jsonb_build_object('status', 'converted',
                            'client_id', v_client.id, 'requisition_id', v_requisition);
end;
$$;

comment on function public.convert_requirement(uuid, uuid) is
  'Client requirement -> client + open requisition, in one transaction. HR writers only. Called from /api/client-requirements/[id]/convert.';

-- ── G. Place a candidate the client approved ────────────────────────────
-- Creates the placement, marks the submission placed and marks the
-- requisition filled once its headcount is reached, all or nothing.
create or replace function public.place_candidate(
  p_submission_id  uuid,
  p_start_date     date,
  p_bill_rate_pkr  numeric default null,
  p_pay_rate_pkr   numeric default null
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_sub        public.requisition_candidates;
  v_req        public.requisitions;
  v_placement  uuid;
begin
  if not public.hr_can_write() then
    raise exception using errcode = '42501', message = 'Your role cannot place candidates.';
  end if;
  if p_start_date is null then
    raise exception using errcode = '22004', message = 'A start date is required.';
  end if;

  select * into v_sub from public.requisition_candidates s where s.id = p_submission_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Submission not found.';
  end if;
  if v_sub.status = 'placed' then
    raise exception using errcode = '23505', message = 'This candidate is already placed on this requisition.';
  end if;
  if v_sub.status <> 'client_approved' then
    raise exception using errcode = '22023', message = 'Record the client''s approval before placing this candidate.';
  end if;

  -- Locked so that two placements made at once count the headcount correctly.
  select * into v_req from public.requisitions q where q.id = v_sub.requisition_id for update;
  if v_req.status <> 'open' then
    raise exception using errcode = '22023',
      message = 'This requisition is ' || replace(v_req.status, '_', ' ') || '. Reopen it before placing anyone.';
  end if;

  -- guarantee_until: the 30-day replacement guarantee.
  insert into public.placements (candidate_id, requisition_id, start_date, bill_rate_pkr, pay_rate_pkr, guarantee_until)
  values (v_sub.candidate_id, v_sub.requisition_id, p_start_date, p_bill_rate_pkr, p_pay_rate_pkr, p_start_date + 30)
  returning id into v_placement;

  update public.requisition_candidates s
     set status = 'placed',
         responded_at = coalesce(s.responded_at, now())
   where s.id = v_sub.id;

  if (select count(*) from public.placements p
       where p.requisition_id = v_req.id and p.status = 'active') >= v_req.headcount then
    update public.requisitions q set status = 'filled', filled_at = now() where q.id = v_req.id;
  end if;

  return v_placement;
end;
$$;

comment on function public.place_candidate(uuid, date, numeric, numeric) is
  'Client-approved submission -> placement, in one transaction. HR writers only. Called from /api/requisition-candidates/[id]/place.';

revoke execute on function public.convert_requirement(uuid, uuid),
                           public.place_candidate(uuid, date, numeric, numeric)
  from public, anon;
grant  execute on function public.convert_requirement(uuid, uuid),
                           public.place_candidate(uuid, date, numeric, numeric)
  to authenticated, service_role;

-- ── H. Row level security ───────────────────────────────────────────────
-- Read for any HR role, insert and update for writers, no delete policy.
do $$
declare
  t text;
begin
  foreach t in array array['clients', 'requisitions', 'requisition_candidates', 'placements']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', 'hr_read_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_insert_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'hr_update_' || t, t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_hr_user())',
                   'hr_read_' || t, t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.hr_can_write())',
                   'hr_insert_' || t, t);
    execute format('create policy %I on public.%I for update to authenticated using (public.hr_can_write()) with check (public.hr_can_write())',
                   'hr_update_' || t, t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke all on public.%I from authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;

commit;

-- Tell the API layer about the new tables and functions straight away.
notify pgrst, 'reload schema';

-- Verify after running:
--   select tablename, count(*) from pg_policies
--    where tablename in ('clients','requisitions','requisition_candidates','placements') group by 1;  -- 3 each
--   select has_table_privilege('anon', 'public.clients', 'select');                                   -- false
--   select has_function_privilege('anon', 'public.convert_requirement(uuid, uuid)', 'execute');       -- false
--   select count(*) from public.client_requirements where converted_client_id is not null;            -- 0
