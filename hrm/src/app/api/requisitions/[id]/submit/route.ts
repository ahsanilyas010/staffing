import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  const { candidate_ids } = await request.json() as { candidate_ids: { id: string; similarity?: number }[] }

  const rows = candidate_ids.map((c) => ({
    requisition_id: params.id,
    candidate_id: c.id,
    similarity: c.similarity ?? null,
  }))

  const { error } = await supabase.from('requisition_candidates').upsert(rows, { onConflict: 'requisition_id,candidate_id' })

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  await logActivity(supabase, {
    entityType: 'requisition',
    entityId: params.id,
    actor: user.id,
    action: 'shortlist_submitted_to_client',
    reason: `${rows.length} candidates submitted`,
  })

  return NextResponse.json({ ok: true, submitted: rows.length })
}
