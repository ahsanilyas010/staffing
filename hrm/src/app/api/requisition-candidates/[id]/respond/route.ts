import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { isClientAnswer, isUuid } from '@/lib/clients'

// HR records the client's answer about a candidate they put forward, for a
// client who answered by phone or email. Clients answering in the portal go
// through /api/client/submissions/[id]/respond. Once migration 013 is
// applied, the database also records which login gave the answer.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Candidate submission not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const status: unknown = body?.status
  // 'placed' is set by placing the candidate, 'submitted' by putting them forward.
  if (!isClientAnswer(status)) {
    return NextResponse.json({ error: 'status must be client_approved, client_rejected or interview_requested' }, { status: 400 })
  }

  // The status filter keeps a placed candidate placed.
  const { data: updated, error } = await supabase
    .from('requisition_candidates')
    .update({ status, responded_at: new Date().toISOString() })
    .eq('id', params.id)
    .neq('status', 'placed')
    .select('id')

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!updated?.length) {
    const { data: current } = await supabase
      .from('requisition_candidates')
      .select('status')
      .eq('id', params.id)
      .maybeSingle()
    if (!current) return NextResponse.json({ error: 'Candidate submission not found' }, { status: 404 })
    return NextResponse.json({ error: 'This candidate is already placed' }, { status: 409 })
  }

  return NextResponse.json({ ok: true })
}
