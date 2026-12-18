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
  ASSORTED_COMPANY_ID,
  checkCallingHoursPkt,
  loadCompanyConfig,
  resolveEffectiveChannels,
  type OutreachChannel,
} from '@/lib/company/defaultCompany'
import { recordUsageEvent } from '@/lib/metering/usageLedger'
import { normalizePhone } from '@/lib/phone'
import { sendEmail } from '@/lib/providers/email'
import { sendSms } from '@/lib/providers/sms'
import { sendWhatsAppTemplate } from '@/lib/providers/whatsapp'
import { textToHtml } from '@/lib/security'
import { appendOptOutFooter, checkCandidateOptOut, createOptOutToken } from './optOut'
import { countSmsSegments } from './smsSegments'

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

export async function sendCandidateOutreach(
  supabase: SupabaseClient,
  params: SendCandidateOutreachParams
): Promise<SendCandidateOutreachResult> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID
  const providers: OutreachProviders = { ...DEFAULT_PROVIDERS, ...params.providers }
  const company = await loadCompanyConfig(supabase, companyId)
  const quietCheck = checkCallingHoursPkt(company.channelSettings, params.now)
  const effectiveChannels = resolveEffectiveChannels(company.channelSettings)
  const skipSet = new Set<OutreachChannel>(params.skipChannels ?? [])
  const attempted: ChannelAttempt[] = []

  // 1. Candidate opt-out ALWAYS wins (single source of truth: candidate_opt_outs)
  const globalOpt = await checkCandidateOptOut(supabase, {
    companyId,
    candidateId: params.candidateId,
  })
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
        body_text: params.bodyText,
        action_url: params.actionUrl ?? null,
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

  // 2. Load candidate contact info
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

  // 3. Check daily automated message cap for this company
  const startOfDayUtc = new Date(params.now ?? Date.now())
  startOfDayUtc.setUTCHours(0, 0, 0, 0)
  const { count: todaySentCount } = await supabase
    .from('outreach_messages')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .in('status', ['accepted', 'sent', 'delivered'])
    .gte('created_at', startOfDayUtc.toISOString())

  const dailyCapped = (todaySentCount ?? 0) >= company.channelSettings.dailyMessageCap

  // 4. Generate unique one-click opt-out token & append to message body
  const { rawToken, tokenHash } = createOptOutToken()
  const optOutUrl = appUrl(`/opt-out/${rawToken}`)
  const bodyWithOptOut = appendOptOutFooter(params.bodyText, optOutUrl)
  const statusCallbackUrl = appUrl('/api/webhooks/twilio/status')

  const candidatesToTry = effectiveChannels.filter((ch) => !skipSet.has(ch))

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

      try {
        const res = await providers.sendWhatsAppTemplate({
          to: candidatePhone,
          contentSid,
          contentVariables,
          statusCallbackUrl,
        })
        attempted.push({ channel, ok: true })

        // Status is `accepted` (NOT billed yet; billed on Twilio StatusCallback `delivered`/`read`)
        const { data: msg } = await supabase
          .from('outreach_messages')
          .insert({
            company_id: companyId,
            candidate_id: params.candidateId,
            application_id: params.applicationId ?? null,
            channel: 'whatsapp',
            fallback_order: effectiveChannels,
            attempted_channels: attempted,
            template_key: params.templateKey,
            template_vars: contentVariables,
            subject: params.subject,
            body_text: bodyWithOptOut,
            action_url: params.actionUrl ?? null,
            opt_out_token_hash: tokenHash,
            status: 'accepted',
            provider_message_id: res.sid,
            parent_message_id: params.parentMessageId ?? null,
            created_by: params.createdBy ?? null,
            sent_at: new Date(params.now ?? Date.now()).toISOString(),
          })
          .select('id')
          .maybeSingle()

        return {
          ok: true,
          status: 'accepted',
          channel: 'whatsapp',
          messageId: (msg?.id as string | undefined) ?? null,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        attempted.push({
          channel,
          ok: false,
          reason: err instanceof Error ? err.message : 'WhatsApp send failed',
        })
        continue
      }
    }

    if (channel === 'sms') {
      if (!candidatePhone) {
        attempted.push({ channel, ok: false, reason: 'Candidate has no valid E.164 phone number' })
        continue
      }

      const segmentInfo = countSmsSegments(bodyWithOptOut)

      try {
        const res = await providers.sendSms(candidatePhone, bodyWithOptOut, {
          statusCallbackUrl,
        })
        attempted.push({ channel, ok: true })

        // Status is `accepted`; billed by `sms_segments` when Twilio webhook reports `sent`/`delivered`
        const { data: msg } = await supabase
          .from('outreach_messages')
          .insert({
            company_id: companyId,
            candidate_id: params.candidateId,
            application_id: params.applicationId ?? null,
            channel: 'sms',
            fallback_order: effectiveChannels,
            attempted_channels: attempted,
            template_key: params.templateKey,
            subject: params.subject,
            body_text: bodyWithOptOut,
            action_url: params.actionUrl ?? null,
            sms_segments: segmentInfo.segments,
            opt_out_token_hash: tokenHash,
            status: 'accepted',
            provider_message_id: res.sid,
            parent_message_id: params.parentMessageId ?? null,
            created_by: params.createdBy ?? null,
            sent_at: new Date(params.now ?? Date.now()).toISOString(),
          })
          .select('id')
          .maybeSingle()

        return {
          ok: true,
          status: 'accepted',
          channel: 'sms',
          messageId: (msg?.id as string | undefined) ?? null,
          taskId: null,
          smsSegments: segmentInfo.segments,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        attempted.push({
          channel,
          ok: false,
          reason: err instanceof Error ? err.message : 'SMS send failed',
        })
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

      try {
        const res = await providers.sendEmail({
          to: candidateEmail,
          subject: params.subject,
          html: textToHtml(bodyWithOptOut),
        })
        attempted.push({ channel, ok: true })

        const nowIso = new Date(params.now ?? Date.now()).toISOString()
        const { data: msg } = await supabase
          .from('outreach_messages')
          .insert({
            company_id: companyId,
            candidate_id: params.candidateId,
            application_id: params.applicationId ?? null,
            channel: 'email',
            fallback_order: effectiveChannels,
            attempted_channels: attempted,
            template_key: params.templateKey,
            subject: params.subject,
            body_text: bodyWithOptOut,
            action_url: params.actionUrl ?? null,
            opt_out_token_hash: tokenHash,
            status: 'sent',
            provider_message_id: res.id,
            parent_message_id: params.parentMessageId ?? null,
            created_by: params.createdBy ?? null,
            sent_at: nowIso,
            delivered_at: nowIso,
          })
          .select('id')
          .maybeSingle()

        const messageId = (msg?.id as string | undefined) ?? null
        await recordUsageEvent(supabase, {
          companyId,
          eventType: 'email',
          referenceKey: `outreach_msg:${messageId ?? res.id}`,
          quantity: 1,
          provider: 'resend',
          modelOrChannel: 'email',
          referenceType: 'outreach_message',
          referenceId: messageId,
          createdBy: params.createdBy ?? null,
          pricingOverride: company.pricingSettings,
        })

        return {
          ok: true,
          status: 'sent',
          channel: 'email',
          messageId,
          taskId: null,
          smsSegments: null,
          quietHoursWarning: quietCheck.warning,
          attemptedChannels: attempted,
          error: null,
        }
      } catch (err) {
        attempted.push({
          channel,
          ok: false,
          reason: err instanceof Error ? err.message : 'Email send failed',
        })
        continue
      }
    }

    if (channel === 'manual') {
      attempted.push({ channel: 'manual', ok: true })

      const { data: msg } = await supabase
        .from('outreach_messages')
        .insert({
          company_id: companyId,
          candidate_id: params.candidateId,
          application_id: params.applicationId ?? null,
          channel: 'manual',
          fallback_order: effectiveChannels,
          attempted_channels: attempted,
          template_key: params.templateKey,
          subject: params.subject,
          body_text: bodyWithOptOut,
          action_url: params.actionUrl ?? null,
          opt_out_token_hash: tokenHash,
          status: 'manual_task',
          parent_message_id: params.parentMessageId ?? null,
          created_by: params.createdBy ?? null,
        })
        .select('id')
        .maybeSingle()

      const messageId = (msg?.id as string | undefined) ?? null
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
          instructions: priorFailures
            ? `Automated channels unavailable (${priorFailures}). Send manually via WhatsApp/Phone/Email.`
            : 'Send manually via WhatsApp, phone, or email and mark done.',
          draft_message: bodyWithOptOut,
          action_url: params.actionUrl ?? null,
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
      body_text: bodyWithOptOut,
      action_url: params.actionUrl ?? null,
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
  messageStatus: string
  errorCode?: string | null
  errorMessage?: string | null
  providers?: Partial<OutreachProviders>
}

export interface HandleTwilioStatusResult {
  handled: boolean
  action: 'billed' | 'fallback_triggered' | 'ignored' | 'not_found'
  fallbackResult?: SendCandidateOutreachResult
}

/**
 * Processes Twilio's asynchronous `StatusCallback` for WhatsApp and SMS.
 *   • WhatsApp bills ONLY on `delivered` or `read` (never on `accepted`/`queued`).
 *   • SMS bills by segment count (`sms_segments`) on `sent` or `delivered`.
 *   • On `failed` or `undelivered` (e.g., WhatsApp error 63016), does NOT bill and
 *     automatically falls back to the next channel in the company's `fallback_order`.
 */
export async function handleTwilioDeliveryStatus(
  serviceSupabase: SupabaseClient,
  params: HandleTwilioStatusParams
): Promise<HandleTwilioStatusResult> {
  const statusLower = params.messageStatus.trim().toLowerCase()
  if (!params.messageSid) return { handled: false, action: 'not_found' }

  const { data: msg } = await serviceSupabase
    .from('outreach_messages')
    .select(
      'id, company_id, candidate_id, application_id, channel, fallback_order, attempted_channels, template_key, template_vars, subject, body_text, action_url, sms_segments, status, created_by'
    )
    .eq('provider_message_id', params.messageSid)
    .maybeSingle()

  if (!msg) return { handled: false, action: 'not_found' }

  const channel = msg.channel as OutreachChannel
  const isDeliverySuccess =
    (channel === 'whatsapp' && (statusLower === 'delivered' || statusLower === 'read')) ||
    (channel === 'sms' && (statusLower === 'delivered' || statusLower === 'sent'))
  const isDeliveryFailure = statusLower === 'failed' || statusLower === 'undelivered'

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

    const priorAttempts = Array.isArray(msg.attempted_channels)
      ? (msg.attempted_channels as ChannelAttempt[]).map((a) => a.channel)
      : []
    const skipChannels = Array.from(new Set<OutreachChannel>([...priorAttempts, channel]))

    // Strip prior opt-out footer so fallback generates a fresh clean body + opt-out link
    const baseBody = String(msg.body_text ?? '').replace(/\n\nOpt out: https?:\/\/\S+$/, '')

    const fallbackResult = await sendCandidateOutreach(serviceSupabase, {
      companyId: msg.company_id as string,
      candidateId: msg.candidate_id as string,
      applicationId: (msg.application_id as string | null) ?? null,
      templateKey: msg.template_key as string,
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
