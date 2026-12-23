import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { hashSessionToken } from '@/lib/screening/audioSniff'

const send = vi.hoisted(() => vi.fn())
vi.mock('@/lib/outreach/dispatcher', () => ({ sendCandidateOutreach: send }))

import { runReminders } from '../reminders'

const NOW = new Date('2026-12-22T05:10:00Z') // 10:10 AM in Pakistan
const at = (iso: string) => new Date(iso).toISOString()

function setup(tables: Record<string, Record<string, unknown>[]>) {
  return createFakeSupabase({
    tables: { candidates: [{ id: 'c1', first_name: 'Test', last_name: 'Person' }], outreach_messages: [], ...tables },
  })
}

const interview = (startsAt: string, booking = {}) => ({
  interview_slots: [{ id: 's1', starts_at: at(startsAt), mode: 'in_person', location: 'Office', capacity: 1 }],
  interview_bookings: [{
    id: 'b1', candidate_id: 'c1', application_id: null, slot_id: 's1', status: 'booked',
    token_hash: hashSessionToken('tok'), booked_at: at('2026-12-20T09:00:00Z'), reminded_at: null, ...booking,
  }],
})

const screening = (extra = {}) => ({
  interview_slots: [],
  applications: [{ id: 'a1', status: 'active' }],
  screening_sessions: [{
    id: 'v1', candidate_id: 'c1', application_id: 'a1', status: 'invited', token_hash: hashSessionToken('vtok'),
    created_at: at('2026-12-19T09:00:00Z'), expires_at: at('2026-12-26T09:00:00Z'), reminded_at: null, ...extra,
  }],
  outreach_messages: [{ candidate_id: 'c1', action_url: 'https://x.test/screen/vtok', created_at: at('2026-12-19T09:00:00Z') }],
})

beforeEach(() => {
  send.mockReset()
  send.mockResolvedValue({ ok: true, status: 'sent' })
})

describe('interview reminders', () => {
  it('reminds once, with the change link found in the sent messages', async () => {
    const db = setup({
      ...interview('2026-12-23T09:00:00Z'),
      outreach_messages: [
        { candidate_id: 'c1', action_url: 'https://x.test/schedule/old', created_at: at('2026-12-21T09:00:00Z') },
        { candidate_id: 'c1', action_url: 'https://x.test/schedule/tok', created_at: at('2026-12-20T09:00:00Z') },
      ],
    })
    expect((await runReminders(db.client, { now: NOW })).interviews.sent).toBe(1)
    expect(send.mock.calls[0][1]).toMatchObject({ templateKey: 'interview_reminder', actionUrl: 'https://x.test/schedule/tok' })
    await runReminders(db.client, { now: NOW })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the interview is after tomorrow', '2026-12-23T19:30:00Z', {}],
    ['the interview has started', '2026-12-22T05:00:00Z', {}],
    ['it was booked a moment ago', '2026-12-23T09:00:00Z', { booked_at: at('2026-12-22T04:50:00Z') }],
    ['it was cancelled', '2026-12-23T09:00:00Z', { status: 'cancelled' }],
  ])('sends nothing when %s', async (_why, startsAt, booking) => {
    await runReminders(setup(interview(startsAt, booking)).client, { now: NOW })
    expect(send).not.toHaveBeenCalled()
  })

  it('tries again next time after a failure, but not after an opt-out', async () => {
    const failing = setup(interview('2026-12-23T09:00:00Z'))
    send.mockResolvedValue({ ok: false, status: 'rate_limited' })
    expect((await runReminders(failing.client, { now: NOW })).interviews.failed).toBe(1)
    expect(failing.rows('interview_bookings')[0].reminded_at).toBeNull()

    const optedOut = setup(interview('2026-12-23T09:00:00Z'))
    send.mockResolvedValue({ ok: false, status: 'opted_out' })
    expect((await runReminders(optedOut.client, { now: NOW })).interviews.skipped).toBe(1)
    expect(optedOut.rows('interview_bookings')[0].reminded_at).not.toBeNull()
  })

  it('never sends outside the calling hours', async () => {
    const result = await runReminders(setup(interview('2026-12-23T09:00:00Z')).client, { now: new Date('2026-12-22T18:00:00Z') })
    expect(result.notRun).toContain('Outside')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('voice screening reminders', () => {
  it('sends the original link again, once', async () => {
    const db = setup(screening())
    expect((await runReminders(db.client, { now: NOW })).voiceScreenings.sent).toBe(1)
    expect(send.mock.calls[0][1]).toMatchObject({ templateKey: 'voice_screen_reminder', actionUrl: 'https://x.test/screen/vtok' })
    await runReminders(db.client, { now: NOW })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('leaves out finished, fresh, expiring, rejected and replaced ones', async () => {
    const cases = [
      screening({ status: 'submitted' }),
      screening({ created_at: at('2026-12-21T09:00:00Z') }),
      screening({ expires_at: at('2026-12-22T08:00:00Z') }),
      { ...screening(), applications: [{ id: 'a1', status: 'rejected' }] },
      { ...screening(), outreach_messages: [] },
    ]
    const replaced = screening()
    replaced.screening_sessions.push({ ...replaced.screening_sessions[0], id: 'v2', status: 'submitted', created_at: at('2026-12-21T09:00:00Z') })
    for (const tables of [...cases, replaced]) await runReminders(setup(tables).client, { now: NOW })
    expect(send).not.toHaveBeenCalled()
  })
})
