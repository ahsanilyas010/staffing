import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { createMeetEvent } from '@/lib/providers/calendar'

export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  const { data: interview } = await supabase
    .from('interviews')
    .select('id, scheduled_at, candidates(first_name, last_name, email)')
    .eq('id', params.id)
    .single()

  if (!interview || !interview.scheduled_at) {
    return NextResponse.json({ error: 'Interview must have a scheduled time' }, { status: 400 })
  }

  const start = new Date(interview.scheduled_at)
  const end = new Date(start.getTime() + 30 * 60 * 1000)
  const candidate = (interview as any).candidates

  const { meetLink } = await createMeetEvent({
    summary: `Interview: ${candidate.first_name} ${candidate.last_name}`,
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    attendeeEmail: candidate.email,
  })

  await supabase.from('interviews').update({ meet_link: meetLink, type: 'video' }).eq('id', params.id)

  return NextResponse.json({ meet_link: meetLink })
}
