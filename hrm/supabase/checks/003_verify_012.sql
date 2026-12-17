-- ============================================================
-- Post-migration verification queries for 012_voice_screening.sql
-- Read-only checks to confirm tables, constraints, grants, and RLS.
-- ============================================================

-- 1. Confirm all 3 tables exist with RLS enabled
select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('screening_sessions', 'screening_answers', 'call_evaluations')
order by c.relname;

-- 2. Confirm anon has ZERO privileges on all 3 tables (expect all false)
select
  t as table_name,
  has_table_privilege('anon', 'public.' || t, 'SELECT') as anon_select,
  has_table_privilege('anon', 'public.' || t, 'INSERT') as anon_insert,
  has_table_privilege('anon', 'public.' || t, 'UPDATE') as anon_update,
  has_table_privilege('anon', 'public.' || t, 'DELETE') as anon_delete
from unnest(array['screening_sessions', 'screening_answers', 'call_evaluations']) as t;

-- 3. Confirm screening_answers and call_evaluations are append-only for authenticated (no UPDATE)
select
  t as table_name,
  has_table_privilege('authenticated', 'public.' || t, 'SELECT') as auth_select,
  has_table_privilege('authenticated', 'public.' || t, 'INSERT') as auth_insert,
  has_table_privilege('authenticated', 'public.' || t, 'UPDATE') as auth_update,
  has_table_privilege('authenticated', 'public.' || t, 'DELETE') as auth_delete
from unnest(array['screening_sessions', 'screening_answers', 'call_evaluations']) as t;

-- 4. List all policies on the 3 tables (every policy should target {authenticated})
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in ('screening_sessions', 'screening_answers', 'call_evaluations')
order by tablename, cmd, policyname;
