import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { hasHrLevel } from '@/lib/auth/guards'
import Sidebar from '@/components/Sidebar'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = createClient()
  // getUser() verifies the token with Supabase Auth; getSession() only reads the cookie
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: hrUser } = await supabase
    .from('hr_users')
    .select('*')
    .eq('id', user.id)
    .maybeSingle()

  // Logged in but not on the HR team: no dashboard access. /client shows a
  // client login its portal and signs any other login out with an explanation.
  if (!hrUser) redirect('/client')

  // Badge on "Client Requirements": leads nobody has picked up yet
  const [{ count: newRequirements }, showOffers, showScripts] = await Promise.all([
    supabase.from('client_requirements').select('id', { count: 'exact', head: true }).eq('status', 'new'),
    // An error means that migration 018 is not applied. Not a `head` request:
    // that one gets no error for a missing table.
    hasHrLevel(hrUser.role, 'offers') &&
      supabase.from('offers').select('id').limit(1).then(({ error }) => !error),
    // The same for migration 019.
    supabase.from('call_scripts').select('id').limit(1).then(({ error }) => !error),
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar user={hrUser} badges={{ '/requirements': newRequirements ?? 0 }} showOffers={showOffers} showScripts={showScripts} />
      <main className="flex-1 min-w-0 p-6 lg:p-8">{children}</main>
    </div>
  )
}
