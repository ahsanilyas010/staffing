// Audio retention and deletion for the private `screening-audio` bucket.
//
// Deletes recordings for:
//   1. Non-hired / non-placed candidates whose session is older than `retentionDays` (default 180).
//   2. Expired or withdrawn sessions older than 30 days.
//   3. Orphaned `sessions/<sessionId>/*` storage folders whose session row was removed
//      (for example when a candidate record was deleted via cascade).

import type { SupabaseClient } from '@supabase/supabase-js'
import { SCREENING_AUDIO_BUCKET } from './audioSniff'
import { RETENTION_DAYS_DEFAULT } from './voiceQuestions'

const PROTECTED_STAGE_TYPES = new Set(['hired', 'placed'])
const EXPIRED_WITHDRAWN_GRACE_DAYS = 30

export function getVoiceRetentionDays(): number {
  const raw = Number(process.env.VOICE_RETENTION_DAYS)
  if (Number.isFinite(raw) && raw >= 7 && raw <= 3650) {
    return Math.floor(raw)
  }
  return RETENTION_DAYS_DEFAULT
}

export interface PurgeVoiceRecordingsResult {
  dryRun: boolean
  retentionDays: number
  sessionsMatched: number
  filesDeleted: number
  orphanedFilesDeleted: number
  errors: string[]
}

export async function purgeExpiredVoiceRecordings(
  serviceSupabase: SupabaseClient,
  opts: { retentionDays?: number; dryRun?: boolean; nowMs?: number } = {}
): Promise<PurgeVoiceRecordingsResult> {
  const retentionDays = opts.retentionDays ?? getVoiceRetentionDays()
  const dryRun = opts.dryRun ?? false
  const nowMs = opts.nowMs ?? Date.now()
  const standardCutoffIso = new Date(nowMs - retentionDays * 86_400_000).toISOString()
  const shortCutoffIso = new Date(nowMs - EXPIRED_WITHDRAWN_GRACE_DAYS * 86_400_000).toISOString()

  const errors: string[] = []
  let sessionsMatched = 0
  let filesDeleted = 0
  let orphanedFilesDeleted = 0

  // 1. Find sessions eligible for retention purge (not yet purged)
  const { data: sessions, error: sessErr } = await serviceSupabase
    .from('screening_sessions')
    .select(
      'id, status, created_at, candidates(stage:pipeline_stages(stage_type))'
    )
    .is('audio_purged_at', null)
    .lte('created_at', shortCutoffIso)
    .limit(500)

  if (sessErr) {
    return {
      dryRun,
      retentionDays,
      sessionsMatched: 0,
      filesDeleted: 0,
      orphanedFilesDeleted: 0,
      errors: [`Could not query screening_sessions: ${sessErr.message}`],
    }
  }

  const eligibleSessionIds: string[] = []
  for (const row of sessions ?? []) {
    const status = row.status as string
    const createdAt = row.created_at as string
    const candObj = Array.isArray(row.candidates) ? row.candidates[0] : row.candidates
    const stageObj = candObj
      ? Array.isArray(candObj.stage)
        ? candObj.stage[0]
        : candObj.stage
      : null
    const stageType = (stageObj as { stage_type?: string } | null)?.stage_type ?? null

    if (stageType && PROTECTED_STAGE_TYPES.has(stageType)) {
      continue
    }

    const isShortPurge =
      (status === 'expired' || status === 'withdrawn') && createdAt <= shortCutoffIso
    const isStandardPurge = createdAt <= standardCutoffIso

    if (isShortPurge || isStandardPurge) {
      eligibleSessionIds.push(row.id as string)
    }
  }

  sessionsMatched = eligibleSessionIds.length

  for (const sessionId of eligibleSessionIds) {
    const { data: answers, error: ansErr } = await serviceSupabase
      .from('screening_answers')
      .select('storage_path')
      .eq('session_id', sessionId)

    if (ansErr) {
      errors.push(`Could not list answers for session ${sessionId}: ${ansErr.message}`)
      continue
    }

    const paths = (answers ?? [])
      .map((a) => a.storage_path as string)
      .filter(Boolean)

    if (paths.length > 0) {
      if (!dryRun) {
        const { error: rmErr } = await serviceSupabase.storage
          .from(SCREENING_AUDIO_BUCKET)
          .remove(paths)
        if (rmErr) {
          errors.push(`Storage remove failed for session ${sessionId}: ${rmErr.message}`)
          continue
        }
      }
      filesDeleted += paths.length
    }

    if (!dryRun) {
      await serviceSupabase
        .from('screening_sessions')
        .update({ audio_purged_at: new Date(nowMs).toISOString() })
        .eq('id', sessionId)
    }
  }

  // 2. Clean up orphaned `sessions/<sessionId>/*` storage folders whose session row no longer exists
  const { data: sessionFolders, error: listErr } = await serviceSupabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .list('sessions', { limit: 500 })

  if (!listErr && sessionFolders && sessionFolders.length > 0) {
    const folderIds = sessionFolders.map((f) => f.name).filter(Boolean)
    const { data: existingRows } = await serviceSupabase
      .from('screening_sessions')
      .select('id')
      .in('id', folderIds)

    const existingSet = new Set((existingRows ?? []).map((r) => r.id as string))
    const orphanIds = folderIds.filter((id) => !existingSet.has(id))

    for (const orphanId of orphanIds) {
      const { data: files } = await serviceSupabase.storage
        .from(SCREENING_AUDIO_BUCKET)
        .list(`sessions/${orphanId}`, { limit: 100 })
      const orphanPaths = (files ?? [])
        .map((f) => `sessions/${orphanId}/${f.name}`)
        .filter(Boolean)
      if (orphanPaths.length === 0) continue

      if (!dryRun) {
        const { error: rmErr } = await serviceSupabase.storage
          .from(SCREENING_AUDIO_BUCKET)
          .remove(orphanPaths)
        if (rmErr) {
          errors.push(`Orphan cleanup failed for sessions/${orphanId}: ${rmErr.message}`)
          continue
        }
      }
      orphanedFilesDeleted += orphanPaths.length
    }
  }

  return {
    dryRun,
    retentionDays,
    sessionsMatched,
    filesDeleted,
    orphanedFilesDeleted,
    errors,
  }
}
