import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { appUrl } from '@/lib/appUrl'
import { addCandidateNote } from '@/lib/candidateNotes'
import {
  bookSlot,
  cancelBooking,
  listOpenSlots,
  loadBookingByToken,
  sendInterviewMessage,
  type BookResult,
  type InterviewBooking,
} from '@/lib/interviews/bookings'
import { BOOKING_NOTICE_MS, formatInterviewTime } from '@/lib/interviews/slots'
import { createServiceClient } from '@/lib/supabase/service'

// Public: the token in the address is the only key. It opens one invitation,
// and nothing about the candidate is sent back except their own booking.

const NOT_FOUND = { error: 'This link is not valid. Please ask HR for a new one.' }

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('book'), slotId: z.string().uuid() }),
  z.object({ action: z.literal('cancel') }),
])

const BOOK_ERROR: Record<Exclude<BookResult, 'booked'>, { status: number; error: string }> = {
  not_found: { status: 404, error: NOT_FOUND.error },
  closed: { status: 409, error: 'This interview was closed. Please contact HR.' },
  expired: { status: 410, error: 'This link has expired. Please ask HR for a new one.' },
  too_late: { status: 409, error: 'Your interview is less than 2 hours away, so it can no longer be changed here. Please contact HR.' },
  too_many_changes: { status: 409, error: 'You have changed the time 3 times already. Please contact HR.' },
  slot_unavailable: { status: 409, error: 'That time is no longer available. Please choose another.' },
  full: { status: 409, error: 'Someone just took that time. Please choose another.' },
}

function describe(booking: InterviewBooking, nowMs: number) {
  const { status, slot } = booking
  const startsMs = slot ? Date.parse(slot.starts_at) : 0
  const state =
    status === 'invited' ? (Date.parse(booking.expires_at) > nowMs ? 'choose' : 'expired')
    : status === 'booked' ? (startsMs > nowMs ? 'booked' : 'closed')
    : status === 'cancelled' ? 'cancelled'
    : 'closed'
  return {
    state,
    interview: state === 'booked' && slot
      ? { id: slot.id, starts_at: slot.starts_at, mode: slot.mode, location: slot.location }
      : null,
    canChange: state === 'booked' && startsMs - nowMs > BOOKING_NOTICE_MS,
  }
}

export async function GET(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  const supabase = createServiceClient()
  const booking = await loadBookingByToken(supabase, params.token)
  if (!booking) return NextResponse.json(NOT_FOUND, { status: 404 })

  const view = describe(booking, Date.now())
  if (view.state !== 'choose' && !view.canChange) return NextResponse.json({ ...view, slots: [] })

  const { slots, error } = await listOpenSlots(supabase)
  if (error) return NextResponse.json({ error: 'Could not load the times. Please try again.' }, { status: 500 })
  return NextResponse.json({
    ...view,
    slots: slots.map(({ id, starts_at, mode, location }) => ({
      id,
      starts_at,
      mode,
      // The meeting link is for the person who books, not for everyone who looks.
      location: mode === 'video' ? null : location,
    })),
  })
}

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  const parsed = ActionSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  const supabase = createServiceClient()
  const before = await loadBookingByToken(supabase, params.token)
  if (!before) return NextResponse.json(NOT_FOUND, { status: 404 })
  const about = { candidateId: before.candidate_id }

  if (parsed.data.action === 'cancel') {
    const { state } = describe(before, Date.now())
    if ((state !== 'booked' && state !== 'choose') || !(await cancelBooking(supabase, before.id, 'candidate'))) {
      return NextResponse.json({ error: BOOK_ERROR.closed.error }, { status: 409 })
    }
    await addCandidateNote(supabase, {
      ...about,
      content: before.slot
        ? `Candidate cancelled the interview on ${formatInterviewTime(before.slot.starts_at)}.`
        : 'Candidate declined the interview invitation.',
    })
    return NextResponse.json({ state: 'cancelled', interview: null, canChange: false, slots: [] })
  }

  const result = await bookSlot(supabase, params.token, parsed.data.slotId)
  if (result !== 'booked') {
    const { status, error } = BOOK_ERROR[result]
    return NextResponse.json({ error }, { status })
  }

  const booking = await loadBookingByToken(supabase, params.token)
  if (!booking?.slot) return NextResponse.json({ error: 'Please reload the page.' }, { status: 500 })

  // A second tap on the same time changes nothing, so it sends nothing.
  if (before.slot?.id !== booking.slot.id) {
    const when = formatInterviewTime(booking.slot.starts_at)
    await addCandidateNote(supabase, {
      ...about,
      content: before.slot
        ? `Candidate moved the interview from ${formatInterviewTime(before.slot.starts_at)} to ${when}.`
        : `Candidate booked an interview: ${when}.`,
    })
    // The booking stands even when the message cannot be sent; the page shows it.
    await sendInterviewMessage(supabase, 'interview_confirmed', {
      ...about,
      applicationId: booking.application_id,
      slot: booking.slot,
      link: appUrl(`/schedule/${params.token}`),
    }).catch((err) => console.error('[schedule] Could not send the confirmation', { error: String(err) }))
  }
  return NextResponse.json({ ...describe(booking, Date.now()), slots: [] })
}
