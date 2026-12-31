// AI phone screening, from HR's click to a saved recording:
//
//   calling ──> saving ──> completed   recording saved, ready to score
//      │                └> declined    did not agree, so everything is deleted
//      ├──────> no_answer              no conversation took place
//      └──────> failed                 the call could not be made or saved
//
// Vapi's report only tells us to look. The facts come from asking Vapi with our
// own key, so the webhook, HR's "Check result" and the daily sweep all do the
// same thing, and doing it twice changes nothing.

import { randomBytes, randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  ASSORTED_COMPANY_ID,
  checkCallingHoursPkt,
  loadCompanyConfig,
  loadCompanyConfigStrict,
} from '@/lib/company/defaultCompany'
import { isMissingFunction, isMissingTable } from '@/lib/supabase/missingTable'
import { recordUsageEvent } from '@/lib/metering/usageLedger'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { isPakistanMobile } from '@/lib/phone'
import {
  CallRefusedError,
  deletePhoneCallAtProvider,
  downloadPhoneCallRecording,
  fetchPhoneCall,
  missingPhoneCallSettings,
  startPhoneCall,
  type PhoneCallReport,
} from '@/lib/providers/voice'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import {
  buildAttemptStoragePath,
  hashSessionToken,
  SCREENING_AUDIO_BUCKET,
  sha256Hex,
  sniffAudio,
} from '@/lib/screening/audioSniff'
import { PHONE_QUESTION_SET_VERSION, PHONE_TASK_KEY } from '@/lib/screening/voiceQuestions'
import { runVoiceSessionEvaluation } from '@/lib/screening/voiceSessionServer'
import { buildCallAssistant, CALL_MAX_SECONDS, toSpokenScript, type CallPlan } from './callScript'
import type { CallRoleTrack } from './callScripts'
import { loadScriptVersion } from './callScriptServer'

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
export const MAX_CALLS_PER_WEEK = 3
/** Same as the bucket's own limit. Five minutes of MP3 is well below it. */
const MAX_RECORDING_BYTES = 5 * 1024 * 1024
/** A save that takes longer than this has crashed and may be started again. */
const SAVE_STALE_MS = 10 * MINUTE_MS
/** When Vapi never confirmed the call, wait this long before calling it failed. */
const UNCONFIRMED_MS = 15 * MINUTE_MS
const GIVE_UP_MS = DAY_MS

export type PhoneCallStatus = 'calling' | 'saving' | 'completed' | 'no_answer' | 'declined' | 'failed'

export interface PhoneCallRow {
  id: string
  candidate_id: string
  application_id: string | null
  role_track: CallRoleTrack
  session_id: string | null
  provider_call_id: string | null
  status: PhoneCallStatus
  saving_since: string | null
  duration_seconds: number | null
  error_text: string | null
  created_by: string | null
  created_at: string
  /** Missing while migration 017 is not applied. */
  trigger_source?: 'hr' | 'auto'
  /** Missing while migration 019 is not applied. */
  script_version_id?: string | null
}

// All columns, so the same query works before and after migration 017.
export const PHONE_CALL_COLUMNS = '*'

/** Why a call was not started, for code that has to decide what happens next. */
export type CallRefusal =
  | 'not_set_up'
  | 'not_found'
  | 'not_mobile'
  | 'opted_out'
  | 'outside_hours'
  | 'daily_limit'
  | 'auto_daily_limit'
  | 'weekly_limit'
  | 'live_call'
  | 'switched_off'
  | 'request_not_ready'
  | 'number_changed'
  | 'script_unavailable'
  | 'error'
  | 'provider_refused'
  /** The phone may be ringing. */
  | 'unconfirmed'

type Refused = { ok: false; status: number; error: string; code: CallRefusal }
export type StartCallResult = { ok: true; id: string } | Refused

const refuse = (status: number, code: CallRefusal, error: string): Refused => ({ ok: false, status, error, code })

const SCRIPT_UNAVAILABLE = refuse(
  409,
  'script_unavailable',
  'This call script was changed or switched off. Reload the page and choose again.'
)

interface NewCall {
  candidateId: string
  applicationId: string | null
  roleTrack: CallRoleTrack
  /** Set for a call with one of HR's scripts, and only then. */
  scriptVersionId: string | null
  phoneE164: string
  /** Null for an automatic call: nobody clicked. */
  createdBy: string | null
  triggerSource: 'hr' | 'auto'
  autoCallRequestId: string | null
}

/** Checks the limits and saves the call in one step, before anything is dialled. */
async function reserveCall(
  serviceSupabase: SupabaseClient,
  call: NewCall,
  dailyCallCap: number,
  now: Date
): Promise<StartCallResult> {
  const { data, error } = await serviceSupabase.rpc('reserve_phone_call', {
    p_candidate_id: call.candidateId,
    p_application_id: call.applicationId,
    p_role_track: call.roleTrack,
    p_phone_e164: call.phoneE164,
    p_trigger_source: call.triggerSource,
    p_created_by: call.createdBy,
    p_auto_call_request_id: call.autoCallRequestId,
    p_company_id: ASSORTED_COMPANY_ID,
    // Before 019 the function does not know this one, so sales and support
    // calls leave it out.
    ...(call.scriptVersionId ? { p_script_version_id: call.scriptVersionId } : {}),
  })
  if (isMissingFunction(error)) {
    if (call.scriptVersionId) return refuse(503, 'not_set_up', 'Job call scripts need migration 019 first.')
    return call.triggerSource === 'hr'
      ? reserveBefore017(serviceSupabase, call, dailyCallCap, now)
      : refuse(503, 'not_set_up', 'Automatic calls need migration 017 first.')
  }
  if (error) return refuse(500, 'error', 'Could not check the call limits.')
  if (typeof data?.id === 'string') return { ok: true, id: data.id }

  switch (data?.reason) {
    case 'daily_limit':
      return refuse(429, 'daily_limit', `Today's limit of ${dailyCallCap} AI calls is reached.`)
    case 'auto_daily_limit':
      return refuse(429, 'auto_daily_limit', "Today's limit of automatic calls is reached.")
    case 'weekly_limit':
      return refuse(429, 'weekly_limit', `This phone number was already called ${MAX_CALLS_PER_WEEK} times in 7 days.`)
    case 'live_call':
      return refuse(409, 'live_call', 'A call to this phone number is already running.')
    case 'script_unavailable':
      return SCRIPT_UNAVAILABLE
    case 'switched_off':
    case 'request_not_ready':
    case 'number_changed':
      return refuse(409, data.reason, 'This automatic call is no longer allowed.')
    default:
      return refuse(500, 'error', 'Could not start the call.')
  }
}

/**
 * HR's calls while migration 017 is not applied: the limits as they were, per
 * candidate and without a lock. Delete this once 017 is on production.
 */
async function reserveBefore017(
  serviceSupabase: SupabaseClient,
  call: NewCall,
  dailyCallCap: number,
  now: Date
): Promise<StartCallResult> {
  const startOfDay = new Date(now)
  startOfDay.setUTCHours(0, 0, 0, 0) // 5 AM in Pakistan, before any calling hours
  const [today, week] = await Promise.all([
    serviceSupabase
      .from('phone_calls')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', ASSORTED_COMPANY_ID)
      .gte('created_at', startOfDay.toISOString()),
    serviceSupabase
      .from('phone_calls')
      .select('id', { count: 'exact', head: true })
      .eq('candidate_id', call.candidateId)
      .gte('created_at', new Date(now.getTime() - 7 * DAY_MS).toISOString()),
  ])
  const countErr = today.error ?? week.error
  if (countErr) {
    return isMissingTable(countErr)
      ? refuse(503, 'not_set_up', 'AI calls need migration 016 first.')
      : refuse(500, 'error', 'Could not check the call limits.')
  }
  if ((today.count ?? 0) >= dailyCallCap) {
    return refuse(429, 'daily_limit', `Today's limit of ${dailyCallCap} AI calls is reached.`)
  }
  if ((week.count ?? 0) >= MAX_CALLS_PER_WEEK) {
    return refuse(429, 'weekly_limit', `This candidate was already called ${MAX_CALLS_PER_WEEK} times in 7 days.`)
  }

  const id = randomUUID()
  const { error } = await serviceSupabase.from('phone_calls').insert({
    id,
    company_id: ASSORTED_COMPANY_ID,
    candidate_id: call.candidateId,
    application_id: call.applicationId,
    role_track: call.roleTrack,
    status: 'calling',
    created_by: call.createdBy,
    created_at: now.toISOString(),
  })
  if (!error) return { ok: true, id }
  return error.code === '23505'
    ? refuse(409, 'live_call', 'A call to this candidate is already running.')
    : refuse(500, 'error', 'Could not start the call.')
}

export async function startScreeningCall(
  serviceSupabase: SupabaseClient,
  params: {
    candidateId: string
    applicationId: string | null
    roleTrack: CallRoleTrack
    /** The approved version to use, when roleTrack is `general`. */
    scriptVersionId?: string | null
    /** Null for an automatic call. */
    createdBy: string | null
    /** Set for an automatic call: the applicant's confirmed request. */
    autoCallRequestId?: string
    now?: Date
  }
): Promise<StartCallResult> {
  const now = params.now ?? new Date()
  const isAuto = params.autoCallRequestId !== undefined
  const missing = missingPhoneCallSettings()
  if (missing.length > 0) {
    return refuse(503, 'not_set_up', `AI calls are not set up yet. Missing in Vercel: ${missing.join(', ')}.`)
  }

  const { data: candidate } = await serviceSupabase
    .from('candidates')
    .select('id, first_name, email, phone_e164')
    .eq('id', params.candidateId)
    .maybeSingle()
  if (!candidate) return refuse(404, 'not_found', 'Candidate not found')
  // Phone numbers come from a public form. A foreign or premium number could
  // make each call expensive.
  if (!isPakistanMobile(candidate.phone_e164)) {
    return refuse(400, 'not_mobile', 'AI calls only go to Pakistani mobile numbers. Please check the phone number.')
  }

  const optOut = await checkCandidateOptOut(serviceSupabase, {
    candidateId: candidate.id,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })
  if (optOut.missingTables || optOut.optedOut || optOut.channelsBlocked.includes('voice')) {
    // Without a record the list could not be read: refused, but not for good.
    const code = optOut.records.length > 0 ? 'opted_out' : 'error'
    return refuse(409, code, `Do not call this candidate. ${optOut.reason ?? ''}`.trim())
  }

  const company = isAuto ? await loadCompanyConfigStrict(serviceSupabase) : await loadCompanyConfig(serviceSupabase)
  if (!company) return refuse(500, 'error', 'Could not load the company settings.')
  const hours = checkCallingHoursPkt(company.channelSettings, now)
  if (!hours.withinHours) return refuse(409, 'outside_hours', `No calls now. ${hours.warning}`)

  let plan: CallPlan
  if (params.roleTrack === 'general') {
    const script = params.scriptVersionId ? await loadScriptVersion(serviceSupabase, params.scriptVersionId) : null
    // Only a first look. The database decides under its lock, and the text of
    // an approved version cannot change after this.
    if (script?.status !== 'approved') return SCRIPT_UNAVAILABLE
    plan = { roleTrack: 'general', script: toSpokenScript(script) }
  } else {
    plan = { roleTrack: params.roleTrack }
  }

  // Saved before dialling, so a call can never exist without a record.
  const reserved = await reserveCall(
    serviceSupabase,
    {
      candidateId: candidate.id,
      applicationId: params.applicationId,
      roleTrack: params.roleTrack,
      scriptVersionId: params.roleTrack === 'general' ? (params.scriptVersionId ?? null) : null,
      phoneE164: candidate.phone_e164,
      createdBy: params.createdBy,
      triggerSource: isAuto ? 'auto' : 'hr',
      autoCallRequestId: params.autoCallRequestId ?? null,
    },
    company.channelSettings.dailyCallCap,
    now
  )
  if (!reserved.ok) return reserved
  const { id } = reserved

  try {
    const providerCallId = await startPhoneCall({
      phoneCallId: id,
      to: candidate.phone_e164,
      assistant: buildCallAssistant({ firstName: candidate.first_name, ...plan }),
    })
    const { error } = await serviceSupabase.from('phone_calls').update({ provider_call_id: providerCallId }).eq('id', id)
    if (error) console.error('[phone-call] Could not save the provider id', { id, error: error.message })
    return { ok: true, id }
  } catch (err) {
    // Vapi may repeat the number in its answer. Keep it out of the log.
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\+?\d{9,}/g, '[number]')
    console.error('[phone-call] Starting failed', { id, reason })
    if (err instanceof CallRefusedError) {
      await finish(serviceSupabase, id, { status: 'failed', error_text: reason })
      return refuse(502, 'provider_refused', `The call could not be made: ${reason}`)
    }
    // The phone may be ringing. The row stays open, which also blocks a second
    // call; Vapi's report or the sweep settles it.
    return refuse(502, 'unconfirmed', 'We could not confirm that the call started. Please check again in 15 minutes before you call again.')
  }
}

async function finish(
  serviceSupabase: SupabaseClient,
  id: string,
  patch: { status: PhoneCallStatus } & Record<string, unknown>
): Promise<void> {
  const { error } = await serviceSupabase
    .from('phone_calls')
    .update({ ended_at: new Date().toISOString(), saving_since: null, error_text: null, ...patch })
    .eq('id', id)
    .in('status', ['calling', 'saving'])
  if (error) throw new Error(`Could not update the call: ${error.message}`)
}

async function loadPhoneCall(serviceSupabase: SupabaseClient, id: string): Promise<PhoneCallRow | null> {
  const { data, error } = await serviceSupabase
    .from('phone_calls')
    .select(PHONE_CALL_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(`Could not load the call: ${error.message}`)
  return data as PhoneCallRow | null
}

const NEVER_REACHED = new Set([
  'customer-did-not-answer',
  'customer-busy',
  'voicemail',
  'silence-timed-out',
  'twilio-failed-to-connect-call',
  'twilio-reported-customer-misdialed',
])

/** Ends without a conversation: the person was not reached, or our setup is wrong. */
function withoutConversation(report: PhoneCallReport): { status: PhoneCallStatus; error_text: string | null } | null {
  // A voicemail greeting is transcribed like a person, so check the reason first.
  if (report.candidateSpoke && report.endedReason !== 'voicemail') return null
  const setupProblem =
    !NEVER_REACHED.has(report.endedReason) && /error|not-valid|not-found|invalid|unallocated/.test(report.endedReason)
  return setupProblem
    ? { status: 'failed', error_text: `The call could not be made (${report.endedReason}).` }
    : { status: 'no_answer', error_text: null }
}

/** Copies the recording into our own storage as a submitted screening. */
async function saveConversation(
  serviceSupabase: SupabaseClient,
  call: PhoneCallRow,
  report: PhoneCallReport
): Promise<void> {
  const recording = await downloadPhoneCallRecording(call.provider_call_id!)
  const audio = sniffAudio(recording)
  if (!audio) throw new Error('The recording is not a sound file')
  if (recording.length > MAX_RECORDING_BYTES) throw new Error('The recording is too large to save')

  // The session takes the call's own id, so a second attempt finds the first.
  const sessionId = call.id
  const endedAt = report.endedAt ?? new Date().toISOString()
  const { error: sessionErr } = await serviceSupabase.from('screening_sessions').upsert(
    {
      id: sessionId,
      candidate_id: call.candidate_id,
      application_id: call.application_id,
      role_track: call.role_track,
      question_set_version: PHONE_QUESTION_SET_VERSION,
      // No link exists for a phone call: nobody ever sees this token.
      token_hash: hashSessionToken(randomBytes(32).toString('base64url')),
      expires_at: endedAt,
      status: 'started',
      started_at: call.created_at,
      invited_by: call.created_by,
      ...(call.script_version_id ? { script_version_id: call.script_version_id } : {}),
    },
    { onConflict: 'id', ignoreDuplicates: true }
  )
  if (sessionErr) throw new Error(`Could not save the screening: ${sessionErr.message}`)

  const storagePath = buildAttemptStoragePath(sessionId, PHONE_TASK_KEY, audio.ext)
  const { error: uploadErr } = await serviceSupabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .upload(storagePath, recording, { contentType: audio.mimeType })
  if (uploadErr) throw new Error(`Could not store the recording: ${uploadErr.message}`)

  // A copy from an attempt that got this far already stays the confirmed one;
  // the daily clean-up removes the extra file.
  const { error: answerErr } = await serviceSupabase.from('screening_answers').upsert(
    {
      session_id: sessionId,
      task_key: PHONE_TASK_KEY,
      storage_path: storagePath,
      mime_type: audio.mimeType,
      file_size_bytes: recording.length,
      duration_seconds: Math.min(report.durationSeconds, CALL_MAX_SECONDS),
      file_hash: sha256Hex(recording),
    },
    { onConflict: 'session_id,task_key', ignoreDuplicates: true }
  )
  if (answerErr) throw new Error(`Could not save the recording: ${answerErr.message}`)

  const { error: submitErr } = await serviceSupabase
    .from('screening_sessions')
    .update({ status: 'submitted', submitted_at: endedAt })
    .eq('id', sessionId)
    .eq('status', 'started')
  if (submitErr) throw new Error(`Could not finish the screening: ${submitErr.message}`)

  await recordUsageEvent(serviceSupabase, {
    eventType: 'call_minute',
    referenceKey: `phone_call:${call.id}`,
    quantity: Math.max(1, Math.ceil(report.durationSeconds / 60)),
    provider: 'vapi',
    referenceType: 'phone_call',
    referenceId: call.id,
    createdBy: call.created_by,
  })
}

/** Takes the right to save this call. Only one request at a time gets it. */
async function claimForSaving(serviceSupabase: SupabaseClient, call: PhoneCallRow): Promise<boolean> {
  const now = Date.now()
  let query = serviceSupabase
    .from('phone_calls')
    .update({ status: 'saving', saving_since: new Date(now).toISOString() })
    .eq('id', call.id)
    .eq('status', call.status)
  if (call.status === 'saving') query = query.lt('saving_since', new Date(now - SAVE_STALE_MS).toISOString())
  const { data, error } = await query.select('id')
  if (error) throw new Error(`Could not update the call: ${error.message}`)
  return Boolean(data && data.length > 0)
}

/**
 * Brings one call up to date with Vapi. Returns true when this run saved the
 * recording, so the caller knows that scoring is next.
 */
export async function syncPhoneCall(
  serviceSupabase: SupabaseClient,
  id: string,
  opts: { providerCallId?: string } = {}
): Promise<boolean> {
  const call = await loadPhoneCall(serviceSupabase, id)
  if (!call || (call.status !== 'calling' && call.status !== 'saving')) return false
  const ageMs = Date.now() - Date.parse(call.created_at)

  if (!call.provider_call_id) {
    if (!opts.providerCallId) {
      if (ageMs > UNCONFIRMED_MS) await finish(serviceSupabase, id, { status: 'failed', error_text: 'The call never started.' })
      return false
    }
    const { error } = await serviceSupabase
      .from('phone_calls')
      .update({ provider_call_id: opts.providerCallId })
      .eq('id', id)
      .is('provider_call_id', null)
    if (error) throw new Error(`Could not update the call: ${error.message}`)
    call.provider_call_id = opts.providerCallId
  }

  let claimed = false
  try {
    const report = await fetchPhoneCall(call.provider_call_id)
    if (!report.ended) {
      if (ageMs > GIVE_UP_MS) await finish(serviceSupabase, id, { status: 'failed', error_text: 'The call never ended.' })
      return false
    }
    claimed = await claimForSaving(serviceSupabase, call)
    if (!claimed) return false

    const facts = {
      ended_reason: report.endedReason,
      duration_seconds: report.durationSeconds,
      provider_cost_usd: report.costUsd,
      ...(report.endedAt ? { ended_at: report.endedAt } : {}),
    }
    const noTalk = withoutConversation(report)
    if (noTalk) {
      await finish(serviceSupabase, id, { ...facts, ...noTalk })
    } else {
      await saveConversation(serviceSupabase, call, report)
      await finish(serviceSupabase, id, { ...facts, status: 'completed', session_id: call.id })
    }

    await deletePhoneCallAtProvider(call.provider_call_id).catch((err) =>
      console.error('[phone-call] Could not delete the copy at Vapi', { id, error: String(err) })
    )
    return !noTalk
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    console.error('[phone-call] Saving failed', { id, reason })
    if (ageMs > GIVE_UP_MS) {
      await finish(serviceSupabase, id, { status: 'failed', error_text: reason.slice(0, 300) })
    } else if (claimed) {
      // Hand it back, so "Check result" or the sweep can try again.
      await serviceSupabase
        .from('phone_calls')
        .update({ status: 'calling', saving_since: null, error_text: reason.slice(0, 300) })
        .eq('id', id)
        .eq('status', 'saving')
    }
    return false
  }
}

/** Sync, then score a recording that was just saved. Can take a few minutes. */
export async function syncAndScorePhoneCall(
  serviceSupabase: SupabaseClient,
  id: string,
  opts: { providerCallId?: string } = {}
): Promise<PhoneCallRow | null> {
  const saved = await syncPhoneCall(serviceSupabase, id, opts)
  if (saved && getVoiceEvaluatorConfig().configured) {
    await runVoiceSessionEvaluation(serviceSupabase, { sessionId: id, evaluatedBy: null })
  }
  return loadPhoneCall(serviceSupabase, id)
}

/**
 * Settles calls whose report never came. Saves only; scoring them waits for
 * "Evaluate pending", because one score can take longer than this job may run.
 */
export async function sweepPhoneCalls(
  serviceSupabase: SupabaseClient,
  deadlineMs: number
): Promise<{ checked: number; error: string | null }> {
  const { data, error } = await serviceSupabase
    .from('phone_calls')
    .select('id')
    .in('status', ['calling', 'saving'])
    .lt('created_at', new Date(Date.now() - UNCONFIRMED_MS).toISOString())
    .order('created_at')
    .limit(20)
  if (error) return { checked: 0, error: isMissingTable(error) ? null : error.message }

  let checked = 0
  for (const row of data ?? []) {
    if (Date.now() > deadlineMs) break
    await syncPhoneCall(serviceSupabase, row.id).catch((err) =>
      console.error('[phone-call] Sweep failed', { id: row.id, error: String(err) })
    )
    checked++
  }
  return { checked, error: null }
}
