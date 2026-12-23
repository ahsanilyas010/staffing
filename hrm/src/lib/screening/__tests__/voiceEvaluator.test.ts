import { describe, expect, it, vi } from 'vitest'
import { buildThinkingConfig, callGeminiJson } from '@/lib/providers/gemini'
import { evaluateVoiceSession } from '@/lib/providers/voiceEvaluator'

const SAMPLE_MODEL_OUTPUT = {
  criterion_scores: {
    confidence: 82,
    fluency: 78,
    pitch_intonation: 75,
    spontaneity: 84,
    listening: 80,
    clarity: 88,
    answer_quality: 77,
    role_effectiveness: 81,
  },
  criterion_confidence: {
    confidence: 'high',
    fluency: 'high',
    pitch_intonation: 'high',
    spontaneity: 'high',
    listening: 'high',
    clarity: 'high',
    answer_quality: 'high',
    role_effectiveness: 'medium',
  },
  evidence: [
    {
      criterion_key: 'clarity',
      task_key: 'intro',
      timestamp_mmss: '00:08',
      quote: 'I have spent two years helping US clients with order issues.',
    },
    {
      criterion_key: 'listening',
      task_key: 'listening',
      timestamp_mmss: '00:12',
      quote: 'David Miller, order 4829, two wireless headsets with express shipping.',
    },
  ],
  transcripts: [
    { task_key: 'intro', transcript: 'Hi, I have spent two years helping US clients with order issues.' },
    { task_key: 'read_aloud', transcript: 'Thank you for calling Horizon Care.' },
  ],
  integrity_flags: [],
  practical_facts: {
    night_shift_available: 'yes',
    start_date: 'Immediately',
    salary_expectation: '85,000 PKR',
    notes: 'Prefers Islamabad office.',
  },
  summary: 'Clear, natural English delivery with strong detail recall on the listening prompt.',
}

describe('gemini shared client & voiceEvaluator', () => {
  it('picks thinkingLevel for 3.x/4.x models and thinkingBudget for 2.5 models', () => {
    expect(buildThinkingConfig('gemini-3.8-flash', 'low')).toEqual({ thinkingLevel: 'low' })
    expect(buildThinkingConfig('gemini-4-hydrogen', 'low')).toEqual({ thinkingLevel: 'low' })
    expect(buildThinkingConfig('gemini-2.5-flash', 'low')).toEqual({ thinkingBudget: 512 })
  })

  it('omits temperature and skips thought parts in callGeminiJson', async () => {
    let capturedBody: Record<string, unknown> | null = null
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body))
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: 'internal reasoning...', thought: true },
                  { text: JSON.stringify({ ok: true }) },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as unknown as typeof fetch

    const res = await callGeminiJson({
      apiKey: 'test-key',
      modelId: 'gemini-3.8-flash',
      systemInstruction: 'sys',
      parts: [{ text: 'hello' }],
      responseSchema: { type: 'OBJECT' },
      fetchImpl: mockFetch,
    })

    expect(res.parsed).toEqual({ ok: true })
    const genCfg = (capturedBody as { generationConfig?: Record<string, unknown> } | null)?.generationConfig
    expect(genCfg?.temperature).toBeUndefined()
    expect(genCfg?.thinkingConfig).toEqual({ thinkingLevel: 'low' })
    expect(genCfg?.maxOutputTokens).toBe(8192)
  })

  it('sends raw audio inline and validates structured output in evaluateVoiceSession', async () => {
    const captured: Array<{ contents?: Array<{ parts?: Array<Record<string, unknown>> }> }> = []
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      captured.push(JSON.parse(String(init?.body)))
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [{ text: JSON.stringify(SAMPLE_MODEL_OUTPUT) }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as unknown as typeof fetch

    const res = await evaluateVoiceSession({
      questionSetVersion: 'v1-set-a',
      roleTrack: 'bpo_sales',
      modelIdOverride: 'gemini-3.8-flash',
      apiKeyOverride: 'test-key',
      fetchImpl: mockFetch,
      answers: [
        {
          taskKey: 'intro',
          mimeType: 'audio/webm',
          audioBytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]),
          durationSeconds: 32,
        },
        {
          taskKey: 'read_aloud',
          mimeType: 'audio/mp4',
          audioBytes: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
          durationSeconds: 18,
        },
      ],
    })

    expect(res.criterionScores.clarity).toBe(88)
    expect(res.transcripts.intro).toContain('US clients')
    expect(res.practicalFacts.night_shift_available).toBe('yes')

    const parts = captured[0]?.contents?.[0]?.parts ?? []
    const inlineParts = parts.filter((p) => 'inlineData' in p)
    expect(inlineParts).toHaveLength(2)
  })

  describe('a phone call', () => {
    const run = async (output: Record<string, unknown>) => {
      const bodies: any[] = []
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        return Response.json({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(output) }] } }],
        })
      }) as typeof fetch
      const result = await evaluateVoiceSession({
        questionSetVersion: 'phone-v1',
        roleTrack: 'bpo_support',
        modelIdOverride: 'gemini-3.8-flash',
        apiKeyOverride: 'test-key',
        fetchImpl,
        answers: [
          { taskKey: 'phone_call', mimeType: 'audio/mp3', audioBytes: Buffer.from([0x49, 0x44, 0x33]), durationSeconds: 200 },
        ],
      })
      return { result, body: bodies[0] }
    }
    const PHONE_OUTPUT = {
      ...SAMPLE_MODEL_OUTPUT,
      evidence: [{ criterion_key: 'clarity', task_key: 'phone_call', timestamp_mmss: '01:10', quote: 'I would call the courier first.' }],
      transcripts: [{ task_key: 'phone_call', transcript: 'Yes, sure. I would call the courier first.' }],
      call_outcome: { consent: 'yes', do_not_call_again: false },
    }

    it('scores only the candidate and returns what they said about the call', async () => {
      const { result, body } = await run(PHONE_OUTPUT)
      expect(result.callOutcome).toEqual({ consent: 'yes', do_not_call_again: false })
      expect(result.transcripts.phone_call).toContain('courier')
      expect(result.evidence).toHaveLength(1)
      expect(JSON.stringify(body.systemInstruction ?? body.system_instruction)).toContain('never the assistant')
      expect(body.generationConfig.responseSchema.required).toContain('call_outcome')
    })

    it('fails the run when it does not say whether the candidate agreed', async () => {
      await expect(run({ ...PHONE_OUTPUT, call_outcome: undefined })).rejects.toThrow()
    })
  })
})
