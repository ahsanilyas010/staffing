import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import LoadError from '@/components/LoadError'

export const revalidate = 0

export default async function ReportsPage() {
  const supabase = createClient()

  // Only query live tables and columns (001–008, 010, 012).
  // Non-live metrics (bench, employees, legacy Vapi call metrics) are hidden until
  // their underlying migrations go live.
  const [
    { data: summary, error: summaryError },
    { count: recent, error: recentError },
    { data: candidatesBySource, error: candidatesBySourceError },
    { data: requisitions, error: requisitionsError },
    { data: placements, error: placementsError },
  ] = await Promise.all([
    supabase.rpc('pipeline_summary'),
    supabase
      .from('candidates')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString()),
    fetchAllRows<{ source: string | null }>((from, to) =>
      supabase.from('candidates').select('source').order('id').range(from, to)
    ),
    fetchAllRows<{ id: string; status: string; created_at: string; filled_at: string | null }>((from, to) =>
      supabase.from('requisitions').select('id, status, created_at, filled_at').order('id').range(from, to)
    ),
    fetchAllRows<{ id: string; status: string }>((from, to) =>
      supabase.from('placements').select('id, status').order('id').range(from, to)
    ),
  ])

  const totalCandidates = summary?.reduce((a: number, r: { count: number }) => a + r.count, 0) ?? 0
  const last30Days = recent ?? 0

  const sourceCounts = (candidatesBySource ?? []).reduce<Record<string, number>>((acc, c: any) => {
    const key = c.source ?? 'unknown'
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {})

  const openRequisitions = requisitions?.filter((r: any) => r.status === 'open') ?? []
  const filledRequisitions = requisitions?.filter((r: any) => r.status === 'filled' && r.filled_at) ?? []
  const activePlacements = placements?.filter((p: any) => p.status === 'active').length ?? 0

  const avgAgeingDays = openRequisitions.length
    ? Math.round(
        openRequisitions.reduce(
          (s: number, r: any) => s + (Date.now() - new Date(r.created_at).getTime()) / 86_400_000,
          0
        ) / openRequisitions.length
      )
    : 0
  const avgTimeToFillDays = filledRequisitions.length
    ? Math.round(
        filledRequisitions.reduce(
          (s: number, r: any) =>
            s + (new Date(r.filled_at).getTime() - new Date(r.created_at).getTime()) / 86_400_000,
          0
        ) / filledRequisitions.length
      )
    : 0

  // Wrong numbers are worse than none: without every part, show no figures.
  if (summaryError || recentError || candidatesBySourceError || requisitionsError || placementsError) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Reports</h1>
        <LoadError what="the reports" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Reports</h1>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total candidates', value: totalCandidates },
          { label: 'New (last 30 days)', value: last30Days },
          { label: 'Open requisitions', value: openRequisitions.length },
          { label: 'Active placements', value: activePlacements },
        ].map(({ label, value }) => (
          <div key={label} className="card p-5">
            <p className="text-sm text-slate-500">{label}</p>
            <p className="text-3xl font-bold text-slate-900 mt-1">{value}</p>
          </div>
        ))}
      </div>

      <div className="card p-6">
        <h2 className="font-semibold text-slate-900 mb-4">Pipeline Funnel</h2>
        <div className="space-y-3">
          {summary?.map((row: { stage_id: string; stage_name: string; color: string; count: number }) => {
            const pct = totalCandidates > 0 ? Math.round((row.count / totalCandidates) * 100) : 0
            return (
              <div key={row.stage_id}>
                <div className="flex justify-between text-sm mb-1">
                  <span className="text-slate-700">{row.stage_name}</span>
                  <span className="text-slate-500">{row.count} ({pct}%)</span>
                </div>
                <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-2 rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: row.color }} />
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card p-6">
          <h2 className="font-semibold text-slate-900 mb-4">Source Performance</h2>
          <dl className="space-y-2 text-sm">
            {Object.entries(sourceCounts).map(([source, count]) => (
              <div key={source} className="flex justify-between">
                <dt className="text-slate-500 capitalize">{source.replace(/_/g, ' ')}</dt>
                <dd className="font-medium">{count}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="card p-6">
          <h2 className="font-semibold text-slate-900 mb-4">Clients &amp; Requisitions</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Open requisitions</dt><dd className="font-medium">{openRequisitions.length}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Filled requisitions</dt><dd className="font-medium">{filledRequisitions.length}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Avg requisition ageing</dt><dd className="font-medium">{avgAgeingDays}d</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Avg time-to-fill</dt><dd className="font-medium">{avgTimeToFillDays}d</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Active placements</dt><dd className="font-medium">{activePlacements}</dd></div>
          </dl>
        </div>
      </div>
    </div>
  )
}
