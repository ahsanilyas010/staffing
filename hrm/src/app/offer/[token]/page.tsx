import type { Metadata } from 'next'
import InvalidLink from '@/components/InvalidLink'
import OfferResponse from '@/components/OfferResponse'
import { isLiveSite } from '@/lib/offers/liveSite'
import { formatPkr } from '@/lib/offers/offerForm'
import { loadOfferByToken } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { formatDate } from '@/lib/utils'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Your job offer - Assorted Staffing',
  robots: { index: false, follow: false },
  // The address holds the candidate's private token.
  referrer: 'no-referrer',
}

// Only reads. Nothing changes until the candidate presses a button.
export default async function OfferPage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const offer = isLiveSite() ? await loadOfferByToken(createServiceClient(), token) : null
  return (
    <main className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-xl mx-auto bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8">
        <p className="text-sm font-bold text-brand-600">Assorted Staffing</p>
        <h1 className="text-xl font-bold text-slate-900 mt-1">Your job offer</h1>
        {!offer ? <InvalidLink /> : (
          <OfferResponse token={token}>
            <dl className="divide-y divide-slate-100 border-y border-slate-100 text-sm">
              {[
                ['Role', offer.job_title],
                ['Employer', offer.employer_name],
                ['Location', offer.location],
                ['Monthly salary', formatPkr(offer.salary_pkr)],
                ['Start date', formatDate(offer.start_date)],
                ['Probation', `${offer.probation_days} days`],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-slate-600">{label}</dt>
                  <dd className="font-medium text-slate-900 text-right">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm text-slate-600">
              Please answer before{' '}
              {new Date(offer.expires_at).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' })}, Pakistan time.
            </p>
          </OfferResponse>
        )}
      </div>
    </main>
  )
}
