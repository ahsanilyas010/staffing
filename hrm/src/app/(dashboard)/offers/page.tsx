import Link from 'next/link'
import DeleteDocumentsButton from '@/components/DeleteDocumentsButton'
import LoadError from '@/components/LoadError'
import NotLiveNotice from '@/components/NotLiveNotice'
import OffersClosed from '@/components/OffersClosed'
import { hasHrLevel } from '@/lib/auth/guards'
import { isLiveSite } from '@/lib/offers/liveSite'
import { currentStatus, formatPkr, OFFER_STATUS } from '@/lib/offers/offerForm'
import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { cn, formatDate } from '@/lib/utils'

export const revalidate = 0

export default async function OffersPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: hrUser } = await supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle()
  if (!hasHrLevel(hrUser?.role, 'offers')) return <OffersClosed title="Offers" reason="role" />

  const { data: offers, error } = await fetchAllRows<any>((from, to) =>
    supabase
      .from('offers')
      .select('id, candidate_id, job_title, employer_name, salary_pkr, start_date, status, sent_at, expires_at, documents_deleted_at, candidates(first_name, last_name), employees(status)')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
  )
  if (isMissingTable(error)) return <OffersClosed title="Offers" reason="not_set_up" />

  const canDelete = hasHrLevel(hrUser?.role, 'admin') && isLiveSite()

  return (
    <div className="space-y-6">
      <NotLiveNotice />
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Offers</h1>
        <p className="text-slate-500 text-sm mt-0.5">To send, change or withdraw an offer, open the candidate. An admin can delete the documents of people who declined, were withdrawn or left.</p>
      </div>
      {!offers ? <LoadError what="the offers" /> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50">
              <tr>
                {['Candidate', 'Role', 'Employer', 'Salary', 'Start date', 'Status', 'Sent', 'Documents'].map((heading) => (
                  <th key={heading} className="text-left px-4 py-3 font-semibold text-slate-600 whitespace-nowrap">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {offers.map((offer) => {
                const status = OFFER_STATUS[currentStatus(offer)]
                const name = `${offer.candidates?.first_name ?? ''} ${offer.candidates?.last_name ?? ''}`.trim() || 'Candidate'
                // One employee per offer, so PostgREST gives an object here.
                const left = offer.employees?.status === 'left'
                return (
                  <tr key={offer.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium">
                      <Link href={`/candidates/${offer.candidate_id}`} className="text-brand-600 hover:underline">
                        {name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{offer.job_title}</td>
                    <td className="px-4 py-3 text-slate-600">{offer.employer_name}</td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{formatPkr(offer.salary_pkr)}</td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{formatDate(offer.start_date)}</td>
                    <td className="px-4 py-3"><span className={cn('badge whitespace-nowrap', status.className)}>{left ? 'Left' : status.label}</span></td>
                    <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{formatDate(offer.sent_at)}</td>
                    <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                      {offer.documents_deleted_at
                        ? `Deleted ${formatDate(offer.documents_deleted_at)}`
                        : canDelete && (left || offer.status === 'declined' || offer.status === 'withdrawn')
                          ? <DeleteDocumentsButton offerId={offer.id} name={name} />
                          : null}
                    </td>
                  </tr>
                )
              })}
              {offers.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-12 text-center text-slate-500">No offers yet. Prepare one on a candidate’s page.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
