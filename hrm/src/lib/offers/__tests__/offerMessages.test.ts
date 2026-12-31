// The real dispatcher with fake providers: what is stored about a private link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID, DEFAULT_CHANNEL_SETTINGS, DEFAULT_PRICING_SETTINGS } from '@/lib/company/defaultCompany'
import { handleTwilioDeliveryStatus, sendCandidateOutreach } from '@/lib/outreach/dispatcher'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { createPrivateLink, offerMessage } from '../links'

function setup() {
  const link = createPrivateLink('offer')
  const db = createFakeSupabase({
    tables: {
      companies: [{
        id: ASSORTED_COMPANY_ID, slug: 'assorted-staffing', name: 'Assorted Staffing', pricing_settings: DEFAULT_PRICING_SETTINGS,
        channel_settings: { ...DEFAULT_CHANNEL_SETTINGS, whatsappTemplates: { offer_sent: `HX${'1'.repeat(32)}` } },
      }],
      candidates: [{ id: 'c1', first_name: 'Test', last_name: 'Person', email: 't@example.com', phone: null, phone_e164: '+923000000000' }],
      candidate_opt_outs: [], outreach_messages: [], hr_outreach_tasks: [], usage_events: [],
      offers: [{ id: 'o1', application_id: 'a1', status: 'sent', token_hash: link.tokenHash, expires_at: new Date(Date.now() + 3_600_000).toISOString() }],
    },
  })
  const providers = {
    sendWhatsAppTemplate: vi.fn(async (_p: any) => ({ sid: 'WA1' })),
    sendSms: vi.fn(async (_to: string, _body: string) => ({ sid: 'SMS1' })),
    sendEmail: vi.fn(async (_p: any) => ({ id: 'E1' })),
  }
  const text = offerMessage('offer_sent', 'Test', link.url)
  const send = () =>
    sendCandidateOutreach(db.client, {
      candidateId: 'c1', applicationId: 'a1', templateKey: 'offer_sent', subject: text.subject, bodyText: text.body,
      actionUrl: link.url, providers: providers as never,
    })
  const fail = () =>
    handleTwilioDeliveryStatus(db.client, { messageSid: 'WA1', messageStatus: 'failed', errorCode: '63016', providers: providers as never })
  const stored = () => JSON.stringify([db.rows('outreach_messages'), db.rows('hr_outreach_tasks'), db.rows('usage_events')])
  return { db, link, providers, send, fail, stored, token: link.url.split('/offer/')[1] }
}

beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-04T08:00:00Z')) // 1 PM in Pakistan
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('private links in messages', () => {
  it('reach the candidate but not the message log', async () => {
    const t = setup()
    expect((await t.send()).channel).toBe('whatsapp')
    expect(JSON.stringify(t.providers.sendWhatsAppTemplate.mock.calls)).toContain(t.token)
    expect(t.stored()).not.toContain(t.token)
  })

  it('are replaced when WhatsApp fails later, and the new one goes by SMS', async () => {
    const t = setup()
    await t.send()
    await t.fail()
    const body = t.providers.sendSms.mock.calls[0][1]
    const token = body.match(/\/offer\/([\w-]{43})/)![1]
    expect(token).not.toBe(t.token)
    expect(t.db.rows('offers')[0].token_hash).toBe(hashSessionToken(token))
    expect(t.stored()).not.toContain(token)
  })

  it('are not sent again once the offer is answered', async () => {
    const t = setup()
    await t.send()
    t.db.rows('offers')[0].status = 'declined'
    await t.fail()
    expect(t.providers.sendSms).not.toHaveBeenCalled()
  })

  it('are not replaced from staging', async () => {
    const t = setup()
    await t.send()
    vi.stubEnv('VERCEL_ENV', 'preview')
    await t.fail()
    expect(t.providers.sendSms).not.toHaveBeenCalled()
    expect(t.db.rows('offers')[0].token_hash).toBe(t.link.tokenHash)
  })

  it('stay out of the task for HR when no channel works', async () => {
    const t = setup()
    for (const p of Object.values(t.providers)) p.mockRejectedValue(new Error('down'))
    expect((await t.send()).channel).toBe('manual')
    expect(t.db.rows('hr_outreach_tasks')).toHaveLength(1)
    expect(t.stored()).not.toContain(t.token)
  })

  it('go nowhere when the candidate opted out', async () => {
    const t = setup()
    t.db.rows('candidate_opt_outs').push({ company_id: ASSORTED_COMPANY_ID, candidate_id: 'c1', channel: 'all', reason: null, source: 'hr_manual', created_at: '2027-01-01' })
    expect((await t.send()).ok).toBe(false)
    for (const p of Object.values(t.providers)) expect(p).not.toHaveBeenCalled()
  })
})
