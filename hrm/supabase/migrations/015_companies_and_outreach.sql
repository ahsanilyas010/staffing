-- ============================================================
-- Assorted Staffing — Migration 015 (Step 5: Multi-Channel Outreach,
-- Split-Currency Usage Metering, and Companies Foundation)
--
-- Creates ONLY its own 5 tables (does NOT alter 011 or 014;
-- Step 6a adds company_id to all pre-015 tables in one place):
--   • companies          — seeded with Assorted Staffing as sole company
--   • candidate_opt_outs — single source of truth for opt-outs
--   • outreach_messages  — append-only 4-channel delivery & async status
--   • hr_outreach_tasks  — "manual" channel action queue for HR staff
--   • usage_events       — append-only split-currency, idempotent ledger
--
-- Depends ONLY on migrations 001–008 + 010 (candidates, applications,
-- candidate_tags, tags, hr_users, is_hr_user(), hr_can_write(), is_hr_admin()).
-- Does NOT depend on 009, 011, 012, 013, or 014. Safe to re-run.
-- ============================================================

begin;

-- ────────────────────────────────────────────────────────────
-- 1. COMPANIES (Step 6 foundation; seeded with Assorted only)
-- ────────────────────────────────────────────────────────────
create table if not exists public.companies (
  id               uuid        primary key default gen_random_uuid(),
  slug             text        not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name             text        not null check (length(btrim(name)) between 2 and 120),
  status           text        not null default 'active' check (status in ('active', 'paused', 'archived')),
  channel_settings jsonb       not null default '{
    "enabledChannels": ["whatsapp", "sms", "email", "manual"],
    "fallbackOrder": ["whatsapp", "sms", "email", "manual"],
    "dailyMessageCap": 150,
    "callingHoursStartPkt": 10,
    "callingHoursEndPkt": 20,
    "retentionDays": 180,
    "whatsappTemplates": {}
  }'::jsonb,
  pricing_settings jsonb       not null default '{
    "priceCurrency": "PKR",
    "fxRateUsdToPrice": 278.5,
    "rates": {
      "cv_score":     { "costUsd": 0.015, "priceLocal": 15 },
      "voice_screen": { "costUsd": 0.06,  "priceLocal": 70 },
      "call_minute":  { "costUsd": 0.12,  "priceLocal": 85 },
      "whatsapp":     { "costUsd": 0.015, "priceLocal": 12 },
      "sms":          { "costUsd": 0.04,  "priceLocal": 22 },
      "email":        { "costUsd": 0.001, "priceLocal": 2 }
    }
  }'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

insert into public.companies (id, slug, name, status)
values (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'assorted-staffing',
  'Assorted Staffing',
  'active'
)
on conflict (id) do nothing;

create or replace function public.companies_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.companies_set_updated_at() from public, anon, authenticated;

drop trigger if exists trg_companies_updated_at on public.companies;
create trigger trg_companies_updated_at
  before update on public.companies
  for each row execute function public.companies_set_updated_at();

alter table public.companies enable row level security;

drop policy if exists "hr_read_companies" on public.companies;
create policy "hr_read_companies" on public.companies
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "admin_insert_companies" on public.companies;
create policy "admin_insert_companies" on public.companies
  for insert to authenticated
  with check (public.is_hr_admin());

drop policy if exists "admin_update_companies" on public.companies;
create policy "admin_update_companies" on public.companies
  for update to authenticated
  using (public.is_hr_admin())
  with check (public.is_hr_admin());

revoke all on public.companies from anon, authenticated;
grant select, insert, update on public.companies to authenticated;

-- ────────────────────────────────────────────────────────────
-- 2. CANDIDATE OPT-OUTS (the ONLY source of truth for opt-outs)
-- ────────────────────────────────────────────────────────────
create table if not exists public.candidate_opt_outs (
  id           uuid        primary key default gen_random_uuid(),
  company_id   uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                           references public.companies(id) on delete cascade,
  candidate_id uuid        not null references public.candidates(id) on delete cascade,
  channel      text        not null check (channel in ('all', 'whatsapp', 'sms', 'email', 'voice')),
  reason       text,
  source       text        not null default 'hr_manual' check (source in (
    'opt_out_link', 'candidate_stop', 'hr_manual', 'bounce'
  )),
  created_by   uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at   timestamptz not null default now(),

  constraint candidate_opt_outs_unique unique (company_id, candidate_id, channel)
);

create index if not exists idx_candidate_opt_outs_lookup
  on public.candidate_opt_outs (company_id, candidate_id);

-- One-time idempotent backfill: copy any existing candidates tagged
-- 'Do Not Contact' into candidate_opt_outs so zero prior opt-outs are lost.
insert into public.candidate_opt_outs (company_id, candidate_id, channel, reason, source)
select
  '00000000-0000-4000-8000-000000000001'::uuid,
  ct.candidate_id,
  'all',
  'Migrated from Do Not Contact tag',
  'hr_manual'
from public.candidate_tags ct
join public.tags t on t.id = ct.tag_id
where t.name = 'Do Not Contact'
on conflict (company_id, candidate_id, channel) do nothing;

-- Ongoing sync: if HR adds the 'Do Not Contact' tag after 015, record an opt-out automatically.
create or replace function public.sync_dnc_tag_to_opt_out()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tag_name text;
begin
  select name into v_tag_name from public.tags where id = new.tag_id;
  if v_tag_name = 'Do Not Contact' then
    insert into public.candidate_opt_outs (company_id, candidate_id, channel, reason, source)
    values (
      '00000000-0000-4000-8000-000000000001'::uuid,
      new.candidate_id,
      'all',
      'Tagged Do Not Contact',
      'hr_manual'
    )
    on conflict (company_id, candidate_id, channel) do nothing;
  end if;
  return new;
end;
$$;

revoke execute on function public.sync_dnc_tag_to_opt_out() from public, anon, authenticated;

drop trigger if exists trg_sync_dnc_tag_to_opt_out on public.candidate_tags;
create trigger trg_sync_dnc_tag_to_opt_out
  after insert on public.candidate_tags
  for each row execute function public.sync_dnc_tag_to_opt_out();

alter table public.candidate_opt_outs enable row level security;

drop policy if exists "hr_read_candidate_opt_outs" on public.candidate_opt_outs;
create policy "hr_read_candidate_opt_outs" on public.candidate_opt_outs
  for select to authenticated
  using (public.is_hr_user());

-- Server-only writes & immutable opt-outs: drop any client insert/delete policies.
drop policy if exists "hr_insert_candidate_opt_outs" on public.candidate_opt_outs;
drop policy if exists "admin_delete_candidate_opt_outs" on public.candidate_opt_outs;

revoke all on public.candidate_opt_outs from anon, authenticated;
grant select on public.candidate_opt_outs to authenticated;

-- ────────────────────────────────────────────────────────────
-- 3. OUTREACH MESSAGES (4-channel delivery & async status audit)
--    Named `outreach_messages` so it never collides with 009's
--    unapplied `outbound_messages`.
-- ────────────────────────────────────────────────────────────
create table if not exists public.outreach_messages (
  id                  uuid        primary key default gen_random_uuid(),
  company_id          uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                                  references public.companies(id) on delete cascade,
  candidate_id        uuid        not null references public.candidates(id) on delete cascade,
  application_id      uuid        references public.applications(id) on delete set null,
  channel             text        not null check (channel in ('whatsapp', 'sms', 'email', 'manual')),
  fallback_order      jsonb       not null default '[]'::jsonb,
  attempted_channels  jsonb       not null default '[]'::jsonb,
  template_key        text        not null,
  template_vars       jsonb       not null default '{}'::jsonb,
  subject             text,
  body_text           text        not null,
  action_url          text,
  sms_segments        int         check (sms_segments is null or sms_segments >= 1),
  opt_out_token_hash  text        unique,
  status              text        not null check (status in (
    'accepted', 'sent', 'delivered', 'failed', 'manual_task', 'opted_out', 'rate_limited'
  )),
  provider_message_id text        unique,
  provider_error_code text,
  error_text          text,
  parent_message_id   uuid        references public.outreach_messages(id) on delete set null,
  created_by          uuid        default auth.uid() references public.hr_users(id) on delete set null,
  sent_at             timestamptz,
  delivered_at        timestamptz,
  created_at          timestamptz not null default now()
);

create index if not exists idx_outreach_messages_company_created
  on public.outreach_messages (company_id, created_at desc);

create index if not exists idx_outreach_messages_candidate
  on public.outreach_messages (candidate_id, created_at desc);

alter table public.outreach_messages enable row level security;

drop policy if exists "hr_read_outreach_messages" on public.outreach_messages;
create policy "hr_read_outreach_messages" on public.outreach_messages
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_outreach_messages" on public.outreach_messages;
create policy "hr_insert_outreach_messages" on public.outreach_messages
  for insert to authenticated
  with check (
    public.hr_can_write()
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists "admin_delete_outreach_messages" on public.outreach_messages;
create policy "admin_delete_outreach_messages" on public.outreach_messages
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.outreach_messages from anon, authenticated;
grant select, insert, delete on public.outreach_messages to authenticated;

-- ────────────────────────────────────────────────────────────
-- 4. HR OUTREACH TASKS ("manual" channel — HR action list)
-- ────────────────────────────────────────────────────────────
create table if not exists public.hr_outreach_tasks (
  id                  uuid        primary key default gen_random_uuid(),
  company_id          uuid        not null default '00000000-0000-4000-8000-000000000001'::uuid
                                  references public.companies(id) on delete cascade,
  candidate_id        uuid        not null references public.candidates(id) on delete cascade,
  outreach_message_id uuid        references public.outreach_messages(id) on delete set null,
  task_type           text        not null default 'voice_invite',
  title               text        not null,
  instructions        text,
  draft_message       text        not null,
  action_url          text,
  status              text        not null default 'open' check (status in ('open', 'done', 'dismissed')),
  assigned_to         uuid        references public.hr_users(id) on delete set null,
  completed_by        uuid        references public.hr_users(id) on delete set null,
  completed_at        timestamptz,
  created_by          uuid        default auth.uid() references public.hr_users(id) on delete set null,
  created_at          timestamptz not null default now()
);

create index if not exists idx_hr_outreach_tasks_company_status
  on public.hr_outreach_tasks (company_id, status, created_at desc);

alter table public.hr_outreach_tasks enable row level security;

drop policy if exists "hr_read_hr_outreach_tasks" on public.hr_outreach_tasks;
create policy "hr_read_hr_outreach_tasks" on public.hr_outreach_tasks
  for select to authenticated
  using (public.is_hr_user());

drop policy if exists "hr_insert_hr_outreach_tasks" on public.hr_outreach_tasks;
create policy "hr_insert_hr_outreach_tasks" on public.hr_outreach_tasks
  for insert to authenticated
  with check (
    public.hr_can_write()
    and (created_by is null or created_by = auth.uid())
    and status = 'open'
    and completed_by is null
    and completed_at is null
  );

drop policy if exists "hr_update_hr_outreach_tasks" on public.hr_outreach_tasks;
create policy "hr_update_hr_outreach_tasks" on public.hr_outreach_tasks
  for update to authenticated
  using (public.hr_can_write())
  with check (public.hr_can_write());

drop policy if exists "admin_delete_hr_outreach_tasks" on public.hr_outreach_tasks;
create policy "admin_delete_hr_outreach_tasks" on public.hr_outreach_tasks
  for delete to authenticated
  using (public.is_hr_admin());

revoke all on public.hr_outreach_tasks from anon, authenticated;
grant select, insert, delete on public.hr_outreach_tasks to authenticated;
grant update (status, assigned_to, completed_by, completed_at)
  on public.hr_outreach_tasks to authenticated;

-- ────────────────────────────────────────────────────────────
-- 5. USAGE EVENTS (append-only, split-currency, idempotent ledger)
--    • Cost is always in USD (provider billing currency).
--    • Price is in each company's currency (PKR default) with FX rate
--      snapshotted at event time so margin calculations stay exact.
--    • unique(company_id, event_type, reference_key) prevents double billing.
-- ────────────────────────────────────────────────────────────
create table if not exists public.usage_events (
  id                  uuid           primary key default gen_random_uuid(),
  company_id          uuid           not null default '00000000-0000-4000-8000-000000000001'::uuid
                                     references public.companies(id) on delete cascade,
  event_type          text           not null check (event_type in (
    'cv_score', 'voice_screen', 'call_minute', 'whatsapp', 'sms', 'email'
  )),
  reference_key       text           not null check (length(btrim(reference_key)) between 3 and 200),
  quantity            numeric(10,3)  not null check (quantity > 0),
  unit_cost_usd       numeric(10,4)  not null check (unit_cost_usd >= 0),
  total_cost_usd      numeric(12,4)  generated always as (round(quantity * unit_cost_usd, 4)) stored,
  price_currency      text           not null default 'PKR',
  unit_price          numeric(12,4)  not null check (unit_price >= 0),
  total_price         numeric(14,4)  generated always as (round(quantity * unit_price, 4)) stored,
  fx_rate_usd_to_price numeric(12,4) not null check (fx_rate_usd_to_price > 0),
  provider            text           not null,
  model_or_channel    text,
  reference_type      text,
  reference_id        uuid,
  metadata            jsonb          not null default '{}'::jsonb,
  created_by          uuid           default auth.uid() references public.hr_users(id) on delete set null,
  created_at          timestamptz    not null default now(),

  constraint usage_events_idempotent unique (company_id, event_type, reference_key)
);

create index if not exists idx_usage_events_company_month
  on public.usage_events (company_id, created_at desc);

create index if not exists idx_usage_events_type_month
  on public.usage_events (company_id, event_type, created_at desc);

alter table public.usage_events enable row level security;

drop policy if exists "hr_read_usage_events" on public.usage_events;
create policy "hr_read_usage_events" on public.usage_events
  for select to authenticated
  using (public.is_hr_user());

-- Server-only writes & immutable billing ledger: drop any client insert/delete policies.
drop policy if exists "hr_insert_usage_events" on public.usage_events;
drop policy if exists "admin_delete_usage_events" on public.usage_events;

revoke all on public.usage_events from anon, authenticated;
grant select on public.usage_events to authenticated;

notify pgrst, 'reload schema';

commit;
