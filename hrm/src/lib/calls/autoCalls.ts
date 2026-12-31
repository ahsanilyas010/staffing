// Automatic AI screening calls, from a new application to the call:
//
//   reserved ──> link_sent ──> confirmed ──> calling ──> done
//       │            │             ^            │
//       │            └──> expired  └────────────┤ no answer: once more, next day
//       └──────────────> stopped <──────────────┘
//
// The person confirms from a link sent to their phone, which proves that the
// number is theirs. The database holds the limits and settles the request with
// its call (migration 017). The switch is off by default.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ASSORTED_COMPANY_ID, type CompanyChannelSettings } from '@/lib/company/defaultCompany'
import { sendCandidateOutreach, type OutreachProviders } from '@/lib/outreach/dispatcher'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import type { BpoRoleId } from '@/lib/screening/voiceRubrics'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { isMissingTable } from '@/lib/supabase/missingTable'
import {
  AUTO_CALL_TEMPLATE_KEY,
  autoCallMessageText,
  checkCompanyReady,
  checkMayContact,
  createAutoCallLink,
  isProduction,
  stopAutoCallRequest,
  type AutoCallStopReason,
  type AutoCallWaitReason,
} from './autoCallChecks'
import type { CallRoleTrack } from './callScripts'
import { loadLiveScripts } from './callScriptServer'
import { startScreeningCall, type CallRefusal } from './phoneCalls'

export const AUTO_CALL_CONSENT_VERSION = 'auto-call-consent-v1'

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const RETRY_CHECK_MS = 15 * MINUTE_MS
/** A send that takes longer than this has crashed. It is never repeated. */
const SEND_STALE_MS = 10 * MINUTE_MS
/** After this, an agreement to be called is too old to act on. */
const CONSENT_VALID_MS = 3 * DAY_MS
/** An applicant whose message was held up for longer than this gets none. */
const NEW_APPLICANT_MS = 7 * DAY_MS
const MAX_CALLS_PER_RUN = 10
const MAX_LINKS_PER_RUN = 20
const TOKEN_RE = /^[A-Za-z0-9_-]{22,128}$/

interface AutoCallRequest {
  id: string
  candidate_id: string
  phone_e164: string
  role_track: CallRoleTrack | null
  /** Missing while migration 019 is not applied. */
  script_version_id?: string | null
  call_consent_at: string | null
  call_consent_version: string | null
}

const REQUEST_COLUMNS = 'id, candidate_id, phone_e164, role_track, call_consent_at, call_consent_version'

export type CallAttempt =
  | { outcome: 'started' }
  | { outcome: 'waiting'; reason: AutoCallWaitReason }
  | { outcome: 'stopped'; reason: AutoCallStopReason | 'failed' }

const STOPS: Partial<Record<CallRefusal, AutoCallStopReason>> = {
  not_found: 'candidate_missing',
  not_mobile: 'not_mobile',
  opted_out: 'opted_out',
  number_changed: 'number_changed',
  weekly_limit: 'weekly_limit',
  script_unavailable: 'script_unavailable',
}

/** What earlier calls to this number say, on any candidate record. */
async function checkEarlierCalls(
  supabase: SupabaseClient,
  phoneE164: string
): Promise<{ stop: AutoCallStopReason } | { wait: AutoCallWaitReason } | null> {
  const { data: calls, error } = await supabase
    .from('phone_calls')
    .select('status, session_id')
    .eq('phone_e164', phoneE164)
    .in('status', ['completed', 'declined'])
  if (error || !calls) return { wait: 'check_failed' }
  if (calls.some((c) => c.status === 'declined')) return { stop: 'declined' }
  if (calls.length === 0) return null

  // "Do not call me again" is only heard when a call is scored.
  const { data: scored, error: scoredErr } = await supabase
    .from('screening_sessions')
    .select('id')
    .in('id', calls.map((c) => c.session_id).filter(Boolean))
    .eq('status', 'evaluated')
  if (scoredErr || !scored) return { wait: 'check_failed' }
  return scored.length < calls.length ? { wait: 'earlier_call_unscored' } : null
}

/** Gives a request that this run holds back, so that a later run can try. */
async function release(supabase: SupabaseClient, requestId: string, now: Date): Promise<void> {
  const { error } = await supabase
    .from('auto_call_requests')
    .update({ claimed_at: null, next_attempt_at: new Date(now.getTime() + RETRY_CHECK_MS).toISOString() })
    .eq('id', requestId)
    .eq('status', 'confirmed')
  if (error) console.error('[auto-calls] Could not release the request', { requestId, error: error.code })
}

/** Calls the applicant of a request that this run has claimed. */
async function callApplicant(supabase: SupabaseClient, request: AutoCallRequest, now: Date): Promise<CallAttempt> {
  const stopped = async (reason: AutoCallStopReason): Promise<CallAttempt> => {
    await stopAutoCallRequest(supabase, request.id, reason)
    return { outcome: 'stopped', reason }
  }
  const waiting = async (reason: AutoCallWaitReason): Promise<CallAttempt> => {
    await release(supabase, request.id, now)
    return { outcome: 'waiting', reason }
  }

  if (!request.role_track || !request.call_consent_at || !request.call_consent_version) return waiting('check_failed')
  const check = await checkMayContact(supabase, {
    candidateId: request.candidate_id,
    linkPhoneE164: request.phone_e164,
    now,
  })
  if (!check.ok) return check.stop ? stopped(check.reason) : waiting(check.reason)
  const earlier = await checkEarlierCalls(supabase, request.phone_e164)
  if (earlier) return 'stop' in earlier ? stopped(earlier.stop) : waiting(earlier.wait)

  const result = await startScreeningCall(supabase, {
    candidateId: request.candidate_id,
    applicationId: check.candidate.applicationId,
    roleTrack: request.role_track,
    ...(request.script_version_id ? { scriptVersionId: request.script_version_id } : {}),
    createdBy: null,
    autoCallRequestId: request.id,
    now,
  })
  if (result.ok) return { outcome: 'started' }
  // Its call is marked failed, and the database has settled the request with it.
  if (result.code === 'provider_refused') return { outcome: 'stopped', reason: 'failed' }
  if (result.code === 'unconfirmed') {
    // The phone may be ringing. The reason makes sure that it never rings twice.
    const { error } = await supabase
      .from('auto_call_requests')
      .update({ stop_reason: 'start_unconfirmed' satisfies AutoCallStopReason })
      .eq('id', request.id)
      .eq('status', 'calling')
    if (error) console.error('[auto-calls] Could not mark the start', { requestId: request.id, error: error.code })
    return { outcome: 'started' }
  }
  const reason = STOPS[result.code]
  return reason ? stopped(reason) : waiting('limit_or_busy')
}

// ── The link page ───────────────────────────────────────────────────────

/** A script on the list of the link page. */
export interface OfferedJob {
  versionId: string
  nameEn: string
  nameUr: string
}

/** What the page may show. Null for an unknown, expired or used link alike. */
export async function loadConfirmPage(
  supabase: SupabaseClient,
  token: string,
  now: Date = new Date()
): Promise<{ firstName: string; lastDigits: string; jobs: OfferedJob[] } | null> {
  if (!TOKEN_RE.test(token)) return null
  const { data: request, error } = await supabase
    .from('auto_call_requests')
    .select('candidate_id, phone_e164')
    .eq('token_hash', hashSessionToken(token))
    .in('status', ['reserved', 'link_sent'])
    .gte('expires_at', now.toISOString())
    .maybeSingle()
  if (error && !isMissingTable(error)) throw new Error('Could not load the link')
  if (!request) return null
  const { data: candidate } = await supabase
    .from('candidates')
    .select('first_name')
    .eq('id', request.candidate_id)
    .maybeSingle()
  if (!candidate) return null
  const scripts = await loadLiveScripts(supabase, { offeredOnly: true })
  return {
    firstName: (candidate.first_name ?? '').trim().slice(0, 40),
    lastDigits: request.phone_e164.slice(-2),
    jobs: scripts.map(({ versionId, nameEn, nameUr }) => ({ versionId, nameEn, nameUr })),
  }
}

/** The applicant agreed. Uses up the link, then calls at once if that is allowed. */
export async function confirmAutoCall(
  supabase: SupabaseClient,
  token: string,
  choice: BpoRoleId | { scriptVersionId: string },
  now: Date = new Date()
): Promise<CallAttempt | { outcome: 'invalid_link' | 'not_on_offer' }> {
  if (!isProduction() || !TOKEN_RE.test(token)) return { outcome: 'invalid_link' }
  const scriptVersionId = typeof choice === 'string' ? null : choice.scriptVersionId
  if (scriptVersionId) {
    // Checked before the link is used up, so the applicant can choose again.
    const offered = await loadLiveScripts(supabase, { offeredOnly: true })
    if (!offered.some((s) => s.versionId === scriptVersionId)) return { outcome: 'not_on_offer' }
  }
  // One update decides, so of two presses at the same moment only one goes on.
  // Claiming it here as well keeps the scheduled run away from it.
  const { data: confirmed, error } = await supabase
    .from('auto_call_requests')
    .update({
      status: 'confirmed',
      ...(typeof choice === 'string'
        ? { role_track: choice }
        : { role_track: 'general', script_version_id: scriptVersionId }),
      call_consent_at: now.toISOString(),
      call_consent_version: AUTO_CALL_CONSENT_VERSION,
      next_attempt_at: now.toISOString(),
      claimed_at: now.toISOString(),
    })
    .eq('token_hash', hashSessionToken(token))
    .in('status', ['reserved', 'link_sent'])
    .gte('expires_at', now.toISOString())
    // Before 019 there is no such column, and no script to choose.
    .select(scriptVersionId ? `${REQUEST_COLUMNS}, script_version_id` : REQUEST_COLUMNS)
  if (error && !isMissingTable(error)) throw new Error('Could not save the answer')
  const request = (confirmed as unknown as AutoCallRequest[] | null)?.[0]
  return request ? callApplicant(supabase, request, now) : { outcome: 'invalid_link' }
}

/** When a call that has to wait can be expected. */
export function callingHoursLabel(settings: Pick<CompanyChannelSettings, 'callingHoursStartPkt' | 'callingHoursEndPkt'>): string {
  const hour = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`
  return `${hour(settings.callingHoursStartPkt)} to ${hour(settings.callingHoursEndPkt)}`
}

// ── The scheduled run ───────────────────────────────────────────────────

/** Closes what can no longer lead to a call. Sends and calls nothing. */
async function closeOldRequests(supabase: SupabaseClient, now: Date) {
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString()
  const results = await Promise.all([
    supabase.from('auto_call_requests').update({ status: 'expired' })
      .eq('status', 'link_sent').lt('expires_at', now.toISOString()),
    supabase.from('auto_call_requests').update({ status: 'expired', claimed_at: null })
      .eq('status', 'confirmed').lt('call_consent_at', before(CONSENT_VALID_MS)),
    // Nobody knows if this message went out. Sending again could be a second one.
    supabase.from('auto_call_requests').update({ status: 'stopped', stop_reason: 'link_not_sent' })
      .eq('status', 'reserved').lt('created_at', before(SEND_STALE_MS)),
  ])
  return results.find((r) => r.error)?.error ?? null
}

async function callConfirmed(supabase: SupabaseClient, now: Date, deadlineMs: number) {
  const counts = { started: 0, waiting: 0, stopped: 0 }
  for (let i = 0; i < MAX_CALLS_PER_RUN && Date.now() < deadlineMs; i++) {
    // One at a time: a run that stops early leaves nothing claimed behind.
    const { data, error } = await supabase.rpc('claim_auto_call_requests', { p_limit: 1 })
    if (error) throw new Error(`Could not claim a request (${error.code})`)
    const request = (data as AutoCallRequest[] | null)?.[0]
    if (!request) break
    counts[(await callApplicant(supabase, request, now)).outcome]++
  }
  return counts
}

async function loadNewApplicants(supabase: SupabaseClient, since: string, now: Date): Promise<string[]> {
  const from = new Date(Math.max(Date.parse(since), now.getTime() - NEW_APPLICANT_MS)).toISOString()
  const { data, error } = await fetchAllRows<{ id: string }>((a, b) =>
    supabase
      .from('candidates')
      .select('id')
      // Only people who used the website form themselves, not HR's CSV imports.
      .eq('source', 'website_form')
      .eq('consent', true)
      .gte('created_at', from)
      .order('created_at')
      .order('id')
      .range(a, b)
  )
  if (!data) throw new Error(`Could not load the applicants (${error?.code})`)

  const ids = data.map((c) => c.id)
  const known = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data: rows, error: rowsErr } = await supabase
      .from('auto_call_requests')
      .select('candidate_id')
      .in('candidate_id', ids.slice(i, i + 100))
    if (rowsErr || !rows) throw new Error(`Could not load the requests (${rowsErr?.code})`)
    for (const row of rows) known.add(row.candidate_id)
  }
  return ids.filter((id) => !known.has(id))
}

type LinkOutcome = 'sent' | 'skipped' | 'failed' | 'limit_reached'

async function sendLink(
  supabase: SupabaseClient,
  candidateId: string,
  now: Date,
  providers?: Partial<OutreachProviders>
): Promise<LinkOutcome> {
  const check = await checkMayContact(supabase, { candidateId, now })
  if (!check.ok) return 'skipped'
  const { candidate } = check
  const link = createAutoCallLink(now)

  // Saved before sending. The database refuses a second request for the same
  // person, or for the same number within 30 days, also from a parallel run.
  const { data: request, error } = await supabase
    .from('auto_call_requests')
    .insert({
      company_id: ASSORTED_COMPANY_ID,
      candidate_id: candidate.id,
      phone_e164: candidate.phoneE164,
      token_hash: link.tokenHash,
      expires_at: link.expiresAt,
      status: 'reserved',
    })
    .select('id')
    .single()
  if (error || !request) return error?.code === '23505' ? 'skipped' : 'failed'

  const result = await sendCandidateOutreach(supabase, {
    candidateId: candidate.id,
    applicationId: candidate.applicationId,
    templateKey: AUTO_CALL_TEMPLATE_KEY,
    subject: 'Your phone screening',
    bodyText: autoCallMessageText(candidate.firstName, link.url),
    actionUrl: link.url,
    expectedPhoneE164: candidate.phoneE164,
    providers,
    now,
  }).catch(() => null)

  if (result?.ok) {
    // An applicant who was faster than this line is already further on.
    const { error: sentErr } = await supabase
      .from('auto_call_requests')
      .update({ status: 'link_sent' })
      .eq('id', request.id)
      .eq('status', 'reserved')
    if (sentErr) console.error('[auto-calls] Could not mark the link as sent', { requestId: request.id })
    return 'sent'
  }
  if (result?.status === 'rate_limited') {
    // The company's daily message limit: certainly nothing went out, so the
    // applicant keeps their turn.
    await supabase.from('auto_call_requests').delete().eq('id', request.id).eq('status', 'reserved')
    return 'limit_reached'
  }
  await stopAutoCallRequest(supabase, request.id, result?.status === 'opted_out' ? 'opted_out' : 'link_not_sent')
  return 'failed'
}

export interface AutoCallRunResult {
  /** Why nothing was sent and nobody was called, or null. */
  notRun: string | null
  calls: { started: number; waiting: number; stopped: number }
  links: { sent: number; skipped: number; failed: number }
}

export async function runAutoCalls(
  supabase: SupabaseClient,
  opts: { now?: Date; deadlineMs: number; providers?: Partial<OutreachProviders> }
): Promise<AutoCallRunResult> {
  const now = opts.now ?? new Date()
  const result: AutoCallRunResult = {
    notRun: null,
    calls: { started: 0, waiting: 0, stopped: 0 },
    links: { sent: 0, skipped: 0, failed: 0 },
  }

  const ready = await checkCompanyReady(supabase, now)
  if (!ready.ok && (ready.reason === 'not_production' || ready.reason === 'settings_unreadable')) {
    return { ...result, notRun: ready.reason }
  }
  const closeErr = await closeOldRequests(supabase, now)
  if (closeErr) {
    return { ...result, notRun: isMissingTable(closeErr) ? 'migration_017_missing' : 'check_failed' }
  }
  if (!ready.ok) return { ...result, notRun: ready.reason }

  // Calls first: these people are waiting for their phone to ring.
  result.calls = await callConfirmed(supabase, now, opts.deadlineMs)

  let handled = 0
  for (const candidateId of await loadNewApplicants(supabase, ready.since, now)) {
    if (handled >= MAX_LINKS_PER_RUN || Date.now() > opts.deadlineMs) break
    const outcome = await sendLink(supabase, candidateId, now, opts.providers)
    if (outcome === 'limit_reached') break
    result.links[outcome]++
    if (outcome !== 'skipped') handled++
  }
  return result
}
