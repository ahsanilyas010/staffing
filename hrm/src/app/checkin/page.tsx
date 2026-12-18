import { redirect } from 'next/navigation'
import { hasHrLevel } from '@/lib/auth/guards'
import { createClient } from '@/lib/supabase/server'
import CheckinKiosk from '@/components/CheckinKiosk'

export const dynamic = 'force-dynamic'

export default async function CheckinPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: hrUser } = await supabase
    .from('hr_users')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()

  if (!hasHrLevel(hrUser?.role, 'write')) {
    redirect('/pipeline')
  }

  return <CheckinKiosk />
}
