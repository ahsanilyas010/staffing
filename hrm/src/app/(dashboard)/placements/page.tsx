import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import PlacementsList from '@/components/PlacementsList'
import { canWrite } from '@/lib/clientRequirements'
import type { HrUserRole } from '@/lib/supabase/types'

export const revalidate = 0

const WHO_AND_WHERE = 'candidates(first_name, last_name), requisitions(title, clients(name))'

export default async function PlacementsPage() {
  const supabase = createClient()

  const [ready, placed, { data: role }] = await Promise.all([
    fetchAllRows((from, to) =>
      supabase
        .from('requisition_candidates')
        .select(`id, ${WHO_AND_WHERE}`)
        .eq('status', 'client_approved')
        .order('responded_at', { ascending: true })
        .order('id')
        .range(from, to)
    ),
    fetchAllRows<{ status: string }>((from, to) =>
      supabase
        .from('placements')
        .select(`id, start_date, end_date, status, bill_rate_pkr, pay_rate_pkr, guarantee_until, ${WHO_AND_WHERE}`)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    supabase.rpc('hr_role'),
  ])
  const loadError = ready.error ?? placed.error
  const active = (placed.data ?? []).filter((p) => p.status === 'active').length

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Placements</h1>
        <p className="text-slate-500 text-sm mt-0.5">
          {active} active · {placed.data?.length ?? 0} in total
        </p>
      </div>
      {loadError && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">
          Could not load placements: {loadError.message}
        </p>
      )}
      <PlacementsList
        readyToPlace={(ready.data ?? []) as any}
        placements={(placed.data ?? []) as any}
        editable={canWrite((role as HrUserRole | null) ?? null)}
      />
    </div>
  )
}
