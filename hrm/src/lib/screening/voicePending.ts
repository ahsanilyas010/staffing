// Chooses which submitted screenings "Evaluate pending" should score next.

import type { SupabaseClient } from '@supabase/supabase-js'

/** After this many runs without a score, only a manual re-run tries again. */
export const MAX_AUTO_RUNS = 3
/** Submitting starts scoring by itself; that request can take this long. */
const AUTO_SCORING_MS = 5 * 60_000
const MAX_QUEUE = 500
const IN_QUERY_CHUNK_SIZE = 100

export interface PendingVoiceSessions {
  /** Sessions to score now. */
  ids: string[]
  /** Sessions that failed MAX_AUTO_RUNS times and need someone to look. */
  stuck: number
  /** Sessions submitted moments ago, which are still being scored. */
  inProgress: number
}

export async function findPendingVoiceSessions(
  supabase: SupabaseClient,
  opts: { limit: number; nowMs?: number }
): Promise<{ data: PendingVoiceSessions | null; error: { code?: string; message: string } | null }> {
  const nowMs = opts.nowMs ?? Date.now()

  const { data: sessions, error } = await supabase
    .from('screening_sessions')
    .select('id, submitted_at')
    .eq('status', 'submitted')
    .order('submitted_at', { ascending: true })
    .limit(MAX_QUEUE)
  if (error || !sessions) return { data: null, error: error ?? { message: 'empty response' } }

  const runs = new Map<string, number>()
  for (let i = 0; i < sessions.length; i += IN_QUERY_CHUNK_SIZE) {
    const { data: rows, error: runsErr } = await supabase
      .from('call_evaluations')
      .select('session_id')
      .in(
        'session_id',
        sessions.slice(i, i + IN_QUERY_CHUNK_SIZE).map((s) => s.id as string)
      )
    if (runsErr || !rows) return { data: null, error: runsErr ?? { message: 'empty response' } }
    for (const row of rows) {
      const id = row.session_id as string
      runs.set(id, (runs.get(id) ?? 0) + 1)
    }
  }

  const ready: { id: string; runs: number }[] = []
  let stuck = 0
  let inProgress = 0
  for (const session of sessions) {
    const id = session.id as string
    const runCount = runs.get(id) ?? 0
    const submittedMs = Date.parse((session.submitted_at as string | null) ?? '')
    if (runCount >= MAX_AUTO_RUNS) stuck += 1
    else if (runCount === 0 && nowMs - submittedMs < AUTO_SCORING_MS) inProgress += 1
    else ready.push({ id, runs: runCount })
  }

  // Fewest failed runs first, so one bad recording never holds up the rest.
  // The sort is stable: within the same count the oldest stays first.
  ready.sort((a, b) => a.runs - b.runs)
  return {
    data: { ids: ready.slice(0, opts.limit).map((s) => s.id), stuck, inProgress },
    error: null,
  }
}
