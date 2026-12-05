import { NextRequest, NextResponse } from 'next/server'
import { requireClientUser } from '@/lib/auth/guards'

const CLIENT_RESPONSES = ['client_approved', 'client_rejected', 'interview_requested'] as const
type ClientResponse = (typeof CLIENT_RESPONSES)[number]

function isClientResponse(value: unknown): value is ClientResponse {
  return typeof value === 'string' && (CLIENT_RESPONSES as readonly string[]).includes(value)
}

// Called from the client portal: a client responds to a candidate HR submitted.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireClientUser()
  if (!access.ok) return access.response
  const { supabase, clientIds } = access

  const body = await request.json().catch(() => null)
  const status: unknown = body?.status
  // A client may only set these three. 'placed' and 'submitted' are set by HR.
  if (!isClientResponse(status)) {
    return NextResponse.json({ error: 'status must be client_approved, client_rejected or interview_requested' }, { status: 400 })
  }

  // The submission must belong to a requisition of one of this login's own clients.
  const { data: submission } = await supabase
    .from('requisition_candidates')
    .select('id, status, requisitions!inner(client_id)')
    .eq('id', params.id)
    .maybeSingle()

  const ownerClientId = (submission as any)?.requisitions?.client_id as string | undefined
  if (!submission || !ownerClientId || !clientIds.includes(ownerClientId)) {
    return NextResponse.json({ error: 'Candidate submission not found' }, { status: 404 })
  }
  if (submission.status === 'placed') {
    return NextResponse.json({ error: 'This candidate is already placed' }, { status: 409 })
  }

  const { data: updated, error } = await supabase
    .from('requisition_candidates')
    .update({ status, responded_at: new Date().toISOString() })
    .eq('id', params.id)
    .neq('status', 'placed')
    .select('id')

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: 'Response was not saved. Refresh and try again.' }, { status: 409 })
  }

  return NextResponse.json({ ok: true })
}
