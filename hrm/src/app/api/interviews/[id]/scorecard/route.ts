import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'

export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  const { scorecard, decision, overall_score } = await request.json()

  const { error } = await supabase
    .from('interviews')
    .update({ scorecard, decision, overall_score, interviewer_id: user.id })
    .eq('id', params.id)

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  await logActivity(supabase, {
    entityType: 'interview',
    entityId: params.id,
    actor: user.id,
    action: 'scorecard_submitted',
    reason: `Decision: ${decision}`,
  })

  return NextResponse.json({ ok: true })
}
