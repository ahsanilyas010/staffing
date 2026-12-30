import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { dbErrorStatus, isUuid } from '@/lib/clients'

// Turns a client requirement into a client with one open requisition.
// The work is done by public.convert_requirement() (migration 012) in one
// transaction, so a failure part-way leaves nothing behind.
//
// Body (optional): { client_id } to add the requirement to a client that
// already exists. Without it, a client with the same name is NOT reused
// silently: the answer is 409 with that client, and the screen asks first.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Requirement not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const clientId: unknown = body?.client_id ?? null
  if (clientId !== null && !isUuid(clientId)) {
    return NextResponse.json({ error: 'client_id is not valid' }, { status: 400 })
  }

  const { data, error } = await supabase.rpc('convert_requirement', {
    p_requirement_id: params.id,
    p_client_id: clientId,
  })

  if (error) return NextResponse.json({ error: error.message }, { status: dbErrorStatus(error) })

  const result = data as
    | { status: 'converted'; client_id: string; requisition_id: string }
    | { status: 'client_exists'; client_id: string; client_name: string }
    | { status: 'already_converted'; client_id: string }

  if (result.status === 'client_exists') {
    return NextResponse.json(
      { error: 'A client with this name already exists', existing_client: { id: result.client_id, name: result.client_name } },
      { status: 409 }
    )
  }

  // 'already_converted' (a second click, or two people at once) is a success:
  // the requirement is a client either way.
  return NextResponse.json({ client_id: result.client_id, status: result.status })
}
