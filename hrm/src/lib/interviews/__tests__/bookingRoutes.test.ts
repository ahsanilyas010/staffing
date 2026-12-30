import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { hashSessionToken } from '@/lib/screening/audioSniff'

const state = vi.hoisted(() => ({ db: null as unknown, send: vi.fn() }))
vi.mock('@/lib/auth/guards', () => ({
  requireHrAccess: async () => ({ ok: true, supabase: state.db, user: { id: 'hr-1' }, role: 'recruiter' }),
}))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db }))
vi.mock('@/lib/outreach/dispatcher', () => ({ sendCandidateOutreach: state.send }))

import { PATCH } from '@/app/api/interviews/bookings/[id]/route'
import { POST as invitePost } from '@/app/api/interviews/invite/route'
import { DELETE } from '@/app/api/interviews/slots/[id]/route'
import { GET, POST } from '@/app/api/schedule/[token]/route'

const TOKEN = 'a'.repeat(43)
const CANDIDATE = '11111111-1111-4111-8111-111111111111'
const SLOT_A = '22222222-2222-4222-8222-222222222222'
const SLOT_B = '33333333-3333-4333-8333-333333333333'
const hoursAhead = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()

function slot(id: string, hours: number, extra = {}) {
  return {
    id, company_id: ASSORTED_COMPANY_ID, starts_at: hoursAhead(hours), ends_at: hoursAhead(hours + 0.5),
    mode: 'video', location: 'https://meet.example.com/secret', capacity: 1, ...extra,
  }
}

function setup(booking: Record<string, unknown> | null, slots = [slot(SLOT_A, 24), slot(SLOT_B, 48)]) {
  const tables = {
    candidates: [{ id: CANDIDATE, first_name: 'Test', last_name: 'Person', email: 't@example.com', phone_e164: null }],
    candidate_opt_outs: [] as Record<string, unknown>[],
    interview_slots: slots,
    interview_bookings: booking
      ? [{
          id: 'b1', company_id: ASSORTED_COMPANY_ID, candidate_id: CANDIDATE, application_id: null,
          token_hash: hashSessionToken(TOKEN), expires_at: hoursAhead(100), ...booking,
        }]
      : [],
    notes: [],
  }
  const db = createFakeSupabase({
    tables,
    rpc: {
      // The real rules live in SQL and are tested there; this only moves the row.
      book_interview_slot: ({ p_slot_id }) => {
        const chosen = slots.find((s) => s.id === p_slot_id)
        if (!chosen) return 'slot_unavailable'
        Object.assign(tables.interview_bookings[0], { status: 'booked', slot_id: chosen.id, slot: { ...chosen } })
        return 'booked'
      },
    },
  })
  state.db = db.client
  return db
}

const open = (token = TOKEN) => GET(new NextRequest('https://x.test/'), { params: Promise.resolve({ token }) })
const act = (body: unknown) =>
  POST(new NextRequest('https://x.test/', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ token: TOKEN }) })
const patch = (status: string) =>
  PATCH(new NextRequest('https://x.test/', { method: 'PATCH', body: JSON.stringify({ status }) }), { params: Promise.resolve({ id: 'b1' }) })

beforeEach(() => {
  state.send.mockReset()
  state.send.mockResolvedValue({ ok: true, status: 'sent', channel: 'email', quietHoursWarning: null, error: null })
})

describe('the candidate link', () => {
  it('offers the open times without giving away the meeting link', async () => {
    const db = setup({ status: 'invited' })
    db.rows('interview_bookings').push({ id: 'other', slot_id: SLOT_B, status: 'booked' })
    const text = await (await open()).text()
    const view = JSON.parse(text)
    expect(view.state).toBe('choose')
    expect(view.slots.map((s: { id: string }) => s.id)).toEqual([SLOT_A]) // SLOT_B is full
    expect(text).not.toContain('meet.example.com')
    expect(text).not.toContain(CANDIDATE)
  })

  it('answers the same for an unknown and a malformed link', async () => {
    setup(null)
    expect((await open()).status).toBe(404)
    expect((await open('short')).status).toBe(404)
  })

  it('does not offer times on an expired invitation', async () => {
    setup({ status: 'invited', expires_at: hoursAhead(-1) })
    expect(await (await open()).json()).toMatchObject({ state: 'expired', slots: [] })
  })

  it('books, tells the candidate once, and sends nothing for a second tap', async () => {
    const db = setup({ status: 'invited' })
    const first = await (await act({ action: 'book', slotId: SLOT_A })).json()
    expect(first).toMatchObject({ state: 'booked', canChange: true, interview: { location: 'https://meet.example.com/secret' } })
    await act({ action: 'book', slotId: SLOT_A })
    expect(state.send).toHaveBeenCalledTimes(1)
    expect(state.send.mock.calls[0][1]).toMatchObject({ templateKey: 'interview_confirmed' })
    expect(db.rows('notes')).toHaveLength(1)
  })

  it('keeps the booking when the confirmation cannot be sent', async () => {
    setup({ status: 'invited' })
    state.send.mockRejectedValue(new Error('email is down'))
    const res = await act({ action: 'book', slotId: SLOT_A })
    expect(res.status).toBe(200)
    expect((await res.json()).state).toBe('booked')
  })

  it('cancels once', async () => {
    const db = setup({ status: 'booked', slot_id: SLOT_A, slot: slot(SLOT_A, 24) })
    expect((await act({ action: 'cancel' })).status).toBe(200)
    expect(db.rows('interview_bookings')[0]).toMatchObject({ status: 'cancelled', cancelled_by: 'candidate' })
    expect((await act({ action: 'cancel' })).status).toBe(409)
  })
})

describe('HR', () => {
  const invite = () =>
    invitePost(new NextRequest('https://x.test/', { method: 'POST', body: JSON.stringify({ candidateId: CANDIDATE }) }))

  it('invites with a link whose token is stored only as a hash', async () => {
    const db = setup(null)
    const { link, sent } = await (await invite()).json()
    const token = link.split('/schedule/')[1]
    expect(sent).toBe(true)
    expect(db.rows('interview_bookings')[0].token_hash).toBe(hashSessionToken(token))
    expect(JSON.stringify(db.rows('interview_bookings'))).not.toContain(token)
  })

  it('replaces an unused invitation, so only the newest link works', async () => {
    const db = setup({ status: 'invited' })
    await invite()
    expect(db.rows('interview_bookings').map((b) => b.status)).toEqual(['replaced', 'invited'])
  })

  it('does not invite someone who must not be contacted, or when there are no times', async () => {
    const db = setup(null)
    db.rows('candidate_opt_outs').push({ company_id: ASSORTED_COMPANY_ID, candidate_id: CANDIDATE, channel: 'all', source: 'hr_manual' })
    expect((await invite()).status).toBe(409)
    setup(null, [])
    expect((await invite()).status).toBe(409)
    expect(state.send).not.toHaveBeenCalled()
  })

  it('tells the candidate about a cancelled interview, and warns when it cannot', async () => {
    setup({ status: 'booked', slot_id: SLOT_A, slot: slot(SLOT_A, 24) })
    state.send.mockResolvedValue({ ok: false, status: 'failed', channel: null, error: 'x', quietHoursWarning: null })
    const { warning } = await (await patch('cancelled')).json()
    expect(state.send.mock.calls[0][1]).toMatchObject({ templateKey: 'interview_cancelled' })
    expect(warning).toContain('could not be told')
  })

  it('cancels an unanswered invitation without a message', async () => {
    setup({ status: 'invited' })
    expect((await patch('cancelled')).status).toBe(200)
    expect(state.send).not.toHaveBeenCalled()
  })

  it('records a result only for a booked interview', async () => {
    const db = setup({ status: 'booked', slot_id: SLOT_A, slot: slot(SLOT_A, -1) })
    expect((await patch('no_show')).status).toBe(200)
    expect(db.rows('interview_bookings')[0].status).toBe('no_show')
    setup({ status: 'invited' })
    expect((await patch('completed')).status).toBe(409)
  })

  it('can remove a time whose only booking was cancelled', async () => {
    const db = setup({ status: 'cancelled', slot_id: SLOT_A })
    const res = await DELETE(new NextRequest('https://x.test/'), { params: Promise.resolve({ id: SLOT_A }) })
    expect(res.status).toBe(200)
    expect(db.rows('interview_bookings')[0].slot_id).toBeNull()
    expect(db.rows('interview_slots').map((s) => s.id)).toEqual([SLOT_B])
  })
})
