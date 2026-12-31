-- ============================================================
-- 017: Automatic AI screening calls
--
-- A new website applicant gets one WhatsApp or SMS link. Opening it, choosing
-- a job type and agreeing starts an AI call without a click from HR.
--
-- Adds the switch to `companies` (OFF by default), the table
-- `auto_call_requests`, three columns on `phone_calls`, and two functions that
-- hold the limits: reserve_phone_call() and claim_auto_call_requests().
-- The only existing rows it changes are phone_calls: it fills in their number.
--
-- Depends on 010, 015 and 016. Does NOT need 009.
--
-- Access: HR logins can read requests, except the link's hash. Nobody writes
-- to them with a login. Visitors have no access. Only the server can run the
-- two functions.
--
-- One transaction. Safe to run twice.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. The switch. The policy from 015 already lets only admins change it.
-- ------------------------------------------------------------
alter table public.companies
  add column if not exists auto_calls_enabled   boolean     not null default false,
  add column if not exists auto_calls_since     timestamptz,
  add column if not exists auto_calls_daily_cap int         not null default 10;

alter table public.companies drop constraint if exists companies_auto_calls_daily_cap_check;
alter table public.companies add constraint companies_auto_calls_daily_cap_check
  check (auto_calls_daily_cap between 0 and 100);

-- Only people who apply after this moment are contacted, so nobody may choose
-- it: it is the database's own time, set each time the switch goes on.
create or replace function public.companies_stamp_auto_calls_since()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.auto_calls_enabled and not old.auto_calls_enabled then
    new.auto_calls_since := now();
  else
    new.auto_calls_since := old.auto_calls_since;
  end if;
  return new;
end;
$$;

revoke execute on function public.companies_stamp_auto_calls_since() from public, anon, authenticated;

drop trigger if exists trg_companies_stamp_auto_calls_since on public.companies;
create trigger trg_companies_stamp_auto_calls_since
  before update on public.companies
  for each row execute function public.companies_stamp_auto_calls_since();

-- ------------------------------------------------------------
-- 2. One row per applicant who gets a link
-- ------------------------------------------------------------
create table if not exists public.auto_call_requests (
  id                   uuid        primary key default gen_random_uuid(),
  company_id           uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                                   references public.companies(id) on delete cascade,
  candidate_id         uuid        not null references public.candidates(id) on delete cascade,
  -- The number the link went to. A call is refused if it has changed since.
  phone_e164           text        not null check (phone_e164 ~ '^\+923[0-9]{9}$'),
  -- Only the hash of the link's token is stored.
  token_hash           text        not null unique,
  expires_at           timestamptz not null,
  status               text        not null default 'reserved' check (status in (
    'reserved', 'link_sent', 'confirmed', 'calling', 'done', 'stopped', 'expired'
  )),
  role_track           text        check (role_track in ('bpo_sales', 'bpo_support')),
  call_consent_at      timestamptz,
  call_consent_version text,
  -- Calls started for this request.
  attempts             int         not null default 0 check (attempts between 0 and 2),
  next_attempt_at      timestamptz,
  claimed_at           timestamptz,
  stop_reason          text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint auto_call_requests_one_per_candidate unique (company_id, candidate_id),
  constraint auto_call_requests_no_call_without_consent check (
    status not in ('confirmed', 'calling', 'done')
    or (role_track is not null and call_consent_at is not null and call_consent_version is not null)
  )
);

create index if not exists idx_auto_call_requests_phone
  on public.auto_call_requests (company_id, phone_e164, created_at desc);

create index if not exists idx_auto_call_requests_due
  on public.auto_call_requests (next_attempt_at)
  where status = 'confirmed';

create index if not exists idx_auto_call_requests_created
  on public.auto_call_requests (company_id, created_at desc);

-- One link per phone number in 30 days, also across duplicate candidate
-- records. The lock makes two simultaneous runs wait for each other, so the
-- second one sees the first one's row.
create or replace function public.auto_call_requests_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text || new.phone_e164, 17));
  if exists (
    select 1 from public.auto_call_requests r
     where r.company_id = new.company_id
       and r.phone_e164 = new.phone_e164
       and r.created_at > now() - interval '30 days'
  ) then
    raise exception using errcode = '23505',
      message = 'This phone number already got a link in the last 30 days.';
  end if;
  return new;
end;
$$;

revoke execute on function public.auto_call_requests_before_insert() from public, anon, authenticated;

drop trigger if exists trg_auto_call_requests_before_insert on public.auto_call_requests;
create trigger trg_auto_call_requests_before_insert
  before insert on public.auto_call_requests
  for each row execute function public.auto_call_requests_before_insert();

drop trigger if exists trg_auto_call_requests_updated_at on public.auto_call_requests;
create trigger trg_auto_call_requests_updated_at
  before update on public.auto_call_requests
  for each row execute function public.companies_set_updated_at();

alter table public.auto_call_requests enable row level security;

drop policy if exists "hr_read_auto_call_requests" on public.auto_call_requests;
create policy "hr_read_auto_call_requests" on public.auto_call_requests
  for select to authenticated
  using (public.is_hr_user());

revoke all on public.auto_call_requests from anon, authenticated;
grant select (
  id, company_id, candidate_id, phone_e164, expires_at, status, role_track,
  call_consent_at, call_consent_version, attempts, next_attempt_at, claimed_at,
  stop_reason, created_at, updated_at
) on public.auto_call_requests to authenticated;

-- ------------------------------------------------------------
-- 3. phone_calls: the number that was dialled, and who started the call
-- ------------------------------------------------------------
alter table public.phone_calls
  add column if not exists phone_e164           text,
  add column if not exists trigger_source       text not null default 'hr',
  add column if not exists auto_call_request_id uuid
    references public.auto_call_requests(id) on delete set null;

alter table public.phone_calls drop constraint if exists phone_calls_trigger_source_check;
alter table public.phone_calls add constraint phone_calls_trigger_source_check
  check (trigger_source in ('hr', 'auto'));

update public.phone_calls p
   set phone_e164 = c.phone_e164
  from public.candidates c
 where c.id = p.candidate_id and p.phone_e164 is null and c.phone_e164 is not null;

-- App versions from before 017 do not send the number. Without it their calls
-- would not count towards the limits per number.
create or replace function public.phone_calls_fill_number()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.phone_e164 is null then
    select phone_e164 into new.phone_e164 from public.candidates where id = new.candidate_id;
  end if;
  return new;
end;
$$;

revoke execute on function public.phone_calls_fill_number() from public, anon, authenticated;

drop trigger if exists trg_phone_calls_fill_number on public.phone_calls;
create trigger trg_phone_calls_fill_number
  before insert on public.phone_calls
  for each row execute function public.phone_calls_fill_number();

-- Never two calls to the same number at once, also for duplicate records.
create unique index if not exists phone_calls_one_live_per_number
  on public.phone_calls (company_id, phone_e164)
  where status in ('calling', 'saving');

create index if not exists idx_phone_calls_number
  on public.phone_calls (company_id, phone_e164, created_at desc);

create index if not exists idx_phone_calls_request
  on public.phone_calls (auto_call_request_id)
  where auto_call_request_id is not null;

-- Settles the request together with its call, whichever way the result arrives:
-- Vapi's report, HR's "Check result", the daily sweep, or scoring that hears
-- the applicant say no. Only an unanswered call is tried again: once, from the
-- next day in Pakistan. The app adds the calling hours.
create or replace function public.phone_calls_settle_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.auto_call_request_id is null or new.status = old.status
     or new.status not in ('completed', 'no_answer', 'declined', 'failed') then
    return new;
  end if;

  update public.auto_call_requests r
     set status = case
           when new.status = 'completed' then 'done'
           -- stop_reason is set already when the start was never confirmed.
           when new.status = 'no_answer' and r.attempts < 2 and r.stop_reason is null then 'confirmed'
           else 'stopped'
         end,
         stop_reason = case
           when new.status = 'completed' then null
           when new.status = 'no_answer' and r.attempts < 2 and r.stop_reason is null then null
           else coalesce(r.stop_reason, new.status)
         end,
         next_attempt_at = case
           when new.status = 'no_answer' and r.attempts < 2 and r.stop_reason is null
             then (date_trunc('day', new.created_at at time zone 'Asia/Karachi') + interval '1 day')
                  at time zone 'Asia/Karachi'
         end,
         claimed_at = null
   where r.id = new.auto_call_request_id
     and (r.status = 'calling' or (r.status = 'done' and new.status = 'declined'));
  return new;
end;
$$;

revoke execute on function public.phone_calls_settle_request() from public, anon, authenticated;

drop trigger if exists trg_phone_calls_settle_request on public.phone_calls;
create trigger trg_phone_calls_settle_request
  after update of status on public.phone_calls
  for each row execute function public.phone_calls_settle_request();

-- ------------------------------------------------------------
-- 4. The only way to start a call, for HR and for automatic calls
-- ------------------------------------------------------------
-- The lock on the company makes "is there room?" and "take the place" one
-- step. It also makes a call wait for a switch that is being turned off.
-- Returns {"id": uuid} or {"reason": text}:
--   no_company | daily_limit | weekly_limit | live_call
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
  p_company_id           uuid default '00000000-0000-4000-8000-000000000001'::uuid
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
  v_id      uuid;
begin
  if p_trigger_source is null or p_trigger_source not in ('hr', 'auto')
     or p_phone_e164 is null
     or (p_trigger_source = 'auto') <> (p_auto_call_request_id is not null) then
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
       or v_request.role_track is distinct from p_role_track then
      return jsonb_build_object('reason', 'request_not_ready');
    end if;
    if v_request.phone_e164 <> p_phone_e164 or not exists (
      select 1 from public.candidates where id = p_candidate_id and phone_e164 = p_phone_e164
    ) then
      return jsonb_build_object('reason', 'number_changed');
    end if;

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
      phone_e164, trigger_source, auto_call_request_id
    ) values (
      p_company_id, p_candidate_id, p_application_id, p_role_track, 'calling', p_created_by,
      p_phone_e164, p_trigger_source, p_auto_call_request_id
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

revoke execute on function public.reserve_phone_call(uuid, uuid, text, text, text, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_phone_call(uuid, uuid, text, text, text, uuid, uuid, uuid)
  to service_role;

-- ------------------------------------------------------------
-- 5. Hands out confirmed requests, each to one run only
-- ------------------------------------------------------------
create or replace function public.claim_auto_call_requests(p_limit int)
returns setof public.auto_call_requests
language sql
security definer
set search_path = public
as $$
  update public.auto_call_requests r
     set claimed_at = now()
   where r.id in (
     select d.id from public.auto_call_requests d
      where d.status = 'confirmed'
        and d.next_attempt_at <= now()
        and (d.claimed_at is null or d.claimed_at < now() - interval '10 minutes')
        -- A run that crashed after its call was saved must not call again.
        and (select count(*) from public.phone_calls p where p.auto_call_request_id = d.id) <= d.attempts
        and not exists (
          select 1 from public.phone_calls p
           where p.auto_call_request_id = d.id and p.status in ('calling', 'saving'))
      order by d.next_attempt_at
      limit greatest(0, least(coalesce(p_limit, 0), 50))
      for update skip locked
   )
  returning r.*;
$$;

revoke execute on function public.claim_auto_call_requests(int) from public, anon, authenticated;
grant execute on function public.claim_auto_call_requests(int) to service_role;

notify pgrst, 'reload schema';

commit;
