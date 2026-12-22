import { describe, expect, it, vi } from 'vitest'
import {
  buildAttemptStoragePath,
  isValidAttemptStoragePath,
  sha256Hex,
} from '../audioSniff'
import { runVoiceSessionEvaluation } from '../voiceSessionServer'

const EXPIRED_UUID = '11111111-1111-4111-8111-111111111111'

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
})
