// Shared Gemini REST client for structured JSON outputs (text and multimodal audio).
// Designed to be shared by both Step 4 (voice screening) and Step 3 (CV evaluation)
// once both branches are merged.
//
// Safe defaults enforced here:
//   • Paid-tier GEMINI_API_KEY required (free tier may train on candidate data).
//   • Thinking level set to low (model-aware: thinkingLevel for 3.x/4.x, thinkingBudget for 2.5).
//   • No `temperature` parameter (Gemini thinking models perform best at default temperature).
//   • Generous output token cap and explicit request timeout via AbortSignal.timeout().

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
  /** Optional fetch implementation override for unit tests. */
  fetchImpl?: typeof fetch
}

export interface CallGeminiJsonResult {
  rawText: string
  parsed: unknown
  finishReason: string | null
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
): Record<string, unknown> {
  const lower = modelId.toLowerCase()
  if (lower.includes('gemini-2.5')) {
    const budgetMap = { minimal: 0, low: 1024, medium: 4096, high: 8192 }
    return { thinkingBudget: budgetMap[level] }
  }
  return { thinkingLevel: level }
}

export async function callGeminiJson(params: CallGeminiJsonParams): Promise<CallGeminiJsonResult> {
  const apiKey = (params.apiKey ?? process.env.GEMINI_API_KEY)?.trim()
  const modelId = params.modelId.trim()
  const fetchFn = params.fetchImpl ?? fetch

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
      maxOutputTokens,
      thinkingConfig,
      responseMimeType: 'application/json',
      responseSchema: params.responseSchema,
    },
  }

  let res: Response
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(`Gemini request timed out after ${Math.round(timeoutMs / 1000)}s`)
    }
    throw err
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Gemini API failed (${res.status}): ${errText.slice(0, 350)}`)
  }

  const data = await res.json()
  const candidate = data?.candidates?.[0]
  const finishReason: string | null = candidate?.finishReason ?? null

  // Gemini thinking responses may include thought parts; grab the non-thought text part.
  const responseParts: Array<{ text?: string; thought?: boolean }> =
    candidate?.content?.parts ?? []
  const textPart =
    responseParts.find((p) => typeof p.text === 'string' && !p.thought) ??
    responseParts.find((p) => typeof p.text === 'string')

  const rawText = textPart?.text
  if (!rawText) {
    throw new Error(
      `Gemini returned an empty response${finishReason ? ` (finishReason: ${finishReason})` : ''}`
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error(
      `Gemini returned malformed JSON${finishReason ? ` (finishReason: ${finishReason})` : ''}`
    )
  }

  return {
    rawText,
    parsed,
    finishReason,
    usageMetadata: data?.usageMetadata ?? null,
  }
}
