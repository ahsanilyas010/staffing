import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import ClientPortal from '@/components/ClientPortal'
import type { ClientOverview } from '@/lib/clients'

export const revalidate = 0

export default async function ClientPortalPage() {
  const supabase = createClient()
  // getUser() verifies the token with Supabase Auth; getSession() only reads the cookie
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/client/login')

  // Everything this login may see, worked out by the database from the login
  // itself (migration 013). Null means this is not a client login.
  const { data: overview } = await supabase.rpc('client_portal_overview')
  if (overview) return <ClientPortal overview={overview as ClientOverview} />

  const { data: staff } = await supabase.from('hr_users').select('id').eq('id', user.id).maybeSingle()
  // A login with no role at all: sign it out with the usual explanation.
  if (!staff) redirect('/auth/signout?error=not_authorized')

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="max-w-sm w-full bg-white rounded-2xl shadow-sm border border-slate-200 p-8 text-center">
        <h1 className="text-xl font-bold text-slate-900">Client Portal</h1>
        <p className="text-slate-500 text-sm mt-2">
          You are signed in as Assorted staff. This page is what a client sees with their own login.
        </p>
        <a href="/clients" className="btn-primary mt-6 inline-flex">Go to Clients</a>
      </div>
    </div>
  )
}
