import type { Metadata } from 'next'
import InvalidLink from '@/components/InvalidLink'
import OnboardingChecklist from '@/components/OnboardingChecklist'
import { isLiveSite } from '@/lib/offers/liveSite'
import { loadCaseByToken } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { formatDate } from '@/lib/utils'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Your joining documents - Assorted Staffing',
  robots: { index: false, follow: false },
  // The address holds the candidate's private token.
  referrer: 'no-referrer',
}

export default async function OnboardPage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const found = isLiveSite() ? await loadCaseByToken(createServiceClient(), token) : null
  return (
    <main className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-xl mx-auto bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8">
        <p className="text-sm font-bold text-brand-600">Assorted Staffing</p>
        <h1 className="text-xl font-bold text-slate-900 mt-1">Your joining documents</h1>
        {!found ? <InvalidLink /> : (
          <>
            <p className="mt-2 text-slate-700">
              For your job as {found.offer.job_title} at {found.offer.employer_name}. This link works until {formatDate(found.expires_at)}.
            </p>
            <OnboardingChecklist token={token} items={found.items} letterSha256={found.offer.pdf_sha256} />
          </>
        )}
      </div>
    </main>
  )
}
