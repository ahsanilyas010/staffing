-- ============================================================
-- Read-only checks to run after 019_call_scripts.sql.
-- Every row should say ok = true. No personal data in the output.
-- ============================================================
with t(name) as (
  values ('call_scripts'), ('call_script_versions')
), f(name) as (
  values ('save_call_script_draft'), ('approve_call_script_version'), ('reserve_phone_call')
), used(name) as (
  values ('phone_calls'), ('screening_sessions'), ('auto_call_requests')
)
select 'row level security on ' || name as check_name,
       (select relrowsecurity from pg_class where oid = ('public.' || name)::regclass) as ok
from t
union all
select 'one read policy, HR only, on ' || name,
       (select count(*) = 1 and bool_and(cmd = 'SELECT' and roles::text = '{authenticated}'
                                         and qual like '%is_hr_user()%')
          from pg_policies where schemaname = 'public' and tablename = name)
from t
union all
select 'visitors have no access to ' || name,
       not has_any_column_privilege('anon', 'public.' || name, 'SELECT, INSERT, UPDATE')
       and not has_table_privilege('anon', 'public.' || name, 'DELETE')
from t
union all
select 'logins can read but not write ' || name,
       has_table_privilege('authenticated', 'public.' || name, 'SELECT')
       and not has_any_column_privilege('authenticated', 'public.' || name, 'INSERT, UPDATE')
       and not has_table_privilege('authenticated', 'public.' || name, 'DELETE')
from t
union all
select 'exactly one ' || name || ', and only the server can run it',
       (select count(*) = 1 and bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')
                 and not has_function_privilege('anon', p.oid, 'EXECUTE')
                 and not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
          from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = name)
from f
union all
select 'approved versions are protected',
       exists (select 1 from pg_trigger where tgname = 'trg_call_script_versions_guard' and tgenabled = 'O')
union all
select 'one approved version per script',
       exists (select 1 from pg_indexes where schemaname = 'public'
                and indexname = 'call_script_versions_one_approved' and indexdef like 'CREATE UNIQUE INDEX%')
union all
select 'a version used in ' || name || ' cannot be deleted',
       exists (select 1 from pg_constraint where contype = 'f' and confdeltype = 'r'
                and conrelid = ('public.' || name)::regclass
                and confrelid = 'public.call_script_versions'::regclass)
from used
union all
select 'a job needs a script in ' || name,
       exists (select 1 from pg_constraint where conrelid = ('public.' || name)::regclass
                and conname = name || '_script_when_general' and convalidated)
from used
union all
select 'question results can be saved',
       exists (select 1 from information_schema.columns where table_schema = 'public'
                and table_name = 'call_evaluations' and column_name = 'question_results')
order by 1;
