import { describe, expect, it, vi } from 'vitest'
import {
  buildAttemptStoragePath,
  isValidAttemptStoragePath,
  sha256Hex,
} from '../audioSniff'
import { purgeExpiredVoiceRecordings } from '../voiceRetention'
import { runVoiceSessionEvaluation } from '../voiceSessionServer'

describe('Step 4 audio integrity & hardening', () => {
  it('generates unique per-attempt storage paths and rejects legacy/tampered paths', () => {
    const sid = '11111111-1111-4111-8111-111111111111'
    const p1 = buildAttemptStoragePath(sid, 'intro', 'webm')
    const p2 = buildAttemptStoragePath(sid, 'intro', 'webm')

    expect(p1).not.toBe(p2)
    expect(isValidAttemptStoragePath(p1, sid, 'intro')).toBe(true)
    expect(isValidAttemptStoragePath(p2, sid, 'intro')).toBe(true)

    // Reject fixed path without attempt id, wrong task, path traversal, wrong extension
    expect(isValidAttemptStoragePath(`sessions/${sid}/intro.webm`, sid, 'intro')).toBe(false)
    expect(isValidAttemptStoragePath(p1, sid, 'read_aloud')).toBe(false)
    expect(isValidAttemptStoragePath(`sessions/${sid}/../other/intro_0123456789abcdef.webm`, sid, 'intro')).toBe(false)
    expect(isValidAttemptStoragePath(`sessions/${sid}/intro_0123456789abcdef.exe`, sid, 'intro')).toBe(false)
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
                    id: 'sess-1',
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
                      storage_path: 'sessions/sess-1/intro_0123456789abcdef.webm',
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
      sessionId: 'sess-1',
      evaluatedBy: null,
    })

    expect(res.outcome).toBe('failed')
    expect(res.errorText).toMatch(/integrity mismatch/i)
    expect(insertedRows[0]?.outcome).toBe('failed')

    vi.unstubAllEnvs()
  })

  it('purges non-hired expired recordings and orphaned storage folders while preserving hired candidates', async () => {
    const removedBatches: string[][] = []
    const purgedSessionIds: string[] = []
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z')

    const fakeSupabase = {
      from: (table: string) => {
        if (table === 'screening_sessions') {
          return {
            select: (cols: string) => {
              if (cols === 'id') {
                return {
                  in: async () => ({
                    data: [{ id: 'sess-expired' }, { id: 'sess-hired' }],
                    error: null,
                  }),
                }
              }
              return {
                is: () => ({
                  lte: () => ({
                    limit: async () => ({
                      data: [
                        {
                          id: 'sess-expired',
                          status: 'evaluated',
                          created_at: '2026-01-01T00:00:00.000Z',
                          candidates: { stage: { stage_type: 'rejected' } },
                        },
                        {
                          id: 'sess-hired',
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
                  sid === 'sess-expired'
                    ? [{ storage_path: 'sessions/sess-expired/intro_0123456789abcdef.webm' }]
                    : [],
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
                data: [{ name: 'sess-expired' }, { name: 'sess-orphan' }],
                error: null,
              }
            }
            if (prefix === 'sessions/sess-orphan') {
              return {
                data: [{ name: 'intro_aaaaaaaaaaaaaaaa.webm' }],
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

    expect(res.sessionsMatched).toBe(1)
    expect(res.filesDeleted).toBe(1)
    expect(res.orphanedFilesDeleted).toBe(1)
    expect(res.errors).toEqual([])
    expect(purgedSessionIds).toEqual(['sess-expired'])
    expect(removedBatches).toEqual([
      ['sessions/sess-expired/intro_0123456789abcdef.webm'],
      ['sessions/sess-orphan/intro_aaaaaaaaaaaaaaaa.webm'],
    ])
  })
})
