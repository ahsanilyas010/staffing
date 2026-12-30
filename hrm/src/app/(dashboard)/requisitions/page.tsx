import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import RequisitionsList from '@/components/RequisitionsList'
import { canWrite } from '@/lib/clientRequirements'
import { isUuid } from '@/lib/clients'
import type { HrUserRole } from '@/lib/supabase/types'

export const revalidate = 0

export default async function RequisitionsPage(props: { searchParams: Promise<{ client?: string }> }) {
  const searchParams = await props.searchParams
  const supabase = createClient()

  let query = supabase
    .from('requisitions')
    .select(
      'id, title, headcount, status, created_at, requirement_id, clients(id, name), ' +
      'requisition_candidates(id, status, candidates(id, first_name, last_name, preferred_role, experience_years)), ' +
      'placements(status)'
    )
    .order('created_at', { ascending: false })

  if (isUuid(searchParams.client)) query = query.eq('client_id', searchParams.client)

  const [{ data: requisitions, error }, { data: clients }, { data: role }, { data: answers }] = await Promise.all([
    query,
    supabase.from('clients').select('id, name').order('name'),
    supabase.rpc('hr_role'),
    // Who gave each answer (the client in the portal, or a member of staff)
    // comes with migration 013. Asked for on its own so that this page still
    // loads before 013 is applied: the query then fails and nothing is shown.
    supabase.from('requisition_candidates').select('id, responded_by').not('responded_by', 'is', null),
  ])
  const answeredBy = Object.fromEntries((answers ?? []).map((a) => [a.id as string, a.responded_by as string]))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Requisitions</h1>
        <p className="text-slate-500 text-sm mt-0.5">
          What each client has asked for, the candidates put forward, and the client&apos;s answer
        </p>
      </div>
      {isUuid(searchParams.client) && (
        <p className="text-sm text-slate-600">
          Showing only {clients?.find((c) => c.id === searchParams.client)?.name ?? 'one client'}.{' '}
          <Link href="/requisitions" className="text-brand-600 hover:underline">Show all requisitions</Link>
        </p>
      )}
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">
          Could not load requisitions: {error.message}
        </p>
      )}
      <RequisitionsList
        requisitions={(requisitions ?? []) as any}
        clients={clients ?? []}
        answeredBy={answeredBy}
        defaultClientId={isUuid(searchParams.client) ? searchParams.client : ''}
        editable={canWrite((role as HrUserRole | null) ?? null)}
      />
    </div>
  )
}
