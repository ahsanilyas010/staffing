-- ============================================================
-- Post-migration verification queries for 014_voice_screening.sql
-- and 014b_storage_screening_audio.sql.
-- Read-only checks to confirm tables, column grants, RLS, bucket,
-- and storage policies.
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

-- 3. Confirm table-level grants for authenticated (screening_answers & call_evaluations have no UPDATE)
select
  t as table_name,
  has_table_privilege('authenticated', 'public.' || t, 'SELECT') as auth_select,
  has_table_privilege('authenticated', 'public.' || t, 'INSERT') as auth_insert,
  has_table_privilege('authenticated', 'public.' || t, 'UPDATE') as auth_table_update,
  has_table_privilege('authenticated', 'public.' || t, 'DELETE') as auth_delete
from unnest(array['screening_sessions', 'screening_answers', 'call_evaluations']) as t;

-- 4. Confirm column-level UPDATE privileges on screening_sessions:
--    Expect true ONLY for hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at;
--    Expect false for consented_at, consent_version, token_hash, candidate_id, status.
select
  col as column_name,
  has_column_privilege('authenticated', 'public.screening_sessions', col, 'UPDATE') as auth_can_update
from unnest(array[
  'hr_rating', 'hr_criterion_scores', 'hr_notes', 'hr_reviewed_by', 'hr_reviewed_at',
  'consented_at', 'consent_version', 'token_hash', 'candidate_id', 'status'
]) as col;

-- 5. List all RLS policies on the 3 tables (every policy must target {authenticated};
--    hr_insert_screening_sessions must enforce status = 'invited' and null consent/timestamps)
select tablename, policyname, cmd, roles, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('screening_sessions', 'screening_answers', 'call_evaluations')
order by tablename, cmd, policyname;

-- 6. Verify 014b private screening-audio bucket settings (public = false, 5 MB limit, audio MIME types)
select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'screening-audio';

-- 7. Verify 014b storage.objects policies for screening-audio (expect 3 authenticated policies, zero anon)
select policyname, cmd, roles
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and (coalesce(qual, '') || coalesce(with_check, '')) like '%screening-audio%'
order by cmd, policyname;
