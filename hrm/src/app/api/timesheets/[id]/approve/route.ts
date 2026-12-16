import { NextRequest, NextResponse } from 'next/server'
import { requireClientUser } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'

// Called from the client portal: a client approves a timesheet a worker submitted.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireClientUser()
  if (!access.ok) return access.response
  const { supabase, user, clientIds } = access

  // The timesheet must sit on a placement for one of this login's own clients.
  const { data: timesheet } = await supabase
    .from('timesheets')
    .select('id, status, placements!inner(requisitions!inner(client_id))')
    .eq('id', params.id)
    .maybeSingle()

  const ownerClientId = (timesheet as any)?.placements?.requisitions?.client_id as string | undefined
  if (!timesheet || !ownerClientId || !clientIds.includes(ownerClientId)) {
    return NextResponse.json({ error: 'Timesheet not found' }, { status: 404 })
  }
  if (timesheet.status !== 'submitted') {
    return NextResponse.json({ error: 'Only a submitted timesheet can be approved' }, { status: 409 })
  }

  // The status filter makes a second click, or a change made in between, a no-op.
  const { data: updated, error } = await supabase
    .from('timesheets')
    .update({ status: 'approved', approved_at: new Date().toISOString(), approved_by: user.id })
    .eq('id', params.id)
    .eq('status', 'submitted')
    .select('id')

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: 'Timesheet was not approved. It may have changed; refresh and try again.' }, { status: 409 })
  }

  // A client login may not write to activity_log, so the record of who
  // approved is written by the server after the checks above have passed.
  await logActivity(createServiceClient(), {
    entityType: 'timesheet',
    entityId: params.id,
    actor: user.id,
    action: 'timesheet_approved',
    reason: 'Approved in the client portal',
  })

  return NextResponse.json({ ok: true })
}
