import { z } from 'zod'
import { CV_CRITERIA, type CvCriterionKey } from './rubrics'

const criterionKeys = CV_CRITERIA.map((c) => c.key) as [CvCriterionKey, ...CvCriterionKey[]]

export const CriterionKeySchema = z.enum(criterionKeys)

const scoreField = z.number().min(0).max(100)

export const CvCriterionScoresSchema = z.object({
  outbound_sales_signals: scoreField,
  customer_support_signals: scoreField,
  english_communication_signals: scoreField,
  bpo_international_readiness: scoreField,
  experience_and_stability: scoreField,
})

export const RawEvidenceQuoteSchema = z.object({
  criterion_key: CriterionKeySchema,
  quote: z.string().trim().min(1).max(400),
})

export const VerifiedEvidenceQuoteSchema = RawEvidenceQuoteSchema.extend({
  verified: z.boolean(),
})

export const ExtractedSignalsSchema = z.object({
  detected_roles: z.array(z.string().trim().min(1).max(80)).max(8),
  experience_summary: z.string().trim().max(240),
  has_bpo_experience: z.boolean(),
  has_sales_experience: z.boolean(),
  has_support_experience: z.boolean(),
  has_international_exposure: z.boolean(),
  city_mentioned: z.string().trim().max(80).nullable(),
  english_quality_note: z.string().trim().max(240),
})

export const CvEvalModelOutputSchema = z.object({
  criterion_scores: CvCriterionScoresSchema,
  evidence_quotes: z.array(RawEvidenceQuoteSchema).max(15),
  extracted_signals: ExtractedSignalsSchema,
  parsed_summary: z.string().trim().min(1).max(600),
})

export type VerifiedEvidenceQuote = z.infer<typeof VerifiedEvidenceQuoteSchema>
export type ExtractedSignals = z.infer<typeof ExtractedSignalsSchema>
export type CvEvalModelOutput = z.infer<typeof CvEvalModelOutputSchema>
