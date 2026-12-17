-- ============================================================
-- 003 — Read-only preflight before 009 or any clients migration
-- Prints ONE JSON value: schema facts and counts only.
-- No names, emails or phone numbers. Safe to run any time.
-- ============================================================
select jsonb_pretty(jsonb_build_object(
  'server_version', current_setting('server_version'),
  'extensions', (select jsonb_agg(extname order by extname) from pg_extension),
  'tables', (select jsonb_object_agg(c.relname, c.reltuples::bigint order by c.relname)
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind = 'r'),
  'exact_counts', jsonb_build_object(
     'candidates', (select count(*) from public.candidates),
     'applications', (select count(*) from public.applications),
     'jobs', (select count(*) from public.jobs),
     'interviews', (select count(*) from public.interviews),
     'client_requirements', (select count(*) from public.client_requirements),
     'hr_users', (select count(*) from public.hr_users),
     'auth_users', (select count(*) from auth.users),
     'auth_users_not_hr', (select count(*) from auth.users u where not exists (select 1 from public.hr_users h where h.id = u.id))),
  'hr_roles', (select jsonb_object_agg(role, n) from (select role, count(*) n from public.hr_users group by role) r),
  'stages', (select jsonb_agg(jsonb_build_object('name', name, 'pos', order_index, 'type', stage_type,
                     'candidates', (select count(*) from public.candidates c where c.stage_id = s.id),
                     'applications', (select count(*) from public.applications a where a.stage_id = s.id))
                     order by order_index, name) from public.pipeline_stages s),
  'stage_types_used_twice', (select coalesce(jsonb_agg(stage_type), '[]') from (select stage_type from public.pipeline_stages group by 1 having count(*) > 1) d),
  'stage_drift', (select count(*) from public.applications a join public.candidates c on c.id = a.candidate_id
                  where a.status = 'active' and a.stage_id is distinct from c.stage_id),
  'jobs_by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from public.jobs group by status) j),
  'job_titles_shared', (select count(*) from (select lower(title) from public.jobs group by 1 having count(*) > 1) d),
  'requirements_by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from public.client_requirements group by status) r),
  'requirement_companies', (select jsonb_build_object(
        'rows', count(*),
        'distinct_slugs', count(distinct regexp_replace(regexp_replace(lower(company_name), '[^a-z0-9]+', '-', 'g'), '(^-|-$)', '', 'g')),
        'empty_slugs', count(*) filter (where regexp_replace(lower(company_name), '[^a-z0-9]+', '', 'g') = ''))
        from public.client_requirements),
  'names_that_would_collide', (select coalesce(jsonb_agg(c.relname order by c.relname), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('entities','application_stage_history','activity_log','outbound_messages','jobs_queue',
              'clients','client_users','requisitions','placements','timesheets','requisition_candidates','client_candidate_view',
              'interview_slots','offers','onboarding_items','employees','candidate_embeddings','cv_evaluations')),
  'columns_already_there', (select coalesce(jsonb_agg(table_name || '.' || column_name || ':' || data_type order by 1), '[]') from information_schema.columns
        where table_schema = 'public' and (
             (table_name = 'jobs' and column_name in ('entity_id','client_id','slug','work_mode','shift','must_have_skills','nice_to_have_skills','screening_questions','knockout_rules','auto_rules','interview_scorecard','onboarding_checklist','headcount_open','hiring_manager_id','assessment_url'))
          or (table_name = 'candidates' and column_name in ('referral_code','do_not_contact','bench','parsed_cv','phone_e164'))
          or (table_name = 'applications' and column_name in ('fit_score','communication_score','cv_score','ai_recommendation','human_decision','parsed_cv','next_call_at','call_attempts'))
          or (table_name = 'interviews' and column_name in ('language','attempt_no','recording_url','cost_usd','scorecard','decision','checked_in_at','meet_link'))
          or (table_name = 'client_requirements' and column_name = 'converted_client_id'))),
  'constraints', (select coalesce(jsonb_agg(conrelid::regclass::text || ':' || conname order by 1), '[]') from pg_constraint
        where conname in ('pipeline_stages_stage_type_check','jobs_client_id_fkey','jobs_slug_key') ),
  'stage_type_check', (select pg_get_constraintdef(oid) from pg_constraint where conname = 'pipeline_stages_stage_type_check'),
  'functions', (select jsonb_agg(p.proname order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('is_hr_user','hr_can_write','is_hr_admin','hr_role','handle_new_user','move_candidate_stage',
              'advance_candidate_stage','log_stage_change','is_client_user','client_id_for_current_user')),
  'signup_trigger_is_empty', (select pg_get_functiondef('public.handle_new_user'::regproc) !~* 'insert\s+into\s+public\.hr_users\s*\('),
  'triggers', (select jsonb_agg(event_object_table || ':' || trigger_name order by 1) from (select distinct event_object_table, trigger_name from information_schema.triggers where trigger_schema = 'public') t),
  'tables_without_rls', (select coalesce(jsonb_agg(c.relname order by c.relname), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  'policies_per_table', (select jsonb_object_agg(tablename, n) from (select tablename, count(*) n from pg_policies where schemaname = 'public' group by tablename) p),
  'policies_open_to_everyone', (select coalesce(jsonb_agg(tablename || ':' || policyname order by 1), '[]') from pg_policies
        where schemaname in ('public','storage') and ('public' = any(roles) or 'anon' = any(roles)))
)) as preflight;
