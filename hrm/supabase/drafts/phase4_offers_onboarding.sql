-- ============================================================
-- Phase 4: Offers and Onboarding (was migration 010)
--
-- DRAFT. NOT APPLIED TO PRODUCTION. Not a migration yet: see drafts/README.md.
-- When a build step needs this, copy what it needs into a new numbered file
-- in supabase/migrations/ and rehearse it on a scratch project first.
-- Needs migrations 009_phase1_hiring_foundation.sql (entities, jobs columns) first.
-- Also needs two PRIVATE storage buckets, "offers" and "onboarding".
-- Idempotent — safe to re-run
-- ============================================================

create table if not exists public.offers (
  id             uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  salary_pkr     numeric not null,
  start_date     date,
  probation_days int default 90,
  pdf_url        text,
  token          uuid not null default gen_random_uuid() unique,
  status         text not null default 'draft' check (status in ('draft','sent','accepted','declined','expired')),
  sent_at        timestamptz,
  expires_at     timestamptz,
  responded_at   timestamptz,
  response       text check (response in ('accepted','declined')),
  created_by     uuid references public.hr_users(id),
  created_at     timestamptz default now()
);

alter table public.offers enable row level security;

create index if not exists offers_token on public.offers(token);

create table if not exists public.onboarding_items (
  id             uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  item_key       text not null,
  label          text not null,
  required       boolean not null default true,
  status         text not null default 'pending' check (status in ('pending','submitted','approved','rejected')),
  file_url       text,
  completed_at   timestamptz,
  created_at     timestamptz default now()
);

alter table public.onboarding_items enable row level security;

create table if not exists public.employees (
  id             uuid primary key default gen_random_uuid(),
  candidate_id   uuid not null references public.candidates(id),
  entity_id      uuid references public.entities(id),
  job_id         uuid references public.jobs(id),
  application_id uuid references public.applications(id),
  joining_date   date not null,
  probation_end  date,
  status         text not null default 'active' check (status in ('active','on_probation','terminated','resigned')),
  created_at     timestamptz default now()
);

alter table public.employees enable row level security;

-- Every HR user reads; viewers cannot write. Same four-policy pattern as
-- migration 003. A single "for all" policy with using (is_hr_user()) let a
-- viewer delete rows, because DELETE only checks the USING clause.
do $$
declare
  t text;
begin
  foreach t in array array['offers','onboarding_items','employees']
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

-- One employee record per application, so that the onboarding upload route and
-- a future "Confirm hire" button cannot create the same employee twice.
create unique index if not exists employees_application_unique
  on public.employees(application_id)
  where application_id is not null;

-- Default onboarding checklist applied to jobs that don't have one set yet
update public.jobs
set onboarding_checklist = '[
  {"key":"cnic_copy","label":"CNIC copy","required":true},
  {"key":"photo","label":"Passport-size photo","required":true},
  {"key":"bank_details","label":"Bank account details","required":true},
  {"key":"emergency_contact","label":"Emergency contact","required":true},
  {"key":"signed_contract","label":"Signed employment contract","required":true},
  {"key":"induction_video","label":"Watch induction video","required":true},
  {"key":"policy_ack","label":"Policy acknowledgement","required":true}
]'::jsonb
where onboarding_checklist = '[]'::jsonb or onboarding_checklist is null;
