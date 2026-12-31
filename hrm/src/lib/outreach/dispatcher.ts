// Unified 4-channel candidate outreach dispatcher + async Twilio delivery webhook handler.
//
// Channels (configured per company): whatsapp, sms, email, manual (HR task).
// Guarantees:
//   • `candidate_opt_outs` is checked first and ALWAYS wins.
//   • Every outbound message includes a unique one-click `/opt-out/<token>` link.
//   • WhatsApp uses approved Twilio ContentSid templates + StatusCallback, saved as
//     `accepted` (NOT billed yet); billed only on `delivered`/`read`, and auto-falls
//     back to the next enabled channel on async failure (e.g. error 63016).
//   • SMS computes exact GSM-7 / UCS-2 (Urdu) segment count and bills by segment on
//     webhook `sent`/`delivered` (and auto-falls back on async `failed`/`undelivered`).
//   • Email sends synchronously via Resend (`textToHtml`) and bills 1 email idempotently.
//   • Manual puts an actionable task with draft message + link on `hr_outreach_tasks`.

import type { SupabaseClient } from '@supabase/supabase-js'
import { appUrl } from '@/lib/appUrl'
import {
  AUTO_CALL_TEMPLATE_KEY,
  autoCallMessageText,
  renewAutoCallLink,
  stopAutoCallRequest,
} from '@/lib/calls/autoCallChecks'
import {
  ASSORTED_COMPANY_ID,
  checkCallingHoursPkt,
  loadCompanyConfig,
  loadCompanyConfigStrict,
  resolveEffectiveChannels,
  type OutreachChannel,
} from '@/lib/company/defaultCompany'
import { recordUsageEvent } from '@/lib/metering/usageLedger'
import { isOfferMessage, offerMessage, renewOfferLink } from '@/lib/offers/links'
import { isPakistanMobile, normalizePhone } from '@/lib/phone'
import { sendEmail } from '@/lib/providers/email'
import { sendSms } from '@/lib/providers/sms'
import { sendWhatsAppTemplate } from '@/lib/providers/whatsapp'
import { textToHtml } from '@/lib/security'
import { appendOptOutFooter, checkCandidateOptOut, createOptOutToken } from './optOut'
import { countSmsSegments } from './smsSegments'

/**
 * Messages whose link proves that a phone number belongs to the person. They go
 * to that phone or nowhere: never by email, never through an HR task. Their link
 * is not kept in the log either, so nobody else can open it. And because no
 * person watches them being sent, calling hours and settings are strict.
 */
const PHONE_ONLY_TEMPLATE_KEYS: ReadonlySet<string> = new Set([AUTO_CALL_TEMPLATE_KEY])
const PHONE_CHANNELS: ReadonlySet<OutreachChannel> = new Set<OutreachChannel>(['whatsapp', 'sms'])

export interface ChannelAttempt {
  channel: OutreachChannel
  ok: boolean
  reason?: string
}

export interface OutreachProviders {
  sendWhatsAppTemplate: typeof sendWhatsAppTemplate
  sendSms: typeof sendSms
  sendEmail: typeof sendEmail
}

const DEFAULT_PROVIDERS: OutreachProviders = {
  sendWhatsAppTemplate,
  sendSms,
  sendEmail,
}

export interface SendCandidateOutreachParams {
  companyId?: string
  candidateId: string
  applicationId?: string | null
  templateKey: string
  /** Variables passed to WhatsApp approved template (`{"1": firstName, "2": actionUrl, "3": optOutUrl}`). */
  templateVars?: Record<string, string>
  subject: string
  bodyText: string
  actionUrl?: string | null
  taskTitle?: string
  createdBy?: string | null
  /** Channels already attempted in an earlier async fallback hop. */
  skipChannels?: OutreachChannel[]
  parentMessageId?: string | null
  /** Required for phone-only messages: send only if this is still the number. */
  expectedPhoneE164?: string
  providers?: Partial<OutreachProviders>
  now?: Date
}

export interface SendCandidateOutreachResult {
  ok: boolean
  status: 'accepted' | 'sent' | 'manual_task' | 'opted_out' | 'failed' | 'rate_limited'
  channel: OutreachChannel | null
  messageId: string | null
  taskId: string | null
  smsSegments: number | null
  quietHoursWarning: string | null
  attemptedChannels: ChannelAttempt[]
  error: string | null
}

function getWhatsAppTemplateSid(
  companyTemplates: Record<string, string>,
  templateKey: string
): string | null {
  const fromCompany = companyTemplates[templateKey]?.trim()
  if (fromCompany) return fromCompany
  const envKey = `TWILIO_WA_TEMPLATE_${templateKey.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
  return process.env[envKey]?.trim() || null
}

function notSent(error: string, quietHoursWarning: string | null): SendCandidateOutreachResult {
  return {
    ok: false,
    status: 'failed',
    channel: null,
    messageId: null,
    taskId: null,
    smsSegments: null,
    quietHoursWarning,
    attemptedChannels: [],
    error,
  }
}

export async function sendCandidateOutreach(
  supabase: SupabaseClient,
  params: SendCandidateOutreachParams
): Promise<SendCandidateOutreachResult> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID
  const providers: OutreachProviders = { ...DEFAULT_PROVIDERS, ...params.providers }
  const phoneOnly = PHONE_ONLY_TEMPLATE_KEYS.has(params.templateKey)
  const company = phoneOnly
    ? await loadCompanyConfigStrict(supabase, companyId)
    : await loadCompanyConfig(supabase, companyId)
  if (!company) return notSent('Could not load the company settings.', null)
  const quietCheck = checkCallingHoursPkt(company.channelSettings, params.now)
  if (phoneOnly && !quietCheck.withinHours) return notSent('Outside calling hours.', quietCheck.warning)
  const effectiveChannels = resolveEffectiveChannels(company.channelSettings).filter(
    (ch) => !phoneOnly || PHONE_CHANNELS.has(ch)
  )
  // What the log keeps of the message and its link. Every HR login can read the
  // log, so a link that opens a salary or takes documents is never in it.
  const offerLink = isOfferMessage(params.templateKey)
  const privateLink = phoneOnly || offerLink
  const loggedLink = privateLink ? null : (params.actionUrl ?? null)
  const loggedText = (text: string) =>
    privateLink && params.actionUrl ? text.replaceAll(params.actionUrl, '[private link]') : text
  const skipSet = new Set<OutreachChannel>(params.skipChannels ?? [])
  const attempted: ChannelAttempt[] = []

  // 1. Load candidate contact info first (so opt-outs also check duplicate phone/email records)
  const { data: candidate, error: candErr } = await supabase
    .from('candidates')
    .select('id, first_name, last_name, email, phone, phone_e164')
    .eq('id', params.candidateId)
    .maybeSingle()

  if (candErr || !candidate) {
    return {
      ok: false,
      status: 'failed',
      channel: null,
      messageId: null,
      taskId: null,
      smsSegments: null,
      quietHoursWarning: quietCheck.warning,
      attemptedChannels: [],
      error: 'Candidate not found',
    }
  }

  const candidatePhone =
    (candidate.phone_e164 as string | null) ?? normalizePhone(candidate.phone as string | null)
  const candidateEmail = (candidate.email as string | null)?.trim() || null
  const candidateName = `${candidate.first_name ?? ''} ${candidate.last_name ?? ''}`.trim() || 'Candidate'

  if (phoneOnly && (!isPakistanMobile(candidatePhone) || candidatePhone !== params.expectedPhoneE164)) {
    return notSent('The phone number is not the one this message is for.', quietCheck.warning)
  }

  // 2. Candidate opt-out ALWAYS wins (fail-closed if 015 is not applied yet!)
  const globalOpt = await checkCandidateOptOut(supabase, {
    companyId,
    candidateId: params.candidateId,
    phoneE164: candidatePhone,
    email: candidateEmail,
  })
  if (globalOpt.missingTables) {
    return {
      ok: false,
      status: 'failed',
      channel: null,
      messageId: null,
      taskId: null,
      smsSegments: null,
      quietHoursWarning: quietCheck.warning,
      attemptedChannels: [],
      error: globalOpt.reason ?? 'Migration 015_companies_and_outreach.sql is not applied yet.',
    }
  }
  if (globalOpt.optedOut) {
    const { data: msg } = await supabase
      .from('outreach_messages')
      .insert({
        company_id: companyId,
        candidate_id: params.candidateId,
        application_id: params.applicationId ?? null,
        channel: effectiveChannels[0] ?? 'manual',
        fallback_order: effectiveChannels,
        attempted_channels: [],
        template_key: params.templateKey,
        subject: params.subject,
        body_text: loggedText(params.bodyText),
        action_url: loggedLink,
        status: 'opted_out',
        error_text: globalOpt.reason,
        parent_message_id: params.parentMessageId ?? null,
        created_by: params.createdBy ?? null,
      })
      .select('id')
      .maybeSingle()

    return {
      ok: false,
      status: 'opted_out',
      channel: null,
      messageId: (msg?.id as string | undefined) ?? null,
      taskId: null,
      smsSegments: null,
      quietHoursWarning: quietCheck.warning,
      attemptedChannels: [],
      error: globalOpt.reason ?? 'Candidate opted out',
    }
  }

  // 3. Check daily automated message cap for this company (fail-closed if 015 missing)
  const startOfDayUtc = new Date(params.now ?? Date.now())
  startOfDayUtc.setUTCHours(0, 0, 0, 0)
  const { count: todaySentCount, error: capErr } = await supabase
    .from('outreach_messages')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .in('status', ['accepted', 'sent', 'delivered'])
    .gte('created_at', startOfDayUtc.toISOString())

  if (capErr) {
    return {
      ok: false,
      status: 'failed',
      channel: null,
      messageId: null,
      taskId: null,
      smsSegments: null,
      quietHoursWarning: quietCheck.warning,
      attemptedChannels: [],
      error:
        capErr.code === '42P01' || capErr.code === 'PGRST205'
          ? 'Outreach is disabled until migration 015_companies_and_outreach.sql is applied.'
          : `Could not verify outreach quota: ${capErr.message}`,
    }
  }

  const dailyCapped = (todaySentCount ?? 0) >= company.channelSettings.dailyMessageCap

  const candidatesToTry = effectiveChannels.filter((ch) => !skipSet.has(ch))

  /**
   * Reserves an `outreach_messages` row BEFORE calling any external provider so:
   *  - the `/opt-out/<token>` link is guaranteed persisted before delivery, and
   *  - a fast Twilio StatusCallback always finds a row to update or fall back from.
   */
  const reserveMessageRow = async (opts: {
    channel: OutreachChannel
    bodyText: string
    tokenHash: string
    templateVars?: Record<string, string>
    smsSegments?: number
    status: 'accepted' | 'manual_task'
  }): Promise<{ id: string | null; error: string | null }> => {
    const { data: saved, error: saveErr } = await supabase
      .from('outreach_messages')
      .insert({
        company_id: companyId,
        candidate_id: params.candidateId,
        application_id: params.applicationId ?? null,
        channel: opts.channel,
        fallback_order: effectiveChannels,
        attempted_channels: attempted,
        template_key: params.templateKey,
        template_vars: privateLink ? {} : (opts.templateVars ?? {}),
        subject: params.subject,
        body_text: loggedText(opts.bodyText),
        action_url: loggedLink,
        sms_segments: opts.smsSegments ?? null,
        opt_out_token_hash: opts.tokenHash,
        status: opts.status,
        parent_message_id: params.parentMessageId ?? null,
        created_by: params.createdBy ?? null,
      })
      .select('id')
      .maybeSingle()

    if (saveErr || !saved?.id) {
      return {
        id: null,
        error: saveErr?.message ?? 'Could not persist outreach_messages row before send',
      }
    }
    return { id: String(saved.id), error: null }
  }

  for (const channel of candidatesToTry) {
    // Check channel-specific opt-out
    if (channel !== 'manual' && globalOpt.channelsBlocked.includes(channel)) {
      attempted.push({ channel, ok: false, reason: `Candidate opted out of ${channel}` })
      continue
    }

    if (channel !== 'manual' && dailyCapped) {
      attempted.push({ channel, ok: false, reason: 'Daily company message cap reached' })
      continue
    }

    // Fresh unique opt-out token per channel attempt
    const { rawToken, tokenHash } = createOptOutToken()
    const optOutUrl = appUrl(`/opt-out/${rawToken}`)
    const bodyWithOptOut = appendOptOutFooter(params.bodyText, optOutUrl)

    if (channel === 'whatsapp') {
      if (!candidatePhone) {
        attempted.push({ channel, ok: false, reason: 'Candidate has no valid E.164 phone number' })
        continue
      }
      const contentSid = getWhatsAppTemplateSid(
        company.channelSettings.whatsappTemplates,
        params.templateKey
      )
      if (!contentSid) {
        attempted.push({
          channel,
          ok: false,
          reason: `No approved WhatsApp ContentSid configured for template "${params.templateKey}"`,
        })
        continue
      }

      const contentVariables: Record<string, string> = {
        '1': (candidate.first_name as string) || 'Candidate',
        ...(params.actionUrl ? { '2': params.actionUrl } : {}),
        ...(params.templateVars ?? {}),
        opt_out_url: optOutUrl,
      }

      const reserved = await reserveMessageRow({
        channel: 'whatsapp',
        bodyText: bodyWithOptOut,
        tokenHash,
        templateVars: contentVariables,
        status: 'accepted',
      })
      if (!reserved.id) {
        return {
          ok: false,
          status: 'failed',
          channel: null,
          messageId: null,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: `Aborted send because log row could not be saved: ${reserved.error}`,
        }
      }

      const statusCallbackUrl = appUrl(`/api/webhooks/twilio/status?msgId=${encodeURIComponent(reserved.id)}`)

      try {
        const res = await providers.sendWhatsAppTemplate({
          to: candidatePhone,
          contentSid,
          contentVariables,
          statusCallbackUrl,
        })
        attempted.push({ channel, ok: true })

        await supabase
          .from('outreach_messages')
          .update({
            provider_message_id: res.sid,
            attempted_channels: attempted,
            sent_at: new Date(params.now ?? Date.now()).toISOString(),
          })
          .eq('id', reserved.id)
          .in('status', ['accepted', 'sent', 'delivered', 'failed'])

        return {
          ok: true,
          status: 'accepted',
          channel: 'whatsapp',
          messageId: reserved.id,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'WhatsApp send failed'
        attempted.push({ channel, ok: false, reason })
        await supabase
          .from('outreach_messages')
          .update({
            status: 'failed',
            attempted_channels: attempted,
            error_text: reason.slice(0, 500),
          })
          .eq('id', reserved.id)
          .in('status', ['accepted'])
        continue
      }
    }

    if (channel === 'sms') {
      if (!candidatePhone) {
        attempted.push({ channel, ok: false, reason: 'Candidate has no valid E.164 phone number' })
        continue
      }

      const segmentInfo = countSmsSegments(bodyWithOptOut)
      const reserved = await reserveMessageRow({
        channel: 'sms',
        bodyText: bodyWithOptOut,
        tokenHash,
        smsSegments: segmentInfo.segments,
        status: 'accepted',
      })
      if (!reserved.id) {
        return {
          ok: false,
          status: 'failed',
          channel: null,
          messageId: null,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: `Aborted send because log row could not be saved: ${reserved.error}`,
        }
      }

      const statusCallbackUrl = appUrl(`/api/webhooks/twilio/status?msgId=${encodeURIComponent(reserved.id)}`)

      try {
        const res = await providers.sendSms(candidatePhone, bodyWithOptOut, {
          statusCallbackUrl,
        })
        attempted.push({ channel, ok: true })

        await supabase
          .from('outreach_messages')
          .update({
            provider_message_id: res.sid,
            attempted_channels: attempted,
            sent_at: new Date(params.now ?? Date.now()).toISOString(),
          })
          .eq('id', reserved.id)
          .in('status', ['accepted', 'sent', 'delivered', 'failed'])

        return {
          ok: true,
          status: 'accepted',
          channel: 'sms',
          messageId: reserved.id,
          taskId: null,
          smsSegments: segmentInfo.segments,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'SMS send failed'
        attempted.push({ channel, ok: false, reason })
        await supabase
          .from('outreach_messages')
          .update({
            status: 'failed',
            attempted_channels: attempted,
            error_text: reason.slice(0, 500),
          })
          .eq('id', reserved.id)
          .in('status', ['accepted'])
        continue
      }
    }

    if (channel === 'email') {
      if (!candidateEmail) {
        attempted.push({ channel, ok: false, reason: 'Candidate has no email address' })
        continue
      }
      if (!process.env.RESEND_API_KEY?.trim() && !params.providers?.sendEmail) {
        attempted.push({ channel, ok: false, reason: 'Email provider is not configured (missing RESEND_API_KEY)' })
        continue
      }

      const reserved = await reserveMessageRow({
        channel: 'email',
        bodyText: bodyWithOptOut,
        tokenHash,
        status: 'accepted',
      })
      if (!reserved.id) {
        return {
          ok: false,
          status: 'failed',
          channel: null,
          messageId: null,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: `Aborted send because log row could not be saved: ${reserved.error}`,
        }
      }

      try {
        const res = await providers.sendEmail({
          to: candidateEmail,
          subject: params.subject,
          html: textToHtml(bodyWithOptOut),
        })
        attempted.push({ channel, ok: true })

        const nowIso = new Date(params.now ?? Date.now()).toISOString()
        await supabase
          .from('outreach_messages')
          .update({
            status: 'sent',
            provider_message_id: res.id,
            attempted_channels: attempted,
            sent_at: nowIso,
            delivered_at: nowIso,
          })
          .eq('id', reserved.id)
          .in('status', ['accepted'])

        await recordUsageEvent(supabase, {
          companyId,
          eventType: 'email',
          referenceKey: `outreach_msg:${reserved.id}`,
          quantity: 1,
          provider: 'resend',
          modelOrChannel: 'email',
          referenceType: 'outreach_message',
          referenceId: reserved.id,
          createdBy: params.createdBy ?? null,
          pricingOverride: company.pricingSettings,
        })

        return {
          ok: true,
          status: 'sent',
          channel: 'email',
          messageId: reserved.id,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Email send failed'
        attempted.push({ channel, ok: false, reason })
        await supabase
          .from('outreach_messages')
          .update({
            status: 'failed',
            attempted_channels: attempted,
            error_text: reason.slice(0, 500),
          })
          .eq('id', reserved.id)
          .in('status', ['accepted'])
        continue
      }
    }

    if (channel === 'manual') {
      attempted.push({ channel: 'manual', ok: true })

      const reserved = await reserveMessageRow({
        channel: 'manual',
        bodyText: bodyWithOptOut,
        tokenHash,
        status: 'manual_task',
      })
      if (!reserved.id) {
        return {
          ok: false,
          status: 'failed',
          channel: null,
          messageId: null,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: `Could not create manual task log row: ${reserved.error}`,
        }
      }

      const messageId = reserved.id
      const priorFailures = attempted
        .filter((a) => !a.ok)
        .map((a) => `${a.channel}: ${a.reason}`)
        .join('; ')

      const { data: task } = await supabase
        .from('hr_outreach_tasks')
        .insert({
          company_id: companyId,
          candidate_id: params.candidateId,
          outreach_message_id: messageId,
          task_type: params.templateKey,
          title: params.taskTitle ?? `Send ${params.templateKey.replace(/_/g, ' ')} to ${candidateName}`,
          instructions: offerLink
            ? 'The private link is not saved here. An admin or recruiter copies it when it is made, or makes a new one: on the candidate page for an offer, on the Onboarding page for documents.'
            : priorFailures
            ? `Automated channels unavailable (${priorFailures}). Send manually via WhatsApp/Phone/Email.`
            : 'Send manually via WhatsApp, phone, or email and mark done.',
          draft_message: loggedText(bodyWithOptOut),
          action_url: loggedLink,
          status: 'open',
          created_by: params.createdBy ?? null,
        })
        .select('id')
        .maybeSingle()

      return {
        ok: true,
        status: 'manual_task',
        channel: 'manual',
        messageId,
        taskId: (task?.id as string | undefined) ?? null,
        smsSegments: null,
        quietHoursWarning: quietCheck.warning,
        attemptedChannels: attempted,
        error: null,
      }
    }
  }

  // All enabled channels failed or were skipped
  const failReason = attempted.map((a) => `${a.channel}: ${a.reason ?? 'failed'}`).join('; ') || 'No channels enabled'
  const finalStatus = dailyCapped ? 'rate_limited' : 'failed'

  const { data: msg } = await supabase
    .from('outreach_messages')
    .insert({
      company_id: companyId,
      candidate_id: params.candidateId,
      application_id: params.applicationId ?? null,
      channel: candidatesToTry[0] ?? 'manual',
      fallback_order: effectiveChannels,
      attempted_channels: attempted,
      template_key: params.templateKey,
      subject: params.subject,
      body_text: loggedText(params.bodyText),
      action_url: loggedLink,
      status: finalStatus,
      error_text: failReason.slice(0, 500),
      parent_message_id: params.parentMessageId ?? null,
      created_by: params.createdBy ?? null,
    })
    .select('id')
    .maybeSingle()

  return {
    ok: false,
    status: finalStatus,
    channel: null,
    messageId: (msg?.id as string | undefined) ?? null,
    taskId: null,
    smsSegments: null,
    quietHoursWarning: quietCheck.warning,
    attemptedChannels: attempted,
    error: failReason,
  }
}

export interface HandleTwilioStatusParams {
  messageSid: string
  outreachMessageId?: string | null
  messageStatus: string
  errorCode?: string | null
  errorMessage?: string | null
  providers?: Partial<OutreachProviders>
}

export interface HandleTwilioStatusResult {
  handled: boolean
  action: 'billed' | 'status_updated' | 'fallback_triggered' | 'ignored' | 'not_found'
  fallbackResult?: SendCandidateOutreachResult
}

/**
 * Processes Twilio's asynchronous `StatusCallback` for WhatsApp and SMS.
 *   • WhatsApp bills ONLY on `delivered` or `read` (never on `accepted`/`queued`).
 *   • SMS bills by segment count (`sms_segments`) ONLY on `delivered` (NOT `sent`,
 *     so an SMS that fails/undelivers after `sent` bills $0 and still falls back).
 *   • On `failed` or `undelivered` (e.g., WhatsApp error 63016), does NOT bill and
 *     automatically falls back to the next channel in the company's `fallback_order`.
 */
export async function handleTwilioDeliveryStatus(
  serviceSupabase: SupabaseClient,
  params: HandleTwilioStatusParams
): Promise<HandleTwilioStatusResult> {
  const statusLower = params.messageStatus.trim().toLowerCase()
  if (!params.messageSid && !params.outreachMessageId) {
    return { handled: false, action: 'not_found' }
  }

  let msg: Record<string, unknown> | null = null
  if (params.messageSid) {
    const { data } = await serviceSupabase
      .from('outreach_messages')
      .select(
        'id, company_id, candidate_id, application_id, channel, fallback_order, attempted_channels, template_key, template_vars, subject, body_text, action_url, sms_segments, status, created_by'
      )
      .eq('provider_message_id', params.messageSid)
      .maybeSingle()
    msg = (data as Record<string, unknown> | null) ?? null
  }

  if (!msg && params.outreachMessageId) {
    const { data } = await serviceSupabase
      .from('outreach_messages')
      .select(
        'id, company_id, candidate_id, application_id, channel, fallback_order, attempted_channels, template_key, template_vars, subject, body_text, action_url, sms_segments, status, created_by'
      )
      .eq('id', params.outreachMessageId)
      .maybeSingle()
    msg = (data as Record<string, unknown> | null) ?? null
  }

  if (!msg) return { handled: false, action: 'not_found' }

  const channel = msg.channel as OutreachChannel
  const isDeliverySuccess =
    statusLower === 'delivered' || (channel === 'whatsapp' && statusLower === 'read')
  const isIntermediateSent = channel === 'sms' && statusLower === 'sent'
  const isDeliveryFailure = statusLower === 'failed' || statusLower === 'undelivered'

  if (isIntermediateSent) {
    await serviceSupabase
      .from('outreach_messages')
      .update({ status: 'sent' })
      .eq('id', msg.id)
      .in('status', ['accepted'])
    return { handled: true, action: 'status_updated' }
  }

  if (isDeliverySuccess) {
    // Atomic flip from `accepted` -> `delivered` (idempotent if Twilio retries webhook)
    const { data: flipped } = await serviceSupabase
      .from('outreach_messages')
      .update({
        status: 'delivered',
        delivered_at: new Date().toISOString(),
      })
      .eq('id', msg.id)
      .in('status', ['accepted', 'sent'])
      .select('id')

    if (!flipped || flipped.length === 0) {
      return { handled: true, action: 'ignored' }
    }

    const quantity = channel === 'sms' ? Math.max(1, Number(msg.sms_segments) || 1) : 1
    await recordUsageEvent(serviceSupabase, {
      companyId: msg.company_id as string,
      eventType: channel === 'sms' ? 'sms' : 'whatsapp',
      referenceKey: `outreach_msg:${msg.id}`,
      quantity,
      provider: 'twilio',
      modelOrChannel: channel,
      referenceType: 'outreach_message',
      referenceId: msg.id as string,
      metadata: {
        provider_message_id: params.messageSid,
        twilio_status: statusLower,
        ...(channel === 'sms' ? { sms_segments: quantity } : {}),
      },
      createdBy: (msg.created_by as string | null) ?? null,
    })

    return { handled: true, action: 'billed' }
  }

  if (isDeliveryFailure) {
    // Atomic flip from `accepted` -> `failed` so duplicate failure webhooks never trigger two fallbacks
    const { data: flipped } = await serviceSupabase
      .from('outreach_messages')
      .update({
        status: 'failed',
        provider_error_code: params.errorCode ?? null,
        error_text:
          params.errorMessage ??
          `Twilio async delivery failure (${statusLower}${params.errorCode ? `, code ${params.errorCode}` : ''})`,
      })
      .eq('id', msg.id)
      .in('status', ['accepted', 'sent'])
      .select('id')

    if (!flipped || flipped.length === 0) {
      return { handled: true, action: 'ignored' }
    }

    const templateKey = msg.template_key as string
    const priorAttempts = Array.isArray(msg.attempted_channels)
      ? (msg.attempted_channels as ChannelAttempt[]).map((a) => a.channel)
      : []
    const skipChannels = Array.from(new Set<OutreachChannel>([...priorAttempts, channel]))

    if (templateKey === AUTO_CALL_TEMPLATE_KEY) {
      // Its link is not in the log, and everything may have changed since. So
      // check again, and send a new link that replaces the undelivered one.
      const candidateId = msg.candidate_id as string
      const link = await renewAutoCallLink(serviceSupabase, candidateId)
      if (!link) return { handled: true, action: 'status_updated' }
      const fallbackResult = await sendCandidateOutreach(serviceSupabase, {
        companyId: msg.company_id as string,
        candidateId,
        applicationId: (msg.application_id as string | null) ?? null,
        templateKey,
        subject: (msg.subject as string | null) ?? 'Your phone screening',
        bodyText: autoCallMessageText(link.firstName, link.url),
        actionUrl: link.url,
        expectedPhoneE164: link.phoneE164,
        skipChannels,
        parentMessageId: msg.id as string,
        providers: params.providers,
      })
      if (!fallbackResult.ok) await stopAutoCallRequest(serviceSupabase, link.requestId, 'link_not_delivered')
      return { handled: true, action: 'fallback_triggered', fallbackResult }
    }

    if (isOfferMessage(templateKey)) {
      // Its link is not in the log either. Make a new one only if a message can
      // still carry it: a task for HR cannot, and HR may be using the old link.
      const canStillSend = ((msg.fallback_order as OutreachChannel[] | null) ?? []).some(
        (ch) => ch !== 'manual' && !skipChannels.includes(ch)
      )
      const candidateId = msg.candidate_id as string
      const applicationId = (msg.application_id as string | null) ?? null
      const link = canStillSend ? await renewOfferLink(serviceSupabase, templateKey, applicationId) : null
      // No longer open: answered, withdrawn, expired or finished.
      if (canStillSend && !link) return { handled: true, action: 'status_updated' }
      const { data: person } = await serviceSupabase
        .from('candidates')
        .select('first_name')
        .eq('id', candidateId)
        .maybeSingle()
      const text = offerMessage(templateKey, person?.first_name, link ?? '[private link]')
      const fallbackResult = await sendCandidateOutreach(serviceSupabase, {
        companyId: msg.company_id as string,
        candidateId,
        applicationId,
        templateKey,
        subject: text.subject,
        bodyText: text.body,
        actionUrl: link,
        createdBy: (msg.created_by as string | null) ?? null,
        skipChannels,
        parentMessageId: msg.id as string,
        providers: params.providers,
      })
      return { handled: true, action: 'fallback_triggered', fallbackResult }
    }

    // Strip prior opt-out footer so fallback generates a fresh clean body + opt-out link
    const baseBody = String(msg.body_text ?? '').replace(/\n\nOpt out: https?:\/\/\S+$/, '')

    const fallbackResult = await sendCandidateOutreach(serviceSupabase, {
      companyId: msg.company_id as string,
      candidateId: msg.candidate_id as string,
      applicationId: (msg.application_id as string | null) ?? null,
      templateKey,
      templateVars: (msg.template_vars as Record<string, string> | null) ?? undefined,
      subject: (msg.subject as string | null) ?? 'Update from Assorted Staffing',
      bodyText: baseBody,
      actionUrl: (msg.action_url as string | null) ?? null,
      createdBy: (msg.created_by as string | null) ?? null,
      skipChannels,
      parentMessageId: msg.id as string,
      providers: params.providers,
    })

    return { handled: true, action: 'fallback_triggered', fallbackResult }
  }

  return { handled: true, action: 'ignored' }
}
