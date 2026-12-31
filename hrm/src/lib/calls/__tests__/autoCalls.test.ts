import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import {
  ASSORTED_COMPANY_ID,
  DEFAULT_CHANNEL_SETTINGS,
  DEFAULT_PRICING_SETTINGS,
} from '@/lib/company/defaultCompany'
import { handleTwilioDeliveryStatus } from '@/lib/outreach/dispatcher'
import { confirmAutoCall, loadConfirmPage, runAutoCalls } from '../autoCalls'
import { createAutoCallLink } from '../autoCallChecks'

// Fakes only: nothing here reaches Vapi, Twilio, Gemini or a database. The
// limits and locks themselves are SQL, tested by supabase/tests/017_auto_calls.sh.

type Row = Record<string, any>
const NOW = new Date('2026-12-22T07:00:00Z') // noon in Pakistan
const NIGHT = new Date('2026-12-22T19:00:00Z') // midnight in Pakistan
const NUMBER = '+923001234567'
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString()

const vapi = vi.fn()
const sendWhatsApp = vi.fn()
const sendSms = vi.fn()
const sendEmail = vi.fn()
const providers = { sendWhatsAppTemplate: sendWhatsApp, sendSms, sendEmail }

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  for (const [name, value] of Object.entries({
    VERCEL_ENV: 'production', CRON_SECRET: 'x', APP_BASE_URL: 'https://hrm.test',
    VAPI_API_KEY: 'x', VAPI_PHONE_NUMBER_ID: 'x', VAPI_WEBHOOK_SECRET: 'x',
    GEMINI_API_KEY: 'x', GEMINI_MODEL_VOICE: 'gemini-3.8-flash',
    TWILIO_ACCOUNT_SID: 'x', TWILIO_AUTH_TOKEN: 'x', TWILIO_SMS_FROM: 'x', TWILIO_WHATSAPP_FROM: 'x',
    TWILIO_WA_TEMPLATE_AUTO_CALL_CONFIRM: 'HX1',
  })) vi.stubEnv(name, value)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vapi.mockReset().mockImplementation(async () => Response.json({ id: 'vapi-1' }, { status: 201 }))
  vi.stubGlobal('fetch', vapi)
  sendWhatsApp.mockReset().mockResolvedValue({ sid: 'WA1' })
  sendSms.mockReset().mockResolvedValue({ sid: 'SM1' })
  sendEmail.mockReset().mockResolvedValue({ id: 'EM1' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const applicant = (id: string, over: Row = {}): Row => ({
  id, first_name: 'Test', last_name: 'Person', email: `${id}@example.com`, phone: NUMBER, phone_e164: NUMBER,
  source: 'website_form', consent: true, tags: [], created_at: at(-1), ...over,
})

function setup(over: { company?: Row; channels?: Row; tables?: Record<string, Row[]>; failOn?: (t: string, op: string) => boolean; refusal?: string } = {}) {
  const db = createFakeSupabase({
    tables: {
      companies: [{
        id: ASSORTED_COMPANY_ID, slug: 'a', name: 'A', status: 'active',
        channel_settings: { ...DEFAULT_CHANNEL_SETTINGS, ...over.channels }, pricing_settings: DEFAULT_PRICING_SETTINGS,
        auto_calls_enabled: true, auto_calls_since: at(-24), auto_calls_daily_cap: 10, ...over.company,
      }],
      candidates: [applicant('c1')],
      applications: [{ id: 'a1', candidate_id: 'c1', status: 'active', applied_at: at(-1) }],
      ...over.tables,
    },
    failOn: (table, op) => (over.failOn?.(table, op) ? { code: 'XX000', message: 'down' } : null),
    refuseInsert: (table, row, existing) =>
      table === 'auto_call_requests' &&
      existing.some((r) => r.candidate_id === row.candidate_id || r.phone_e164 === row.phone_e164)
        ? { code: '23505', message: 'duplicate' }
        : null,
    rpc: {
      claim_auto_call_requests: () => {
        const due = db.rows('auto_call_requests').find(
          (r) => r.status === 'confirmed' && !r.claimed_at && String(r.next_attempt_at) <= new Date().toISOString()
        )
        if (due) due.claimed_at = new Date().toISOString()
        return due ? [structuredClone(due)] : []
      },
      reserve_phone_call: (args) => {
        if (over.refusal) return { reason: over.refusal }
        const request = db.rows('auto_call_requests').find((r) => r.id === args.p_auto_call_request_id)
        if (request) Object.assign(request, { status: 'calling', attempts: Number(request.attempts ?? 0) + 1 })
        db.rows('phone_calls').push({
          id: 'call-1', candidate_id: args.p_candidate_id, phone_e164: args.p_phone_e164, status: 'calling',
          trigger_source: args.p_trigger_source, created_by: args.p_created_by,
        })
        return { id: 'call-1' }
      },
    },
  })
  return db
}
type Db = ReturnType<typeof setup>

const run = (db: Db, now = NOW) => {
  vi.setSystemTime(now)
  return runAutoCalls(db.client, { now, deadlineMs: now.getTime() + 30_000, providers })
}
const messages = () => sendWhatsApp.mock.calls.length + sendSms.mock.calls.length + sendEmail.mock.calls.length
const request = (db: Db) => db.rows('auto_call_requests')[0]

/** A request whose link is out, and the link's token. */
function linkOut(over: Row = {}) {
  const link = createAutoCallLink(NOW)
  return {
    token: link.url.split('/').pop()!,
    row: {
      id: 'r1', company_id: ASSORTED_COMPANY_ID, candidate_id: 'c1', phone_e164: NUMBER, token_hash: link.tokenHash,
      expires_at: link.expiresAt, status: 'link_sent', attempts: 0, claimed_at: null, stop_reason: null, created_at: at(-1), ...over,
    } as Row,
  }
}
const confirmed = (over: Row = {}) =>
  linkOut({
    status: 'confirmed', role_track: 'bpo_sales', call_consent_at: at(-1), call_consent_version: 'auto-call-consent-v1',
    next_attempt_at: at(-1), ...over,
  }).row

describe('sending the link', () => {
  it('sends a new applicant one link and keeps the link out of the database', async () => {
    const db = setup()
    expect((await run(db)).links).toEqual({ sent: 1, skipped: 0, failed: 0 })
    expect(messages()).toBe(1)
    expect(request(db)).toMatchObject({ status: 'link_sent', phone_e164: NUMBER })
    const sent = JSON.stringify(sendWhatsApp.mock.calls)
    const token = /confirm-call\/([A-Za-z0-9_-]+)/.exec(sent)![1]
    expect(token.length).toBeGreaterThanOrEqual(32)
    expect(JSON.stringify([db.rows('auto_call_requests'), db.rows('outreach_messages')])).not.toContain(token)
    await run(db)
    expect(messages()).toBe(1)
    expect(vapi).not.toHaveBeenCalled()
  })

  it.each<[string, Parameters<typeof setup>[0], Date?]>([
    ['the switch is off', { company: { auto_calls_enabled: false } }],
    ['migration 017 is not applied', { company: { auto_calls_enabled: undefined, auto_calls_since: undefined } }],
    ['there is no switch-on time', { company: { auto_calls_since: null } }],
    ['the company settings do not load', { failOn: (t) => t === 'companies' }],
    ['the company settings are invalid', { company: { channel_settings: { dailyCallCap: 'many' } } }],
    ['the opt-out list does not load', { failOn: (t) => t === 'candidate_opt_outs' }],
    ['the request cannot be saved', { failOn: (t, op) => t === 'auto_call_requests' && op === 'insert' }],
    ['it is outside calling hours', {}, NIGHT],
    ['the person applied before the switch-on', { tables: { candidates: [applicant('c1', { created_at: at(-48) })] } }],
    ['the person came from a CSV import', { tables: { candidates: [applicant('c1', { source: 'csv_import' })] } }],
    ['the person gave no consent', { tables: { candidates: [applicant('c1', { consent: false })] } }],
    ['the number is foreign', { tables: { candidates: [applicant('c1', { phone_e164: '+14155550100' })] } }],
    ['the person opted out', { tables: { candidate_opt_outs: [{ company_id: ASSORTED_COMPANY_ID, candidate_id: 'c1', channel: 'all' }] } }],
  ])('sends nothing when %s', async (_why, over, now) => {
    const db = setup(over)
    await run(db, now)
    expect(messages()).toBe(0)
    expect(vapi).not.toHaveBeenCalled()
  })

  it.each(['preview', 'development', ''])('does nothing at all when VERCEL_ENV is "%s"', async (env) => {
    vi.stubEnv('VERCEL_ENV', env)
    const link = linkOut()
    const db = setup({ tables: { auto_call_requests: [confirmed({ id: 'r2', candidate_id: 'c2' }), link.row] } })
    const before = structuredClone(db.rows('auto_call_requests'))
    expect((await run(db)).notRun).toBe('not_production')
    expect(await confirmAutoCall(db.client, link.token, 'bpo_sales', NOW)).toEqual({ outcome: 'invalid_link' })
    expect(db.rows('auto_call_requests')).toEqual(before)
    expect(messages()).toBe(0)
    expect(vapi).not.toHaveBeenCalled()
  })

  it('sends nothing while a required setting is missing', async () => {
    vi.stubEnv('GEMINI_API_KEY', '')
    expect((await run(setup())).notRun).toBe('not_set_up')
    expect(messages()).toBe(0)
  })

  it('sends one message when two runs overlap', async () => {
    const db = setup()
    await Promise.all([run(db), run(db)])
    expect(messages()).toBe(1)
    expect(db.rows('auto_call_requests')).toHaveLength(1)
  })

  it('sends one link for two candidate records with one number', async () => {
    const db = setup({ tables: { candidates: [applicant('c1'), applicant('c2')] } })
    await run(db)
    expect(messages()).toBe(1)
  })

  it('may fall back to SMS, but never to email or an HR task', async () => {
    sendWhatsApp.mockRejectedValue(new Error('no'))
    const db = setup()
    await run(db)
    expect(sendSms).toHaveBeenCalledTimes(1)

    sendSms.mockClear().mockRejectedValue(new Error('no'))
    const failing = setup()
    await run(failing)
    expect(sendSms).toHaveBeenCalledTimes(1)
    expect(request(failing)).toMatchObject({ status: 'stopped', stop_reason: 'link_not_sent' })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(failing.rows('hr_outreach_tasks')).toHaveLength(0)
    await run(failing)
    expect(sendSms).toHaveBeenCalledTimes(1)
  })
})

describe('a link that Twilio could not deliver', () => {
  const undelivered = async (now: Date, over: Parameters<typeof setup>[0] = {}) => {
    const db = setup(over)
    await run(db)
    const message = db.rows('outreach_messages')[0]
    const firstHash = request(db).token_hash
    vi.setSystemTime(now)
    await handleTwilioDeliveryStatus(db.client, {
      messageSid: message.provider_message_id as string, messageStatus: 'undelivered', providers,
    })
    return { db, firstHash }
  }

  it('goes out again by SMS with a new link', async () => {
    const { db, firstHash } = await undelivered(NOW)
    expect(sendSms).toHaveBeenCalledTimes(1)
    expect(request(db).token_hash).not.toBe(firstHash)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(db.rows('hr_outreach_tasks')).toHaveLength(0)
  })

  it('sends nothing outside calling hours', async () => {
    const { db } = await undelivered(NIGHT)
    expect(messages()).toBe(1)
    expect(request(db)).toMatchObject({ status: 'stopped', stop_reason: 'link_not_delivered' })
  })
})

describe('the link page', () => {
  it('shows a first name and two digits, and changes nothing', async () => {
    const link = linkOut()
    const db = setup({ tables: { auto_call_requests: [link.row] } })
    const before = structuredClone(link.row)
    expect(await loadConfirmPage(db.client, link.token, NOW)).toEqual({ firstName: 'Test', lastDigits: '67', jobs: [] })
    expect(request(db)).toEqual(before)
    expect(vapi).not.toHaveBeenCalled()
  })

  it.each<[string, Row, string?]>([
    ['unknown', {}, 'x'.repeat(32)],
    ['malformed', {}, 'x'],
    ['expired', { expires_at: at(-1) }],
    ['used', { status: 'done' }],
    ['stopped', { status: 'stopped' }],
  ])('gives the same answer for an %s link', async (_why, over, token) => {
    const link = linkOut(over)
    const db = setup({ tables: { auto_call_requests: [link.row] } })
    expect(await loadConfirmPage(db.client, token ?? link.token, NOW)).toBeNull()
    expect(await confirmAutoCall(db.client, token ?? link.token, 'bpo_sales', NOW)).toEqual({ outcome: 'invalid_link' })
    expect(vapi).not.toHaveBeenCalled()
  })

  it('saves the consent and starts one call, also when pressed twice at once', async () => {
    const link = linkOut()
    const db = setup({ tables: { auto_call_requests: [link.row] } })
    const results = await Promise.all([1, 2].map(() => confirmAutoCall(db.client, link.token, 'bpo_support', NOW)))
    expect(results.map((r) => r.outcome).sort()).toEqual(['invalid_link', 'started'])
    expect(vapi).toHaveBeenCalledTimes(1)
    expect(request(db)).toMatchObject({
      status: 'calling', role_track: 'bpo_support', call_consent_version: 'auto-call-consent-v1', call_consent_at: NOW.toISOString(),
    })
    expect(db.rows('phone_calls')[0]).toMatchObject({ trigger_source: 'auto', created_by: null })
  })

  it('waits for calling hours, then the scheduled run calls', async () => {
    const link = linkOut()
    const db = setup({ tables: { auto_call_requests: [link.row] } })
    vi.setSystemTime(NIGHT)
    expect(await confirmAutoCall(db.client, link.token, 'bpo_sales', NIGHT)).toEqual({ outcome: 'waiting', reason: 'outside_hours' })
    expect(vapi).not.toHaveBeenCalled()
    expect((await run(db, new Date('2026-12-23T07:00:00Z'))).calls.started).toBe(1)
  })
})

describe('calling an applicant who agreed', () => {
  it.each<[string, string | null, Parameters<typeof setup>[0]]>([
    ['the person has opted out since', 'opted_out', { tables: { candidate_opt_outs: [{ company_id: ASSORTED_COMPANY_ID, candidate_id: 'c1', channel: 'all' }] } }],
    ['the number has changed since', 'number_changed', { tables: { candidates: [applicant('c1', { phone_e164: '+923007654321' })] } }],
    ['the application was closed', 'application_closed', { tables: { applications: [{ id: 'a1', candidate_id: 'c1', status: 'rejected' }] } }],
    ['this number said no before', 'declined', { tables: { phone_calls: [{ id: 'p', candidate_id: 'other', phone_e164: NUMBER, status: 'declined' }] } }],
    ['an earlier call is unscored', null, { tables: { phone_calls: [{ id: 'p', candidate_id: 'other', phone_e164: NUMBER, status: 'completed', session_id: 's' }], screening_sessions: [{ id: 's', status: 'submitted' }] } }],
    ['the earlier calls do not load', null, { failOn: (t) => t === 'phone_calls' }],
    ['the opt-out list does not load', null, { failOn: (t) => t === 'candidate_opt_outs' }],
    ['the daily limit is reached', null, { refusal: 'auto_daily_limit' }],
    ['the limit for the number is reached', 'weekly_limit', { refusal: 'weekly_limit' }],
    ['the switch was turned off', null, { company: { auto_calls_enabled: false } }],
  ])('does not call when %s', async (_why, stopReason, over) => {
    const db = setup({ ...over, tables: { ...over!.tables, auto_call_requests: [confirmed()] } })
    await run(db)
    expect(vapi).not.toHaveBeenCalled()
    expect(request(db)).toMatchObject(stopReason ? { status: 'stopped', stop_reason: stopReason } : { status: 'confirmed', claimed_at: null })
  })

  it('calls when the earlier call is scored', async () => {
    const db = setup({ tables: {
      auto_call_requests: [confirmed()],
      phone_calls: [{ id: 'p', candidate_id: 'other', phone_e164: NUMBER, status: 'completed', session_id: 's' }],
      screening_sessions: [{ id: 's', status: 'evaluated' }],
    } })
    await run(db)
    expect(vapi).toHaveBeenCalledTimes(1)
  })

  it('never calls without consent or a role', async () => {
    const db = setup({ tables: { auto_call_requests: [confirmed({ call_consent_at: null })] } })
    // A request without a consent time also counts as expired in this fake.
    await run(db)
    expect(vapi).not.toHaveBeenCalled()
  })

  it('marks a start that Vapi did not confirm, so that it is never repeated', async () => {
    vapi.mockRejectedValue(new Error('timeout'))
    const db = setup({ tables: { auto_call_requests: [confirmed()] } })
    await run(db)
    await run(db)
    expect(vapi).toHaveBeenCalledTimes(1)
    expect(request(db)).toMatchObject({ status: 'calling', stop_reason: 'start_unconfirmed' })
  })

  it('does not act on an agreement that is days old', async () => {
    const db = setup({ tables: { auto_call_requests: [confirmed({ call_consent_at: at(-80) })] } })
    await run(db)
    expect(vapi).not.toHaveBeenCalled()
    expect(request(db).status).toBe('expired')
  })
})
