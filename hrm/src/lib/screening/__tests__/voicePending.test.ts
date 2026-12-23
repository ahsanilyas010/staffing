import { describe, expect, it } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { findPendingVoiceSessions } from '../voicePending'

const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString()
const failed = (session_id: string, times: number) =>
  Array.from({ length: times }, () => ({ session_id, outcome: 'failed' }))

describe('findPendingVoiceSessions', () => {
  it('scores new sessions before failed ones and leaves out the ones that keep failing', async () => {
    const db = createFakeSupabase({
      tables: {
        screening_sessions: [
          { id: 'stuck', status: 'submitted', submitted_at: minutesAgo(900) },
          { id: 'failed-once', status: 'submitted', submitted_at: minutesAgo(800) },
          { id: 'old-new', status: 'submitted', submitted_at: minutesAgo(700) },
          { id: 'newer', status: 'submitted', submitted_at: minutesAgo(60) },
          { id: 'being-scored', status: 'submitted', submitted_at: minutesAgo(2) },
          { id: 'done', status: 'evaluated', submitted_at: minutesAgo(950) },
        ],
        call_evaluations: [...failed('stuck', 3), ...failed('failed-once', 1)],
      },
    })
    const { data } = await findPendingVoiceSessions(db.client, { limit: 3, nowMs: NOW })
    expect(data).toEqual({ ids: ['old-new', 'newer', 'failed-once'], stuck: 1, inProgress: 1 })
  })

  it('passes a database error on', async () => {
    const db = createFakeSupabase({ failOn: () => ({ code: '42P01', message: 'missing' }) })
    const { data, error } = await findPendingVoiceSessions(db.client, { limit: 3, nowMs: NOW })
    expect(data).toBeNull()
    expect(error?.code).toBe('42P01')
  })
})
