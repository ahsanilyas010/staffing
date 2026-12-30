import OptOutConfirm from '@/components/OptOutConfirm'

export const dynamic = 'force-dynamic'

export default async function OptOutPage(props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-12">
      <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-sm p-8">
        <OptOutConfirm token={params.token} />
      </div>
    </main>
  )
}
