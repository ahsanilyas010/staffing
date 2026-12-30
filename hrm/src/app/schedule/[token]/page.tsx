import type { Metadata } from 'next'
import ScheduleForm from '@/components/ScheduleForm'

export const metadata: Metadata = {
  title: 'Book your interview - Assorted Staffing',
  robots: { index: false, follow: false },
  // The address holds the candidate's private token.
  referrer: 'no-referrer',
}

export default async function SchedulePage(props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  return (
    <main className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-lg mx-auto bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8">
        <p className="text-sm font-bold text-brand-600">Assorted Staffing</p>
        <h1 className="text-xl font-bold text-slate-900 mt-1">Your interview</h1>
        <p className="text-slate-500 text-sm mt-1">Choose a time that suits you. All times are Pakistan time.</p>
        <p dir="rtl" lang="ur" className="text-slate-500 text-sm mt-1">اپنی سہولت کا وقت منتخب کریں۔ تمام اوقات پاکستان کے مطابق ہیں۔</p>
        <div className="mt-6">
          <ScheduleForm token={params.token} />
        </div>
      </div>
    </main>
  )
}
