// Shared Gemini REST client for structured JSON outputs (text and multimodal audio).
// Used by both Step 3 (CV evaluation) and Step 4 (voice screening).
//
// Safe defaults enforced here:
//   • Paid-tier GEMINI_API_KEY required (free tier may train on candidate data).
//   • Thinking level set to low (model-aware: thinkingLevel for 3.x/4.x, thinkingBudget for 2.5).
//   • No `temperature` parameter (Google advises against setting it on Gemini 3.x+).
//   • High output token cap (8192 default) and explicit request timeout via AbortController.

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }

export interface CallGeminiJsonParams {
  apiKey?: string
  modelId: string
  systemInstruction: string
  parts: GeminiPart[]
  responseSchema: Record<string, unknown>
  maxOutputTokens?: number
  timeoutMs?: number
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high'
  /** Label used in error messages (e.g., "Gemini CV evaluation"). */
  operationLabel?: string
  /** Optional fetch implementation override for unit tests. */
  fetchImpl?: typeof fetch
}

export interface CallGeminiJsonResult {
  rawText: string
  parsed: unknown
  finishReason: string
  usageMetadata: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  } | null
}

/**
 * Gemini 2.5 models use numeric `thinkingBudget`; Gemini 3.x and 4.x models use
 * `thinkingLevel` (and Gemini 4.x rejects `thinkingBudget` with 400).
 */
export function buildThinkingConfig(
  modelId: string,
  level: 'minimal' | 'low' | 'medium' | 'high' = 'low'
): { thinkingBudget: number } | { thinkingLevel: 'minimal' | 'low' | 'medium' | 'high' } {
  if (/^gemini-2\.5/i.test(modelId.trim())) {
    const budgetMap = { minimal: 0, low: 512, medium: 4096, high: 8192 }
    return { thinkingBudget: budgetMap[level] }
  }
  return { thinkingLevel: level }
}

export async function callGeminiJson(params: CallGeminiJsonParams): Promise<CallGeminiJsonResult> {
  const apiKey = (params.apiKey ?? process.env.GEMINI_API_KEY)?.trim()
  const modelId = params.modelId.trim()
  const fetchFn = params.fetchImpl ?? fetch
  const label = params.operationLabel ?? 'Gemini API'

  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured (paid-tier Gemini key required)')
  }
  if (!modelId) {
    throw new Error('Gemini model ID is empty')
  }

  const maxOutputTokens = params.maxOutputTokens ?? 8192
  const timeoutMs = params.timeoutMs ?? 120_000
  const thinkingConfig = buildThinkingConfig(modelId, params.thinkingLevel ?? 'low')

  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(modelId)}:generateContent`

  const payload = {
    systemInstruction: {
      parts: [{ text: params.systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: params.parts,
      },
    ],
    generationConfig: {
      // Intentionally omit `temperature`: Google advises against setting it on Gemini 3.x+.
      // maxOutputTokens includes internal thinking tokens, so keep thinking low and cap high.
      maxOutputTokens,
      thinkingConfig,
      responseMimeType: 'application/json',
      responseSchema: params.responseSchema,
    },
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let res: Response
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`${label} failed (${res.status}): ${errText.slice(0, 350)}`)
  }

  const data = await res.json()
  const candidate = data?.candidates?.[0]
  const finishReason: string =
    candidate?.finishReason ?? data?.promptFeedback?.blockReason ?? 'UNKNOWN'

  // Gemini thinking responses may include thought parts; grab the first non-thought text part.
  const responseParts: Array<{ text?: string; thought?: boolean }> =
    candidate?.content?.parts ?? []
  const answerPart = responseParts.find(
    (p) => !p.thought && typeof p.text === 'string' && p.text.trim().length > 0
  )
  const rawText = answerPart?.text

  if (!rawText) {
    throw new Error(`Gemini returned an empty response (finishReason: ${finishReason})`)
  }

  if (finishReason !== 'STOP') {
    throw new Error(`Gemini response did not finish cleanly (finishReason: ${finishReason})`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error(`Gemini returned malformed JSON (finishReason: ${finishReason})`)
  }

  return {
    rawText,
    parsed,
    finishReason,
    usageMetadata: data?.usageMetadata ?? null,
  }
}
