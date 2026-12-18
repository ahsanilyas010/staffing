-- ============================================================
-- Post-migration verification queries for 015_companies_and_outreach.sql
-- Read-only checks for tables, Assorted seed, idempotent billing key,
-- split-currency columns, RLS, and column-level grants.
-- ============================================================

-- 1. Confirm Assorted Staffing company seed exists
select id, slug, name, status
from public.companies
where id = '00000000-0000-4000-8000-000000000001'::uuid;

-- 2. Confirm all 5 tables exist with RLS enabled
select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'companies', 'candidate_opt_outs', 'outreach_messages',
    'hr_outreach_tasks', 'usage_events'
  )
order by c.relname;

-- 3. Confirm anon has ZERO privileges on all 5 tables (expect all false)
select
  t as table_name,
  has_table_privilege('anon', 'public.' || t, 'SELECT') as anon_select,
  has_table_privilege('anon', 'public.' || t, 'INSERT') as anon_insert,
  has_table_privilege('anon', 'public.' || t, 'UPDATE') as anon_update,
  has_table_privilege('anon', 'public.' || t, 'DELETE') as anon_delete
from unnest(array[
  'companies', 'candidate_opt_outs', 'outreach_messages',
  'hr_outreach_tasks', 'usage_events'
]) as t;

-- 4. Confirm usage_events & candidate_opt_outs are read-only for authenticated
--    (server-only writes, no client INSERT/UPDATE/DELETE) and outreach_messages has no UPDATE
select
  t as table_name,
  has_table_privilege('authenticated', 'public.' || t, 'SELECT') as auth_select,
  has_table_privilege('authenticated', 'public.' || t, 'INSERT') as auth_insert,
  has_table_privilege('authenticated', 'public.' || t, 'UPDATE') as auth_table_update,
  has_table_privilege('authenticated', 'public.' || t, 'DELETE') as auth_delete
from unnest(array[
  'companies', 'candidate_opt_outs', 'outreach_messages',
  'hr_outreach_tasks', 'usage_events'
]) as t;

-- 5. Confirm column-level UPDATE privileges on hr_outreach_tasks:
--    Expect true ONLY for status, assigned_to, completed_by, completed_at;
--    Expect false for company_id, candidate_id, draft_message, created_by.
select
  col as column_name,
  has_column_privilege('authenticated', 'public.hr_outreach_tasks', col, 'UPDATE') as auth_can_update
from unnest(array[
  'status', 'assigned_to', 'completed_by', 'completed_at',
  'company_id', 'candidate_id', 'draft_message', 'created_by'
]) as col;

-- 6. Confirm idempotent unique constraint on usage_events
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.usage_events'::regclass
  and conname = 'usage_events_idempotent';

-- 7. List all RLS policies on the 5 tables
select tablename, policyname, cmd, roles, with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'companies', 'candidate_opt_outs', 'outreach_messages',
    'hr_outreach_tasks', 'usage_events'
  )
order by tablename, cmd, policyname;
