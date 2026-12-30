import { describe, expect, it } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { purgeExpiredVoiceRecordings, withdrawVoiceSession } from '../voiceRetention'

const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const OLD = '2026-01-01T00:00:00.000Z'
const RECENT = '2026-12-10T00:00:00.000Z'

const EXPIRED = '11111111-1111-4111-8111-111111111111'
const HIRED = '22222222-2222-4222-8222-222222222222'
const ORPHAN = '33333333-3333-4333-8333-333333333333'
const LIVE = '44444444-4444-4444-8444-444444444444'

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function session(id: string, created_at: string, stage_type = 'screening', status = 'evaluated') {
  return {
    id,
    status,
    created_at,
    audio_purged_at: null,
    candidate_id: `cand-${id}`,
    candidates: { stage: { stage_type } },
  }
}

describe('purgeExpiredVoiceRecordings', () => {
  it('deletes expired, orphaned and abandoned recordings, and keeps the rest', async () => {
    const db = createFakeSupabase({
      tables: {
        screening_sessions: [
          session(EXPIRED, OLD, 'rejected'),
          session(HIRED, OLD, 'hired'),
          session(LIVE, RECENT),
        ],
        screening_answers: [
          { session_id: EXPIRED, storage_path: `sessions/${EXPIRED}/intro_confirmed.webm` },
          { session_id: LIVE, storage_path: `sessions/${LIVE}/intro_confirmed.webm` },
        ],
      },
      files: {
        'sessions/.emptyFolderPlaceholder': {},
        [`sessions/${EXPIRED}/intro_confirmed.webm`]: { created_at: OLD },
        [`sessions/${EXPIRED}/intro_abandoned.webm`]: { created_at: OLD },
        [`sessions/${HIRED}/intro_confirmed.webm`]: { created_at: OLD },
        [`sessions/${ORPHAN}/intro.webm`]: { created_at: OLD },
        [`sessions/${LIVE}/intro_confirmed.webm`]: { created_at: RECENT },
        [`sessions/${LIVE}/intro_abandoned.webm`]: { created_at: '2026-12-16T00:00:00.000Z' },
        [`sessions/${LIVE}/intro_uploading.webm`]: { created_at: '2026-12-18T11:30:00.000Z' },
        'prompts/v1-set-a/listening.mp3': { created_at: OLD },
      },
    })

    const res = await purgeExpiredVoiceRecordings(db.client, { retentionDays: 180, nowMs: NOW })

    expect(res).toMatchObject({
      sessionsMatched: 1,
      sessionsRemaining: 0,
      filesDeleted: 2,
      orphanedFilesDeleted: 1,
      unconfirmedFilesDeleted: 1,
      errors: [],
    })
    expect(db.filePaths()).toEqual([
      'prompts/v1-set-a/listening.mp3',
      'sessions/.emptyFolderPlaceholder',
      `sessions/${HIRED}/intro_confirmed.webm`,
      `sessions/${LIVE}/intro_confirmed.webm`,
      `sessions/${LIVE}/intro_uploading.webm`,
    ])
    const purged = db.rows('screening_sessions').filter((s) => s.audio_purged_at)
    expect(purged.map((s) => s.id)).toEqual([EXPIRED])
  })

  it('finds expired sessions behind more than 1,000 hired ones', async () => {
    const hired = Array.from({ length: 1200 }, (_, i) =>
      session(uuid(i), '2025-06-01T00:00:00.000Z', 'hired')
    )
    const db = createFakeSupabase({
      tables: { screening_sessions: [...hired, session(EXPIRED, OLD, 'rejected')] },
      files: { [`sessions/${EXPIRED}/intro.webm`]: { created_at: OLD } },
    })

    const res = await purgeExpiredVoiceRecordings(db.client, { retentionDays: 180, nowMs: NOW })

    expect(res.sessionsMatched).toBe(1)
    expect(db.filePaths()).toEqual([])
  })

  it('works through a large backlog oldest first, over several runs', async () => {
    const day = (i: number) => new Date(Date.parse(OLD) + i * 60_000).toISOString()
    const db = createFakeSupabase({
      tables: {
        screening_sessions: Array.from({ length: 700 }, (_, i) => session(uuid(i), day(i))),
      },
      files: Object.fromEntries(
        Array.from({ length: 700 }, (_, i) => [`sessions/${uuid(i)}/intro.webm`, { created_at: OLD }])
      ),
    })
    const run = () => purgeExpiredVoiceRecordings(db.client, { retentionDays: 180, nowMs: NOW })

    const first = await run()
    expect(first).toMatchObject({ filesDeleted: 500, sessionsRemaining: 200, errors: [] })
    expect(db.filePaths()[0]).toBe(`sessions/${uuid(500)}/intro.webm`)

    const second = await run()
    expect(second).toMatchObject({ filesDeleted: 200, sessionsRemaining: 0, errors: [] })
    expect(db.filePaths()).toEqual([])
  })

  it('deletes nothing in a dry run', async () => {
    const db = createFakeSupabase({
      tables: { screening_sessions: [session(EXPIRED, OLD)] },
      files: { [`sessions/${EXPIRED}/intro.webm`]: { created_at: OLD } },
    })
    const res = await purgeExpiredVoiceRecordings(db.client, { dryRun: true, retentionDays: 180, nowMs: NOW })
    expect(res.filesDeleted).toBe(1)
    expect(db.filePaths()).toHaveLength(1)
    expect(db.rows('screening_sessions')[0].audio_purged_at).toBeNull()
  })

  it('deletes nothing when it cannot tell live sessions from orphans', async () => {
    let selects = 0
    const db = createFakeSupabase({
      tables: { screening_sessions: [session(LIVE, RECENT)] },
      files: {
        [`sessions/${LIVE}/intro.webm`]: { created_at: OLD },
        [`sessions/${ORPHAN}/intro.webm`]: { created_at: OLD },
      },
      // The first query finds what is due. The second one looks up the folders.
      failOn: (table, op) =>
        table === 'screening_sessions' && op === 'select' && ++selects === 2
          ? { message: 'connection reset' }
          : null,
    })
    const res = await purgeExpiredVoiceRecordings(db.client, { retentionDays: 180, nowMs: NOW })
    expect(db.filePaths()).toHaveLength(2)
    expect(res.errors[0]).toMatch(/Aborting orphan & unconfirmed cleanup/)
  })

  it('reports a session it could not mark as purged', async () => {
    const db = createFakeSupabase({
      tables: { screening_sessions: [session(EXPIRED, OLD)] },
      failOn: (table, op) =>
        table === 'screening_sessions' && op === 'update' ? { message: 'timeout' } : null,
    })
    const res = await purgeExpiredVoiceRecordings(db.client, { retentionDays: 180, nowMs: NOW })
    expect(res.errors).toEqual([`Could not mark session ${EXPIRED} as purged: timeout`])
  })
})

describe('the company retention setting', () => {
  const AGE_100_DAYS = new Date(NOW - 100 * 86_400_000).toISOString()

  function setup(companies: Record<string, unknown>[], failCompanies = false) {
    return createFakeSupabase({
      tables: { companies, screening_sessions: [session(EXPIRED, AGE_100_DAYS)] },
      files: {
        [`sessions/${EXPIRED}/intro.webm`]: { created_at: AGE_100_DAYS },
        [`sessions/${ORPHAN}/intro.webm`]: { created_at: OLD },
      },
      failOn: (table) => (failCompanies && table === 'companies' ? { message: 'timeout' } : null),
    })
  }
  const company = (retentionDays: unknown) => ({
    id: ASSORTED_COMPANY_ID,
    channel_settings: { retentionDays },
  })

  it.each([
    [90, 90, 1],
    // Links last 30 days, so a shorter setting is not followed.
    [7, 30, 1],
    [180, 180, 0],
    // The consent text promises 180 days, so a longer setting is not followed.
    [365, 180, 0],
    // Settings saved before the field existed.
    [undefined, 180, 0],
  ])('a setting of %s keeps recordings %i days', async (setting, days, matched) => {
    const db = setup([company(setting)])
    const res = await purgeExpiredVoiceRecordings(db.client, { nowMs: NOW })
    expect(res).toMatchObject({ retentionDays: days, sessionsMatched: matched, errors: [] })
  })

  it.each([
    ['the setting cannot be read', setup([company(90)], true)],
    ['the company is missing', setup([])],
    ['the setting is not valid', setup([company(0)])],
  ])('deletes nothing when %s', async (_name, db) => {
    const res = await purgeExpiredVoiceRecordings(db.client, { nowMs: NOW })
    expect(db.filePaths()).toHaveLength(2)
    expect(res.retentionDays).toBeNull()
    expect(res.errors[0]).toMatch(/^Nothing deleted: could not read the retention setting/)
  })
})

describe('withdrawVoiceSession', () => {
  function setup(failRemove = false) {
    return createFakeSupabase({
      tables: {
        screening_sessions: [
          { ...session(LIVE, RECENT), hr_rating: 70, hr_notes: 'Good', hr_criterion_scores: { a: 1 } },
          session(HIRED, RECENT),
        ],
        screening_answers: [
          { session_id: LIVE, storage_path: `sessions/${LIVE}/intro.webm` },
          { session_id: HIRED, storage_path: `sessions/${HIRED}/intro.webm` },
        ],
        call_evaluations: [
          { session_id: LIVE, transcripts: { intro: 'hello' } },
          { session_id: HIRED, transcripts: { intro: 'hello' } },
        ],
      },
      files: {
        [`sessions/${LIVE}/intro.webm`]: {},
        [`sessions/${LIVE}/intro_retake.webm`]: {},
        [`sessions/${HIRED}/intro.webm`]: {},
      },
      failRemove,
    })
  }

  it('deletes the recordings, transcripts, scores and review of a scored session only', async () => {
    const db = setup()
    const res = await withdrawVoiceSession(db.client, LIVE)

    expect(res).toEqual({ ok: true, candidateId: `cand-${LIVE}`, filesDeleted: 2 })
    expect(db.filePaths()).toEqual([`sessions/${HIRED}/intro.webm`])
    expect(db.rows('screening_answers').map((r) => r.session_id)).toEqual([HIRED])
    expect(db.rows('call_evaluations').map((r) => r.session_id)).toEqual([HIRED])
    expect(db.rows('screening_sessions')[0]).toMatchObject({
      status: 'withdrawn',
      hr_rating: null,
      hr_notes: null,
      hr_criterion_scores: null,
      audio_purged_at: expect.any(String),
    })
    expect(db.rows('screening_sessions')[1].status).toBe('evaluated')
  })

  it('says so when the files are not deleted, and does not mark them as deleted', async () => {
    const db = setup(true)
    const res = await withdrawVoiceSession(db.client, LIVE)
    expect(res).toMatchObject({ ok: false, status: 500 })
    expect(db.rows('screening_sessions')[0]).toMatchObject({
      status: 'withdrawn',
      audio_purged_at: null,
    })
    expect(db.rows('screening_answers')).toHaveLength(2)
  })

  it('returns 404 for an unknown session', async () => {
    expect(await withdrawVoiceSession(setup().client, ORPHAN)).toMatchObject({ ok: false, status: 404 })
  })
})
