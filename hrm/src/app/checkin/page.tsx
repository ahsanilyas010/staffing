import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import CheckinKiosk from '@/components/CheckinKiosk'

export const dynamic = 'force-dynamic'

const WRITE_ROLES = new Set(['admin', 'recruiter', 'hiring_manager'])

export default async function CheckinPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: hrUser } = await supabase
    .from('hr_users')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()

  if (!hrUser || !WRITE_ROLES.has(hrUser.role)) {
    redirect('/pipeline')
  }

  return <CheckinKiosk />
}
