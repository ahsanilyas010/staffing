import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'
import { isUuid } from '@/lib/clients'

const MAX_PER_REQUEST = 50

// HR puts candidates forward for a client's requisition.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Requisition not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const list: unknown = body?.candidate_ids
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PER_REQUEST) {
    return NextResponse.json({ error: `Choose 1 to ${MAX_PER_REQUEST} candidates.` }, { status: 400 })
  }

  // Each entry is { id, similarity? }. similarity only comes from bench search.
  const rows: { requisition_id: string; candidate_id: string; similarity: number | null }[] = []
  for (const entry of list) {
    const id = (entry as { id?: unknown })?.id
    const similarity = (entry as { similarity?: unknown })?.similarity
    if (!isUuid(id)) return NextResponse.json({ error: 'A candidate id is not valid.' }, { status: 400 })
    rows.push({
      requisition_id: params.id,
      candidate_id: id,
      similarity: typeof similarity === 'number' && Number.isFinite(similarity) ? similarity : null,
    })
  }

  const { data: requisition } = await supabase
    .from('requisitions')
    .select('id, status')
    .eq('id', params.id)
    .maybeSingle()
  if (!requisition) return NextResponse.json({ error: 'Requisition not found' }, { status: 404 })
  if (requisition.status !== 'open') {
    return NextResponse.json({ error: `This requisition is ${requisition.status.replace('_', ' ')}. Reopen it first.` }, { status: 409 })
  }

  // Someone already put forward keeps their row and the client's answer on it.
  const { data: added, error } = await supabase
    .from('requisition_candidates')
    .upsert(rows, { onConflict: 'requisition_id,candidate_id', ignoreDuplicates: true })
    .select('id')

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  await logActivity(supabase, {
    entityType: 'requisition',
    entityId: params.id,
    actor: user.id,
    action: 'shortlist_submitted_to_client',
    reason: `${added?.length ?? 0} candidates submitted`,
  })

  return NextResponse.json({ ok: true, submitted: added?.length ?? 0, already_there: rows.length - (added?.length ?? 0) })
}
