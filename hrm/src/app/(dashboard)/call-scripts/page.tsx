import CallScriptsBoard from '@/components/CallScriptsBoard'
import LoadError from '@/components/LoadError'
import { hasHrLevel } from '@/lib/auth/guards'
import type { ScriptRow, ScriptVersionRow } from '@/lib/calls/callScripts'
import { SCRIPT_COLUMNS, SCRIPT_VERSION_COLUMNS, SCRIPTS_NOT_SET_UP } from '@/lib/calls/callScriptServer'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { createClient } from '@/lib/supabase/server'

export const revalidate = 0

export default async function CallScriptsPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const [{ data: hrUser }, scripts, versions, { data: jobs }] = await Promise.all([
    supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle(),
    supabase.from('call_scripts').select(SCRIPT_COLUMNS).eq('company_id', ASSORTED_COMPANY_ID).order('name_en'),
    fetchAllRows<ScriptVersionRow>((from, to) =>
      supabase
        .from('call_script_versions')
        .select(SCRIPT_VERSION_COLUMNS)
        .order('version_number', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    supabase.from('jobs').select('id, title').order('title'),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Call Scripts</h1>
        <p className="mt-0.5 max-w-2xl text-sm text-slate-500">
          The questions that the AI asks on the phone for each job. Sales and customer support are built in and are not on this list.
        </p>
      </div>
      {isMissingTable(scripts.error) ? (
        <p className="card p-5 text-sm text-slate-700">{SCRIPTS_NOT_SET_UP}</p>
      ) : !scripts.data || !versions.data ? (
        <LoadError what="the call scripts" />
      ) : (
        <CallScriptsBoard
          scripts={scripts.data as ScriptRow[]}
          versions={versions.data}
          jobs={(jobs ?? []) as { id: string; title: string }[]}
          canEdit={hasHrLevel(hrUser?.role, 'scripts')}
          isAdmin={hasHrLevel(hrUser?.role, 'admin')}
        />
      )}
    </div>
  )
}
