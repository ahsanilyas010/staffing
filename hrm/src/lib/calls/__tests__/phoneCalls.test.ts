import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase, type FakeSupabaseOptions } from '@/lib/__tests__/fakeSupabase'

const score = vi.hoisted(() => vi.fn())
vi.mock('@/lib/screening/voiceSessionServer', () => ({ runVoiceSessionEvaluation: score }))

import { startScreeningCall, sweepPhoneCalls, syncAndScorePhoneCall, syncPhoneCall } from '../phoneCalls'

const NOW = new Date('2026-12-22T07:00:00Z') // noon in Pakistan
const CALL = '11111111-1111-4111-8111-111111111111'
const COMPANY = '00000000-0000-4000-8000-000000000001'
const MP3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3])
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString()

/** A small stand-in for Vapi's API. */
const vapi = {
  requests: [] as { method: string; path: string; body: any }[],
  start: () => Response.json({ id: 'vapi-1' }, { status: 201 }),
  result: () => ended(),
  recording: () => new Response(MP3),
}
const ended = (over: Record<string, unknown> = {}) =>
  Response.json({
    status: 'ended', endedReason: 'assistant-ended-call', cost: 0.31,
    startedAt: '2026-12-22T06:50:00Z', endedAt: '2026-12-22T06:53:20Z',
    artifact: { messages: [{ role: 'bot', message: 'Hello' }, { role: 'user', message: 'Yes, sure' }] },
    ...over,
  })
const methods = () => vapi.requests.map((r) => r.method)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('VAPI_API_KEY', 'key')
  vi.stubEnv('VAPI_PHONE_NUMBER_ID', 'number')
  vi.stubEnv('VAPI_WEBHOOK_SECRET', 'secret')
  vi.stubEnv('GEMINI_API_KEY', 'key')
  vi.stubEnv('GEMINI_MODEL_VOICE', 'gemini-3.8-flash')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  score.mockReset()
  Object.assign(vapi, {
    requests: [],
    start: () => Response.json({ id: 'vapi-1' }, { status: 201 }),
    result: () => ended(),
    recording: () => new Response(MP3),
  })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.vapi.ai', '')
    const method = init.method ?? 'GET'
    vapi.requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null })
    if (method === 'POST') return vapi.start()
    if (method === 'DELETE') return Response.json({})
    return path.endsWith('/mono-recording') ? vapi.recording() : vapi.result()
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('starting a call', () => {
  const setup = (over: FakeSupabaseOptions = {}, candidate = {}) =>
    createFakeSupabase({
      ...over,
      tables: {
        candidates: [{ id: 'c1', first_name: 'Test', email: 't@example.com', phone_e164: '+923001234567', tags: [], ...candidate }],
        candidate_opt_outs: [],
        phone_calls: [],
        ...over.tables,
      },
    })
  const start = (db: ReturnType<typeof setup>, now = NOW) =>
    startScreeningCall(db.client, { candidateId: 'c1', applicationId: 'a1', roleTrack: 'bpo_sales', createdBy: 'hr1', now })
  const earlier = (n: number, candidateId: string, when: string) =>
    Array.from({ length: n }, (_, i) => ({
      id: `p${i}`, candidate_id: candidateId, company_id: COMPANY, status: 'no_answer', created_at: when,
    }))

  it('saves the call, dials the candidate and gives the call its own report address', async () => {
    const db = setup()
    const result = await start(db)
    expect(result.ok).toBe(true)
    const row = db.rows('phone_calls')[0]
    expect(row).toMatchObject({ status: 'calling', provider_call_id: 'vapi-1', created_by: 'hr1', application_id: 'a1' })
    const { body } = vapi.requests[0]
    expect(body.customer.number).toBe('+923001234567')
    expect(body.assistant.server.url).toContain(`/api/webhooks/vapi?call=${row.id}`)
    expect(JSON.stringify(body)).not.toContain('"secret"')
  })

  it.each([
    ['a setting is missing', 503, () => { vi.stubEnv('VAPI_API_KEY', ''); return setup() }, NOW],
    ['the candidate does not exist', 404, () => setup({ tables: { candidates: [] } }), NOW],
    ['the number is foreign', 400, () => setup({}, { phone_e164: '+12025550123' }), NOW],
    ['the number is a landline', 400, () => setup({}, { phone_e164: '+92511234567' }), NOW],
    ['the candidate opted out', 409, () => setup({ tables: { candidate_opt_outs: [{ id: 'o1', company_id: COMPANY, candidate_id: 'c1', channel: 'all' }] } }), NOW],
    ['the candidate opted out of calls', 409, () => setup({ tables: { candidate_opt_outs: [{ id: 'o1', company_id: COMPANY, candidate_id: 'c1', channel: 'voice' }] } }), NOW],
    ['the opt-out list cannot be read', 409, () => setup({ failOn: (t) => (t === 'candidate_opt_outs' ? { message: 'down' } : null) }), NOW],
    ['it is late in the evening', 409, () => setup(), new Date('2026-12-22T16:00:00Z')],
    ['the daily limit is reached', 429, () => setup({ tables: { phone_calls: earlier(30, 'other', minutesAgo(60)) } }), NOW],
    ['the candidate was called three times this week', 429, () => setup({ tables: { phone_calls: earlier(3, 'c1', minutesAgo(2 * 1440)) } }), NOW],
    ['a call to them is already running', 409, () => setup({ failOn: (t, op) => (t === 'phone_calls' && op === 'insert' ? { code: '23505', message: 'duplicate' } : null) }), NOW],
    ['the database is not ready', 503, () => setup({ failOn: (t) => (t === 'phone_calls' ? { code: 'PGRST205', message: 'no table' } : null) }), NOW],
  ])('does not dial when %s', async (_why, status, make, now) => {
    expect(await start(make(), now)).toMatchObject({ ok: false, status })
    expect(vapi.requests).toEqual([])
  })

  it('marks the call failed when Vapi refuses it', async () => {
    vapi.start = () => Response.json({ message: ['phoneNumberId must be a UUID'] }, { status: 400 })
    const db = setup()
    expect(await start(db)).toMatchObject({ ok: false, error: expect.stringContaining('must be a UUID') })
    expect(db.rows('phone_calls')[0].status).toBe('failed')
  })

  it('keeps the call open when nobody knows if the phone rings', async () => {
    vapi.start = () => { throw new Error('timeout') }
    const db = setup()
    expect(await start(db)).toMatchObject({ ok: false, status: 502, error: expect.stringContaining('could not confirm') })
    expect(db.rows('phone_calls')[0].status).toBe('calling')
  })
})

describe('after the call', () => {
  const setup = (call: Record<string, unknown> = {}, over: FakeSupabaseOptions = {}) =>
    createFakeSupabase({
      ...over,
      tables: {
        phone_calls: [{
          id: CALL, candidate_id: 'c1', application_id: 'a1', role_track: 'bpo_sales', session_id: null, provider_call_id: 'vapi-1',
          status: 'calling', saving_since: null, created_by: 'hr1', created_at: minutesAgo(10), ...call,
        }],
        screening_sessions: [], screening_answers: [], usage_events: [],
      },
    })

  it('keeps the recording as a submitted screening and deletes the copy at Vapi', async () => {
    const db = setup()
    expect(await syncPhoneCall(db.client, CALL)).toBe(true)
    expect(db.rows('phone_calls')[0]).toMatchObject({ status: 'completed', session_id: CALL, duration_seconds: 200, provider_cost_usd: 0.31 })
    expect(db.rows('screening_sessions')[0]).toMatchObject({ id: CALL, status: 'submitted', question_set_version: 'phone-v1', candidate_id: 'c1' })
    expect(db.rows('screening_answers')[0]).toMatchObject({ session_id: CALL, task_key: 'phone_call', mime_type: 'audio/mpeg' })
    expect(db.filePaths()).toEqual([db.rows('screening_answers')[0].storage_path])
    expect(db.rows('usage_events')[0]).toMatchObject({ event_type: 'call_minute', quantity: 4 })
    expect(methods().at(-1)).toBe('DELETE')
  })

  it('does nothing the second time', async () => {
    const db = setup()
    await syncPhoneCall(db.client, CALL)
    const requests = vapi.requests.length
    expect(await syncPhoneCall(db.client, CALL)).toBe(false)
    expect(vapi.requests).toHaveLength(requests)
    expect(db.rows('usage_events')).toHaveLength(1)
  })

  it('lets only one of two reports at the same moment save the call', async () => {
    const db = setup()
    const saved = await Promise.all([syncPhoneCall(db.client, CALL), syncPhoneCall(db.client, CALL)])
    expect(saved.filter(Boolean)).toHaveLength(1)
    expect(db.filePaths()).toHaveLength(1)
  })

  it.each([
    ['nobody answered', 'customer-did-not-answer', [], 'no_answer'],
    ['a voicemail answered', 'voicemail', [{ role: 'user', message: 'Please leave a message' }], 'no_answer'],
    ['they hung up without a word', 'customer-ended-call', [], 'no_answer'],
    ['the number setup is wrong', 'call.start.error-get-phone-number', [], 'failed'],
  ])('stores no recording when %s', async (_why, endedReason, messages, status) => {
    vapi.result = () => ended({ endedReason, artifact: { messages } })
    const db = setup()
    expect(await syncPhoneCall(db.client, CALL)).toBe(false)
    expect(db.rows('phone_calls')[0].status).toBe(status)
    expect(db.filePaths()).toEqual([])
    expect(db.rows('screening_sessions')).toEqual([])
    expect(methods()).toEqual(['GET', 'DELETE'])
  })

  it('waits while the call is still going on', async () => {
    vapi.result = () => Response.json({ status: 'in-progress' })
    const db = setup()
    expect(await syncPhoneCall(db.client, CALL)).toBe(false)
    expect(db.rows('phone_calls')[0].status).toBe('calling')
  })

  it('keeps everything at Vapi and tries again when saving fails', async () => {
    vapi.recording = () => new Response('not yet', { status: 404 })
    const db = setup()
    expect(await syncPhoneCall(db.client, CALL)).toBe(false)
    expect(db.rows('phone_calls')[0]).toMatchObject({ status: 'calling', error_text: expect.stringContaining('not ready') })
    expect(methods()).not.toContain('DELETE')

    vapi.recording = () => new Response(MP3)
    expect(await syncPhoneCall(db.client, CALL)).toBe(true)
    expect(db.rows('phone_calls')[0]).toMatchObject({ status: 'completed', error_text: null })
  })

  it('takes over a save that crashed, but not one that is running', async () => {
    const running = setup({ status: 'saving', saving_since: minutesAgo(2) })
    expect(await syncPhoneCall(running.client, CALL)).toBe(false)
    const crashed = setup({ status: 'saving', saving_since: minutesAgo(20) })
    expect(await syncPhoneCall(crashed.client, CALL)).toBe(true)
  })

  it('learns the call id from the report when the start was never confirmed', async () => {
    const db = setup({ provider_call_id: null })
    expect(await syncPhoneCall(db.client, CALL, { providerCallId: 'vapi-1' })).toBe(true)
    expect(db.rows('phone_calls')[0].provider_call_id).toBe('vapi-1')
  })

  it('scores a saved call once, and never a call without a conversation', async () => {
    const db = setup()
    await syncAndScorePhoneCall(db.client, CALL)
    await syncAndScorePhoneCall(db.client, CALL)
    expect(score).toHaveBeenCalledTimes(1)
    vapi.result = () => ended({ endedReason: 'customer-busy', artifact: { messages: [] } })
    await syncAndScorePhoneCall(setup().client, CALL)
    expect(score).toHaveBeenCalledTimes(1)
  })

  it('settles forgotten calls in the daily sweep', async () => {
    const neverStarted = setup({ provider_call_id: null, created_at: minutesAgo(30) })
    await sweepPhoneCalls(neverStarted.client, NOW.getTime() + 1000)
    expect(neverStarted.rows('phone_calls')[0].status).toBe('failed')

    const lostReport = setup({ created_at: minutesAgo(30) })
    await sweepPhoneCalls(lostReport.client, NOW.getTime() + 1000)
    expect(lostReport.rows('phone_calls')[0].status).toBe('completed')

    const justStarted = setup({ created_at: minutesAgo(3) })
    expect((await sweepPhoneCalls(justStarted.client, NOW.getTime() + 1000)).checked).toBe(0)
  })
})

describe("HR's own calls once migration 017 is applied", () => {
  const setup = (answer: unknown) => {
    const reserve = vi.fn((_args: Record<string, unknown>) => answer)
    const db = createFakeSupabase({
      tables: {
        candidates: [{ id: 'c1', first_name: 'Test', email: 't@example.com', phone_e164: '+923001234567', tags: [] }],
      },
      rpc: { reserve_phone_call: reserve },
    })
    const start = () =>
      startScreeningCall(db.client, { candidateId: 'c1', applicationId: 'a1', roleTrack: 'bpo_sales', createdBy: 'hr1', now: NOW })
    return { reserve, start }
  }

  it('take their place in the database and dial', async () => {
    const { reserve, start } = setup({ id: CALL })
    expect(await start()).toEqual({ ok: true, id: CALL })
    expect(reserve.mock.calls[0][0]).toMatchObject({
      p_trigger_source: 'hr', p_created_by: 'hr1', p_auto_call_request_id: null, p_phone_e164: '+923001234567',
    })
    expect(methods()).toEqual(['POST'])
  })

  it.each(['daily_limit', 'weekly_limit', 'live_call', 'something new'])('dial nobody when the database says %s', async (reason) => {
    expect((await setup({ reason }).start()).ok).toBe(false)
    expect(methods()).toEqual([])
  })
})
