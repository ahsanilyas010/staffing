import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { isUuid, optionalAmount } from '@/lib/clients'

export async function POST(request: NextRequest) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  const body = await request.json().catch(() => null)

  if (!isUuid(body?.client_id)) return NextResponse.json({ error: 'Choose a client.' }, { status: 400 })
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (title.length < 2 || title.length > 500) {
    return NextResponse.json({ error: 'Enter the role the client needs (2 to 500 characters).' }, { status: 400 })
  }
  const headcount = body?.headcount === undefined || body?.headcount === '' ? 1 : Number(body.headcount)
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > 1000) {
    return NextResponse.json({ error: 'Headcount must be a whole number from 1 to 1000.' }, { status: 400 })
  }
  const budget = optionalAmount(body?.budget_pkr)
  if (!budget.ok) return NextResponse.json({ error: 'Budget must be a number, zero or more.' }, { status: 400 })
  if (body?.job_id != null && body.job_id !== '' && !isUuid(body.job_id)) {
    return NextResponse.json({ error: 'job_id is not valid' }, { status: 400 })
  }

  const { data: requisition, error } = await supabase
    .from('requisitions')
    .insert({
      client_id: body.client_id,
      job_id: body.job_id || null,
      title,
      headcount,
      location: typeof body?.location === 'string' ? body.location.trim() || null : null,
      start_date: typeof body?.start_date === 'string' && body.start_date ? body.start_date : null,
      budget_pkr: budget.value,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  return NextResponse.json({ requisition })
}
