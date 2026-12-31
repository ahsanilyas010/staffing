import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { sha256Hex } from '../audioSniff'
import { runVoiceSessionEvaluation } from '../voiceSessionServer'
import { withdrawVoiceSession } from '../voiceRetention'

const { evaluateVoiceSession } = vi.hoisted(() => ({ evaluateVoiceSession: vi.fn() }))
vi.mock('@/lib/providers/voiceEvaluator', async (original) => ({
  ...(await original<typeof import('@/lib/providers/voiceEvaluator')>()),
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

describe('scoring a phone call', () => {
  const phoneResult = (consent: string, doNotCall = false) => ({
    ...RESULT,
    transcripts: { phone_call: 'Yes. I would call the courier first and then call you back.' },
    callOutcome: { consent, do_not_call_again: doNotCall },
  })
  const phoneDb = (status = 'submitted') => {
    const db = setup(status)
    Object.assign(db.rows('screening_sessions')[0], { question_set_version: 'phone-v1', consented_at: null })
    Object.assign(db.rows('screening_answers')[0], { task_key: 'phone_call', time_to_first_word_ms: null, silence_ratio: null })
    db.rows('phone_calls').push({ id: SESSION, status: 'completed', session_id: SESSION })
    db.rows('candidates').push({ id: 'cand-1', tags: [] })
    return db
  }
  const run = (db: ReturnType<typeof setup>) =>
    runVoiceSessionEvaluation(db.client, { sessionId: SESSION, evaluatedBy: null })

  beforeEach(() => {
    evaluateVoiceSession.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('saves the score without a speaking speed, which would include the assistant', async () => {
    evaluateVoiceSession.mockResolvedValue(phoneResult('yes'))
    const db = phoneDb()
    expect((await run(db)).outcome).toBe('scored')
    const row = db.rows('call_evaluations')[0] as any
    expect(row.prompt_version).toBe('bpo-phone-prompt-v1')
    expect(row.measured_metrics.avg_words_per_minute).toBeNull()
    expect(row.integrity_flags).toEqual([])
  })

  it('keeps no score and no recording when the candidate did not agree', async () => {
    evaluateVoiceSession.mockResolvedValue(phoneResult('no'))
    const db = phoneDb()
    expect((await run(db)).outcome).toBe('failed')
    expect(db.rows('call_evaluations')).toEqual([])
    expect(db.filePaths()).toEqual([])
    expect(db.rows('phone_calls')[0].status).toBe('declined')
  })

  it('asks HR to listen when the agreement is unclear', async () => {
    evaluateVoiceSession.mockResolvedValue(phoneResult('unclear'))
    const db = phoneDb()
    await run(db)
    expect((db.rows('call_evaluations')[0] as any).integrity_flags[0].flag_type).toBe('recording_consent_unclear')
  })

  it('does not opt out or delete again when HR scores the call a second time', async () => {
    evaluateVoiceSession.mockResolvedValue(phoneResult('no', true))
    const db = phoneDb('evaluated')
    expect((await run(db)).outcome).toBe('scored')
    expect(db.rows('candidate_opt_outs')).toEqual([])
    expect(db.filePaths()).toHaveLength(1)
  })
})
