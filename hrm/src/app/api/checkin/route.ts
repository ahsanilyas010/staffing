import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'
import { findCandidateIdsByPhone } from '@/lib/candidatesByPhone'

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const supabase = createServiceClient()

  // People type their number many ways at the kiosk. Match on the normalised number.
  const ids = await findCandidateIdsByPhone(supabase, body?.phone)
  const { data: candidate } = ids.length
    ? await supabase
        .from('candidates')
        .select('id, first_name, last_name')
        .in('id', ids)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
    : { data: null }

  if (!candidate) {
    return NextResponse.json({ error: 'No candidate found with that phone number' }, { status: 404 })
  }

  const windowStart = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  const windowEnd = new Date(Date.now() + 30 * 60 * 1000).toISOString()

  const { data: interview } = await supabase
    .from('interviews')
    .select('id, scheduled_at, status')
    .eq('candidate_id', candidate.id)
    .eq('status', 'scheduled')
    .gte('scheduled_at', windowStart)
    .lte('scheduled_at', windowEnd)
    .order('scheduled_at')
    .limit(1)
    .single()

  if (!interview) {
    return NextResponse.json({ error: 'No interview found around this time — please see the front desk' }, { status: 404 })
  }

  await supabase
    .from('interviews')
    .update({ checked_in_at: new Date().toISOString() })
    .eq('id', interview.id)

  await logActivity(supabase, {
    entityType: 'interview',
    entityId: interview.id,
    action: 'checked_in',
    reason: 'Kiosk self check-in',
  })

  return NextResponse.json({ name: `${candidate.first_name} ${candidate.last_name}`, scheduled_at: interview.scheduled_at })
}
