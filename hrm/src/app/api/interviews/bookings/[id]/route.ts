import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { cancelBooking, loadBookingById, sendInterviewMessage } from '@/lib/interviews/bookings'
import { formatInterviewTime } from '@/lib/interviews/slots'
import { createServiceClient } from '@/lib/supabase/service'

const UpdateSchema = z.object({ status: z.enum(['completed', 'no_show', 'cancelled']) })

export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const parsed = UpdateSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  const { status } = parsed.data

  const serviceSupabase = createServiceClient()
  const booking = await loadBookingById(serviceSupabase, params.id)
  if (!booking) return NextResponse.json({ error: 'Interview not found' }, { status: 404 })
  const when = booking.slot ? formatInterviewTime(booking.slot.starts_at) : null

  if (status === 'cancelled') {
    if (!(await cancelBooking(serviceSupabase, booking.id, 'hr'))) {
      return NextResponse.json({ error: 'This interview is already closed.' }, { status: 409 })
    }
    // Someone who had a time must hear about it, or they travel for nothing.
    const mustTell = booking.status === 'booked' && booking.slot && Date.parse(booking.slot.starts_at) > Date.now()
    const sent = mustTell
      ? await sendInterviewMessage(serviceSupabase, 'interview_cancelled', {
          candidateId: booking.candidate_id,
          applicationId: booking.application_id,
          slot: booking.slot,
          createdBy: auth.user.id,
        })
      : null
    await addCandidateNote(auth.supabase, {
      candidateId: booking.candidate_id,
      authorId: auth.user.id,
      content: when ? `Interview on ${when} cancelled by HR.` : 'Interview invitation cancelled by HR.',
    })
    return NextResponse.json({
      ok: true,
      warning: sent && !sent.ok
        ? 'Cancelled, but the candidate could not be told. Please contact them yourself.'
        : sent?.status === 'manual_task'
          ? 'Cancelled. Telling the candidate is now a task on the Outreach page.'
          : null,
    })
  }

  const { data: updated, error } = await serviceSupabase
    .from('interview_bookings')
    .update({ status })
    .eq('id', booking.id)
    .in('status', ['booked', 'completed', 'no_show'])
    .select('id')
  if (error) return NextResponse.json({ error: 'Could not save the result.' }, { status: 500 })
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: 'This interview is not booked.' }, { status: 409 })
  }
  await addCandidateNote(auth.supabase, {
    candidateId: booking.candidate_id,
    authorId: auth.user.id,
    content: status === 'completed' ? `Interview on ${when} done.` : `Did not come to the interview on ${when}.`,
  })
  return NextResponse.json({ ok: true, warning: null })
}
