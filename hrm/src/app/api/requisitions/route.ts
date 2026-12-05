import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'

export async function POST(request: NextRequest) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  const { client_id, job_id, headcount, location, start_date, budget_pkr } = await request.json()

  const { data: requisition, error } = await supabase
    .from('requisitions')
    .insert({
      client_id,
      job_id,
      headcount: headcount ?? 1,
      location,
      start_date,
      budget_pkr,
      created_by: user.id,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  return NextResponse.json({ requisition })
}
