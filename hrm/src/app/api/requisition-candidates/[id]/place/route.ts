import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'
import { dbErrorStatus, isIsoDate, isUuid, optionalAmount } from '@/lib/clients'

// Places a candidate the client approved. public.place_candidate()
// (migration 012) creates the placement, marks the submission placed and
// fills the requisition in one transaction.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const startDate: unknown = body?.start_date
  if (!isIsoDate(startDate)) {
    return NextResponse.json({ error: 'Choose the start date.' }, { status: 400 })
  }
  const billRate = optionalAmount(body?.bill_rate_pkr)
  const payRate = optionalAmount(body?.pay_rate_pkr)
  if (!billRate.ok || !payRate.ok) {
    return NextResponse.json({ error: 'Rates must be numbers, zero or more.' }, { status: 400 })
  }

  const { data: placementId, error } = await supabase.rpc('place_candidate', {
    p_submission_id: params.id,
    p_start_date: startDate,
    p_bill_rate_pkr: billRate.value,
    p_pay_rate_pkr: payRate.value,
  })

  if (error) return NextResponse.json({ error: error.message }, { status: dbErrorStatus(error) })

  await logActivity(supabase, {
    entityType: 'placement',
    entityId: placementId as string,
    actor: user.id,
    action: 'placement_created',
    reason: `Placed from submission ${params.id}`,
  })

  return NextResponse.json({ placement: { id: placementId } })
}
