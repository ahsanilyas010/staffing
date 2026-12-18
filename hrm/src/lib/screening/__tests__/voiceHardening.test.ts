import { describe, expect, it, vi } from 'vitest'
import {
  buildAttemptStoragePath,
  isValidAttemptStoragePath,
  sha256Hex,
} from '../audioSniff'
import { purgeExpiredVoiceRecordings } from '../voiceRetention'
import { runVoiceSessionEvaluation } from '../voiceSessionServer'

const EXPIRED_UUID = '11111111-1111-4111-8111-111111111111'
const HIRED_UUID = '22222222-2222-4222-8222-222222222222'
const ORPHAN_UUID = '33333333-3333-4333-8333-333333333333'
const LIVE_UUID = '44444444-4444-4444-8444-444444444444'

describe('Step 4 audio integrity & hardening', () => {
  it('generates unique per-attempt storage paths and rejects legacy/tampered paths', () => {
    const p1 = buildAttemptStoragePath(EXPIRED_UUID, 'intro', 'webm')
    const p2 = buildAttemptStoragePath(EXPIRED_UUID, 'intro', 'webm')

    expect(p1).not.toBe(p2)
    expect(isValidAttemptStoragePath(p1, EXPIRED_UUID, 'intro')).toBe(true)
    expect(isValidAttemptStoragePath(p2, EXPIRED_UUID, 'intro')).toBe(true)

    expect(isValidAttemptStoragePath(`sessions/${EXPIRED_UUID}/intro.webm`, EXPIRED_UUID, 'intro')).toBe(false)
    expect(isValidAttemptStoragePath(p1, EXPIRED_UUID, 'read_aloud')).toBe(false)
    expect(
      isValidAttemptStoragePath(
        `sessions/${EXPIRED_UUID}/../other/intro_0123456789abcdef.webm`,
        EXPIRED_UUID,
        'intro'
      )
    ).toBe(false)
    expect(
      isValidAttemptStoragePath(
        `sessions/${EXPIRED_UUID}/intro_0123456789abcdef.exe`,
        EXPIRED_UUID,
        'intro'
      )
    ).toBe(false)
  })

  it('refuses to score when downloaded storage bytes do not match confirmed SHA-256 hash', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-paid-key')
    vi.stubEnv('GEMINI_MODEL_VOICE', 'gemini-3.8-flash')

    const originalBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08])
    const swappedBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x99, 0x99, 0x99, 0x99, 0x05, 0x06, 0x07, 0x08])
    const confirmedHash = sha256Hex(originalBytes)

    const insertedRows: Array<Record<string, unknown>> = []

    const fakeSupabase = {
      from: (table: string) => {
        if (table === 'screening_sessions') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: EXPIRED_UUID,
                    candidate_id: 'cand-1',
                    role_track: 'bpo_sales',
                    question_set_version: 'v1-set-a',
                    status: 'submitted',
                  },
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'screening_answers') {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: 'ans-1',
                      task_key: 'intro',
                      storage_path: `sessions/${EXPIRED_UUID}/intro_0123456789abcdef.webm`,
                      mime_type: 'audio/webm',
                      file_size_bytes: originalBytes.length,
                      duration_seconds: 12,
                      file_hash: confirmedHash,
                      time_to_first_word_ms: 800,
                      silence_ratio: 0.1,
                      audio_warnings: [],
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'call_evaluations') {
          return {
            insert: (row: Record<string, unknown>) => {
              insertedRows.push(row)
              return {
                select: () => ({
                  single: async () => ({ data: { id: 'eval-fail-1' }, error: null }),
                }),
              }
            },
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
      storage: {
        from: () => ({
          download: async () => ({
            data: new Blob([swappedBytes]),
            error: null,
          }),
        }),
      },
    }

    const res = await runVoiceSessionEvaluation(fakeSupabase as never, {
      sessionId: EXPIRED_UUID,
      evaluatedBy: null,
    })

    expect(res.outcome).toBe('failed')
    expect(res.errorText).toMatch(/integrity mismatch/i)
    expect(insertedRows[0]?.outcome).toBe('failed')

    vi.unstubAllEnvs()
  })

  it('purges expired sessions, orphaned UUID folders, and stale unconfirmed retakes while ignoring non-UUID placeholders and preserving hired candidates', async () => {
    const removedBatches: string[][] = []
    const purgedSessionIds: string[] = []
    const queriedIds: string[][] = []
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z')

    const fakeSupabase = {
      from: (table: string) => {
        if (table === 'screening_sessions') {
          return {
            select: (cols: string) => {
              if (cols === 'id') {
                return {
                  in: async (_col: string, ids: string[]) => {
                    queriedIds.push(ids)
                    return {
                      data: [{ id: EXPIRED_UUID }, { id: HIRED_UUID }, { id: LIVE_UUID }],
                      error: null,
                    }
                  },
                }
              }
              return {
                is: () => ({
                  lte: () => ({
                    limit: async () => ({
                      data: [
                        {
                          id: EXPIRED_UUID,
                          status: 'evaluated',
                          created_at: '2026-01-01T00:00:00.000Z',
                          candidates: { stage: { stage_type: 'rejected' } },
                        },
                        {
                          id: HIRED_UUID,
                          status: 'evaluated',
                          created_at: '2026-01-01T00:00:00.000Z',
                          candidates: { stage: { stage_type: 'hired' } },
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }
            },
            update: () => ({
              eq: async (_col: string, id: string) => {
                purgedSessionIds.push(id)
                return { error: null }
              },
            }),
          }
        }
        if (table === 'screening_answers') {
          return {
            select: () => ({
              eq: async (_col: string, sid: string) => ({
                data:
                  sid === EXPIRED_UUID
                    ? [{ storage_path: `sessions/${EXPIRED_UUID}/intro_0123456789abcdef.webm` }]
                    : [],
                error: null,
              }),
              in: async () => ({
                data: [{ storage_path: `sessions/${LIVE_UUID}/intro_confirmed0000001.webm` }],
                error: null,
              }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            removedBatches.push(paths)
            return { error: null }
          },
          list: async (prefix: string) => {
            if (prefix === 'sessions') {
              return {
                data: [
                  { name: '.emptyFolderPlaceholder' },
                  { name: EXPIRED_UUID },
                  { name: ORPHAN_UUID },
                  { name: LIVE_UUID },
                ],
                error: null,
              }
            }
            if (prefix === `sessions/${EXPIRED_UUID}`) {
              return {
                data: [
                  { name: 'intro_0123456789abcdef.webm', created_at: '2026-01-01T00:00:00.000Z' },
                  { name: 'intro_unconfirmed_old1.webm', created_at: '2026-01-01T00:00:00.000Z' },
                ],
                error: null,
              }
            }
            if (prefix === `sessions/${ORPHAN_UUID}`) {
              return {
                data: [{ name: 'intro_aaaaaaaaaaaaaaaa.webm', created_at: '2026-06-01T00:00:00.000Z' }],
                error: null,
              }
            }
            if (prefix === `sessions/${LIVE_UUID}`) {
              return {
                data: [
                  // Confirmed answer: MUST be kept
                  { name: 'intro_confirmed0000001.webm', created_at: '2026-12-10T00:00:00.000Z' },
                  // Unconfirmed retake >24h old: MUST be deleted
                  { name: 'intro_abandoned_old001.webm', created_at: '2026-12-16T00:00:00.000Z' },
                  // Unconfirmed retake <24h old (in-flight): MUST be kept
                  { name: 'intro_inflight_fresh01.webm', created_at: '2026-12-18T11:30:00.000Z' },
                ],
                error: null,
              }
            }
            return { data: [], error: null }
          },
        }),
      },
    }

    const res = await purgeExpiredVoiceRecordings(fakeSupabase as never, {
      retentionDays: 180,
      dryRun: false,
      nowMs,
    })

    // Non-UUID placeholder must NEVER be sent in `.in('id', ...)`
    expect(queriedIds.flat()).not.toContain('.emptyFolderPlaceholder')
    expect(res.sessionsMatched).toBe(1)
    expect(res.filesDeleted).toBe(2) // confirmed + unconfirmed attempt in expired folder
    expect(res.orphanedFilesDeleted).toBe(1)
    expect(res.unconfirmedFilesDeleted).toBe(1) // only the >24h abandoned upload in live folder
    expect(res.errors).toEqual([])
    expect(purgedSessionIds).toEqual([EXPIRED_UUID])
    expect(removedBatches).toEqual([
      [
        `sessions/${EXPIRED_UUID}/intro_0123456789abcdef.webm`,
        `sessions/${EXPIRED_UUID}/intro_unconfirmed_old1.webm`,
      ],
      [`sessions/${ORPHAN_UUID}/intro_aaaaaaaaaaaaaaaa.webm`],
      [`sessions/${LIVE_UUID}/intro_abandoned_old001.webm`],
    ])
  })

  it('aborts orphan and unconfirmed cleanup without deleting ANY file when database lookup fails', async () => {
    const removeSpy = vi.fn(async () => ({ error: null }))
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z')

    const fakeSupabase = {
      from: (table: string) => {
        if (table === 'screening_sessions') {
          return {
            select: (cols: string) => {
              if (cols === 'id') {
                return {
                  in: async () => ({
                    data: null,
                    error: { message: 'connection reset' },
                  }),
                }
              }
              return {
                is: () => ({
                  lte: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }
            },
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
      storage: {
        from: () => ({
          remove: removeSpy,
          list: async (prefix: string) => {
            if (prefix === 'sessions') {
              return {
                data: [{ name: LIVE_UUID }, { name: ORPHAN_UUID }],
                error: null,
              }
            }
            return { data: [{ name: 'intro_0123456789abcdef.webm' }], error: null }
          },
        }),
      },
    }

    const res = await purgeExpiredVoiceRecordings(fakeSupabase as never, {
      retentionDays: 180,
      dryRun: false,
      nowMs,
    })

    expect(removeSpy).not.toHaveBeenCalled()
    expect(res.orphanedFilesDeleted).toBe(0)
    expect(res.unconfirmedFilesDeleted).toBe(0)
    expect(res.errors[0]).toMatch(/Aborting orphan & unconfirmed cleanup/i)
  })
})
