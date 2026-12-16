-- ============================================================
-- Read-only check: phone numbers that cannot be used, and duplicates
-- ============================================================
-- Changes nothing. Prints ids and counts only, no names, emails or numbers,
-- so the output is safe to paste into a ticket or a chat.
--
-- Sections 1 and 3 need migration 010 (candidates.phone_e164). Sections 2
-- and 4 work on any version.
--
-- What to do with the output:
--   1 -> open each candidate in the HRM and correct the phone number.
--   2, 3 -> the same person applied more than once. Decide per person which
--           record to keep. Nothing is merged automatically.
--   4 -> should always be 0 rows after migration 010.
-- ============================================================

-- 1) Candidates whose phone number cannot be dialled or texted.
select 'unusable_phone' as check_name,
       c.id            as candidate_id,
       case when c.phone is null or btrim(c.phone) = '' then 'empty' else 'not readable' end as reason,
       c.created_at::date as created
from public.candidates c
where c.phone_e164 is null
order by c.created_at;

-- 2) The same email on more than one candidate.
select 'duplicate_email' as check_name,
       count(*)          as candidates,
       array_agg(c.id order by c.created_at) as candidate_ids,
       min(c.created_at)::date as first_seen,
       max(c.created_at)::date as last_seen
from public.candidates c
where c.email is not null and btrim(c.email) <> ''
group by lower(btrim(c.email))
having count(*) > 1
order by count(*) desc, min(c.created_at);

-- 3) The same phone number on more than one candidate (after normalising).
select 'duplicate_phone' as check_name,
       count(*)          as candidates,
       array_agg(c.id order by c.created_at) as candidate_ids,
       min(c.created_at)::date as first_seen,
       max(c.created_at)::date as last_seen
from public.candidates c
where c.phone_e164 is not null
group by c.phone_e164
having count(*) > 1
order by count(*) desc, min(c.created_at);

-- 4) Open applications whose stage differs from their candidate's.
select 'stage_drift'  as check_name,
       a.id           as application_id,
       cs.name        as candidate_stage,
       ap.name        as application_stage
from public.applications a
join public.candidates c            on c.id  = a.candidate_id
left join public.pipeline_stages cs on cs.id = c.stage_id
left join public.pipeline_stages ap on ap.id = a.stage_id
where a.status = 'active'
  and c.stage_id is distinct from a.stage_id
order by a.applied_at;
