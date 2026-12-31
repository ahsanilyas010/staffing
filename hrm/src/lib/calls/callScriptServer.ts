// Reads call scripts for the server. Without migration 019 there are none, and
// everything else works as before.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { isMissingTable } from '@/lib/supabase/missingTable'
import type { LiveScript, ScriptRow, ScriptVersionRow } from './callScripts'

export const SCRIPTS_NOT_SET_UP = 'Call scripts are not set up yet: database migration 019 has to be applied first.'

export const SCRIPT_COLUMNS = 'id, name_en, name_ur, job_id, is_active, offered_to_applicants'
export const SCRIPT_VERSION_COLUMNS =
  'id, script_id, version_number, job_description, questions, english_matters, ask_night_shift, status, created_at, approved_at, updated_at'

export async function loadScriptVersion(supabase: SupabaseClient, versionId: string): Promise<ScriptVersionRow | null> {
  const { data, error } = await supabase
    .from('call_script_versions')
    .select(SCRIPT_VERSION_COLUMNS)
    .eq('id', versionId)
    .maybeSingle()
  if (error && !isMissingTable(error)) throw new Error('Could not load the call script')
  return data as ScriptVersionRow | null
}

/** Scripts that can be used in a call now: switched on, with an approved version. */
export async function loadLiveScripts(
  supabase: SupabaseClient,
  opts: { offeredOnly?: boolean } = {}
): Promise<LiveScript[]> {
  let query = supabase
    .from('call_scripts')
    .select(SCRIPT_COLUMNS)
    .eq('company_id', ASSORTED_COMPANY_ID)
    .eq('is_active', true)
  if (opts.offeredOnly) query = query.eq('offered_to_applicants', true)
  const { data: scripts, error } = await query.order('name_en')
  if (error || !scripts) {
    if (!isMissingTable(error)) console.error('[call-scripts] Could not load the scripts', { error: error?.code })
    return []
  }
  if (scripts.length === 0) return []

  const { data: versions, error: versionsErr } = await supabase
    .from('call_script_versions')
    .select('id, script_id, version_number')
    .eq('status', 'approved')
    .in('script_id', scripts.map((s) => s.id))
  if (versionsErr || !versions) {
    console.error('[call-scripts] Could not load the versions', { error: versionsErr?.code })
    return []
  }
  return (scripts as ScriptRow[]).flatMap((script) => {
    const version = versions.find((v) => v.script_id === script.id)
    return version
      ? [{
          versionId: version.id, scriptId: script.id, nameEn: script.name_en, nameUr: script.name_ur,
          versionNumber: version.version_number,
        }]
      : []
  })
}

/** What HR needs to show which script a call used, and how its questions read. */
export interface UsedScript extends Pick<ScriptVersionRow, 'questions' | 'english_matters'> {
  scriptId: string
  name: string
  versionNumber: number
}

/**
 * For each row of a job call in `table`, the script it used. Only pass rows
 * with the role `general`: before migration 019 the column does not exist.
 */
export async function loadUsedScripts(
  supabase: SupabaseClient,
  table: 'phone_calls' | 'screening_sessions' | 'auto_call_requests',
  rowIds: string[]
): Promise<Record<string, UsedScript>> {
  if (rowIds.length === 0) return {}
  const { data: rows } = await supabase.from(table).select('id, script_version_id').in('id', rowIds)
  const versionIds = Array.from(new Set((rows ?? []).map((r) => r.script_version_id as string).filter(Boolean)))
  if (versionIds.length === 0) return {}
  const { data: versions } = await supabase
    .from('call_script_versions')
    .select('id, script_id, version_number, questions, english_matters')
    .in('id', versionIds)
  const { data: scripts } = await supabase
    .from('call_scripts')
    .select('id, name_en')
    .in('id', Array.from(new Set((versions ?? []).map((v) => v.script_id as string))))

  const used: Record<string, UsedScript> = {}
  for (const row of rows ?? []) {
    const version = versions?.find((v) => v.id === row.script_version_id)
    if (!version) continue
    used[row.id] = {
      scriptId: version.script_id,
      name: scripts?.find((s) => s.id === version.script_id)?.name_en ?? 'Job script',
      versionNumber: version.version_number,
      questions: version.questions,
      english_matters: version.english_matters,
    }
  }
  return used
}
