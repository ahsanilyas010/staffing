import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { applyCallOutcome } from '../callOutcome'

const ID = '11111111-1111-4111-8111-111111111111'

const setup = (over = {}) =>
  createFakeSupabase({
    tables: {
      candidates: [{ id: 'c1', email: null, phone_e164: '+923001234567', tags: [] }],
      candidate_opt_outs: [],
      notes: [],
      outreach_tasks: [],
      phone_calls: [{ id: ID, candidate_id: 'c1', status: 'completed', session_id: ID }],
      screening_sessions: [{ id: ID, candidate_id: 'c1', status: 'submitted', consented_at: null }],
      screening_answers: [{ session_id: ID, task_key: 'phone_call' }],
      call_evaluations: [],
    },
    files: { [`sessions/${ID}/phone_call.mp3`]: {} },
    ...over,
  })
const session = { id: ID, candidate_id: 'c1' }

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))

describe('what the candidate said about the call', () => {
  it('records the consent and keeps the recording after a yes', async () => {
    const db = setup()
    expect(await applyCallOutcome(db.client, session, { consent: 'yes', do_not_call_again: false })).toEqual({ keep: true, error: null })
    expect(db.rows('screening_sessions')[0]).toMatchObject({ consent_version: 'phone-consent-v1', consented_at: expect.any(String) })
    expect(db.filePaths()).toHaveLength(1)
  })

  it('deletes the recording after a no', async () => {
    const db = setup()
    expect(await applyCallOutcome(db.client, session, { consent: 'no', do_not_call_again: false })).toEqual({ keep: false, error: null })
    expect(db.filePaths()).toEqual([])
    expect(db.rows('screening_answers')).toEqual([])
    expect(db.rows('screening_sessions')[0].status).toBe('withdrawn')
    expect(db.rows('phone_calls')[0].status).toBe('declined')
  })

  it('does not claim the recording is deleted when the deletion failed', async () => {
    const db = setup({ failRemove: true })
    const result = await applyCallOutcome(db.client, session, { consent: 'no', do_not_call_again: false })
    expect(result).toMatchObject({ keep: false, error: expect.stringContaining('not all deleted') })
    expect(db.rows('phone_calls')[0].status).toBe('completed')
  })

  it('keeps an unclear answer for HR, without recording a consent', async () => {
    const db = setup()
    expect((await applyCallOutcome(db.client, session, { consent: 'unclear', do_not_call_again: false })).keep).toBe(true)
    expect(db.rows('screening_sessions')[0].consented_at).toBeNull()
  })

  it('marks the candidate Do Not Contact when they ask for it', async () => {
    const db = setup()
    await applyCallOutcome(db.client, session, { consent: 'yes', do_not_call_again: true })
    expect(db.rows('candidate_opt_outs')[0]).toMatchObject({ candidate_id: 'c1', channel: 'all', source: 'candidate_stop' })
    expect(db.rows('notes')).toHaveLength(1)
  })
})
