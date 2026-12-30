import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { isRequisitionStatusHrCanSet, isUuid } from '@/lib/clients'

// HR puts a requisition on hold, cancels it or reopens it. 'filled' is set by
// place_candidate() when the headcount is reached, never from here.
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  if (!isUuid(params.id)) return NextResponse.json({ error: 'Requisition not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const status: unknown = body?.status
  if (!isRequisitionStatusHrCanSet(status)) {
    return NextResponse.json({ error: 'status must be open, on_hold or cancelled' }, { status: 400 })
  }

  const { data, error } = await supabase
    .from('requisitions')
    .update({ status, filled_at: null })
    .eq('id', params.id)
    .select('id, status')

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data?.length) return NextResponse.json({ error: 'Requisition not found' }, { status: 404 })

  return NextResponse.json({ requisition: data[0] })
}
