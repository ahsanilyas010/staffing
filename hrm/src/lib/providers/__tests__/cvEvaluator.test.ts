import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildThinkingConfig, evaluateCv } from '@/lib/providers/cvEvaluator'

const VALID_PAYLOAD = {
  criterion_scores: {
    outbound_sales_signals: 82,
    customer_support_signals: 64,
    english_communication_signals: 88,
    bpo_international_readiness: 76,
    experience_and_stability: 70,
  },
  evidence_quotes: [
    { criterion_key: 'outbound_sales_signals', quote: 'Handled 80+ outbound US calls daily' },
  ],
  extracted_signals: {
    detected_roles: ['Telesales Representative'],
    experience_summary: '2 years outbound US BPO sales',
    has_bpo_experience: true,
    has_sales_experience: true,
    has_support_experience: false,
    has_international_exposure: true,
    city_mentioned: 'Islamabad',
    english_quality_note: 'Clear written English',
  },
  parsed_summary: 'Strong outbound US BPO sales profile based in Islamabad.',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('buildThinkingConfig', () => {
  it('uses thinkingLevel low for Gemini 3.x / 4.x models and thinkingBudget for Gemini 2.5', () => {
    expect(buildThinkingConfig('gemini-3.5-flash-001')).toEqual({ thinkingLevel: 'low' })
    expect(buildThinkingConfig('gemini-3-flash-preview')).toEqual({ thinkingLevel: 'low' })
    expect(buildThinkingConfig('gemini-2.5-flash-lite-preview-06-17')).toEqual({ thinkingBudget: 512 })
  })
})

describe('evaluateCv', () => {
  it('omits temperature, sets thinkingConfig + high maxOutputTokens, and skips thought parts', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-paid-key')
    vi.stubEnv('GEMINI_MODEL_CV', 'gemini-3.5-flash-001')

    let capturedBody: Record<string, unknown> | null = null
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { thought: true, text: 'Internal reasoning text that is not JSON' },
                  { text: JSON.stringify(VALID_PAYLOAD) },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })
    vi.stubGlobal('fetch', mockFetch)

    const result = await evaluateCv({
      strippedText: 'Handled 80+ outbound US calls daily in Islamabad.',
      rawTextForVerification: 'Handled 80+ outbound US calls daily in Islamabad.',
    })

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const genCfg = (capturedBody as { generationConfig?: Record<string, unknown> } | null)
      ?.generationConfig
    expect(genCfg).toBeDefined()
    expect(genCfg).not.toHaveProperty('temperature')
    expect(genCfg?.maxOutputTokens).toBe(8192)
    expect(genCfg?.thinkingConfig).toEqual({ thinkingLevel: 'low' })

    expect(result.criterionScores.outbound_sales_signals).toBe(82)
    expect(result.evidenceQuotes[0]?.verified).toBe(true)
  })

  it('reports finishReason when Gemini truncates output with MAX_TOKENS', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-paid-key')
    vi.stubEnv('GEMINI_MODEL_CV', 'gemini-3.5-flash-001')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'MAX_TOKENS',
                content: { parts: [{ text: '{"criterion_scores": {' }] },
              },
            ],
          }),
          { status: 200 }
        )
      )
    )

    await expect(
      evaluateCv({
        strippedText: 'Sample CV text',
        rawTextForVerification: 'Sample CV text',
      })
    ).rejects.toThrow(/MAX_TOKENS/)
  })

  it('aborts hung Gemini requests cleanly on timeout', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-paid-key')
    vi.stubEnv('GEMINI_MODEL_CV', 'gemini-3.5-flash-001')

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('The operation was aborted')
              err.name = 'AbortError'
              reject(err)
            })
          })
      )
    )

    await expect(
      evaluateCv({
        strippedText: 'Sample CV text',
        rawTextForVerification: 'Sample CV text',
        timeoutMs: 25,
      })
    ).rejects.toThrow(/timed out/i)
  })
})
