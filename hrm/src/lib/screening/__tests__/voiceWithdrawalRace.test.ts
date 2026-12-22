import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { sha256Hex } from '../audioSniff'
import { runVoiceSessionEvaluation } from '../voiceSessionServer'
import { withdrawVoiceSession } from '../voiceRetention'

const { evaluateVoiceSession } = vi.hoisted(() => ({ evaluateVoiceSession: vi.fn() }))
vi.mock('@/lib/providers/voiceEvaluator', () => ({
  evaluateVoiceSession,
  getVoiceEvaluatorConfig: () => ({ configured: true, modelId: 'test-model', missing: [] }),
}))

const SESSION = '11111111-1111-4111-8111-111111111111'
const AUDIO = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8])

function setup(status = 'submitted') {
  return createFakeSupabase({
    tables: {
      screening_sessions: [
        {
          id: SESSION,
          candidate_id: 'cand-1',
          role_track: 'bpo_sales',
          question_set_version: 'v1-set-a',
          status,
        },
      ],
      screening_answers: [
        {
          session_id: SESSION,
          task_key: 'intro',
          storage_path: `sessions/${SESSION}/intro.webm`,
          mime_type: 'audio/webm',
          duration_seconds: 12,
          file_hash: sha256Hex(AUDIO),
          time_to_first_word_ms: 500,
          silence_ratio: 0.1,
          audio_warnings: [],
        },
      ],
      call_evaluations: [],
    },
    files: { [`sessions/${SESSION}/intro.webm`]: { bytes: AUDIO } },
  })
}

const RESULT = {
  modelId: 'test-model',
  criterionScores: {},
  criterionConfidence: {},
  evidence: [],
  transcripts: { intro: 'hello there' },
  modelIntegrityFlags: [],
  practicalFacts: {},
  summary: 'Fine.',
}

describe('scoring and withdrawing the same session', () => {
  beforeEach(() => {
    evaluateVoiceSession.mockReset().mockResolvedValue(RESULT)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('saves the score of a submitted session', async () => {
    const db = setup()
    const res = await runVoiceSessionEvaluation(db.client, { sessionId: SESSION, evaluatedBy: null })
    expect(res.outcome).toBe('scored')
    expect(db.rows('screening_sessions')[0].status).toBe('evaluated')
    expect(db.rows('call_evaluations')).toHaveLength(1)
  })

  it('throws the result away when the candidate withdraws during scoring', async () => {
    const db = setup()
    evaluateVoiceSession.mockImplementation(async () => {
      await withdrawVoiceSession(db.client, SESSION)
      return RESULT
    })
    const res = await runVoiceSessionEvaluation(db.client, { sessionId: SESSION, evaluatedBy: null })
    expect(res).toMatchObject({ outcome: 'failed', evaluationId: null })
    expect(db.rows('screening_sessions')[0].status).toBe('withdrawn')
    expect(db.rows('call_evaluations')).toEqual([])
    expect(db.filePaths()).toEqual([])
  })

  it('does not send a withdrawn session to Gemini', async () => {
    const db = setup('withdrawn')
    await runVoiceSessionEvaluation(db.client, { sessionId: SESSION, evaluatedBy: null })
    expect(evaluateVoiceSession).not.toHaveBeenCalled()
  })
})
