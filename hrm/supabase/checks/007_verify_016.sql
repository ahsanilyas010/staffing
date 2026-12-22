-- ============================================================
-- Read-only checks to run after 016_interviews_and_phone_calls.sql.
-- Every row should say ok = true.
-- ============================================================
with t(name) as (
  values ('interview_slots'), ('interview_bookings'), ('phone_calls')
)
select 'row level security on ' || name as check_name,
       (select relrowsecurity from pg_class where oid = ('public.' || name)::regclass) as ok
from t
union all
select 'visitors have no access to ' || name,
       not has_table_privilege('anon', 'public.' || name, 'SELECT, INSERT, UPDATE, DELETE')
from t
union all
select 'logins can read ' || name, has_table_privilege('authenticated', 'public.' || name, 'SELECT')
from t
union all
select 'logins cannot write ' || name,
       not has_table_privilege('authenticated', 'public.' || name, 'INSERT, UPDATE, DELETE')
from t
union all
select 'logins cannot update ' || name,
       not has_table_privilege('authenticated', 'public.' || name, 'UPDATE')
from (values ('cv_evaluations'), ('screening_answers'), ('call_evaluations')) a(name)
union all
select 'only the server can run book_interview_slot for ' || r,
       has_function_privilege(r, 'public.book_interview_slot(text, uuid)', 'EXECUTE') = (r = 'service_role')
from unnest(array['anon', 'authenticated', 'service_role']) r
union all
select 'screening_answers accepts phone_call',
       (select pg_get_constraintdef(oid) like '%phone_call%' from pg_constraint
         where conname = 'screening_answers_task_key_check'
           and conrelid = 'public.screening_answers'::regclass)
union all
select 'screening_sessions has reminded_at',
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'screening_sessions'
                  and column_name = 'reminded_at')
order by 1;
