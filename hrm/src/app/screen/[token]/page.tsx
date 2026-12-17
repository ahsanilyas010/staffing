import VoiceScreeningFlow from '@/components/VoiceScreeningFlow'

export const dynamic = 'force-dynamic'

export default function VoiceScreenPage({ params }: { params: { token: string } }) {
  return (
    <main className="min-h-screen bg-slate-50 py-6 sm:py-10 px-3 sm:px-4">
      <div className="max-w-2xl mx-auto">
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 sm:p-8">
          <VoiceScreeningFlow token={params.token} />
        </div>
      </div>
    </main>
  )
}
