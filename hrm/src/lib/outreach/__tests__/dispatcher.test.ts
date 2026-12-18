import { describe, expect, it, vi } from 'vitest'
import { ASSORTED_COMPANY_ID, DEFAULT_CHANNEL_SETTINGS, DEFAULT_PRICING_SETTINGS } from '@/lib/company/defaultCompany'
import { handleTwilioDeliveryStatus, sendCandidateOutreach } from '../dispatcher'

function createMockDb(opts: {
  optedOutChannels?: string[]
  whatsappTemplates?: Record<string, string>
  candidate?: {
    id: string
    first_name: string
    last_name: string
    email: string | null
    phone: string | null
    phone_e164: string | null
  }
}) {
  const outreachMessages: Array<Record<string, unknown>> = []
  const hrTasks: Array<Record<string, unknown>> = []
  const usageEvents: Array<Record<string, unknown>> = []
  let msgSeq = 1
  let taskSeq = 1

  const supabase = {
    from: (table: string) => {
      if (table === 'companies') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: ASSORTED_COMPANY_ID,
                  slug: 'assorted-staffing',
                  name: 'Assorted Staffing',
                  channel_settings: {
                    ...DEFAULT_CHANNEL_SETTINGS,
                    whatsappTemplates: opts.whatsappTemplates ?? {},
                  },
                  pricing_settings: DEFAULT_PRICING_SETTINGS,
                },
                error: null,
              }),
            }),
          }),
        }
      }

      if (table === 'candidate_opt_outs') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: (opts.optedOutChannels ?? []).map((channel) => ({
                  channel,
                  reason: `Opted out of ${channel}`,
                })),
                error: null,
              }),
            }),
          }),
        }
      }

      if (table === 'candidates') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: opts.candidate ?? {
                  id: 'cand-1',
                  first_name: 'Bilal',
                  last_name: 'Ahmed',
                  email: 'bilal@example.com',
                  phone: '03001234567',
                  phone_e164: '+923001234567',
                },
                error: null,
              }),
            }),
          }),
        }
      }

      if (table === 'outreach_messages') {
        return {
          select: (cols?: string) => {
            if (cols === 'id') {
              return {
                eq: () => ({
                  in: () => ({
                    gte: async () => ({ count: 0, error: null }),
                  }),
                }),
              }
            }
            return {
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => ({
                  data: outreachMessages.find((m) => m.provider_message_id === val) ?? null,
                  error: null,
                }),
              }),
            }
          },
          insert: (row: Record<string, unknown>) => {
            const saved = { id: `msg-${msgSeq++}`, ...row }
            outreachMessages.push(saved)
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: saved.id }, error: null }),
              }),
            }
          },
          update: (patch: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => ({
              in: (_scol: string, allowed: string[]) => ({
                select: async () => {
                  const found = outreachMessages.find(
                    (m) => m.id === id && allowed.includes(String(m.status))
                  )
                  if (!found) return { data: [], error: null }
                  Object.assign(found, patch)
                  return { data: [{ id }], error: null }
                },
              }),
            }),
          }),
        }
      }

      if (table === 'hr_outreach_tasks') {
        return {
          insert: (row: Record<string, unknown>) => {
            const saved = { id: `task-${taskSeq++}`, ...row }
            hrTasks.push(saved)
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: saved.id }, error: null }),
              }),
            }
          },
        }
      }

      if (table === 'usage_events') {
        return {
          upsert: (row: Record<string, unknown>) => {
            const dup = usageEvents.find(
              (u) =>
                u.company_id === row.company_id &&
                u.event_type === row.event_type &&
                u.reference_key === row.reference_key
            )
            if (!dup) usageEvents.push({ id: `usage-${usageEvents.length + 1}`, ...row })
            return {
              select: () => ({
                maybeSingle: async () => ({
                  data: dup ? null : { id: `usage-${usageEvents.length}` },
                  error: null,
                }),
              }),
            }
          },
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    },
  }

  return { supabase, outreachMessages, hrTasks, usageEvents }
}

describe('4-channel outreach dispatcher & Twilio status webhook', () => {
  it('blocks opted-out candidates with zero provider sends and zero billing', async () => {
    const db = createMockDb({ optedOutChannels: ['all'] })
    const waSpy = vi.fn()
    const smsSpy = vi.fn()

    const res = await sendCandidateOutreach(db.supabase as never, {
      candidateId: 'cand-1',
      templateKey: 'voice_invite',
      subject: 'Invite',
      bodyText: 'Please complete your voice screen.',
      providers: { sendWhatsAppTemplate: waSpy, sendSms: smsSpy },
    })

    expect(res.ok).toBe(false)
    expect(res.status).toBe('opted_out')
    expect(waSpy).not.toHaveBeenCalled()
    expect(smsSpy).not.toHaveBeenCalled()
    expect(db.usageEvents).toHaveLength(0)
  })

  it('sends WhatsApp template as accepted (unbilled), then on error 63016 falls back to Urdu SMS and bills by segment on delivery', async () => {
    const db = createMockDb({
      whatsappTemplates: { voice_invite: 'HX11111111111111111111111111111111' },
    })

    const waSpy = vi.fn(async (_params: unknown) => ({ sid: 'SM_WA_001' }))
    const smsSpy = vi.fn(async (_to: string, _body: string, _opts?: unknown) => ({ sid: 'SM_SMS_001' }))

    // 1. Initial send -> WhatsApp accepted, NOT billed yet!
    const sendRes = await sendCandidateOutreach(db.supabase as never, {
      candidateId: 'cand-1',
      templateKey: 'voice_invite',
      subject: 'Voice Screen',
      bodyText: 'Assorted Staffing: آپ کی وائس اسکریننگ کا لنک یہاں ہے https://hrm.assorted.group/screen/abc',
      actionUrl: 'https://hrm.assorted.group/screen/abc',
      providers: { sendWhatsAppTemplate: waSpy, sendSms: smsSpy },
      now: new Date('2026-12-18T08:00:00Z'), // 13:00 PKT
    })

    expect(sendRes.ok).toBe(true)
    expect(sendRes.channel).toBe('whatsapp')
    expect(sendRes.status).toBe('accepted')
    expect(db.usageEvents).toHaveLength(0) // NOT billed until delivery webhook!
    expect(waSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        contentSid: 'HX11111111111111111111111111111111',
        statusCallbackUrl: expect.stringContaining('/api/webhooks/twilio/status'),
      })
    )

    // 2. Twilio reports async WhatsApp failure (63016) -> 0 WhatsApp billing + auto-fallback to SMS!
    const failHook = await handleTwilioDeliveryStatus(db.supabase as never, {
      messageSid: 'SM_WA_001',
      messageStatus: 'failed',
      errorCode: '63016',
      providers: { sendWhatsAppTemplate: waSpy, sendSms: smsSpy },
    })

    expect(failHook.action).toBe('fallback_triggered')
    expect(failHook.fallbackResult?.channel).toBe('sms')
    expect(failHook.fallbackResult?.smsSegments).toBeGreaterThanOrEqual(2) // Urdu UCS-2 + opt-out link
    expect(smsSpy).toHaveBeenCalledTimes(1)
    expect(smsSpy.mock.calls[0]?.[1]).toContain('Opt out: https://')
    expect(db.usageEvents).toHaveLength(0) // Still unbilled until SMS webhook confirms!

    // 3. Twilio reports SMS delivered -> bills by Urdu segment count!
    const deliveredHook = await handleTwilioDeliveryStatus(db.supabase as never, {
      messageSid: 'SM_SMS_001',
      messageStatus: 'delivered',
    })

    expect(deliveredHook.action).toBe('billed')
    expect(db.usageEvents).toHaveLength(1)
    expect(db.usageEvents[0]?.event_type).toBe('sms')
    expect(Number(db.usageEvents[0]?.quantity)).toBe(failHook.fallbackResult?.smsSegments)

    // 4. Duplicate webhook delivery -> ignored, never double-billed!
    const dupHook = await handleTwilioDeliveryStatus(db.supabase as never, {
      messageSid: 'SM_SMS_001',
      messageStatus: 'delivered',
    })
    expect(dupHook.action).toBe('ignored')
    expect(db.usageEvents).toHaveLength(1)
  })

  it('falls back to Manual HR Task with opt-out link when automated channels are unavailable', async () => {
    const db = createMockDb({ whatsappTemplates: {} })
    const smsFail = vi.fn(async () => {
      throw new Error('SMS credentials missing')
    })
    const emailFail = vi.fn(async () => {
      throw new Error('Resend API key missing')
    })

    const res = await sendCandidateOutreach(db.supabase as never, {
      candidateId: 'cand-1',
      templateKey: 'voice_invite',
      subject: 'Voice Screen Invite',
      bodyText: 'Please open your link.',
      actionUrl: 'https://hrm.assorted.group/screen/xyz',
      providers: { sendSms: smsFail, sendEmail: emailFail },
    })

    expect(res.ok).toBe(true)
    expect(res.status).toBe('manual_task')
    expect(res.channel).toBe('manual')
    expect(db.hrTasks).toHaveLength(1)
    expect(String(db.hrTasks[0]?.draft_message)).toContain('Opt out: https://')
    expect(db.usageEvents).toHaveLength(0)
  })
})
