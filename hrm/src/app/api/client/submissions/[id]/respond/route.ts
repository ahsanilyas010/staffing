import { NextRequest, NextResponse } from 'next/server'
import { requireSignedIn } from '@/lib/auth/guards'
import { dbErrorStatus, isClientAnswer, isUuid } from '@/lib/clients'

// A client answers, in the client portal, about a candidate put forward to
// them. client_respond() (migration 013) decides whether this login may: it
// only finds a candidate put forward to the caller's own company.
// (Staff record an answer through /api/requisition-candidates/[id]/respond.)
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireSignedIn()
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Candidate not found.' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const status: unknown = body?.status
  if (!isClientAnswer(status)) {
    return NextResponse.json({ error: 'The answer must be approve, request an interview or pass.' }, { status: 400 })
  }

  const { error } = await supabase.rpc('client_respond', { p_submission_id: params.id, p_status: status })
  if (error) return NextResponse.json({ error: error.message }, { status: dbErrorStatus(error) })

  return NextResponse.json({ ok: true })
}
