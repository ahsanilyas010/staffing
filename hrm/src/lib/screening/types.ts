import type { CvCriterionScores } from './rubrics'
import type { ExtractedSignals, VerifiedEvidenceQuote } from './schemas'

export type CvEvaluationOutcome = 'scored' | 'unreadable' | 'failed'

export interface CvEvaluationRow {
  id: string
  candidate_id: string
  criteria_version: string
  cv_file_path: string
  cv_file_hash: string | null
  outcome: CvEvaluationOutcome
  error_text: string | null
  schema_version: number
  criterion_scores: CvCriterionScores | null
  evidence_quotes: VerifiedEvidenceQuote[] | null
  extracted_signals: ExtractedSignals | null
  parsed_summary: string | null
  model_id: string
  evaluated_by: string | null
  created_at: string
}

export interface ScreeningCandidateRow {
  id: string
  created_at: string
  first_name: string
  last_name: string
  email: string
  phone: string | null
  phone_e164: string | null
  country: string | null
  preferred_role: string | null
  experience_years: string | null
  salary_expectation: string | null
  cv_file_path: string | null
  cv_file_name: string | null
  linkedin_url: string | null
  source: string | null
  source_site: string | null
  department: string | null
  stage_id: string | null
  stage?: { id: string; name: string; color: string; stage_type: string } | null
}
