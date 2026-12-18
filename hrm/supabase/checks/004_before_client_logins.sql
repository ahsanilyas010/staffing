-- ============================================================
-- 004 — Read-only check before 013 (client logins)
-- A client login is a signed-in user who is NOT staff. This prints what
-- such a login could reach today, so that nothing is open by accident
-- before the first outside person is given one.
-- Prints ONE JSON value: structure and counts only. No names, emails or
-- phone numbers. Safe to run any time.
--
-- What to expect:
--   signup_trigger_is_empty                = true   (008 is applied)
--   tables_without_rls                     = []
--   policies_not_limited_to_staff          = only the website forms (anon
--        inserts on candidates, client_requirements and the cvs bucket),
--        hr_users:users_read_own, and email_templates (limited by hr_role())
--   views                                  = [] or every view has security_invoker
--   definer_functions_a_login_can_run      = the four staff helpers
--        (hr_role, is_hr_user, is_hr_admin, hr_can_write) and, after 013,
--        client_portal_overview and client_respond
--   logins.not_staff                       = 0 before the first client login is
--        made. Anything else is a login nobody gave a role to: find out whose
--        it is before going on.
-- ============================================================
select jsonb_pretty(jsonb_build_object(
  'server_version', current_setting('server_version'),
  'has_012', to_regclass('public.clients') is not null and to_regclass('public.requisition_candidates') is not null,
  'has_013', to_regclass('public.client_users') is not null,
  'signup_trigger_is_empty', (select pg_get_functiondef('public.handle_new_user'::regproc) !~* 'insert\s+into\s+public\.hr_users\s*\('),
  'logins', jsonb_build_object(
     'auth_users', (select count(*) from auth.users),
     'staff', (select count(*) from public.hr_users),
     'not_staff', (select count(*) from auth.users u
        where not exists (select 1 from public.hr_users h where h.id = u.id))),
  'tables_without_rls', (select coalesce(jsonb_agg(c.relname order by c.relname), '[]')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  'policies_not_limited_to_staff', (select coalesce(jsonb_agg(
           schemaname || '.' || tablename || ':' || policyname || ' (' || cmd || ' to ' || array_to_string(roles, ',') || ')'
           order by schemaname, tablename, policyname), '[]')
        from pg_policies
        where schemaname in ('public', 'storage')
          and coalesce(qual, '') || coalesce(with_check, '') !~ 'is_hr_user|hr_can_write|is_hr_admin'),
  'views', (select coalesce(jsonb_agg(c.relname || case when coalesce(c.reloptions::text, '') ~ 'security_invoker=(true|on)'
                                                        then ' (security_invoker)' else ' (RUNS AS OWNER)' end order by c.relname), '[]')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('v', 'm')),
  'definer_functions_a_login_can_run', (select coalesce(jsonb_agg(p.proname order by p.proname), '[]')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')),
  'definer_functions_a_visitor_can_run', (select coalesce(jsonb_agg(p.proname order by p.proname), '[]')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')),
  'buckets', (select coalesce(jsonb_agg(id || case when public then ' (PUBLIC)' else ' (private)' end order by id), '[]') from storage.buckets)
)) as before_client_logins;
