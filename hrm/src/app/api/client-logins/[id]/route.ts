import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/clients'

// HR takes a client portal login away. The login is deleted in the sign-in
// service, and the database removes its client_users row with it, so the
// person loses access at once, even while still signed in.
export async function DELETE(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Login not found' }, { status: 404 })

  const { data: login } = await supabase.from('client_users').select('auth_user_id').eq('id', params.id).maybeSingle()
  if (!login) return NextResponse.json({ error: 'Login not found' }, { status: 404 })

  // The database already refuses to make a staff login a client login. This
  // makes sure a staff account can never be deleted from this screen.
  const { data: staff } = await supabase.from('hr_users').select('id').eq('id', login.auth_user_id).maybeSingle()
  if (staff) {
    return NextResponse.json({ error: 'This login is also a staff login and cannot be removed here.' }, { status: 409 })
  }

  const { error } = await createServiceClient().auth.admin.deleteUser(login.auth_user_id)
  if (error) {
    return NextResponse.json({ error: `Could not remove the login: ${error.message}` }, { status: 502 })
  }

  return NextResponse.json({ ok: true })
}
