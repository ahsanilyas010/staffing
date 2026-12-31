-- ============================================================
-- Read-only checks to run after 018_offers_onboarding.sql.
-- Every row should say ok = true. No personal data in the output.
-- ============================================================
with t(name) as (
  values ('offers'), ('onboarding_cases'), ('onboarding_items'), ('employees'), ('hr_file_opens')
), f(name) as (
  values ('public.respond_to_offer(text, text, text, jsonb)'),
         ('public.withdraw_offer(uuid)'),
         ('public.submit_onboarding_item(text, text, text, text)'),
         ('public.review_onboarding_item(uuid, text, timestamptz, uuid, text)'),
         ('public.confirm_hire(uuid, uuid)'),
         ('public.delete_offer_documents(uuid, uuid)')
)
select 'row level security on ' || name as check_name,
       (select relrowsecurity from pg_class where oid = ('public.' || name)::regclass) as ok
from t
union all
select 'one read policy, admins and recruiters only, on ' || name,
       (select count(*) = 1 and bool_and(cmd = 'SELECT' and roles::text = '{authenticated}'
                                         and qual like '%can_manage_offers()%')
          from pg_policies where schemaname = 'public' and tablename = name)
from t
union all
select 'visitors have no access to ' || name,
       not has_any_column_privilege('anon', 'public.' || name, 'SELECT, INSERT, UPDATE')
       and not has_table_privilege('anon', 'public.' || name, 'DELETE')
from t
union all
select 'logins cannot write ' || name,
       not has_any_column_privilege('authenticated', 'public.' || name, 'INSERT, UPDATE')
       and not has_table_privilege('authenticated', 'public.' || name, 'DELETE')
from t
union all
select 'logins cannot read the link hash of ' || name,
       not has_column_privilege('authenticated', 'public.' || name, 'token_hash', 'SELECT')
from t where name in ('offers', 'onboarding_cases')
union all
select 'only the server can run ' || split_part(f.name, '(', 1) || ' (' || r || ')',
       has_function_privilege(r, f.name, 'EXECUTE') = (r = 'service_role')
from f, unnest(array['anon', 'authenticated', 'service_role']) r
union all
select 'fixed search path on ' || split_part(f.name, '(', 1),
       (select proconfig::text like '%search_path=public%' from pg_proc where oid = f.name::regprocedure)
from f
union all
select 'bucket ' || b || ' is private with a 4 MB limit',
       exists (select 1 from storage.buckets where id = b and not public and file_size_limit = 4194304)
from unnest(array['offers', 'onboarding']) b
union all
-- A policy that names no bucket would open the new ones too.
select 'no storage policy reaches the new buckets',
       not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                    and ((coalesce(qual, '') || coalesce(with_check, '')) not like '%bucket_id%'
                      or (coalesce(qual, '') || coalesce(with_check, '')) ~ '''(offers|onboarding)'''))
union all
select 'only the server can see the files to delete',
       (select relrowsecurity from pg_class where oid = 'public.storage_deletions'::regclass)
       and not has_any_column_privilege('anon', 'public.storage_deletions', 'SELECT, INSERT, UPDATE')
       and not has_any_column_privilege('authenticated', 'public.storage_deletions', 'SELECT, INSERT, UPDATE')
       and has_table_privilege('service_role', 'public.storage_deletions', 'SELECT')
       and has_table_privilege('service_role', 'public.storage_deletions', 'DELETE')
union all
select 'a deleted row queues its file: ' || x,
       exists (select 1 from pg_trigger where tgname = x and tgenabled = 'O')
from unnest(array['trg_offers_queue_file', 'trg_onboarding_items_queue_file']) x
union all
select 'one open offer per application',
       exists (select 1 from pg_indexes where schemaname = 'public'
                and indexname = 'offers_one_open_per_application' and indexdef like 'CREATE UNIQUE INDEX%')
union all
select 'one employee per offer',
       exists (select 1 from pg_constraint where conrelid = 'public.employees'::regclass
                and contype = 'u' and pg_get_constraintdef(oid) = 'UNIQUE (offer_id)')
union all
select 'there is exactly one Hired stage',
       (select count(*) = 1 from public.pipeline_stages where stage_type = 'hired')
order by 1;
