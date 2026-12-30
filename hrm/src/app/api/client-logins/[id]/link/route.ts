import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/clients'
import { signInLink, type SignInLinkType } from '@/lib/clientLogins'

// A fresh one-time link for a client login that exists: the first link ran
// out before it was used, or the person forgot their password. Asking for a
// new link cancels the one before it.
export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Login not found' }, { status: 404 })

  const { data: login } = await supabase.from('client_users').select('auth_user_id').eq('id', params.id).maybeSingle()
  if (!login) return NextResponse.json({ error: 'Login not found' }, { status: 404 })

  // Looked up by id, so the link is always for this login and nobody else's.
  const service = createServiceClient()
  const { data: found, error: findError } = await service.auth.admin.getUserById(login.auth_user_id)
  const user = found?.user
  if (findError || !user?.email) {
    return NextResponse.json(
      { error: `Could not find this login: ${findError?.message ?? 'it has no email address'}` },
      { status: 502 }
    )
  }

  const type: SignInLinkType = user.email_confirmed_at ? 'recovery' : 'invite'
  const { data: created, error } = await service.auth.admin.generateLink({ type, email: user.email })
  if (error || created?.user?.id !== user.id || !created.properties?.hashed_token) {
    return NextResponse.json(
      { error: `Could not make a new link: ${error?.message ?? 'no answer from the sign-in service'}` },
      { status: 502 }
    )
  }

  return NextResponse.json({ link: signInLink(created.properties.hashed_token, type) })
}
