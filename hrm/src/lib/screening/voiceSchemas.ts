// Zod validation schemas for Gemini voice screening structured output
// and API payloads.
//
// Scores and confidence are strict: a run without all of them is a failed run.
// Everything around them (quotes, transcripts, flags, summary) is supporting
// text, so an entry the model got slightly wrong is trimmed or dropped instead
// of failing a run that has already been paid for.

import { z } from 'zod'
import { VOICE_CRITERIA, type VoiceCriterionKey } from './voiceRubrics'
import { PHONE_TASK_KEY, VOICE_TASK_KEYS } from './voiceQuestions'

const criterionKeys = VOICE_CRITERIA.map((c) => c.key) as [
  VoiceCriterionKey,
  ...VoiceCriterionKey[],
]

export const VoiceCriterionKeySchema = z.enum(criterionKeys)
/** What a candidate's browser may upload. A phone call never comes this way. */
export const VoiceTaskKeySchema = z.enum(VOICE_TASK_KEYS)
const ScoredTaskKeySchema = z.enum([...VOICE_TASK_KEYS, PHONE_TASK_KEY])
export const ConfidenceLevelSchema = z.enum(['low', 'medium', 'high'])

const scoreField = z.number().min(0).max(100)

/** Trimmed text, cut to `max` characters instead of refused when longer. */
export const clippedText = (max: number) => z.string().trim().transform((text) => text.slice(0, max))

/** Keeps the entries that match `item`, drops the rest, and stops at `max`. */
export function keepValid<T extends z.ZodType>(item: T, max: number) {
  return z.array(z.unknown()).transform((rows) => {
    const kept: z.output<T>[] = []
    for (const row of rows) {
      const parsed = item.safeParse(row)
      if (parsed.success) kept.push(parsed.data)
      if (kept.length === max) break
    }
    return kept
  })
}

// mm:ss, or hh:mm:ss as Gemini sometimes writes it, with optional decimals.
const TIMESTAMP_RE = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.\d+)?$/

export const timestampField = z.string().trim().transform((raw, ctx) => {
  const match = TIMESTAMP_RE.exec(raw)
  if (!match) {
    ctx.addIssue({ code: 'custom', message: 'Timestamp must be mm:ss' })
    return z.NEVER
  }
  const minutes = Number(match[1] ?? 0) * 60 + Number(match[2])
  return `${String(minutes).padStart(2, '0')}:${match[3]}`
})

export const VoiceCriterionScoresSchema = z.object({
  confidence: scoreField,
  fluency: scoreField,
  pitch_intonation: scoreField,
  spontaneity: scoreField,
  listening: scoreField,
  clarity: scoreField,
  answer_quality: scoreField,
  role_effectiveness: scoreField,
})

export const VoiceCriterionConfidenceSchema = z.object({
  confidence: ConfidenceLevelSchema,
  fluency: ConfidenceLevelSchema,
  pitch_intonation: ConfidenceLevelSchema,
  spontaneity: ConfidenceLevelSchema,
  listening: ConfidenceLevelSchema,
  clarity: ConfidenceLevelSchema,
  answer_quality: ConfidenceLevelSchema,
  role_effectiveness: ConfidenceLevelSchema,
})

export const VoiceEvidenceItemSchema = z.object({
  criterion_key: VoiceCriterionKeySchema,
  task_key: ScoredTaskKeySchema,
  timestamp_mmss: timestampField,
  // A silent answer comes back with an empty quote: nothing to show, so drop it.
  quote: clippedText(320).refine((quote) => quote.length > 0, 'Quote is empty'),
})

export const VoiceTranscriptItemSchema = z.object({
  task_key: ScoredTaskKeySchema,
  transcript: clippedText(4000),
})

export const ModelIntegrityFlagSchema = z.object({
  flag_type: z.enum([
    'sounds_read_or_scripted',
    'second_voice_prompting',
    'audio_quality_warning',
  ]),
  severity: z.enum(['info', 'warning']),
  task_key: ScoredTaskKeySchema.nullable(),
  detail: clippedText(300).refine((detail) => detail.length > 0, 'Detail is empty'),
})

export const PracticalFactsSchema = z.object({
  night_shift_available: z.enum(['yes', 'no', 'conditional', 'unclear']),
  start_date: clippedText(120).nullable(),
  salary_expectation: clippedText(120).nullable(),
  notes: clippedText(300).nullable(),
})

export const VoiceEvalModelOutputSchema = z.object({
  criterion_scores: VoiceCriterionScoresSchema,
  criterion_confidence: VoiceCriterionConfidenceSchema,
  evidence: keepValid(VoiceEvidenceItemSchema, 48),
  transcripts: keepValid(VoiceTranscriptItemSchema, 10),
  integrity_flags: keepValid(ModelIntegrityFlagSchema, 12),
  practical_facts: PracticalFactsSchema,
  summary: clippedText(700),
})

/** Phone calls only: what the candidate said about the call itself. */
export const CallOutcomeSchema = z.object({
  consent: z.enum(['yes', 'no', 'unclear']),
  do_not_call_again: z.boolean(),
})

export const PhoneEvalModelOutputSchema = VoiceEvalModelOutputSchema.extend({
  call_outcome: CallOutcomeSchema,
})

export type CallOutcome = z.infer<typeof CallOutcomeSchema>
export type VoiceEvidenceItem = z.infer<typeof VoiceEvidenceItemSchema>
export type VoiceTranscriptItem = z.infer<typeof VoiceTranscriptItemSchema>
export type ModelIntegrityFlag = z.infer<typeof ModelIntegrityFlagSchema>
export type PracticalFacts = z.infer<typeof PracticalFactsSchema>
export type VoiceEvalModelOutput = z.infer<typeof VoiceEvalModelOutputSchema>
