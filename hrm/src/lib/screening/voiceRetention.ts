// Audio retention and deletion for the private `screening-audio` bucket.
//
// Deletes recordings for:
//   1. Non-hired / non-placed candidates whose session is older than `retentionDays` (default 180).
//   2. Expired or withdrawn sessions older than 30 days.
//   3. Orphaned `sessions/<sessionId>/*` storage folders whose session row was removed
//      (for example when a candidate record was deleted via cascade).
//   4. Unconfirmed/abandoned upload attempts inside active session folders that have no
//      matching `screening_answers` row and are older than 24 hours.
//
// Safety rule: Every database lookup is checked for errors and only valid UUID folder names
// are queried — on ANY lookup failure, cleanup aborts without deleting a single file.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isUuid } from '@/lib/uploads'
import { SCREENING_AUDIO_BUCKET } from './audioSniff'
import { RETENTION_DAYS_DEFAULT } from './voiceQuestions'

const PROTECTED_STAGE_TYPES = new Set(['hired', 'placed'])
const EXPIRED_WITHDRAWN_GRACE_DAYS = 30
const UNCONFIRMED_ATTEMPT_GRACE_MS = 24 * 60 * 60 * 1000
const IN_QUERY_CHUNK_SIZE = 100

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
  unconfirmedFilesDeleted: number
  errors: string[]
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function isOlderThanGrace(
  fileObj: { created_at?: string | null; updated_at?: string | null },
  cutoffMs: number
): boolean {
  const ts = fileObj.created_at ?? fileObj.updated_at
  if (!ts) return false
  const parsed = Date.parse(ts)
  return Number.isFinite(parsed) && parsed <= cutoffMs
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
  const unconfirmedCutoffMs = nowMs - UNCONFIRMED_ATTEMPT_GRACE_MS

  const errors: string[] = []
  let sessionsMatched = 0
  let filesDeleted = 0
  let orphanedFilesDeleted = 0
  let unconfirmedFilesDeleted = 0

  // 1. Find sessions eligible for retention purge (not yet purged)
  const { data: sessions, error: sessErr } = await serviceSupabase
    .from('screening_sessions')
    .select(
      'id, status, created_at, candidates(stage:pipeline_stages(stage_type))'
    )
    .is('audio_purged_at', null)
    .lte('created_at', shortCutoffIso)
    .limit(500)

  if (sessErr || !sessions) {
    return {
      dryRun,
      retentionDays,
      sessionsMatched: 0,
      filesDeleted: 0,
      orphanedFilesDeleted: 0,
      unconfirmedFilesDeleted: 0,
      errors: [`Could not query screening_sessions: ${sessErr?.message ?? 'empty response'}`],
    }
  }

  const eligibleSessionIds: string[] = []
  for (const row of sessions) {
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

    const pathSet = new Set<string>(
      (answers ?? []).map((a) => a.storage_path as string).filter(Boolean)
    )

    const { data: folderFiles, error: folderListErr } = await serviceSupabase.storage
      .from(SCREENING_AUDIO_BUCKET)
      .list(`sessions/${sessionId}`, { limit: 100 })

    if (folderListErr) {
      errors.push(`Could not list storage folder for session ${sessionId}: ${folderListErr.message}`)
      continue
    }

    for (const f of folderFiles ?? []) {
      if (f.name) pathSet.add(`sessions/${sessionId}/${f.name}`)
    }

    const paths = Array.from(pathSet)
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

  // 2. Inspect storage folders under `sessions/` for:
  //    (a) orphaned session folders (parent session deleted)
  //    (b) stale unconfirmed retake uploads (>24h old with no `screening_answers` row)
  const { data: sessionFolders, error: listErr } = await serviceSupabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .list('sessions', { limit: 500 })

  if (listErr) {
    errors.push(`Could not list sessions storage prefix: ${listErr.message}`)
  } else if (sessionFolders && sessionFolders.length > 0) {
    // Only pass valid UUID folder names to Postgres; ignore stray placeholders/non-UUID entries.
    const uuidFolderIds = sessionFolders
      .map((f) => f.name)
      .filter((name): name is string => isUuid(name))

    if (uuidFolderIds.length > 0) {
      const existingSet = new Set<string>()
      let lookupFailed = false

      for (const batch of chunkArray(uuidFolderIds, IN_QUERY_CHUNK_SIZE)) {
        const { data: existingRows, error: existingErr } = await serviceSupabase
          .from('screening_sessions')
          .select('id')
          .in('id', batch)

        if (existingErr || !existingRows) {
          errors.push(
            `Aborting orphan & unconfirmed cleanup: screening_sessions lookup failed (${existingErr?.message ?? 'empty response'})`
          )
          lookupFailed = true
          break
        }
        for (const r of existingRows) {
          existingSet.add(r.id as string)
        }
      }

      // Only proceed if EVERY session existence lookup succeeded cleanly!
      if (!lookupFailed) {
        const purgedInStep1 = new Set(eligibleSessionIds)
        const orphanIds = uuidFolderIds.filter((id) => !existingSet.has(id))
        const liveIds = uuidFolderIds.filter(
          (id) => existingSet.has(id) && !purgedInStep1.has(id)
        )

        // 2a. Delete orphaned session folders
        for (const orphanId of orphanIds) {
          const { data: files, error: fErr } = await serviceSupabase.storage
            .from(SCREENING_AUDIO_BUCKET)
            .list(`sessions/${orphanId}`, { limit: 100 })
          if (fErr) {
            errors.push(`Could not list orphan folder sessions/${orphanId}: ${fErr.message}`)
            continue
          }
          const orphanPaths = (files ?? [])
            .map((f) => (f.name ? `sessions/${orphanId}/${f.name}` : ''))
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

        // 2b. Delete stale unconfirmed retake uploads (>24h old) in live session folders
        if (liveIds.length > 0) {
          const confirmedPaths = new Set<string>()
          let answersLookupFailed = false

          for (const batch of chunkArray(liveIds, IN_QUERY_CHUNK_SIZE)) {
            const { data: ansRows, error: ansErr } = await serviceSupabase
              .from('screening_answers')
              .select('storage_path')
              .in('session_id', batch)

            if (ansErr || !ansRows) {
              errors.push(
                `Aborting unconfirmed retake cleanup: screening_answers lookup failed (${ansErr?.message ?? 'empty response'})`
              )
              answersLookupFailed = true
              break
            }
            for (const row of ansRows) {
              if (row.storage_path) confirmedPaths.add(row.storage_path as string)
            }
          }

          if (!answersLookupFailed) {
            for (const liveId of liveIds) {
              const { data: files, error: fErr } = await serviceSupabase.storage
                .from(SCREENING_AUDIO_BUCKET)
                .list(`sessions/${liveId}`, { limit: 100 })
              if (fErr || !files) continue

              const staleUnconfirmed = files
                .filter((f) => {
                  if (!f.name) return false
                  const fullPath = `sessions/${liveId}/${f.name}`
                  if (confirmedPaths.has(fullPath)) return false
                  return isOlderThanGrace(f, unconfirmedCutoffMs)
                })
                .map((f) => `sessions/${liveId}/${f.name}`)

              if (staleUnconfirmed.length === 0) continue

              if (!dryRun) {
                const { error: rmErr } = await serviceSupabase.storage
                  .from(SCREENING_AUDIO_BUCKET)
                  .remove(staleUnconfirmed)
                if (rmErr) {
                  errors.push(
                    `Unconfirmed retake cleanup failed for sessions/${liveId}: ${rmErr.message}`
                  )
                  continue
                }
              }
              unconfirmedFilesDeleted += staleUnconfirmed.length
            }
          }
        }
      }
    }
  }

  return {
    dryRun,
    retentionDays,
    sessionsMatched,
    filesDeleted,
    orphanedFilesDeleted,
    unconfirmedFilesDeleted,
    errors,
  }
}
