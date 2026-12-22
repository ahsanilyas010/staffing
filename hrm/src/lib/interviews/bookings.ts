// Interview invitations and bookings (tables from migration 016).
//
// The candidate's link holds a random token; the database keeps only its hash.
// Every write here uses the service role, so each caller must first check who is
// asking: requireHrAccess() for HR, the token itself for a candidate.

import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { appUrl } from '@/lib/appUrl'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import {
  sendCandidateOutreach,
  type SendCandidateOutreachResult,
} from '@/lib/outreach/dispatcher'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import {
  BOOKING_NOTICE_MS,
  describePlace,
  formatInterviewTime,
  type BookingStatus,
  type InterviewMode,
} from './slots'

const INVITE_DAYS = 7
const DAYS_SHOWN = 21
const TAKES_A_PLACE: BookingStatus[] = ['booked', 'completed', 'no_show']

export interface InterviewSlot {
  id: string
  starts_at: string
  ends_at: string
  mode: InterviewMode
  location: string | null
  capacity: number
}

export interface InterviewBooking {
  id: string
  candidate_id: string
  application_id: string | null
  status: BookingStatus
  expires_at: string
  invited_by: string | null
  slot: InterviewSlot | null
}

const BOOKING_COLUMNS =
  'id, candidate_id, application_id, status, expires_at, invited_by, slot:interview_slots(id, starts_at, ends_at, mode, location, capacity)'

export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

export async function addCandidateNote(
  supabase: SupabaseClient,
  params: { candidateId: string; authorId?: string | null; content: string }
) {
  const { error } = await supabase.from('notes').insert({
    candidate_id: params.candidateId,
    author_id: params.authorId ?? null,
    content: params.content,
    note_type: 'general',
  })
  if (error) console.error('[candidate-note] Could not add the note', { error: error.message })
}

/** Times that can still be booked, with full ones left out. */
export async function listOpenSlots(
  supabase: SupabaseClient,
  nowMs: number = Date.now()
): Promise<{ slots: InterviewSlot[]; error: { code?: string; message: string } | null }> {
  const { data: slots, error } = await supabase
    .from('interview_slots')
    .select('id, starts_at, ends_at, mode, location, capacity')
    .eq('company_id', ASSORTED_COMPANY_ID)
    .gte('starts_at', new Date(nowMs + BOOKING_NOTICE_MS).toISOString())
    .lt('starts_at', new Date(nowMs + DAYS_SHOWN * 24 * 60 * 60 * 1000).toISOString())
    .order('starts_at')
    .limit(200)
  if (error) return { slots: [], error }
  if (!slots || slots.length === 0) return { slots: [], error: null }

  const { data: taken, error: takenErr } = await supabase
    .from('interview_bookings')
    .select('slot_id')
    .in('slot_id', slots.map((s) => s.id))
    .in('status', TAKES_A_PLACE)
  if (takenErr) return { slots: [], error: takenErr }

  const count = new Map<string, number>()
  for (const row of taken ?? []) {
    const id = row.slot_id as string
    count.set(id, (count.get(id) ?? 0) + 1)
  }
  return {
    slots: (slots as InterviewSlot[]).filter((s) => (count.get(s.id) ?? 0) < s.capacity),
    error: null,
  }
}

export type InterviewMessage =
  | 'interview_invite' | 'interview_confirmed' | 'interview_reminder' | 'interview_cancelled'

/** The words of each message. The WhatsApp templates must say the same. */
export function interviewMessageText(
  message: InterviewMessage,
  params: { firstName: string; when?: string; place?: string; link?: string | null }
): { subject: string; body: string } {
  const hello = `Hi ${params.firstName},`
  const change = params.link ? `\n\nTo change or cancel your interview: ${params.link}` : ''
  switch (message) {
    case 'interview_invite':
      return {
        subject: 'Choose your interview time - Assorted Staffing',
        body: `${hello} Assorted Staffing would like to interview you. Please choose a time that suits you within ${INVITE_DAYS} days: ${params.link}`,
      }
    case 'interview_confirmed':
      return {
        subject: 'Your interview is booked - Assorted Staffing',
        body: `${hello} your interview with Assorted Staffing is booked for ${params.when} (Pakistan time).\n\n${params.place}${change}`,
      }
    case 'interview_reminder':
      return {
        subject: 'Reminder: your interview - Assorted Staffing',
        body: `${hello} a reminder of your interview with Assorted Staffing on ${params.when} (Pakistan time).\n\n${params.place}${change}`,
      }
    case 'interview_cancelled':
      return {
        subject: 'Your interview is cancelled - Assorted Staffing',
        body: `${hello} we are sorry, your interview with Assorted Staffing on ${params.when} (Pakistan time) is cancelled. Please do not travel for it. We will contact you about a new time.`,
      }
  }
}

export async function sendInterviewMessage(
  serviceSupabase: SupabaseClient,
  message: InterviewMessage,
  params: {
    candidateId: string
    applicationId: string | null
    slot?: InterviewSlot | null
    link?: string | null
    createdBy?: string | null
  }
): Promise<SendCandidateOutreachResult> {
  const { data: candidate } = await serviceSupabase
    .from('candidates')
    .select('first_name, last_name')
    .eq('id', params.candidateId)
    .maybeSingle()
  const firstName = (candidate?.first_name as string | undefined)?.trim() || 'there'
  const when = params.slot ? formatInterviewTime(params.slot.starts_at) : undefined
  const place = params.slot ? describePlace(params.slot.mode, params.slot.location) : undefined
  const text = interviewMessageText(message, { firstName, when, place, link: params.link })

  return sendCandidateOutreach(serviceSupabase, {
    candidateId: params.candidateId,
    applicationId: params.applicationId,
    templateKey: message,
    templateVars: { ...(when ? { '3': when } : {}), ...(place ? { '4': place } : {}) },
    subject: text.subject,
    bodyText: text.body,
    actionUrl: params.link ?? null,
    taskTitle: `${text.subject.split(' - ')[0]}: ${firstName} ${candidate?.last_name ?? ''}`.trim(),
    createdBy: params.createdBy ?? null,
  })
}

export type CreateInviteResult =
  | { ok: true; bookingId: string; link: string }
  | { ok: false; status: 409 | 500 | 503; error: string }

/** Creates the invitation. A new one replaces one that was never used. */
export async function createInterviewInvite(
  serviceSupabase: SupabaseClient,
  params: { candidateId: string; applicationId: string | null; invitedBy: string }
): Promise<CreateInviteResult> {
  const { slots, error: slotsErr } = await listOpenSlots(serviceSupabase)
  if (slotsErr) {
    return isMissingTable(slotsErr)
      ? { ok: false, status: 503, error: 'Interview booking needs migration 016 first.' }
      : { ok: false, status: 500, error: 'Could not load the interview times.' }
  }
  if (slots.length === 0) {
    return { ok: false, status: 409, error: 'There are no open interview times. Add some on the Interviews page first.' }
  }

  const { error: replaceErr } = await serviceSupabase
    .from('interview_bookings')
    .update({ status: 'replaced' })
    .eq('candidate_id', params.candidateId)
    .eq('status', 'invited')
  if (replaceErr) return { ok: false, status: 500, error: 'Could not create the invitation.' }

  const rawToken = randomBytes(32).toString('base64url')
  const { data: created, error } = await serviceSupabase
    .from('interview_bookings')
    .insert({
      candidate_id: params.candidateId,
      application_id: params.applicationId,
      token_hash: hashSessionToken(rawToken),
      expires_at: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      status: 'invited',
      invited_by: params.invitedBy,
    })
    .select('id')
    .single()

  if (error || !created) {
    // The unique index: this candidate already has an upcoming interview.
    return error?.code === '23505'
      ? { ok: false, status: 409, error: 'This candidate already has an interview booked. Cancel it first to send a new invitation.' }
      : { ok: false, status: 500, error: 'Could not create the invitation.' }
  }
  return { ok: true, bookingId: created.id as string, link: appUrl(`/schedule/${rawToken}`) }
}

export async function loadBookingByToken(
  serviceSupabase: SupabaseClient,
  rawToken: string
): Promise<InterviewBooking | null> {
  // 32 random bytes in base64url are always 43 characters.
  if (!/^[A-Za-z0-9_-]{43}$/.test(rawToken)) return null
  const { data, error } = await serviceSupabase
    .from('interview_bookings')
    .select(BOOKING_COLUMNS)
    .eq('token_hash', hashSessionToken(rawToken))
    .maybeSingle()
  if (error) throw new Error(`Could not load the booking: ${error.message}`)
  return data as unknown as InterviewBooking | null
}

export type BookResult =
  | 'booked' | 'not_found' | 'closed' | 'expired' | 'too_late'
  | 'too_many_changes' | 'slot_unavailable' | 'full'

export async function bookSlot(
  serviceSupabase: SupabaseClient,
  rawToken: string,
  slotId: string
): Promise<BookResult> {
  const { data, error } = await serviceSupabase.rpc('book_interview_slot', {
    p_token_hash: hashSessionToken(rawToken),
    p_slot_id: slotId,
  })
  if (error) throw new Error(`Could not book the interview: ${error.message}`)
  return data as BookResult
}

/** Cancels an open invitation or booking. Returns false when it was closed already. */
export async function cancelBooking(
  serviceSupabase: SupabaseClient,
  bookingId: string,
  by: 'candidate' | 'hr'
): Promise<boolean> {
  const { data, error } = await serviceSupabase
    .from('interview_bookings')
    .update({ status: 'cancelled', cancelled_by: by })
    .eq('id', bookingId)
    .in('status', ['invited', 'booked'])
    .select('id')
  if (error) throw new Error(`Could not cancel the interview: ${error.message}`)
  return Boolean(data && data.length > 0)
}

export async function loadBookingById(
  serviceSupabase: SupabaseClient,
  bookingId: string
): Promise<InterviewBooking | null> {
  const { data, error } = await serviceSupabase
    .from('interview_bookings')
    .select(BOOKING_COLUMNS)
    .eq('id', bookingId)
    .maybeSingle()
  if (error) throw new Error(`Could not load the booking: ${error.message}`)
  return data as unknown as InterviewBooking | null
}
