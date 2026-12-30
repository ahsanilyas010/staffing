import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'
import { isIsoDate, isUuid } from '@/lib/clients'

const ENDINGS = ['ended', 'terminated'] as const

// HR ends an active placement: the person finished, left, or was placed by
// mistake. Placements are never deleted, so this is the way to undo one.
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Placement not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const status: unknown = body?.status
  const endDate: unknown = body?.end_date
  if (typeof status !== 'string' || !(ENDINGS as readonly string[]).includes(status)) {
    return NextResponse.json({ error: 'status must be ended or terminated' }, { status: 400 })
  }
  if (!isIsoDate(endDate)) return NextResponse.json({ error: 'Choose the end date.' }, { status: 400 })

  const { data, error } = await supabase
    .from('placements')
    .update({ status, end_date: endDate })
    .eq('id', params.id)
    .eq('status', 'active')
    .select('id')

  if (error) {
    // 23514: the table's own check, end date before start date.
    const message = error.code === '23514' ? 'The end date cannot be before the start date.' : error.message
    return NextResponse.json({ error: message }, { status: 400 })
  }
  if (!data?.length) return NextResponse.json({ error: 'No active placement found' }, { status: 404 })

  await logActivity(supabase, {
    entityType: 'placement',
    entityId: params.id,
    actor: user.id,
    action: 'placement_ended',
    reason: `${status} on ${endDate}`,
  })

  return NextResponse.json({ ok: true })
}
