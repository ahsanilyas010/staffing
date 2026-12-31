import type { Metadata } from 'next'
import ConfirmCallForm from '@/components/ConfirmCallForm'
import { loadConfirmPage } from '@/lib/calls/autoCalls'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Your phone screening - Assorted Staffing',
  robots: { index: false, follow: false },
  // The address holds the applicant's private token.
  referrer: 'no-referrer',
}

// Only reads. Nothing changes until the applicant presses the button.
export default async function ConfirmCallPage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const applicant = await loadConfirmPage(createServiceClient(), token)
  return (
    <main className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-lg mx-auto bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8">
        <p className="text-sm font-bold text-brand-600">Assorted Staffing</p>
        <h1 className="text-xl font-bold text-slate-900 mt-1">Your phone screening</h1>
        <p dir="rtl" lang="ur" className="text-slate-700 mt-1">آپ کی فون اسکریننگ</p>
        {applicant ? (
          <ConfirmCallForm token={token} firstName={applicant.firstName} lastDigits={applicant.lastDigits} jobs={applicant.jobs} />
        ) : (
          <div className="mt-6 space-y-3 text-slate-700">
            <p>This link is no longer valid. If you still want a screening, please contact our HR team.</p>
            <p dir="rtl" lang="ur">یہ لنک اب کارآمد نہیں ہے۔ اگر آپ اب بھی اسکریننگ چاہتے ہیں تو ہماری ایچ آر ٹیم سے رابطہ کریں۔</p>
          </div>
        )}
      </div>
    </main>
  )
}
