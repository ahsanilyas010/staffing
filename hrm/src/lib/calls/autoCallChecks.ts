// Automatic AI calls: the rules that must hold before every message and every
// call, and the private link. autoCalls.ts uses them to send links and start
// calls, the dispatcher to send an undelivered link again.
//
// Nobody watches this work, so a check that cannot be completed is a no.

import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { appUrl } from '@/lib/appUrl'
import {
  checkCallingHoursPkt,
  loadCompanyConfigStrict,
  resolveEffectiveChannels,
  type CompanyChannelSettings,
  type StrictCompanyConfig,
} from '@/lib/company/defaultCompany'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { isPakistanMobile } from '@/lib/phone'
import { missingPhoneCallSettings } from '@/lib/providers/voice'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { spokenName } from './callScript'

export const AUTO_CALL_TEMPLATE_KEY = 'auto_call_confirm'
export const LINK_VALID_MS = 72 * 60 * 60 * 1000

export type AutoCallStopReason =
  | 'candidate_missing'
  | 'applied_before_switch_on'
  | 'application_closed'
  | 'not_mobile'
  | 'number_changed'
  | 'opted_out'
  | 'declined'
  | 'weekly_limit'
  | 'script_unavailable'
  | 'start_unconfirmed'
  | 'link_not_sent'
  | 'link_not_delivered'

export type AutoCallWaitReason =
  | 'not_production'
  | 'settings_unreadable'
  | 'switched_off'
  | 'not_set_up'
  | 'outside_hours'
  | 'check_failed'
  | 'earlier_call_unscored'
  | 'limit_or_busy'

export interface ReachableCandidate {
  id: string
  firstName: string
  phoneE164: string
  applicationId: string | null
}

export type ContactCheck =
  | { ok: true; candidate: ReachableCandidate; company: StrictCompanyConfig }
  /** `stop`: this will not change. Otherwise a later run may try again. */
  | { ok: false; stop: true; reason: AutoCallStopReason }
  | { ok: false; stop: false; reason: AutoCallWaitReason }

const stop = (reason: AutoCallStopReason) => ({ ok: false, stop: true, reason }) as const
const wait = (reason: AutoCallWaitReason) => ({ ok: false, stop: false, reason }) as const

/** Staging and previews use the live database, so only production may act. */
export function isProduction(): boolean {
  return process.env.VERCEL_ENV === 'production'
}

/** Names of the settings that automatic calls still need. Never their values. */
export function missingAutoCallSettings(channels: CompanyChannelSettings): string[] {
  const isSet = (name: string) => Boolean(process.env[name]?.trim())
  const missing = [
    ...missingPhoneCallSettings(),
    ...getVoiceEvaluatorConfig().missing,
    ...['CRON_SECRET', 'APP_BASE_URL', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'].filter((name) => !isSet(name)),
  ]
  const enabled = resolveEffectiveChannels(channels)
  const templateSetting = 'TWILIO_WA_TEMPLATE_AUTO_CALL_CONFIRM'
  const hasTemplate = isSet(templateSetting) || Boolean(channels.whatsappTemplates[AUTO_CALL_TEMPLATE_KEY])
  const smsWorks = enabled.includes('sms') && isSet('TWILIO_SMS_FROM')
  const whatsappWorks = enabled.includes('whatsapp') && isSet('TWILIO_WHATSAPP_FROM') && hasTemplate
  if (!smsWorks && !whatsappWorks) {
    if (enabled.includes('sms')) missing.push('TWILIO_SMS_FROM')
    else if (enabled.includes('whatsapp')) {
      if (!isSet('TWILIO_WHATSAPP_FROM')) missing.push('TWILIO_WHATSAPP_FROM')
      if (!hasTemplate) missing.push(templateSetting)
    } else missing.push('WhatsApp or SMS under Channel Settings')
  }
  return missing
}

/** What must be true whoever the applicant is. */
export async function checkCompanyReady(
  supabase: SupabaseClient,
  now: Date
): Promise<{ ok: true; company: StrictCompanyConfig; since: string } | Extract<ContactCheck, { stop: false }>> {
  if (!isProduction()) return wait('not_production')
  const company = await loadCompanyConfigStrict(supabase)
  if (!company) return wait('settings_unreadable')
  const { enabled, since } = company.autoCalls
  if (!enabled || !since) return wait('switched_off')
  // Includes the voice evaluator, which saves "do not call me again".
  if (missingAutoCallSettings(company.channelSettings).length > 0) return wait('not_set_up')
  if (!checkCallingHoursPkt(company.channelSettings, now).withinHours) return wait('outside_hours')
  return { ok: true, company, since }
}

/** Run before each message, and again before each call. */
export async function checkMayContact(
  supabase: SupabaseClient,
  params: { candidateId: string; /** The number that got the link. */ linkPhoneE164?: string; now: Date }
): Promise<ContactCheck> {
  const ready = await checkCompanyReady(supabase, params.now)
  if (!ready.ok) return ready

  const { data: candidate, error } = await supabase
    .from('candidates')
    .select('id, first_name, email, phone_e164, created_at')
    .eq('id', params.candidateId)
    .maybeSingle()
  if (error) return wait('check_failed')
  if (!candidate) return stop('candidate_missing')
  if (!(Date.parse(candidate.created_at) > Date.parse(ready.since))) return stop('applied_before_switch_on')
  if (params.linkPhoneE164 && candidate.phone_e164 !== params.linkPhoneE164) return stop('number_changed')
  if (!isPakistanMobile(candidate.phone_e164)) return stop('not_mobile')

  const { data: applications, error: applicationsErr } = await supabase
    .from('applications')
    .select('id, status')
    .eq('candidate_id', candidate.id)
    .order('applied_at', { ascending: false })
  if (applicationsErr || !applications) return wait('check_failed')
  const active = applications.find((a) => a.status === 'active')
  if (applications.length > 0 && !active) return stop('application_closed')

  const optOut = await checkCandidateOptOut(supabase, {
    candidateId: candidate.id,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })
  if (optOut.optedOut || optOut.channelsBlocked.includes('voice')) {
    // Without a record, the opt-out list could not be read.
    return optOut.records.length > 0 ? stop('opted_out') : wait('check_failed')
  }

  return {
    ok: true,
    company: ready.company,
    candidate: {
      id: candidate.id,
      firstName: candidate.first_name ?? '',
      phoneE164: candidate.phone_e164,
      applicationId: active?.id ?? null,
    },
  }
}

export function createAutoCallLink(now: Date): { url: string; tokenHash: string; expiresAt: string } {
  const token = randomBytes(24).toString('base64url')
  return {
    url: appUrl(`/confirm-call/${token}`),
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(now.getTime() + LINK_VALID_MS).toISOString(),
  }
}

/** The SMS, and what the log keeps. WhatsApp uses the approved template. */
export function autoCallMessageText(firstName: string, link: string): string {
  const name = firstName.trim() ? spokenName(firstName) : 'there'
  return `Hi ${name}, thank you for applying to Assorted Staffing. For some jobs you can take a short AI phone screening. It takes about four minutes. Open this link to see the jobs, agree and start: ${link}`
}

export async function stopAutoCallRequest(
  supabase: SupabaseClient,
  requestId: string,
  reason: AutoCallStopReason
): Promise<void> {
  const { error } = await supabase
    .from('auto_call_requests')
    .update({ status: 'stopped', stop_reason: reason, claimed_at: null })
    .eq('id', requestId)
    .in('status', ['reserved', 'link_sent', 'confirmed'])
  if (error) console.error('[auto-calls] Could not stop the request', { requestId, error: error.code })
}

/**
 * Twilio could not deliver the link. Checks everything again and gives the
 * request a new link, which replaces the lost one. Returns null when no other
 * message may be sent.
 */
export async function renewAutoCallLink(
  supabase: SupabaseClient,
  candidateId: string,
  now: Date = new Date()
): Promise<{ requestId: string; url: string; phoneE164: string; firstName: string } | null> {
  const { data: request, error } = await supabase
    .from('auto_call_requests')
    .select('id, phone_e164, expires_at')
    .eq('candidate_id', candidateId)
    .in('status', ['reserved', 'link_sent'])
    .maybeSingle()
  if (error || !request || Date.parse(request.expires_at) <= now.getTime()) return null

  const check = await checkMayContact(supabase, { candidateId, linkPhoneE164: request.phone_e164, now })
  if (!check.ok) {
    // Twilio reports a failure once, so there is no later run for this one.
    await stopAutoCallRequest(supabase, request.id, check.stop ? check.reason : 'link_not_delivered')
    return null
  }

  const link = createAutoCallLink(now)
  const { data: renewed, error: renewErr } = await supabase
    .from('auto_call_requests')
    .update({ token_hash: link.tokenHash, expires_at: link.expiresAt })
    .eq('id', request.id)
    .in('status', ['reserved', 'link_sent'])
    .select('id')
  if (renewErr || !renewed || renewed.length === 0) return null
  return {
    requestId: request.id,
    url: link.url,
    phoneE164: check.candidate.phoneE164,
    firstName: check.candidate.firstName,
  }
}
