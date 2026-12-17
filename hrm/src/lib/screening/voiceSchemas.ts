// Zod validation schemas for Gemini voice screening structured output
// and API payloads.

import { z } from 'zod'
import { VOICE_CRITERIA, type VoiceCriterionKey } from './voiceRubrics'
import { VOICE_TASK_KEYS, type VoiceTaskKey } from './voiceQuestions'

const criterionKeys = VOICE_CRITERIA.map((c) => c.key) as [
  VoiceCriterionKey,
  ...VoiceCriterionKey[],
]
const taskKeys = [...VOICE_TASK_KEYS] as [VoiceTaskKey, ...VoiceTaskKey[]]

export const VoiceCriterionKeySchema = z.enum(criterionKeys)
export const VoiceTaskKeySchema = z.enum(taskKeys)
export const ConfidenceLevelSchema = z.enum(['low', 'medium', 'high'])

const scoreField = z.number().min(0).max(100)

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
  task_key: VoiceTaskKeySchema,
  timestamp_mmss: z
    .string()
    .trim()
    .regex(/^\d{1,2}:\d{2}$/, 'Timestamp must be mm:ss'),
  quote: z.string().trim().min(1).max(320),
})

export const VoiceTranscriptItemSchema = z.object({
  task_key: VoiceTaskKeySchema,
  transcript: z.string().trim().max(4000),
})

export const ModelIntegrityFlagSchema = z.object({
  flag_type: z.enum([
    'sounds_read_or_scripted',
    'second_voice_prompting',
    'audio_quality_warning',
  ]),
  severity: z.enum(['info', 'warning']),
  task_key: VoiceTaskKeySchema.nullable(),
  detail: z.string().trim().min(1).max(300),
})

export const PracticalFactsSchema = z.object({
  night_shift_available: z.enum(['yes', 'no', 'conditional', 'unclear']),
  start_date: z.string().trim().max(120).nullable(),
  salary_expectation: z.string().trim().max(120).nullable(),
  notes: z.string().trim().max(300).nullable(),
})

export const VoiceEvalModelOutputSchema = z.object({
  criterion_scores: VoiceCriterionScoresSchema,
  criterion_confidence: VoiceCriterionConfidenceSchema,
  evidence: z.array(VoiceEvidenceItemSchema).max(24),
  transcripts: z.array(VoiceTranscriptItemSchema).max(10),
  integrity_flags: z.array(ModelIntegrityFlagSchema).max(12),
  practical_facts: PracticalFactsSchema,
  summary: z.string().trim().min(1).max(700),
})

export type VoiceEvidenceItem = z.infer<typeof VoiceEvidenceItemSchema>
export type VoiceTranscriptItem = z.infer<typeof VoiceTranscriptItemSchema>
export type ModelIntegrityFlag = z.infer<typeof ModelIntegrityFlagSchema>
export type PracticalFacts = z.infer<typeof PracticalFactsSchema>
export type VoiceEvalModelOutput = z.infer<typeof VoiceEvalModelOutputSchema>
