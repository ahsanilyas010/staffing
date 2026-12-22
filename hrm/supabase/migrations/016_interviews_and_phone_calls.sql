-- ============================================================
-- 016: Interview self-booking, reminders and AI phone calls (rest of Step 5)
--
-- Adds three tables: interview_slots, interview_bookings, phone_calls, and one
-- function: book_interview_slot(). Lets screening_answers hold the recording of
-- a phone call. Changes no existing row.
--
-- Depends on 001-008, 010, 014 and 015. Does NOT need 009 (hiring foundation):
-- it uses its own tables, not `interviews`.
--
-- Access: HR logins can read the three tables. Nobody writes to them with a
-- login: the app's own routes check the caller, then write with the service
-- role. Visitors who are not signed in have no access at all.
--
-- Safe to run twice.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. Interview times that HR offers
-- ------------------------------------------------------------
create table if not exists public.interview_slots (
  id          uuid        primary key default gen_random_uuid(),
  company_id  uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                          references public.companies(id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  mode        text        not null check (mode in ('in_person', 'video', 'phone')),
  -- Address for in_person, meeting link for video, empty for phone.
  location    text,
  capacity    int         not null default 1 check (capacity between 1 and 50),
  created_by  uuid        references public.hr_users(id) on delete set null,
  created_at  timestamptz not null default now(),

  constraint interview_slots_ends_after_start check (ends_at > starts_at),
  constraint interview_slots_location_given
    check (mode = 'phone' or length(btrim(coalesce(location, ''))) > 0),
  -- More than one interviewer at the same time is what `capacity` is for.
  constraint interview_slots_one_per_time unique (company_id, starts_at, mode)
);

alter table public.interview_slots enable row level security;

drop policy if exists "hr_read_interview_slots" on public.interview_slots;
create policy "hr_read_interview_slots" on public.interview_slots
  for select to authenticated
  using (public.is_hr_user());

revoke all on public.interview_slots from anon, authenticated;
grant select on public.interview_slots to authenticated;

-- ------------------------------------------------------------
-- 2. One row per interview invitation; it becomes the booking
-- ------------------------------------------------------------
create table if not exists public.interview_bookings (
  id             uuid        primary key default gen_random_uuid(),
  company_id     uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                             references public.companies(id) on delete cascade,
  candidate_id   uuid        not null references public.candidates(id) on delete cascade,
  application_id uuid        references public.applications(id) on delete set null,
  slot_id        uuid        references public.interview_slots(id) on delete restrict,
  -- Only the hash of the link's token is stored.
  token_hash     text        not null unique,
  -- Last moment to pick a first time. A booked link works until the interview.
  expires_at     timestamptz not null,
  status         text        not null default 'invited' check (status in (
    'invited', 'booked', 'cancelled', 'completed', 'no_show', 'replaced'
  )),
  cancelled_by   text        check (cancelled_by in ('candidate', 'hr')),
  times_changed  int         not null default 0 check (times_changed >= 0),
  booked_at      timestamptz,
  reminded_at    timestamptz,
  invited_by     uuid        references public.hr_users(id) on delete set null,
  created_at     timestamptz not null default now(),

  constraint interview_bookings_slot_when_booked
    check (status not in ('booked', 'completed', 'no_show') or slot_id is not null)
);

-- A candidate has at most one open invitation or upcoming interview.
create unique index if not exists interview_bookings_one_open_per_candidate
  on public.interview_bookings (company_id, candidate_id)
  where status in ('invited', 'booked');

create index if not exists idx_interview_bookings_slot
  on public.interview_bookings (slot_id)
  where slot_id is not null;

create index if not exists idx_interview_bookings_candidate
  on public.interview_bookings (candidate_id, created_at desc);

alter table public.interview_bookings enable row level security;

drop policy if exists "hr_read_interview_bookings" on public.interview_bookings;
create policy "hr_read_interview_bookings" on public.interview_bookings
  for select to authenticated
  using (public.is_hr_user());

revoke all on public.interview_bookings from anon, authenticated;
grant select on public.interview_bookings to authenticated;

-- Books or moves an interview. The row locks make "is there still room?" and
-- "take the place" one step, so two people can never get the last place.
-- Returns: booked | not_found | closed | expired | too_late | too_many_changes
--          | slot_unavailable | full
create or replace function public.book_interview_slot(p_token_hash text, p_slot_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Shortest notice for booking or moving an interview.
  c_notice   constant interval := interval '2 hours';
  c_max_moves constant int := 3;
  v_booking  public.interview_bookings%rowtype;
  v_slot     public.interview_slots%rowtype;
  v_current  timestamptz;
  v_taken    int;
begin
  select * into v_booking from public.interview_bookings
   where token_hash = p_token_hash for update;
  if not found then return 'not_found'; end if;
  if v_booking.status not in ('invited', 'booked') then return 'closed'; end if;

  if v_booking.status = 'invited' and v_booking.expires_at <= now() then
    return 'expired';
  end if;

  if v_booking.status = 'booked' then
    if v_booking.slot_id = p_slot_id then return 'booked'; end if;
    select starts_at into v_current from public.interview_slots where id = v_booking.slot_id;
    if v_current <= now() + c_notice then return 'too_late'; end if;
    if v_booking.times_changed >= c_max_moves then return 'too_many_changes'; end if;
  end if;

  select * into v_slot from public.interview_slots
   where id = p_slot_id and company_id = v_booking.company_id for update;
  if not found or v_slot.starts_at <= now() + c_notice then return 'slot_unavailable'; end if;

  select count(*) into v_taken from public.interview_bookings
   where slot_id = p_slot_id and status in ('booked', 'completed', 'no_show');
  if v_taken >= v_slot.capacity then return 'full'; end if;

  update public.interview_bookings
     set slot_id       = p_slot_id,
         status        = 'booked',
         booked_at     = now(),
         reminded_at   = null,
         times_changed = times_changed + (case when v_booking.status = 'booked' then 1 else 0 end)
   where id = v_booking.id;
  return 'booked';
end;
$$;

revoke execute on function public.book_interview_slot(text, uuid) from public, anon, authenticated;
grant execute on function public.book_interview_slot(text, uuid) to service_role;

-- ------------------------------------------------------------
-- 3. AI phone calls
-- ------------------------------------------------------------
create table if not exists public.phone_calls (
  id               uuid         primary key default gen_random_uuid(),
  company_id       uuid         not null default '00000000-0000-4000-8000-000000000001'::uuid
                                references public.companies(id) on delete cascade,
  candidate_id     uuid         not null references public.candidates(id) on delete cascade,
  application_id   uuid         references public.applications(id) on delete set null,
  role_track       text         not null check (role_track in ('bpo_sales', 'bpo_support')),
  -- Filled once there is a conversation: the recording, transcript and scores
  -- live on the screening session, like a browser voice screening.
  session_id       uuid         unique references public.screening_sessions(id) on delete set null,
  provider         text         not null default 'vapi',
  provider_call_id text         unique,
  status           text         not null default 'calling' check (status in (
    'calling', 'saving', 'completed', 'no_answer', 'declined', 'failed'
  )),
  -- When `saving` began, so a save that crashed can be picked up again.
  saving_since     timestamptz,
  ended_reason     text,
  duration_seconds int          check (duration_seconds is null or duration_seconds >= 0),
  provider_cost_usd numeric(10,4) check (provider_cost_usd is null or provider_cost_usd >= 0),
  error_text       text,
  created_by       uuid         references public.hr_users(id) on delete set null,
  created_at       timestamptz  not null default now(),
  ended_at         timestamptz
);

-- Never two calls to the same person at once, however often HR clicks.
create unique index if not exists phone_calls_one_live_per_candidate
  on public.phone_calls (company_id, candidate_id)
  where status in ('calling', 'saving');

create index if not exists idx_phone_calls_candidate
  on public.phone_calls (candidate_id, created_at desc);

create index if not exists idx_phone_calls_company_created
  on public.phone_calls (company_id, created_at desc);

alter table public.phone_calls enable row level security;

drop policy if exists "hr_read_phone_calls" on public.phone_calls;
create policy "hr_read_phone_calls" on public.phone_calls
  for select to authenticated
  using (public.is_hr_user());

revoke all on public.phone_calls from anon, authenticated;
grant select on public.phone_calls to authenticated;

-- A phone call is stored as one recording on its session.
alter table public.screening_answers drop constraint if exists screening_answers_task_key_check;
alter table public.screening_answers add constraint screening_answers_task_key_check
  check (task_key in (
    'intro', 'read_aloud', 'open_question', 'listening',
    'sales_pitch', 'objection', 'practical_facts', 'phone_call'
  ));

-- One reminder per unfinished voice screening invitation.
alter table public.screening_sessions add column if not exists reminded_at timestamptz;

-- ------------------------------------------------------------
-- 4. Append-only tables: take away the UPDATE privilege that Supabase grants
--    by default. Row level security already refused it; now both layers agree.
-- ------------------------------------------------------------
revoke update on public.cv_evaluations    from authenticated;
revoke update on public.screening_answers from authenticated;
revoke update on public.call_evaluations  from authenticated;

commit;
