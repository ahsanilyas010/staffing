import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid, normalizeEmail } from '@/lib/clients'
import { signInLink } from '@/lib/clientLogins'

// HR gives a person at a client company a login for the client portal.
// Returns a one-time link for HR to send to that person; no email is sent.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const email = normalizeEmail(body?.email)
  if (!email) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })

  const { data: client } = await supabase.from('clients').select('id').eq('id', params.id).maybeSingle()
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

  // Checked before the sign-in service is touched: asking it for a link for a
  // login that is still waiting would cancel the link already sent to them.
  const { data: existing, error: lookupError } = await supabase
    .from('client_users').select('client_id').eq('email', email).maybeSingle()
  if (lookupError) {
    // Most likely migration 013 is not applied yet: create nothing.
    return NextResponse.json({ error: `Client logins are not available yet: ${lookupError.message}` }, { status: 503 })
  }
  const { data: staff } = await supabase.from('hr_users').select('id').eq('email', email).maybeSingle()
  if (staff) {
    return NextResponse.json({ error: 'This email belongs to a staff login. Use a different email address.' }, { status: 409 })
  }
  if (existing) {
    const error = existing.client_id === client.id
      ? 'This email already has a login for this client. Use "New sign-in link" if they need one.'
      : 'This email already has a login for another client. One login belongs to one client.'
    return NextResponse.json({ error }, { status: 409 })
  }

  // Creates the login without a password and without sending anything.
  const service = createServiceClient()
  const { data: created, error: createError } = await service.auth.admin.generateLink({ type: 'invite', email })
  if (createError || !created?.user || !created.properties?.hashed_token) {
    if (createError?.code === 'email_exists') {
      return NextResponse.json(
        { error: 'This email already has a login in this system (a staff login, for example). Use a different email address.' },
        { status: 409 }
      )
    }
    return NextResponse.json(
      { error: `Could not create the login: ${createError?.message ?? 'no answer from the sign-in service'}` },
      { status: 502 }
    )
  }

  // Written with the HR user's own rights, so the database rules apply:
  // writers only, and never a login that is also staff.
  const { data: login, error } = await supabase
    .from('client_users')
    .insert({ client_id: client.id, auth_user_id: created.user.id, email })
    .select('id, client_id, email, created_at')
    .single()

  if (error) {
    const message =
      error.code === '23505' ? 'This email already has a client login.'
      : error.code === '42501' ? 'This email belongs to a staff login. Use a different email address.'
      : error.message
    return NextResponse.json({ error: message }, { status: error.code === '23505' || error.code === '42501' ? 409 : 400 })
  }

  return NextResponse.json({ login, link: signInLink(created.properties.hashed_token, 'invite') })
}
