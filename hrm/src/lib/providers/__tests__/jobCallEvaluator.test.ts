import { createHash } from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { averageRating, type ScriptContent } from '@/lib/calls/callScripts'
import { sha256Hex } from '@/lib/screening/audioSniff'
import { runVoiceSessionEvaluation } from '@/lib/screening/voiceSessionServer'
import { evaluateJobCall } from '../jobCallEvaluator'
import { evaluateVoiceSession } from '../voiceEvaluator'

const SCRIPT: ScriptContent = {
  job_description: 'Delivers parcels by motorbike.',
  english_matters: false,
  ask_night_shift: false,
  questions: ['a', 'b', 'c'].map((k) => ({
    key: `q${k}`, question: `Question text ${k}?`, good_answer: `Good answer ${k}`, follow_up: false,
  })),
}
const result = (key: string, over = {}) => ({
  key, status: 'answered', rating: 3, summary: 'They said yes.', quote: 'Yes, I do.', timestamp_mmss: '01:10', ...over,
})
const output = (question_results: unknown[], over = {}) => ({
  question_results,
  transcripts: [{ task_key: 'phone_call', transcript: 'Yes, I do.' }],
  integrity_flags: [],
  practical_facts: { night_shift_available: 'unclear', start_date: 'Monday', salary_expectation: '60,000', notes: null },
  summary: 'They answered the questions.',
  call_outcome: { consent: 'yes', do_not_call_again: false },
  ...over,
})
const ENGLISH = {
  criterion_scores: { fluency: 5, pitch_intonation: 5, clarity: 5 },
  criterion_confidence: { fluency: 'high', pitch_intonation: 'high', clarity: 'high' },
}

let sent: any
const gemini = (answer: unknown) =>
  vi.fn(async (_url: unknown, init: any) => {
    sent = JSON.parse(init.body)
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }] })
  }) as unknown as typeof fetch
const evaluate = (answer: unknown, script = SCRIPT) =>
  evaluateJobCall({
    script, modelId: 'gemini-3.8-flash', apiKeyOverride: 'k', fetchImpl: gemini(answer),
    answers: [{ taskKey: 'phone_call', mimeType: 'audio/mpeg', audioBytes: Buffer.from('x'), durationSeconds: 100 }],
  })

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))

describe('the scorer of job calls', () => {
  it('gets the exact questions and good answers, and no BPO text', async () => {
    await evaluate(output([]))
    const text = JSON.stringify(sent)
    for (const q of SCRIPT.questions) {
      expect(text).toContain(q.question)
      expect(text).toContain(q.good_answer)
    }
    expect(text).not.toMatch(/BPO/)
    expect(text).toMatch(/never|NEVER/)
  })

  it('gives one result per question, in order, and drops unknown and repeated keys', async () => {
    const r = await evaluate(output([result('qc'), result('zz'), result('qa'), result('qa', { rating: 0 }), result('qb')]))
    expect(r.questionResults.map((q) => [q.key, q.rating])).toEqual([['qa', 3], ['qb', 3], ['qc', 3]])
  })

  it('never rates a question that was not asked, not clear or missing', async () => {
    const { questionResults } = await evaluate(output([
      result('qa', { rating: 4 }), result('qb', { status: 'not_asked', rating: 0 }), result('qc', { status: 'not_clear', rating: 1 }),
    ]))
    expect(questionResults.map((q) => q.rating)).toEqual([4, null, null])
    expect(averageRating(questionResults)).toBe(4)
    const missing = (await evaluate(output([result('qa')]))).questionResults[1]
    expect(missing).toMatchObject({ status: 'not_clear', rating: null })
  })

  it('counts a question that was heard but not answered as zero', async () => {
    const { questionResults } = await evaluate(output([result('qa', { status: 'not_answered', rating: 3 })]))
    expect(questionResults[0]).toMatchObject({ status: 'not_answered', rating: 0 })
  })

  it('neither asks for nor keeps spoken English when it does not matter', async () => {
    const answers = [result('qa'), result('qb'), result('qc')]
    const off = await evaluate(output(answers, ENGLISH))
    expect(JSON.stringify(sent)).not.toMatch(/fluency|pitch_intonation|criterion_scores/)
    expect(off.criterionScores).toBeNull()
    const on = await evaluate(output(answers, ENGLISH), { ...SCRIPT, english_matters: true })
    expect(on.criterionScores).toEqual(ENGLISH.criterion_scores)
    expect(on.questionResults).toEqual(off.questionResults)
  })
})

describe('sales and support scoring', () => {
  // Taken from the code before call scripts existed: the request to Gemini is
  // the same, so the scores are too.
  it.each([
    ['phone-v1', 'phone_call', 'bpo_sales', 'e847b40d724c99f484ceb69a48a582fbef14451278646cc5c275750fd2a077d8'],
    ['phone-v1', 'phone_call', 'bpo_support', '9f760cc81e6f970b6ec7c3b634579f2a91873d5915daf959ba1aaa807f26c861'],
    ['v1-set-a', 'intro', 'bpo_sales', '6fda67d558326e1e665ec80dbebd2b1d976870daa19dc5ee552f427b99312eb8'],
    ['v1-set-a', 'intro', 'bpo_support', 'ce81f05385fcf08aa2cc03dbd4fc2e71cfa4342dd8a44504802f9ca547a8b173'],
  ] as const)('%s %s %s asks Gemini exactly what it did before', async (questionSetVersion, taskKey, roleTrack, expected) => {
    let body: unknown
    await evaluateVoiceSession({
      questionSetVersion, roleTrack, modelIdOverride: 'm', apiKeyOverride: 'k',
      answers: [{ taskKey, mimeType: 'audio/mpeg', audioBytes: Buffer.from('x'), durationSeconds: 3 }],
      fetchImpl: (async (_u: unknown, init: any) => { body = init.body; return new Response('{}', { status: 400 }) }) as never,
    }).catch(() => {})
    expect(createHash('sha256').update(JSON.stringify(body)).digest('hex')).toBe(expected)
  })
})

describe('saving the score of a job call', () => {
  const SESSION = '11111111-1111-4111-8111-111111111111'
  const AUDIO = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3])
  const path = `sessions/${SESSION}/phone_call.mp3`
  const setup = () =>
    createFakeSupabase({
      tables: {
        screening_sessions: [{
          id: SESSION, candidate_id: 'c1', role_track: 'general', question_set_version: 'phone-v1', status: 'submitted', script_version_id: 'v1',
        }],
        screening_answers: [{
          session_id: SESSION, task_key: 'phone_call', storage_path: path, mime_type: 'audio/mpeg', duration_seconds: 100,
          file_hash: sha256Hex(AUDIO), time_to_first_word_ms: null, silence_ratio: null, audio_warnings: [],
        }],
        call_evaluations: [],
        candidates: [{ id: 'c1', tags: [] }],
        phone_calls: [{ id: SESSION, status: 'completed', session_id: SESSION }],
        call_scripts: [],
        call_script_versions: [
          { id: 'v1', script_id: 's1', version_number: 1, status: 'retired', ...SCRIPT },
          { id: 'v2', script_id: 's1', version_number: 2, status: 'approved', ...SCRIPT, questions: SCRIPT.questions.map((q) => ({ ...q, question: 'NEWEST TEXT' })) },
        ],
      },
      files: { [path]: { bytes: AUDIO } },
    })

  it('uses the version of the call, not the newest one', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'k')
    vi.stubEnv('GEMINI_MODEL_VOICE', 'gemini-3.8-flash')
    vi.stubGlobal('fetch', gemini(output([result('qa'), result('qb', { status: 'not_asked', rating: null }), result('qc')])))
    const db = setup()
    const run = await runVoiceSessionEvaluation(db.client, { sessionId: SESSION, evaluatedBy: null })
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    expect(run.outcome).toBe('scored')
    expect(JSON.stringify(sent)).toContain('Question text a?')
    expect(JSON.stringify(sent)).not.toContain('NEWEST TEXT')
    const row = db.rows('call_evaluations')[0] as any
    expect(row).toMatchObject({ criterion_scores: null, criteria_version: 'job-questions-v1', prompt_version: 'job-phone-prompt-v1' })
    expect(row.question_results.map((q: any) => q.rating)).toEqual([3, null, 3])
    expect(row).not.toHaveProperty('evidence')
    // Scoring decides nothing about the person.
    expect(db.rows('candidates')).toEqual([{ id: 'c1', tags: [] }])
  })
})
