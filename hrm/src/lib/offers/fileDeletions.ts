// Deletes the files that the database has queued in storage_deletions
// (migration 018). A trigger adds a file there when its offer or document is
// deleted, also when that happens because the candidate was deleted, and when
// a file is replaced. The daily run retries whatever could not be deleted.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingTable } from '@/lib/supabase/missingTable'

const BATCH = 500
const MAX_BATCHES = 20

export interface FileDeletionResult {
  deleted: number
  /** False when something is still waiting. */
  complete: boolean
}

export async function deleteQueuedFiles(serviceSupabase: SupabaseClient): Promise<FileDeletionResult> {
  let deleted = 0
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { data: queued, error } = await serviceSupabase
      .from('storage_deletions')
      .select('id, bucket, path')
      .order('id')
      .limit(BATCH)
    if (error) {
      if (isMissingTable(error)) return { deleted, complete: true }
      console.error('[files] Could not read the files to delete', { code: error.code })
      return { deleted, complete: false }
    }
    if (!queued?.length) return { deleted, complete: true }

    let failed = false
    for (const bucket of new Set(queued.map((row) => row.bucket as string))) {
      const rows = queued.filter((row) => row.bucket === bucket)
      // A file that is already gone is not an error.
      const { error: removeErr } = await serviceSupabase.storage.from(bucket).remove(rows.map((row) => row.path as string))
      const { error: doneErr } = removeErr
        ? { error: removeErr }
        : await serviceSupabase.from('storage_deletions').delete().in('id', rows.map((row) => row.id))
      if (doneErr) failed = true
      else deleted += rows.length
    }
    if (failed) {
      console.error('[files] Some files could not be deleted and stay queued')
      return { deleted, complete: false }
    }
  }
  return { deleted, complete: false }
}
