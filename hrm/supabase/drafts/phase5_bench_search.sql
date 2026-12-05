-- ============================================================
-- Phase 5 continued: semantic bench search (was migration 012, plus the
-- candidate_embeddings table that used to sit in migration 008)
--
-- DRAFT. NOT APPLIED TO PRODUCTION. Not a migration yet: see drafts/README.md.
-- When a build step needs this, copy what it needs into a new numbered file
-- in supabase/migrations/ and rehearse it on a scratch project first.
-- Needs 009_phase1_hiring_foundation.sql (candidates.bench, do_not_contact) first.
-- Idempotent — safe to re-run
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- CANDIDATE EMBEDDINGS (pgvector — enable extension first)
-- ────────────────────────────────────────────────────────────
create extension if not exists vector;

create table if not exists public.candidate_embeddings (
  id           uuid primary key default gen_random_uuid(),
  candidate_id uuid not null unique references public.candidates(id) on delete cascade,
  embedding    vector(1536),
  updated_at   timestamptz default now()
);

alter table public.candidate_embeddings enable row level security;
drop policy if exists "hr_read_embeddings" on public.candidate_embeddings;
create policy "hr_read_embeddings" on public.candidate_embeddings
  for select to authenticated using (is_hr_user());
-- No "service_write_embeddings" policy: it opened the table to the public.
-- Only the service role writes embeddings, and it bypasses row level security.
drop policy if exists "service_write_embeddings" on public.candidate_embeddings;

create or replace function public.match_candidates(
  query_embedding vector(1536),
  match_count int default 20,
  only_bench boolean default true
)
returns table (
  candidate_id uuid,
  similarity numeric
)
language sql stable security definer set search_path = public as $$
  select
    ce.candidate_id,
    (1 - (ce.embedding <=> query_embedding))::numeric as similarity
  from public.candidate_embeddings ce
  join public.candidates c on c.id = ce.candidate_id
  where public.is_hr_user()  -- security definer: without this any login could list candidates
    and (not only_bench or c.bench = true)
    and c.do_not_contact = false
  order by ce.embedding <=> query_embedding
  limit match_count;
$$;

-- Functions are executable by everyone by default, so take that away first.
revoke execute on function public.match_candidates(vector, int, boolean) from public, anon;
grant execute on function public.match_candidates(vector, int, boolean) to authenticated;
