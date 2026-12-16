import type { SupabaseClient } from '@supabase/supabase-js'

// The one way the app moves a candidate between pipeline stages.
//
// The stage lives in two places: applications.stage_id (the pipeline stage the
// build plan treats as the truth) and candidates.stage_id (what the board and
// the candidate list still read). Writing only one of them is how they drifted
// apart, so every stage move goes through here.
//
// It calls public.move_candidate_stage() from migration 010, which changes
// both rows in one transaction. If that migration is not applied yet, it falls
// back to two separate updates, so this code is safe to deploy before or after
// the migration.

export type MoveStageResult =
  | { ok: true }
  | { ok: false; reason: 'forbidden' | 'not_found' | 'error'; message: string }

const READ_ONLY = 'Your role may be read-only (viewer). Ask an admin for edit access.'

function isMissingFunction(error: { code?: string; message?: string }): boolean {
  // PGRST202: PostgREST cannot find the function. 42883: Postgres cannot.
  return error.code === 'PGRST202' || error.code === '42883'
}

export async function moveCandidateStage(
  supabase: SupabaseClient,
  candidateId: string,
  stageId: string
): Promise<MoveStageResult> {
  const { error } = await supabase.rpc('move_candidate_stage', {
    p_candidate_id: candidateId,
    p_stage_id: stageId,
  })

  if (!error) return { ok: true }

  if (!isMissingFunction(error)) {
    if (error.code === '42501') return { ok: false, reason: 'forbidden', message: READ_ONLY }
    if (error.code === 'P0002') return { ok: false, reason: 'not_found', message: 'Candidate not found.' }
    return { ok: false, reason: 'error', message: error.message }
  }

  // Migration 010 not applied yet: do the same two writes from here.
  // Row-level rules block an update silently (0 rows), so ask for the row back.
  const { data: moved, error: candidateError } = await supabase
    .from('candidates')
    .update({ stage_id: stageId, last_activity_at: new Date().toISOString() })
    .eq('id', candidateId)
    .select('id')

  if (candidateError) return { ok: false, reason: 'error', message: candidateError.message }
  if (!moved?.length) return { ok: false, reason: 'forbidden', message: READ_ONLY }

  const { error: applicationError } = await supabase
    .from('applications')
    .update({ stage_id: stageId })
    .eq('candidate_id', candidateId)
    .eq('status', 'active')

  if (applicationError) return { ok: false, reason: 'error', message: applicationError.message }
  return { ok: true }
}
