import Link from 'next/link'
import LoadError from '@/components/LoadError'
import NotLiveNotice from '@/components/NotLiveNotice'
import OffersClosed from '@/components/OffersClosed'
import { hasHrLevel } from '@/lib/auth/guards'
import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { cn, formatDate } from '@/lib/utils'

export const revalidate = 0

function describe(row: any): { label: string; className: string } {
  if (row.status === 'hired') return { label: 'Hired', className: 'bg-emerald-50 text-emerald-700' }
  if (row.status === 'cancelled') return { label: 'Offer withdrawn', className: 'bg-slate-100 text-slate-600' }
  if (row.items.some((i: any) => i.status === 'submitted')) return { label: 'Check documents', className: 'bg-amber-50 text-amber-700' }
  if (row.items.every((i: any) => !i.required || i.status === 'approved')) {
    return { label: 'Ready to hire', className: 'bg-brand-50 text-brand-700' }
  }
  return { label: 'Waiting for candidate', className: 'bg-slate-100 text-slate-600' }
}

export default async function OnboardingPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: hrUser } = await supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle()
  if (!hasHrLevel(hrUser?.role, 'offers')) return <OffersClosed title="Onboarding" reason="role" />

  const { data: cases, error } = await fetchAllRows<any>((from, to) =>
    supabase
      .from('onboarding_cases')
      .select('id, status, created_at, candidates(first_name, last_name), offer:offers(job_title, start_date), items:onboarding_items(required, status)')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
  )
  if (isMissingTable(error)) return <OffersClosed title="Onboarding" reason="not_set_up" />

  return (
    <div className="space-y-6">
      <NotLiveNotice />
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Onboarding</h1>
        <p className="text-slate-500 text-sm mt-0.5">Everyone who accepted an offer. Open one to check the documents and confirm the hire.</p>
      </div>
      {!cases ? <LoadError what="the onboarding list" /> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50">
              <tr>
                {['Candidate', 'Role', 'Start date', 'Approved', 'Status'].map((heading) => (
                  <th key={heading} className="text-left px-4 py-3 font-semibold text-slate-600 whitespace-nowrap">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cases.map((row) => {
                const required = row.items.filter((i: any) => i.required)
                const status = describe(row)
                return (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium">
                      <Link href={`/onboarding/${row.id}`} className="text-brand-600 hover:underline">
                        {`${row.candidates?.first_name ?? ''} ${row.candidates?.last_name ?? ''}`.trim() || 'Candidate'}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{row.offer?.job_title}</td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{formatDate(row.offer?.start_date)}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {required.filter((i: any) => i.status === 'approved').length} of {required.length}
                    </td>
                    <td className="px-4 py-3"><span className={cn('badge whitespace-nowrap', status.className)}>{status.label}</span></td>
                  </tr>
                )
              })}
              {cases.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-12 text-center text-slate-500">Nobody has accepted an offer yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
