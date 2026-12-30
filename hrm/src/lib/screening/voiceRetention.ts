// Audio retention and deletion for the private `screening-audio` bucket.
//
// Deletes recordings for:
//   1. Non-hired / non-placed candidates whose session is older than the
//      company's `retentionDays` setting (30 to 180).
//   2. Expired or withdrawn sessions older than 30 days.
//   3. Orphaned `sessions/<sessionId>/*` storage folders whose session row was removed
//      (for example when a candidate record was deleted via cascade).
//   4. Unconfirmed/abandoned upload attempts inside recent session folders that have no
//      matching `screening_answers` row and are older than 24 hours.
//   5. One session on request, when a candidate withdraws (withdrawVoiceSession).
//
// Safety rule: Every database lookup is checked for errors and only valid UUID folder names
// are queried — on ANY lookup failure, cleanup aborts without deleting a single file.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ASSORTED_COMPANY_ID, RetentionDaysSchema } from '@/lib/company/defaultCompany'
import { isUuid } from '@/lib/uploads'
import { SCREENING_AUDIO_BUCKET } from './audioSniff'
import { RETENTION_DAYS_DEFAULT, RETENTION_DAYS_MIN } from './voiceQuestions'

const PROTECTED_STAGE_TYPES = new Set(['hired', 'placed'])
const DAY_MS = 86_400_000
const EXPIRED_WITHDRAWN_GRACE_DAYS = 30
const UNCONFIRMED_ATTEMPT_GRACE_MS = DAY_MS
// Links last 30 days at most, so an older session gets no new uploads. Its
// leftovers go with the rest of its folder when the session itself is purged.
const UNCONFIRMED_LOOKBACK_DAYS = 45
const SESSION_PAGE_SIZE = 500
const STORAGE_PAGE_SIZE = 100
const IN_QUERY_CHUNK_SIZE = 100
// Keeps one daily run inside the function's time limit. Oldest sessions go
// first, so a backlog clears over the following days.
const MAX_SESSIONS_PER_RUN = 500

/**
 * The company's retention setting, from RETENTION_DAYS_MIN up to
 * RETENTION_DAYS_DEFAULT, the longest period the consent text promises.
 *
 * Reads the row itself instead of using loadCompanyConfig, which falls back to
 * defaults on an error: deleted recordings cannot be brought back, so an
 * unknown setting must stop the cleanup.
 */
async function loadRetentionDays(
  serviceSupabase: SupabaseClient
): Promise<{ days: number; error: null } | { days: null; error: string }> {
  const { data, error } = await serviceSupabase
    .from('companies')
    .select('channel_settings')
    .eq('id', ASSORTED_COMPANY_ID)
    .maybeSingle()
  if (error || !data) return { days: null, error: error?.message ?? 'company not found' }

  const settings = data.channel_settings as { retentionDays?: unknown } | null
  const parsed = RetentionDaysSchema.safeParse(settings?.retentionDays)
  if (!parsed.success) return { days: null, error: 'retentionDays is not a number from 7 to 3650' }
  const days = Math.max(RETENTION_DAYS_MIN, Math.min(parsed.data, RETENTION_DAYS_DEFAULT))
  return { days, error: null }
}

export interface PurgeVoiceRecordingsResult {
  dryRun: boolean
  /** Null when the company setting could not be read, so nothing was deleted. */
  retentionDays: number | null
  sessionsMatched: number
  /** Sessions that are due but left for the next run. */
  sessionsRemaining: number
  filesDeleted: number
  orphanedFilesDeleted: number
  unconfirmedFilesDeleted: number
  errors: string[]
}

interface StoredFile {
  name: string
  created_at?: string | null
  updated_at?: string | null
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function isOlderThanGrace(fileObj: StoredFile, cutoffMs: number): boolean {
  const ts = fileObj.created_at ?? fileObj.updated_at
  if (!ts) return false
  const parsed = Date.parse(ts)
  return Number.isFinite(parsed) && parsed <= cutoffMs
}

/** Lists everything under a prefix. Storage returns one page at a time. */
async function listAll(
  serviceSupabase: SupabaseClient,
  prefix: string
): Promise<{ files: StoredFile[]; error: string | null }> {
  const files: StoredFile[] = []
  for (;;) {
    const { data, error } = await serviceSupabase.storage
      .from(SCREENING_AUDIO_BUCKET)
      .list(prefix, {
        limit: STORAGE_PAGE_SIZE,
        offset: files.length,
        sortBy: { column: 'name', order: 'asc' },
      })
    if (error || !data) return { files: [], error: error?.message ?? 'empty response' }
    files.push(...(data as StoredFile[]))
    if (data.length < STORAGE_PAGE_SIZE) return { files, error: null }
  }
}

async function removeFiles(
  serviceSupabase: SupabaseClient,
  paths: string[],
  dryRun: boolean
): Promise<string | null> {
  if (paths.length === 0 || dryRun) return null
  const { error } = await serviceSupabase.storage.from(SCREENING_AUDIO_BUCKET).remove(paths)
  return error?.message ?? null
}

/** Deletes every recording of one session: confirmed answers and leftover attempts. */
async function deleteSessionAudio(
  serviceSupabase: SupabaseClient,
  sessionId: string,
  dryRun: boolean
): Promise<{ filesDeleted: number; error: string | null }> {
  const { data: answers, error: ansErr } = await serviceSupabase
    .from('screening_answers')
    .select('storage_path')
    .eq('session_id', sessionId)
  if (ansErr) {
    return { filesDeleted: 0, error: `Could not list answers for session ${sessionId}: ${ansErr.message}` }
  }

  const folder = await listAll(serviceSupabase, `sessions/${sessionId}`)
  if (folder.error) {
    return {
      filesDeleted: 0,
      error: `Could not list storage folder for session ${sessionId}: ${folder.error}`,
    }
  }

  const paths = Array.from(
    new Set([
      ...(answers ?? []).map((a) => a.storage_path as string).filter(Boolean),
      ...folder.files.map((f) => `sessions/${sessionId}/${f.name}`),
    ])
  )
  const rmErr = await removeFiles(serviceSupabase, paths, dryRun)
  if (rmErr) {
    return { filesDeleted: 0, error: `Storage remove failed for session ${sessionId}: ${rmErr}` }
  }
  return { filesDeleted: paths.length, error: null }
}

export type WithdrawVoiceSessionResult =
  | { ok: true; candidateId: string; filesDeleted: number }
  | { ok: false; status: 404 | 500; error: string }

/**
 * Withdraws a screening at the candidate's request, at any stage. The
 * recordings, transcripts, scores and HR's review of them are deleted; the
 * session row stays as a record that the screening was withdrawn.
 *
 * The status changes first, which closes the candidate's link and stops a
 * scoring run that is still going from saving its result. If a later step
 * fails, calling this again finishes the job.
 */
export async function withdrawVoiceSession(
  serviceSupabase: SupabaseClient,
  sessionId: string
): Promise<WithdrawVoiceSessionResult> {
  const { data: session, error: statusErr } = await serviceSupabase
    .from('screening_sessions')
    .update({
      status: 'withdrawn',
      hr_rating: null,
      hr_criterion_scores: null,
      hr_notes: null,
    })
    .eq('id', sessionId)
    .select('candidate_id')
    .maybeSingle()
  if (statusErr) return { ok: false, status: 500, error: 'Could not withdraw this screening.' }
  if (!session) return { ok: false, status: 404, error: 'Screening not found.' }

  const incomplete = (detail: string): WithdrawVoiceSessionResult => {
    console.error('[voice-withdraw] Deletion did not finish', { sessionId, detail })
    return {
      ok: false,
      status: 500,
      error: 'The screening is withdrawn, but its recordings are not all deleted yet. Please try again.',
    }
  }

  const audio = await deleteSessionAudio(serviceSupabase, sessionId, false)
  if (audio.error) return incomplete(audio.error)

  for (const table of ['call_evaluations', 'screening_answers']) {
    const { error } = await serviceSupabase.from(table).delete().eq('session_id', sessionId)
    if (error) return incomplete(`${table}: ${error.message}`)
  }

  const { error: purgedErr } = await serviceSupabase
    .from('screening_sessions')
    .update({ audio_purged_at: new Date().toISOString() })
    .eq('id', sessionId)
  if (purgedErr) return incomplete(purgedErr.message)

  return {
    ok: true,
    candidateId: session.candidate_id as string,
    filesDeleted: audio.filesDeleted,
  }
}

/** Ids of every session whose recordings are due for deletion, oldest first. */
async function findSessionsDueForPurge(
  serviceSupabase: SupabaseClient,
  cutoffs: { standardIso: string; shortIso: string }
): Promise<{ ids: string[]; error: string | null }> {
  const ids: string[] = []
  for (let from = 0; ; from += SESSION_PAGE_SIZE) {
    const { data: sessions, error } = await serviceSupabase
      .from('screening_sessions')
      .select('id, status, created_at, candidates(stage:pipeline_stages(stage_type))')
      .is('audio_purged_at', null)
      .lte('created_at', cutoffs.shortIso)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + SESSION_PAGE_SIZE - 1)
    if (error || !sessions) return { ids: [], error: error?.message ?? 'empty response' }

    for (const row of sessions) {
      const candObj = Array.isArray(row.candidates) ? row.candidates[0] : row.candidates
      const stageObj = Array.isArray(candObj?.stage) ? candObj.stage[0] : candObj?.stage
      const stageType = (stageObj as { stage_type?: string } | null | undefined)?.stage_type
      if (stageType && PROTECTED_STAGE_TYPES.has(stageType)) continue

      const endedEarly = row.status === 'expired' || row.status === 'withdrawn'
      if (endedEarly || Date.parse(row.created_at as string) <= Date.parse(cutoffs.standardIso)) {
        ids.push(row.id as string)
      }
    }
    if (sessions.length < SESSION_PAGE_SIZE) return { ids, error: null }
  }
}

export async function purgeExpiredVoiceRecordings(
  serviceSupabase: SupabaseClient,
  opts: { retentionDays?: number; dryRun?: boolean; nowMs?: number } = {}
): Promise<PurgeVoiceRecordingsResult> {
  const dryRun = opts.dryRun ?? false
  const nowMs = opts.nowMs ?? Date.now()

  const result: PurgeVoiceRecordingsResult = {
    dryRun,
    retentionDays: opts.retentionDays ?? null,
    sessionsMatched: 0,
    sessionsRemaining: 0,
    filesDeleted: 0,
    orphanedFilesDeleted: 0,
    unconfirmedFilesDeleted: 0,
    errors: [],
  }

  let retentionDays = opts.retentionDays
  if (retentionDays === undefined) {
    const setting = await loadRetentionDays(serviceSupabase)
    if (setting.error !== null) {
      console.error('[voice-retention] Nothing deleted: retention setting unknown', setting.error)
      result.errors.push(`Nothing deleted: could not read the retention setting (${setting.error})`)
      return result
    }
    retentionDays = setting.days
    result.retentionDays = retentionDays
  }

  // 1. Sessions past their retention period
  const due = await findSessionsDueForPurge(serviceSupabase, {
    standardIso: new Date(nowMs - retentionDays * DAY_MS).toISOString(),
    shortIso: new Date(nowMs - EXPIRED_WITHDRAWN_GRACE_DAYS * DAY_MS).toISOString(),
  })
  if (due.error) {
    result.errors.push(`Could not query screening_sessions: ${due.error}`)
    return result
  }

  result.sessionsMatched = due.ids.length
  result.sessionsRemaining = Math.max(0, due.ids.length - MAX_SESSIONS_PER_RUN)

  for (const sessionId of due.ids.slice(0, MAX_SESSIONS_PER_RUN)) {
    const audio = await deleteSessionAudio(serviceSupabase, sessionId, dryRun)
    if (audio.error) {
      result.errors.push(audio.error)
      continue
    }
    result.filesDeleted += audio.filesDeleted

    if (!dryRun) {
      const { error } = await serviceSupabase
        .from('screening_sessions')
        .update({ audio_purged_at: new Date(nowMs).toISOString() })
        .eq('id', sessionId)
      if (error) result.errors.push(`Could not mark session ${sessionId} as purged: ${error.message}`)
    }
  }

  // 2. Storage folders under `sessions/`:
  //    (a) orphaned session folders (parent session deleted)
  //    (b) stale unconfirmed retake uploads (>24h old with no `screening_answers` row)
  const root = await listAll(serviceSupabase, 'sessions')
  if (root.error) {
    result.errors.push(`Could not list sessions storage prefix: ${root.error}`)
    return result
  }

  // Only pass valid UUID folder names to Postgres; ignore stray placeholders/non-UUID entries.
  const folderIds = root.files.map((f) => f.name).filter((name) => isUuid(name))

  const createdAtById = new Map<string, string>()
  for (const batch of chunkArray(folderIds, IN_QUERY_CHUNK_SIZE)) {
    const { data, error } = await serviceSupabase
      .from('screening_sessions')
      .select('id, created_at')
      .in('id', batch)
    if (error || !data) {
      // Without this lookup a live session would look like an orphan.
      result.errors.push(
        `Aborting orphan & unconfirmed cleanup: screening_sessions lookup failed (${error?.message ?? 'empty response'})`
      )
      return result
    }
    for (const row of data) createdAtById.set(row.id as string, row.created_at as string)
  }

  // 2a. Orphaned session folders
  for (const orphanId of folderIds.filter((id) => !createdAtById.has(id))) {
    const folder = await listAll(serviceSupabase, `sessions/${orphanId}`)
    if (folder.error) {
      result.errors.push(`Could not list orphan folder sessions/${orphanId}: ${folder.error}`)
      continue
    }
    const paths = folder.files.map((f) => `sessions/${orphanId}/${f.name}`)
    const rmErr = await removeFiles(serviceSupabase, paths, dryRun)
    if (rmErr) {
      result.errors.push(`Orphan cleanup failed for sessions/${orphanId}: ${rmErr}`)
      continue
    }
    result.orphanedFilesDeleted += paths.length
  }

  // 2b. Stale unconfirmed uploads in recent session folders
  const dueIds = new Set(due.ids)
  const lookbackMs = nowMs - UNCONFIRMED_LOOKBACK_DAYS * DAY_MS
  const recentIds = folderIds.filter((id) => {
    const createdAt = createdAtById.get(id)
    return createdAt !== undefined && !dueIds.has(id) && Date.parse(createdAt) >= lookbackMs
  })

  const confirmedPaths = new Set<string>()
  for (const batch of chunkArray(recentIds, IN_QUERY_CHUNK_SIZE)) {
    const { data, error } = await serviceSupabase
      .from('screening_answers')
      .select('storage_path')
      .in('session_id', batch)
    if (error || !data) {
      // Without this lookup a confirmed answer would look like a leftover.
      result.errors.push(
        `Aborting unconfirmed retake cleanup: screening_answers lookup failed (${error?.message ?? 'empty response'})`
      )
      return result
    }
    for (const row of data) confirmedPaths.add(row.storage_path as string)
  }

  for (const sessionId of recentIds) {
    const folder = await listAll(serviceSupabase, `sessions/${sessionId}`)
    if (folder.error) {
      result.errors.push(`Could not list folder sessions/${sessionId}: ${folder.error}`)
      continue
    }
    const stalePaths = folder.files
      .filter((f) => isOlderThanGrace(f, nowMs - UNCONFIRMED_ATTEMPT_GRACE_MS))
      .map((f) => `sessions/${sessionId}/${f.name}`)
      .filter((path) => !confirmedPaths.has(path))
    const rmErr = await removeFiles(serviceSupabase, stalePaths, dryRun)
    if (rmErr) {
      result.errors.push(`Unconfirmed retake cleanup failed for sessions/${sessionId}: ${rmErr}`)
      continue
    }
    result.unconfirmedFilesDeleted += stalePaths.length
  }

  return result
}
