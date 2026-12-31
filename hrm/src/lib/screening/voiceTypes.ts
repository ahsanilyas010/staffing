import type { CallRoleTrack, QuestionResult } from '@/lib/calls/callScripts'
import type {
  VoiceCriterionConfidence,
  VoiceCriterionScores,
} from './voiceRubrics'
import type { AudioWarningCode, IntegrityFlag, SessionMeasuredMetrics } from './voiceMetrics'
import type { VoiceTaskKey } from './voiceQuestions'
import type { PracticalFacts, VoiceEvidenceItem } from './voiceSchemas'

export type ScreeningSessionStatus =
  | 'invited'
  | 'started'
  | 'submitted'
  | 'evaluated'
  | 'expired'
  | 'withdrawn'

export type CallEvaluationOutcome = 'scored' | 'unscorable' | 'failed'

export interface ScreeningSessionRow {
  id: string
  candidate_id: string
  application_id: string | null
  role_track: CallRoleTrack
  question_set_version: string
  expires_at: string
  status: ScreeningSessionStatus
  consented_at: string | null
  consent_version: string | null
  invited_by: string | null
  started_at: string | null
  submitted_at: string | null
  evaluated_at: string | null
  audio_purged_at: string | null
  hr_rating: number | null
  hr_criterion_scores: Partial<VoiceCriterionScores> | null
  hr_notes: string | null
  hr_reviewed_by: string | null
  hr_reviewed_at: string | null
  created_at: string
  updated_at: string
}

export interface ScreeningAnswerRow {
  id: string
  session_id: string
  task_key: VoiceTaskKey
  storage_path: string
  mime_type: string
  file_size_bytes: number
  duration_seconds: number
  file_hash: string
  time_to_first_word_ms: number | null
  silence_ratio: number | null
  audio_warnings: AudioWarningCode[]
  uploaded_at: string
}

export interface CallEvaluationRow {
  id: string
  session_id: string
  candidate_id: string
  criteria_version: string
  prompt_version: string
  schema_version: number
  model_id: string
  outcome: CallEvaluationOutcome
  error_text: string | null
  /** For a job call only the three about English, or null. */
  criterion_scores: VoiceCriterionScores | null
  criterion_confidence: VoiceCriterionConfidence | null
  /** Job calls only. Missing while migration 019 is not applied. */
  question_results?: QuestionResult[] | null
  evidence: VoiceEvidenceItem[] | null
  transcripts: Partial<Record<VoiceTaskKey, string>> | null
  measured_metrics: SessionMeasuredMetrics | null
  integrity_flags: IntegrityFlag[] | null
  practical_facts: PracticalFacts | null
  answer_file_hashes: Partial<Record<VoiceTaskKey, string>> | null
  summary: string | null
  evaluated_by: string | null
  created_at: string
}
