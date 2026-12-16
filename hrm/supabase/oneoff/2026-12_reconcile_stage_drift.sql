-- ============================================================
-- One-off: copy the candidate's pipeline stage onto its application
-- ============================================================
-- Why: the pipeline board and the candidate profile write
-- candidates.stage_id only, so an application keeps its starting stage
-- after HR moves the candidate. On 2026-12-05 production had 7 such rows.
-- The build plan makes applications.stage_id the single source of truth,
-- so these rows have to agree before that work starts.
--
-- When: after a backup, and BEFORE migration 009 is applied. 009 adds a
-- trigger that logs every stage change, and this clean-up would be logged
-- as if HR had moved 7 people today. The guard below stops the script if
-- 009 is already in place.
--
-- Safe to re-run: a second run changes nothing.
-- Prints ids and stage names only, no personal data.
-- ============================================================

do $$
begin
  if to_regclass('public.application_stage_history') is not null then
    raise exception 'Migration 009 is already applied. Do not run this script: reconcile through moveStage (build plan Step 2) so the history is written correctly.';
  end if;
end $$;

-- 1) BEFORE: every application whose stage differs from its candidate's.
select 'before' as step,
       a.id               as application_id,
       cs.name            as candidate_stage,
       ap.name            as application_stage,
       c.last_activity_at as candidate_last_activity,
       a.applied_at       as application_created
from public.applications a
join public.candidates c            on c.id  = a.candidate_id
left join public.pipeline_stages cs on cs.id = c.stage_id
left join public.pipeline_stages ap on ap.id = a.stage_id
where c.stage_id is distinct from a.stage_id
order by a.applied_at;

-- 2) FIX: only the unambiguous rows. An application is changed only when
--    * it never left the starting stage (or has no stage at all), and
--    * its candidate has exactly one application.
--    Anything else is left alone for HR to decide.
with fixed as (
  update public.applications a
  set stage_id = c.stage_id
  from public.candidates c
  where c.id = a.candidate_id
    and c.stage_id is not null
    and c.stage_id is distinct from a.stage_id
    and (
      a.stage_id is null
      or a.stage_id in (select id from public.pipeline_stages where stage_type = 'applied')
    )
    and (select count(*) from public.applications a2 where a2.candidate_id = a.candidate_id) = 1
  returning a.id
)
select 'fixed' as step, count(*) as applications_changed from fixed;

-- 3) AFTER: expect no rows. Any row listed here was left for HR to decide.
select 'left for HR' as step,
       a.id    as application_id,
       cs.name as candidate_stage,
       ap.name as application_stage
from public.applications a
join public.candidates c            on c.id  = a.candidate_id
left join public.pipeline_stages cs on cs.id = c.stage_id
left join public.pipeline_stages ap on ap.id = a.stage_id
where c.stage_id is distinct from a.stage_id
order by a.applied_at;
