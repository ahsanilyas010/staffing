-- ============================================================
-- Read-only checks to run after 017_auto_calls.sql.
-- Every row should say ok = true. No personal data in the output.
-- ============================================================
with f(name) as (
  -- By name: 019 replaces reserve_phone_call() by one with an extra parameter.
  select p.oid::regprocedure::text from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('reserve_phone_call', 'claim_auto_call_requests')
)
select 'automatic calls are switched off' as check_name,
       not exists (select 1 from public.companies where auto_calls_enabled) as ok
union all
select 'row level security on auto_call_requests',
       (select relrowsecurity from pg_class where oid = 'public.auto_call_requests'::regclass)
union all
select 'only a read policy on auto_call_requests',
       (select array_agg(cmd::text) = array['SELECT'] and bool_and(roles::text = '{authenticated}')
          from pg_policies where schemaname = 'public' and tablename = 'auto_call_requests')
union all
select 'visitors have no access to auto_call_requests',
       not has_any_column_privilege('anon', 'public.auto_call_requests', 'SELECT, INSERT, UPDATE')
       and not has_table_privilege('anon', 'public.auto_call_requests', 'DELETE')
union all
select 'logins cannot write auto_call_requests',
       not has_any_column_privilege('authenticated', 'public.auto_call_requests', 'INSERT, UPDATE')
       and not has_table_privilege('authenticated', 'public.auto_call_requests', 'DELETE')
union all
select 'logins can read a request but not its link hash',
       has_column_privilege('authenticated', 'public.auto_call_requests', 'status', 'SELECT')
       and not has_column_privilege('authenticated', 'public.auto_call_requests', 'token_hash', 'SELECT')
union all
select 'only the server can run ' || split_part(f.name, '(', 1) || ' (' || r || ')',
       has_function_privilege(r, f.name, 'EXECUTE') = (r = 'service_role')
from f, unnest(array['anon', 'authenticated', 'service_role']) r
union all
select 'both functions exist, once each', (select count(*) = 2 from f)
union all
select 'one live call per phone number',
       exists (select 1 from pg_indexes where schemaname = 'public'
                and indexname = 'phone_calls_one_live_per_number' and indexdef like 'CREATE UNIQUE INDEX%')
union all
select 'trigger ' || t || ' is on',
       exists (select 1 from pg_trigger where tgname = t and tgenabled = 'O')
from unnest(array['trg_auto_call_requests_before_insert', 'trg_phone_calls_fill_number',
                  'trg_phone_calls_settle_request', 'trg_companies_stamp_auto_calls_since']) t
union all
select 'every call with a usable number has it filled in',
       not exists (select 1 from public.phone_calls p join public.candidates c on c.id = p.candidate_id
                    where p.phone_e164 is null and c.phone_e164 is not null)
order by 1;
