-- ============================================================
-- 018: Offers and onboarding
--
-- HR sends an offer, the candidate answers it through a private link, uploads
-- documents through a second private link, HR checks them and confirms the
-- hire. Only confirm_hire() makes a candidate an employee.
--
-- Adds six tables: offers, onboarding_cases, onboarding_items, employees,
-- hr_file_opens and storage_deletions; two private buckets: offers and onboarding; and the functions
-- below. Changes no existing row, table or policy.
--
-- Depends on 001-008, 010 and 015. Does NOT need 009, 016 or 017.
-- Replaces drafts/phase4_offers_onboarding.sql, which must never be run.
--
-- Access: only admins and recruiters can read these tables, and never a link's
-- hash. Nobody writes to them with a login: the app's routes check the caller,
-- then write with the service role. The buckets have no policy at all, so a
-- file can only be opened through the app, which records who opened it.
--
-- One transaction. Safe to run twice.
-- ============================================================

begin;

-- Salaries and identity documents are not for viewers and hiring managers.
create or replace function public.can_manage_offers()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(public.hr_role() in ('admin', 'recruiter'), false)
$$;

revoke execute on function public.can_manage_offers() from public, anon;
grant execute on function public.can_manage_offers() to authenticated;

-- ------------------------------------------------------------
-- 1. Offers
-- ------------------------------------------------------------
create table if not exists public.offers (
  id             uuid        primary key default gen_random_uuid(),
  company_id     uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                             references public.companies(id) on delete restrict,
  candidate_id   uuid        not null references public.candidates(id) on delete cascade,
  application_id uuid        not null references public.applications(id) on delete cascade,
  job_title      text        not null check (length(btrim(job_title)) between 2 and 120),
  employer_name  text        not null check (length(btrim(employer_name)) between 2 and 120),
  location       text        not null check (length(btrim(location)) between 2 and 120),
  salary_pkr     int         not null check (salary_pkr between 1 and 5000000),
  start_date     date        not null,
  probation_days int         not null check (probation_days between 0 and 180),
  pdf_path       text,
  pdf_sha256     text        not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  -- Only the hash of the link's token is stored.
  token_hash     text        unique,
  status         text        not null default 'draft' check (status in (
    'draft', 'sent', 'accepted', 'declined', 'expired', 'withdrawn'
  )),
  sent_at        timestamptz,
  expires_at     timestamptz,
  answered_at    timestamptz,
  -- When an admin deleted the letter and the onboarding documents.
  documents_deleted_at timestamptz,
  documents_deleted_by uuid references public.hr_users(id) on delete set null,
  created_by     uuid        references public.hr_users(id) on delete set null,
  created_at     timestamptz not null default now(),

  constraint offers_link_when_sent check (
    status <> 'sent' or (token_hash is not null and sent_at is not null and expires_at is not null)
  ),
  constraint offers_answer_time check (status not in ('accepted', 'declined') or answered_at is not null),
  constraint offers_letter check ((pdf_path is null) = (documents_deleted_at is not null))
);

-- An accepted offer stays open: a second one needs the first to be withdrawn.
create unique index if not exists offers_one_open_per_application
  on public.offers (application_id)
  where status in ('draft', 'sent', 'accepted');

create index if not exists idx_offers_candidate on public.offers (candidate_id, created_at desc);
create index if not exists idx_offers_company   on public.offers (company_id, created_at desc);

-- ------------------------------------------------------------
-- 2. Onboarding: one case per accepted offer, one row per document
-- ------------------------------------------------------------
create table if not exists public.onboarding_cases (
  id           uuid        primary key default gen_random_uuid(),
  company_id   uuid        not null references public.companies(id) on delete restrict,
  offer_id     uuid        not null unique references public.offers(id) on delete cascade,
  candidate_id uuid        not null references public.candidates(id) on delete cascade,
  token_hash   text        not null unique,
  expires_at   timestamptz not null,
  status       text        not null default 'open' check (status in ('open', 'hired', 'cancelled')),
  confirmed_by uuid        references public.hr_users(id) on delete set null,
  confirmed_at timestamptz,
  created_at   timestamptz not null default now(),

  constraint onboarding_cases_confirmed check ((status = 'hired') = (confirmed_at is not null))
);

create index if not exists idx_onboarding_cases_company
  on public.onboarding_cases (company_id, created_at desc);

create table if not exists public.onboarding_items (
  id                uuid        primary key default gen_random_uuid(),
  case_id           uuid        not null references public.onboarding_cases(id) on delete cascade,
  item_key          text        not null check (item_key ~ '^[a-z0-9_]{1,64}$'),
  label             text        not null check (length(btrim(label)) between 2 and 120),
  required          boolean     not null default true,
  position          int         not null default 0,
  status            text        not null default 'pending' check (status in (
    'pending', 'submitted', 'approved', 'returned'
  )),
  file_path         text,
  submitted_at      timestamptz,
  -- Only for the signed contract: the exact offer PDF that was signed.
  signed_pdf_sha256 text        check (signed_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  reviewed_by       uuid        references public.hr_users(id) on delete set null,
  reviewed_at       timestamptz,
  return_reason     text        check (length(return_reason) <= 500),

  constraint onboarding_items_one_per_key unique (case_id, item_key),
  constraint onboarding_items_submitted check (status = 'pending' or submitted_at is not null),
  constraint onboarding_items_reviewed  check (status not in ('approved', 'returned') or reviewed_at is not null),
  constraint onboarding_items_reason    check (status <> 'returned' or length(btrim(return_reason)) > 0)
);

-- ------------------------------------------------------------
-- 3. Employees
-- ------------------------------------------------------------
-- An employee's record is kept: their candidate and offer cannot be deleted.
create table if not exists public.employees (
  id             uuid        primary key default gen_random_uuid(),
  company_id     uuid        not null references public.companies(id) on delete restrict,
  candidate_id   uuid        not null references public.candidates(id) on delete restrict,
  application_id uuid        not null references public.applications(id) on delete restrict,
  offer_id       uuid        not null unique references public.offers(id) on delete restrict,
  job_title      text        not null,
  employer_name  text        not null,
  joining_date   date        not null,
  -- Null when the offer had no probation.
  probation_end  date        check (probation_end > joining_date),
  status         text        not null check (status in ('on_probation', 'active', 'left')),
  left_at        timestamptz,
  created_at     timestamptz not null default now(),

  constraint employees_left check ((status = 'left') = (left_at is not null))
);

create index if not exists idx_employees_candidate on public.employees (candidate_id);

-- ------------------------------------------------------------
-- 4. Who opened which file
-- ------------------------------------------------------------
create table if not exists public.hr_file_opens (
  id        uuid        primary key default gen_random_uuid(),
  offer_id  uuid        references public.offers(id) on delete cascade,
  item_id   uuid        references public.onboarding_items(id) on delete cascade,
  opened_by uuid        references public.hr_users(id) on delete set null,
  opened_at timestamptz not null default now(),

  constraint hr_file_opens_one_file check (num_nonnulls(offer_id, item_id) = 1)
);

create index if not exists idx_hr_file_opens_item  on public.hr_file_opens (item_id, opened_at desc);
create index if not exists idx_hr_file_opens_offer on public.hr_file_opens (offer_id, opened_at desc);

-- ------------------------------------------------------------
-- 5. Files that have to be deleted
-- ------------------------------------------------------------
-- Deleting a row does not delete its file, and SQL cannot delete one: only the
-- storage service can. So the triggers below note each file that no row points
-- to any more, however the row was deleted. The app then deletes the files.
create table if not exists public.storage_deletions (
  id         bigint      primary key generated always as identity,
  bucket     text        not null,
  path       text        not null,
  created_at timestamptz not null default now(),
  unique (bucket, path)
);

-- Arguments: the bucket, and the column that holds the path.
create or replace function public.queue_file_deletion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text := to_jsonb(old) ->> tg_argv[1];
  v_new text;
begin
  if tg_op = 'UPDATE' then v_new := to_jsonb(new) ->> tg_argv[1]; end if;
  if v_old is not null and v_old is distinct from v_new then
    insert into public.storage_deletions (bucket, path) values (tg_argv[0], v_old)
    on conflict (bucket, path) do nothing;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_offers_queue_file on public.offers;
create trigger trg_offers_queue_file
  after delete or update of pdf_path on public.offers
  for each row execute function public.queue_file_deletion('offers', 'pdf_path');

drop trigger if exists trg_onboarding_items_queue_file on public.onboarding_items;
create trigger trg_onboarding_items_queue_file
  after delete or update of file_path on public.onboarding_items
  for each row execute function public.queue_file_deletion('onboarding', 'file_path');

-- ------------------------------------------------------------
-- 6. Access
-- ------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['offers', 'onboarding_cases', 'onboarding_items', 'employees', 'hr_file_opens']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', 'offer_managers_read_' || t, t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_manage_offers())',
                   'offer_managers_read_' || t, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- Only the server works with the list of files to delete.
alter table public.storage_deletions enable row level security;
revoke all on public.storage_deletions from anon, authenticated;
grant select, delete on public.storage_deletions to service_role;

-- Everything except token_hash.
grant select (
  id, company_id, candidate_id, application_id, job_title, employer_name, location, salary_pkr,
  start_date, probation_days, pdf_path, pdf_sha256, status, sent_at, expires_at, answered_at,
  documents_deleted_at, documents_deleted_by, created_by, created_at
) on public.offers to authenticated;
grant select (
  id, company_id, offer_id, candidate_id, expires_at, status, confirmed_by, confirmed_at, created_at
) on public.onboarding_cases to authenticated;
grant select on public.onboarding_items, public.employees, public.hr_file_opens to authenticated;

-- Private buckets, 4 MB. No policy on purpose: see the top of this file.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('offers',     'offers',     false, 4194304, array['application/pdf']),
  ('onboarding', 'onboarding', false, 4194304, array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do update
set public             = false,
    file_size_limit    = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- ------------------------------------------------------------
-- 7. Functions. They bypass row level security, so only the server may run
--    them. All that lock more than one row do it in this order: offer, case,
--    items, application. So they can never block each other for good.
-- ------------------------------------------------------------

-- The candidate's answer. The first one counts; every later one, and every
-- link that is not open, gets 'invalid'. On acceptance the onboarding case and
-- its items are created in the same transaction.
-- p_items: [{"key": text, "label": text, "required": boolean}, ...]
create or replace function public.respond_to_offer(
  p_token_hash            text,
  p_answer                text,
  p_onboarding_token_hash text  default null,
  p_items                 jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer public.offers%rowtype;
  v_case  uuid;
begin
  if p_answer is null or p_answer not in ('accepted', 'declined') then
    raise exception using errcode = '22023', message = 'Unknown answer.';
  end if;
  if p_answer = 'accepted' and (
    p_onboarding_token_hash is null
    or jsonb_typeof(p_items) is distinct from 'array'
    or not exists (select 1 from jsonb_array_elements(p_items) i where (i ->> 'required')::boolean)
  ) then
    raise exception using errcode = '22023', message = 'Acceptance needs a link and required items.';
  end if;

  select * into v_offer from public.offers where token_hash = p_token_hash for update;
  if not found or v_offer.status <> 'sent' then
    return jsonb_build_object('result', 'invalid');
  end if;
  if v_offer.expires_at <= now() then
    update public.offers set status = 'expired' where id = v_offer.id;
    return jsonb_build_object('result', 'invalid');
  end if;

  update public.offers set status = p_answer, answered_at = now() where id = v_offer.id;

  if p_answer = 'accepted' then
    insert into public.onboarding_cases (company_id, offer_id, candidate_id, token_hash, expires_at)
    values (v_offer.company_id, v_offer.id, v_offer.candidate_id, p_onboarding_token_hash,
            now() + interval '14 days')
    returning id into v_case;

    insert into public.onboarding_items (case_id, item_key, label, required, position)
    select v_case, i.value ->> 'key', i.value ->> 'label', (i.value ->> 'required')::boolean, i.ordinality
      from jsonb_array_elements(p_items) with ordinality i;
  end if;

  return jsonb_build_object(
    'result', p_answer, 'candidate_id', v_offer.candidate_id, 'application_id', v_offer.application_id);
end;
$$;

-- Stops an offer that is not answered yet, or an accepted one before the hire.
-- Returns: withdrawn | not_possible
create or replace function public.withdraw_offer(p_offer_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from public.offers where id = p_offer_id for update;
  if not found or v_status not in ('draft', 'sent', 'expired', 'accepted') then
    return 'not_possible';
  end if;
  if v_status = 'accepted' then
    update public.onboarding_cases set status = 'cancelled' where offer_id = p_offer_id and status = 'open';
    if not found then return 'not_possible'; end if;
  end if;
  update public.offers set status = 'withdrawn' where id = p_offer_id;
  return 'withdrawn';
end;
$$;

-- Saves what the candidate sent for one item. It never approves and never
-- hires. The file must be stored first; previous_path is the file it replaces.
-- Returns {"result": submitted | invalid | approved | wrong_pdf, ...}
create or replace function public.submit_onboarding_item(
  p_token_hash        text,
  p_item_key          text,
  p_file_path         text default null,
  p_signed_pdf_sha256 text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case public.onboarding_cases%rowtype;
  v_item public.onboarding_items%rowtype;
begin
  select * into v_case from public.onboarding_cases where token_hash = p_token_hash for update;
  if not found or v_case.status <> 'open' or v_case.expires_at <= now() then
    return jsonb_build_object('result', 'invalid');
  end if;

  select * into v_item from public.onboarding_items
   where case_id = v_case.id and item_key = p_item_key for update;
  if not found then return jsonb_build_object('result', 'invalid'); end if;
  if v_item.status = 'approved' then return jsonb_build_object('result', 'approved'); end if;

  if p_item_key = 'signed_contract' and not exists (
    select 1 from public.offers where id = v_case.offer_id and pdf_sha256 = p_signed_pdf_sha256
  ) then
    return jsonb_build_object('result', 'wrong_pdf');
  end if;

  update public.onboarding_items
     set status = 'submitted', file_path = p_file_path, submitted_at = now(),
         signed_pdf_sha256 = case when p_item_key = 'signed_contract' then p_signed_pdf_sha256 end,
         reviewed_by = null, reviewed_at = null, return_reason = null
   where id = v_item.id;

  return jsonb_build_object(
    'result', 'submitted', 'previous_path', v_item.file_path, 'candidate_id', v_case.candidate_id);
end;
$$;

-- HR approves or returns one item. p_submitted_at is the version HR looked at:
-- if the candidate replaced the file meanwhile, HR has to look again.
-- An approval can be taken back until the hire is confirmed.
-- Returns: saved | changed | not_possible
create or replace function public.review_onboarding_item(
  p_item_id      uuid,
  p_decision     text,
  p_submitted_at timestamptz,
  p_reviewed_by  uuid,
  p_reason       text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case uuid;
  v_item public.onboarding_items%rowtype;
begin
  if p_decision is null or p_decision not in ('approved', 'returned') or p_reviewed_by is null then
    raise exception using errcode = '22023', message = 'Invalid review.';
  end if;

  select c.id into v_case from public.onboarding_cases c
   where c.id = (select case_id from public.onboarding_items where id = p_item_id) and c.status = 'open'
     for update;
  if not found then return 'not_possible'; end if;

  select * into v_item from public.onboarding_items where id = p_item_id for update;
  if v_item.submitted_at is distinct from p_submitted_at then return 'changed'; end if;
  if not (v_item.status = 'submitted' or (v_item.status = 'approved' and p_decision = 'returned')) then
    return 'not_possible';
  end if;

  update public.onboarding_items
     set status = p_decision, reviewed_by = p_reviewed_by, reviewed_at = now(),
         return_reason = case when p_decision = 'returned' then btrim(p_reason) end
   where id = p_item_id;
  return 'saved';
end;
$$;

-- The only way to become an employee. A second run creates nothing.
-- p_confirmed_by is for the record: the app checks that person first.
-- Returns: hired | already_hired | not_ready | not_possible
create or replace function public.confirm_hire(p_case_id uuid, p_confirmed_by uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer public.offers%rowtype;
  v_case  public.onboarding_cases%rowtype;
  v_stage uuid;
begin
  if p_confirmed_by is null then
    raise exception using errcode = '22023', message = 'Who confirms the hire is missing.';
  end if;

  select * into v_offer from public.offers
   where id = (select offer_id from public.onboarding_cases where id = p_case_id) for update;
  if not found then return 'not_possible'; end if;
  select * into v_case from public.onboarding_cases where id = p_case_id for update;
  if v_case.status = 'hired' then return 'already_hired'; end if;
  if v_case.status <> 'open' or v_offer.status <> 'accepted' then return 'not_possible'; end if;

  perform 1 from public.onboarding_items where case_id = p_case_id for update;
  if not exists (select 1 from public.onboarding_items where case_id = p_case_id and required)
     or exists (select 1 from public.onboarding_items
                 where case_id = p_case_id and required and status <> 'approved') then
    return 'not_ready';
  end if;

  select id into v_stage from public.pipeline_stages where stage_type = 'hired' order by order_index limit 1;
  if v_stage is null then
    raise exception using errcode = 'P0002', message = 'The pipeline has no Hired stage.';
  end if;

  update public.applications
     set status = 'hired', hired_at = now(), stage_id = v_stage
   where id = v_offer.application_id and status = 'active';
  if not found then return 'not_possible'; end if;

  -- A candidate is "hired" by their stage: candidates.status has no such value.
  update public.candidates set stage_id = v_stage, last_activity_at = now() where id = v_offer.candidate_id;

  insert into public.employees (
    company_id, candidate_id, application_id, offer_id, job_title, employer_name,
    joining_date, probation_end, status
  ) values (
    v_offer.company_id, v_offer.candidate_id, v_offer.application_id, v_offer.id, v_offer.job_title,
    v_offer.employer_name, v_offer.start_date,
    case when v_offer.probation_days > 0 then v_offer.start_date + v_offer.probation_days end,
    case when v_offer.probation_days > 0 then 'on_probation' else 'active' end
  );

  update public.onboarding_cases
     set status = 'hired', confirmed_by = p_confirmed_by, confirmed_at = now()
   where id = p_case_id;
  return 'hired';
end;
$$;

-- Lets go of the letter and all documents of one offer; the triggers above note
-- the files. Only when nobody needs them any more: the offer was declined or
-- withdrawn, or the employee left. The rows stay, as the record of what happened.
-- Returns: deleted | already_deleted | not_possible
create or replace function public.delete_offer_documents(p_offer_id uuid, p_deleted_by uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer public.offers%rowtype;
begin
  if p_deleted_by is null then
    raise exception using errcode = '22023', message = 'Who deletes the documents is missing.';
  end if;

  select * into v_offer from public.offers where id = p_offer_id for update;
  if not found then return 'not_possible'; end if;
  if v_offer.documents_deleted_at is not null then return 'already_deleted'; end if;
  if v_offer.status not in ('declined', 'withdrawn')
     and not exists (select 1 from public.employees where offer_id = p_offer_id and status = 'left') then
    return 'not_possible';
  end if;

  update public.onboarding_items set file_path = null
   where case_id = (select id from public.onboarding_cases where offer_id = p_offer_id) and file_path is not null;
  update public.offers
     set pdf_path = null, documents_deleted_at = now(), documents_deleted_by = p_deleted_by
   where id = p_offer_id;
  return 'deleted';
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'respond_to_offer(text, text, text, jsonb)',
    'withdraw_offer(uuid)',
    'submit_onboarding_item(text, text, text, text)',
    'review_onboarding_item(uuid, text, timestamptz, uuid, text)',
    'confirm_hire(uuid, uuid)',
    'delete_offer_documents(uuid, uuid)'
  ]
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

revoke execute on function public.queue_file_deletion() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
