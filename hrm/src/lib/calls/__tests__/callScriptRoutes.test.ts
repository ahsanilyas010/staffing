import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'

const mocks = vi.hoisted(() => ({ role: null as string | null, user: null as { id: string } | null, service: null as any, start: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.role ? { role: mocks.role } : null }) }) }) }),
  }),
}))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mocks.service }))
vi.mock('../phoneCalls', () => ({ startScreeningCall: mocks.start }))

import { POST as startCall } from '@/app/api/calls/route'
import { PATCH as change } from '@/app/api/call-scripts/[id]/route'
import { POST as save } from '@/app/api/call-scripts/route'
import { POST as approve } from '@/app/api/call-scripts/versions/[id]/approve/route'

const ID = '11111111-1111-4111-8111-111111111111'
const SEEN = '2026-12-22T07:00:00.123456+00:00'
const req = (body: unknown, method = 'POST') => new NextRequest('https://hrm.test/x', { method, body: JSON.stringify(body) })
const props = { params: Promise.resolve({ id: ID }) }
const question = (over = {}) => ({ key: null, question: 'Do you have a valid driving licence?', goodAnswer: 'Yes, for a motorbike', followUp: false, ...over })
const form = (over = {}) => ({
  scriptId: null, seenDraftAt: null, nameEn: 'Delivery Rider', nameUr: 'ڈیلیوری رائیڈر', jobId: null,
  jobDescription: 'Delivers parcels by motorbike.', englishMatters: false, askNightShift: false,
  questions: [question({ key: 'qkeep1' }), question()], ...over,
})

let saved: any[]
let approved: any[]
let saveAnswer: unknown
let approveAnswer: unknown
let db: ReturnType<typeof createFakeSupabase>
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.assign(mocks, { role: 'admin', user: { id: 'u1' } })
  mocks.start.mockReset().mockResolvedValue({ ok: true, id: ID })
  saved = []
  approved = []
  saveAnswer = { script_id: 's1', version_id: 'v1' }
  approveAnswer = 'approved'
  db = createFakeSupabase({
    tables: {
      call_scripts: [{ id: ID, is_active: true, offered_to_applicants: false }],
      call_script_versions: [{
        id: ID, status: 'draft', job_description: 'Delivers parcels by motorbike.', english_matters: false, ask_night_shift: false,
        questions: [1, 2].map((n) => ({ key: `q${n}`, question: 'Do you have your own bike?', good_answer: 'Yes', follow_up: false })),
      }],
    },
    rpc: {
      save_call_script_draft: (a) => { saved.push(a); return saveAnswer },
      approve_call_script_version: (a) => { approved.push(a); return approveAnswer },
    },
  })
  mocks.service = db.client
})

describe('who may do what', () => {
  it.each<[string | null, number, number, number]>([
    ['admin', 200, 200, 200],
    ['recruiter', 200, 403, 403],
    ['hiring_manager', 403, 403, 403],
    ['viewer', 403, 403, 403],
    [null, 403, 403, 403], // a client login
  ])('%s', async (role, canSave, canApprove, canSwitch) => {
    mocks.role = role
    expect((await save(req(form()))).status).toBe(canSave)
    expect((await approve(req({ seenAt: SEEN, checked: true }), props)).status).toBe(canApprove)
    expect((await change(req({ isActive: false }, 'PATCH'), props)).status).toBe(canSwitch)
    expect(db.rows('call_scripts')[0].is_active).toBe(canSwitch !== 200)
  })

  it('nobody without a login', async () => {
    mocks.user = null
    expect((await save(req(form()))).status).toBe(401)
    expect((await approve(req({ seenAt: SEEN, checked: true }), props)).status).toBe(401)
  })
})

describe('saving a draft', () => {
  it('keeps the key of an old question and gives a new one its own', async () => {
    await save(req(form({ questions: [question({ key: 'qkeep1' }), question({ key: 'qkeep1' }), question({ key: 'Bad Key' })] })))
    const keys = saved[0].p_questions.map((q: any) => q.key)
    expect(keys[0]).toBe('qkeep1')
    expect(new Set(keys).size).toBe(3)
    for (const key of keys) expect(key).toMatch(/^q[a-z0-9]{1,16}$/)
  })

  it.each([
    ['English', { question: 'How old are you?' }],
    ['Urdu', { question: 'آپ کا مذہب کیا ہے؟' }],
    ['Roman Urdu', { question: 'Kya aap shadi shuda hain?' }],
    ['the good answer', { goodAnswer: 'Under 30 years old' }],
  ])('refuses a forbidden topic in %s', async (_where, over) => {
    const res = await save(req(form({ questions: [question(over), question()] })))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('not allowed')
    expect(saved).toEqual([])
  })

  it.each([['changed', 409], ['name_taken', 409], ['name_locked', 403], ['not_found', 404]])('passes on "%s"', async (reason, status) => {
    saveAnswer = { reason }
    expect((await save(req(form()))).status).toBe(status)
  })

  it('says so when 019 is not applied', async () => {
    mocks.service = createFakeSupabase().client
    expect((await save(req(form()))).status).toBe(503)
  })
})

describe('approving', () => {
  it('needs the tick and passes on the time of the text that was read', async () => {
    expect((await approve(req({ seenAt: SEEN }), props)).status).toBe(400)
    expect((await approve(req({ seenAt: SEEN, checked: false }), props)).status).toBe(400)
    expect(approved).toEqual([])
    expect((await approve(req({ seenAt: SEEN, checked: true }), props)).status).toBe(200)
    expect(approved).toEqual([{ p_version_id: ID, p_user: 'u1', p_seen_at: SEEN }])
  })

  it('checks the questions again', async () => {
    ;(db.rows('call_script_versions')[0].questions as any[])[0].question = 'Are you pregnant?'
    expect((await approve(req({ seenAt: SEEN, checked: true }), props)).status).toBe(400)
    expect(approved).toEqual([])
  })

  it.each([['changed', 409], ['not_draft', 409], ['not_found', 404], ['not_allowed', 403]])('passes on "%s"', async (answer, status) => {
    approveAnswer = answer
    expect((await approve(req({ seenAt: SEEN, checked: true }), props)).status).toBe(status)
  })
})

describe('starting a call', () => {
  const body = { candidateId: ID, applicationId: null }
  it('takes a script, but not a script and a built-in call together', async () => {
    expect((await startCall(req({ ...body, scriptVersionId: ID }))).status).toBe(200)
    expect(mocks.start.mock.calls[0][1]).toEqual({ ...body, roleTrack: 'general', scriptVersionId: ID, createdBy: 'u1' })
    for (const extra of [{ roleTrack: 'general' }, { roleTrack: 'bpo_sales', scriptVersionId: ID }, {}]) {
      expect((await startCall(req({ ...body, ...extra }))).status).toBe(400)
    }
  })
})
