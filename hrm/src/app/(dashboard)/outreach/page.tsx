import { createClient } from '@/lib/supabase/server'
import {
  ASSORTED_COMPANY_ID,
  loadCompanyConfig,
  loadCompanyConfigStrict,
} from '@/lib/company/defaultCompany'
import { loadUsageEvents, summarizeUsageEvents } from '@/lib/metering/usageLedger'
import { isOptedOutContact, loadOptedOutContacts } from '@/lib/outreach/optOut'
import { isProduction, missingAutoCallSettings } from '@/lib/calls/autoCallChecks'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { AUTO_CALL_REQUEST_COLUMNS, type AutoCallRequestItem, type AutoCallsState } from '@/lib/calls/autoCallLabels'
import { loadUsedScripts } from '@/lib/calls/callScriptServer'
import LoadError from '@/components/LoadError'
import OutreachDashboard, { type OutreachTaskItem } from '@/components/OutreachDashboard'

export const revalidate = 0

export default async function OutreachPage() {
  const supabase = createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { data: hrUser } = user
    ? await supabase.from('hr_users').select('role').eq('id', user.id).maybeSingle()
    : { data: null }

  const hrRole = (hrUser?.role as string | undefined) ?? 'viewer'

  // Probe companies table to detect whether migration 015 is applied yet
  const { error: probeErr } = await supabase
    .from('companies')
    .select('id')
    .eq('id', ASSORTED_COMPANY_ID)
    .maybeSingle()

  const migrationMissing =
    Boolean(probeErr) && (probeErr?.code === '42P01' || probeErr?.code === 'PGRST205')

  const now = new Date()
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const monthStartIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const monthEndIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()

  if (migrationMissing) {
    const fallbackConfig = await loadCompanyConfig(supabase, ASSORTED_COMPANY_ID)
    return (
      <OutreachDashboard
        migrationMissing
        hrRole={hrRole}
        company={fallbackConfig}
        initialTasks={[]}
        initialMonth={currentMonth}
        initialUsageSummary={summarizeUsageEvents([])}
        initialUsageFailed={false}
        autoCalls={null}
      />
    )
  }

  const [company, optedOut, { data: rawTasks, error: tasksError }, { data: usageRows }, strict, requests] = await Promise.all([
    loadCompanyConfig(supabase, ASSORTED_COMPANY_ID),
    loadOptedOutContacts(supabase),
    supabase
      .from('hr_outreach_tasks')
      .select(
        'id, candidate_id, task_type, title, instructions, draft_message, action_url, status, created_at, completed_at, candidates(id, first_name, last_name, phone, phone_e164, email)'
      )
      .eq('company_id', ASSORTED_COMPANY_ID)
      .order('created_at', { ascending: false })
      .limit(100),
    loadUsageEvents(supabase, {
      companyId: ASSORTED_COMPANY_ID,
      startIso: monthStartIso,
      endIso: monthEndIso,
    }),
    loadCompanyConfigStrict(supabase, ASSORTED_COMPANY_ID),
    supabase
      .from('auto_call_requests')
      .select(AUTO_CALL_REQUEST_COLUMNS)
      .eq('company_id', ASSORTED_COMPANY_ID)
      .order('created_at', { ascending: false })
      .limit(100),
  ])

  const requestRows = (requests.data ?? []) as unknown as AutoCallRequestItem[]
  const usedScripts = await loadUsedScripts(
    supabase,
    'auto_call_requests',
    requestRows.filter((r) => r.role_track === 'general').map((r) => r.id)
  )

  const autoCalls: AutoCallsState = {
    unavailable: isMissingTable(requests.error)
      ? 'Automatic calls are not ready yet: database migration 017 has to be applied first.'
      : requests.error || !strict
        ? 'The automatic call settings did not load. Reload the page.'
        : null,
    enabled: strict?.autoCalls.enabled ?? false,
    since: strict?.autoCalls.since ?? null,
    dailyCap: strict?.autoCalls.dailyCap ?? 0,
    missing: strict ? missingAutoCallSettings(strict.channelSettings) : [],
    isLiveSite: isProduction(),
    requests: requestRows.map((r) => {
      const used = usedScripts[r.id]
      return used ? { ...r, script_label: `${used.name}, version ${used.versionNumber}` } : r
    }),
  }

  const tasks: OutreachTaskItem[] = (rawTasks ?? []).map((t) => {
    const cand = Array.isArray(t.candidates) ? t.candidates[0] : t.candidates
    return {
      id: t.id as string,
      candidate_id: t.candidate_id as string,
      task_type: t.task_type as string,
      title: t.title as string,
      instructions: (t.instructions as string | null) ?? null,
      draft_message: t.draft_message as string,
      action_url: (t.action_url as string | null) ?? null,
      status: t.status as 'open' | 'done' | 'dismissed',
      created_at: t.created_at as string,
      completed_at: (t.completed_at as string | null) ?? null,
      candidate: cand
        ? {
            id: cand.id as string,
            first_name: cand.first_name as string,
            last_name: cand.last_name as string,
            phone: (cand.phone as string | null) ?? null,
            email: (cand.email as string | null) ?? null,
          }
        : null,
      contact: !optedOut
        ? 'unverified'
        : cand && isOptedOutContact(optedOut, cand)
          ? 'opted_out'
          : 'allowed',
    }
  })

  return (
    <div className="space-y-6">
      {tasksError && <LoadError what="the outreach tasks" />}
      <OutreachDashboard
        migrationMissing={false}
        hrRole={hrRole}
        company={company}
        initialTasks={tasks}
        initialMonth={currentMonth}
        initialUsageSummary={summarizeUsageEvents(usageRows ?? [])}
        initialUsageFailed={!usageRows}
        autoCalls={autoCalls}
      />
    </div>
  )
}
