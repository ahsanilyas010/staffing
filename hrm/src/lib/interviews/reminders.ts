// The daily reminders (called by /api/cron/reminders):
//   - an interview that is today or tomorrow
//   - a voice screening that was sent two or more days ago and is not finished
//
// Each is sent at most once. The row is claimed before sending, so two runs at
// the same time cannot both send, and released if nothing could be sent.

import type { SupabaseClient } from '@supabase/supabase-js'
import { checkCallingHoursPkt, loadCompanyConfig } from '@/lib/company/defaultCompany'
import { sendCandidateOutreach, type SendCandidateOutreachResult } from '@/lib/outreach/dispatcher'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { sendInterviewMessage, type InterviewSlot } from './bookings'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { formatInterviewTime, PKT_OFFSET_MS } from './slots'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MAX_PER_KIND = 100
/** Someone who booked this recently still has the confirmation in front of them. */
const JUST_BOOKED_MS = 12 * HOUR_MS
const VOICE_REMIND_AFTER_MS = 2 * DAY_MS
const VOICE_MIN_TIME_LEFT_MS = 6 * HOUR_MS

export interface ReminderCounts {
  sent: number
  skipped: number
  failed: number
}

export interface ReminderRunResult {
  /** Why nothing ran, or null. */
  notRun: string | null
  interviews: ReminderCounts
  voiceScreenings: ReminderCounts
}

interface RunOptions {
  now?: Date
  /** Stop starting new sends after this moment, so the request can finish. */
  deadlineMs?: number
}

function noCounts(): ReminderCounts {
  return { sent: 0, skipped: 0, failed: 0 }
}

/**
 * Only the hash of a link's token is stored, but the message that carried the
 * link is kept. Returns the link that opens this exact row, or null when HR
 * passed it on by hand.
 */
async function findSentLink(
  supabase: SupabaseClient,
  params: { candidateId: string; path: '/schedule/' | '/screen/'; tokenHash: string }
): Promise<string | null> {
  const { data } = await supabase
    .from('outreach_messages')
    .select('action_url')
    .eq('candidate_id', params.candidateId)
    .order('created_at', { ascending: false })
    .limit(50)
  for (const row of data ?? []) {
    const url = row.action_url as string | null
    const token = url?.split(params.path)[1]
    if (url && token && hashSessionToken(token) === params.tokenHash) return url
  }
  return null
}

/** Marks the row as reminded, sends, and takes the mark off if nothing went out. */
async function claimAndSend(
  supabase: SupabaseClient,
  table: 'interview_bookings' | 'screening_sessions',
  row: { id: string; openStatuses: string[] },
  now: Date,
  send: () => Promise<SendCandidateOutreachResult>
): Promise<keyof ReminderCounts> {
  const { data: claimed, error } = await supabase
    .from(table)
    .update({ reminded_at: now.toISOString() })
    .eq('id', row.id)
    .is('reminded_at', null)
    .in('status', row.openStatuses)
    .select('id')
  if (error) return 'failed'
  if (!claimed || claimed.length === 0) return 'skipped'

  const result = await send().catch((err) => {
    console.error('[reminders] Sending failed', { table, id: row.id, error: String(err) })
    return null
  })
  if (result?.ok) return 'sent'
  // An opted-out person stays marked: asking again tomorrow changes nothing.
  if (result?.status === 'opted_out') return 'skipped'

  await supabase.from(table).update({ reminded_at: null }).eq('id', row.id)
  return 'failed'
}

async function remindInterviews(
  supabase: SupabaseClient,
  now: Date,
  deadlineMs: number
): Promise<{ counts: ReminderCounts; error: { code?: string; message: string } | null }> {
  const counts = noCounts()
  const nowPkt = now.getTime() + PKT_OFFSET_MS
  const endOfTomorrowPkt = (Math.floor(nowPkt / DAY_MS) + 2) * DAY_MS - PKT_OFFSET_MS

  const { data: slots, error } = await supabase
    .from('interview_slots')
    .select('id, starts_at, ends_at, mode, location, capacity')
    .gte('starts_at', now.toISOString())
    .lt('starts_at', new Date(endOfTomorrowPkt).toISOString())
    .order('starts_at')
    .limit(500)
  if (error) return { counts, error }
  if (!slots || slots.length === 0) return { counts, error: null }

  const { data: bookings, error: bookingsErr } = await supabase
    .from('interview_bookings')
    .select('id, candidate_id, application_id, slot_id, token_hash')
    .in('slot_id', slots.map((s) => s.id))
    .eq('status', 'booked')
    .is('reminded_at', null)
    .lt('booked_at', new Date(now.getTime() - JUST_BOOKED_MS).toISOString())
    .order('booked_at')
    .limit(MAX_PER_KIND)
  if (bookingsErr) return { counts, error: bookingsErr }

  const slotById = new Map((slots as InterviewSlot[]).map((s) => [s.id, s]))
  for (const b of bookings ?? []) {
    if (Date.now() > deadlineMs) break
    const link = await findSentLink(supabase, {
      candidateId: b.candidate_id, path: '/schedule/', tokenHash: b.token_hash,
    })
    const outcome = await claimAndSend(
      supabase, 'interview_bookings', { id: b.id, openStatuses: ['booked'] }, now,
      () => sendInterviewMessage(supabase, 'interview_reminder', {
        candidateId: b.candidate_id,
        applicationId: b.application_id,
        slot: slotById.get(b.slot_id),
        link,
      })
    )
    counts[outcome]++
  }
  return { counts, error: null }
}

async function remindVoiceScreenings(
  supabase: SupabaseClient,
  now: Date,
  deadlineMs: number
): Promise<{ counts: ReminderCounts; error: { code?: string; message: string } | null }> {
  const counts = noCounts()
  const { data: sessions, error } = await supabase
    .from('screening_sessions')
    .select('id, candidate_id, application_id, token_hash, expires_at')
    .in('status', ['invited', 'started'])
    .is('reminded_at', null)
    .lte('created_at', new Date(now.getTime() - VOICE_REMIND_AFTER_MS).toISOString())
    .gte('expires_at', new Date(now.getTime() + VOICE_MIN_TIME_LEFT_MS).toISOString())
    .order('created_at')
    .limit(MAX_PER_KIND)
  if (error) return { counts, error }
  if (!sessions || sessions.length === 0) return { counts, error: null }

  for (const s of sessions) {
    if (Date.now() > deadlineMs) break

    const [{ data: newest }, { data: application }, { data: candidate }] = await Promise.all([
      supabase
        .from('screening_sessions')
        .select('id')
        .eq('candidate_id', s.candidate_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      s.application_id
        ? supabase.from('applications').select('status').eq('id', s.application_id).maybeSingle()
        : { data: null },
      supabase.from('candidates').select('first_name, last_name').eq('id', s.candidate_id).maybeSingle(),
    ])
    const link = await findSentLink(supabase, {
      candidateId: s.candidate_id, path: '/screen/', tokenHash: s.token_hash,
    })
    // Not when a later invitation replaced this one, the application is over,
    // or HR passed the link on by hand and we do not have it.
    if (newest?.id !== s.id || (application && application.status !== 'active') || !link) {
      counts.skipped++
      continue
    }

    const firstName = (candidate?.first_name as string | undefined)?.trim() || 'there'
    const until = formatInterviewTime(s.expires_at)
    const outcome = await claimAndSend(
      supabase, 'screening_sessions', { id: s.id, openStatuses: ['invited', 'started'] }, now,
      () => sendCandidateOutreach(supabase, {
        candidateId: s.candidate_id,
        applicationId: s.application_id,
        templateKey: 'voice_screen_reminder',
        templateVars: { '3': until },
        subject: 'Reminder: your voice screening - Assorted Staffing',
        bodyText: `Hi ${firstName}, your voice screening with Assorted Staffing is still open. It takes about 10 minutes. Please finish it before ${until} (Pakistan time): ${link}`,
        actionUrl: link,
        taskTitle: `Remind about the voice screening: ${firstName} ${candidate?.last_name ?? ''}`.trim(),
      })
    )
    counts[outcome]++
  }
  return { counts, error: null }
}

export async function runReminders(
  supabase: SupabaseClient,
  { now = new Date(), deadlineMs = Date.now() + 40_000 }: RunOptions = {}
): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { notRun: null, interviews: noCounts(), voiceScreenings: noCounts() }

  // Nobody watches this run, so the calling hours are a rule here, not a warning.
  const company = await loadCompanyConfig(supabase)
  const hours = checkCallingHoursPkt(company.channelSettings, now)
  if (!hours.withinHours) return { ...result, notRun: hours.warning }

  const interviews = await remindInterviews(supabase, now, deadlineMs)
  if (isMissingTable(interviews.error)) return { ...result, notRun: 'Migration 016 is not applied yet.' }
  const voice = await remindVoiceScreenings(supabase, now, deadlineMs)

  const errors = [interviews.error, voice.error].filter(Boolean).map((e) => e!.message)
  return {
    notRun: errors.length > 0 ? errors.join('; ') : null,
    interviews: interviews.counts,
    voiceScreenings: voice.counts,
  }
}
