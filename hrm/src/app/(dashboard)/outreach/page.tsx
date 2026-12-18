import { createClient } from '@/lib/supabase/server'
import {
  ASSORTED_COMPANY_ID,
  loadCompanyConfig,
} from '@/lib/company/defaultCompany'
import {
  summarizeUsageEvents,
  type UsageEventRow,
} from '@/lib/metering/usageLedger'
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
      />
    )
  }

  const [company, { data: rawTasks }, { data: rawUsage }] = await Promise.all([
    loadCompanyConfig(supabase, ASSORTED_COMPANY_ID),
    supabase
      .from('hr_outreach_tasks')
      .select(
        'id, candidate_id, task_type, title, instructions, draft_message, action_url, status, created_at, completed_at, candidates(id, first_name, last_name, phone, email)'
      )
      .eq('company_id', ASSORTED_COMPANY_ID)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('usage_events')
      .select(
        'id, company_id, event_type, reference_key, quantity, unit_cost_usd, total_cost_usd, price_currency, unit_price, total_price, fx_rate_usd_to_price, provider, model_or_channel, reference_type, reference_id, created_at'
      )
      .eq('company_id', ASSORTED_COMPANY_ID)
      .gte('created_at', monthStartIso)
      .lt('created_at', monthEndIso)
      .order('created_at', { ascending: false })
      .limit(5000),
  ])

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
    }
  })

  return (
    <OutreachDashboard
      migrationMissing={false}
      hrRole={hrRole}
      company={company}
      initialTasks={tasks}
      initialMonth={currentMonth}
      initialUsageSummary={summarizeUsageEvents((rawUsage ?? []) as UsageEventRow[])}
    />
  )
}
