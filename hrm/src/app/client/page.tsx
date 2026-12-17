import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

export default async function ClientRootPage() {
  const supabase = createClient()
  const {
    data: { session },
  } = await supabase.auth.getSession()

  if (!session) redirect('/client/login')

  const { data: clientUser } = await supabase
    .from('client_users')
    .select('clients(slug)')
    .eq('auth_user_id', session.user.id)
    .maybeSingle()

  const slug = (clientUser as any)?.clients?.slug
  if (slug) redirect(`/client/${slug}`)

  // Signed in, but not a client portal login. Sending this person back to
  // /client/login would loop, because the middleware sends signed-in users
  // from there straight back here.
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="max-w-sm w-full bg-white rounded-2xl shadow-sm border border-slate-200 p-8 text-center">
        <h1 className="text-xl font-bold text-slate-900">Client Portal</h1>
        <p className="text-slate-500 text-sm mt-2">
          This login has no client portal access. If you are Assorted staff, the HR dashboard is the place to go.
        </p>
        <a href="/pipeline" className="btn-primary mt-6 inline-flex">Go to the HR dashboard</a>
      </div>
    </div>
  )
}
