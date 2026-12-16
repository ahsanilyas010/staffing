// Versioned BPO CV criteria + freely editable role weight profiles.
//
// Design rule (Step 3):
//   • `CV_CRITERIA_VERSION` versions ONLY what the model was asked to score.
//   • Role weights and bucket thresholds stay here in code and are computed
//     on read — changing weights immediately re-ranks all scored CVs without
//     re-running the model or leaving stale totals in the database.
//   • CV criteria measure ONLY what a CV can genuinely show. Knockouts like
//     night shift, onsite Islamabad, and PKR salary are never guessed from a CV.

export const CV_CRITERIA_VERSION = 'bpo-cv-criteria-v1'
export const CV_SCHEMA_VERSION = 1

export const CV_CRITERIA = [
  {
    key: 'outbound_sales_signals',
    label: 'Sales & Telesales Signals',
    shortLabel: 'Sales',
    description:
      'Evidence of sales, telesales, telemarketing, cold calling, lead generation, appointment setting, business development, upselling, or quota/target achievement.',
  },
  {
    key: 'customer_support_signals',
    label: 'Customer Support & CSR Signals',
    shortLabel: 'Support',
    description:
      'Evidence of customer service, CSR, call center/BPO support, client servicing, helpdesk/ticketing, complaint resolution, or retention.',
  },
  {
    key: 'english_communication_signals',
    label: 'English Communication Signals',
    shortLabel: 'English',
    description:
      'Clarity, grammar, and professionalism of written English in the CV itself, plus English-medium education, content/client communication, or speaking roles.',
  },
  {
    key: 'bpo_international_readiness',
    label: 'BPO & International Readiness',
    shortLabel: 'BPO / Intl',
    description:
      'Prior BPO/call center exposure, US/UK/international client campaigns, CRM/dialer/ticketing tools, or strong computer/typing literacy.',
  },
  {
    key: 'experience_and_stability',
    label: 'Experience & Track Record',
    shortLabel: 'Track Record',
    description:
      'Relevant work tenure, clear progression, or relevant internships/projects. Freshers with strong English and clear initiative still score fairly (40–65) rather than zero.',
  },
] as const

export type CvCriterionKey = (typeof CV_CRITERIA)[number]['key']
export type CvCriterionScores = Record<CvCriterionKey, number>

export type BpoRoleId = 'bpo_sales' | 'bpo_support'
export type FitBucket = 'strong_fit' | 'possible_fit' | 'not_relevant'

export interface RoleRubric {
  id: BpoRoleId
  label: string
  shortLabel: string
  weights: Record<CvCriterionKey, number>
  thresholds: {
    strongFitMin: number
    possibleFitMin: number
  }
}

export const ROLE_RUBRICS: Record<BpoRoleId, RoleRubric> = {
  bpo_sales: {
    id: 'bpo_sales',
    label: 'BPO Sales / Telesales',
    shortLabel: 'BPO Sales',
    weights: {
      outbound_sales_signals: 0.35,
      english_communication_signals: 0.25,
      bpo_international_readiness: 0.2,
      customer_support_signals: 0.1,
      experience_and_stability: 0.1,
    },
    thresholds: {
      strongFitMin: 70,
      possibleFitMin: 45,
    },
  },
  bpo_support: {
    id: 'bpo_support',
    label: 'BPO Customer Support / CSR',
    shortLabel: 'BPO Support',
    weights: {
      customer_support_signals: 0.35,
      english_communication_signals: 0.25,
      bpo_international_readiness: 0.2,
      outbound_sales_signals: 0.1,
      experience_and_stability: 0.1,
    },
    thresholds: {
      strongFitMin: 70,
      possibleFitMin: 45,
    },
  },
}

export interface ComputedRoleRank {
  roleId: BpoRoleId
  weightedScore: number
  bucket: FitBucket
  weightsSnapshot: Record<CvCriterionKey, number>
}

export interface ComputedBestRank {
  sales: ComputedRoleRank
  support: ComputedRoleRank
  bestRole: BpoRoleId
  bestScore: number
  bestBucket: FitBucket
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

export function computeCvRank(
  scores: CvCriterionScores,
  roleId: BpoRoleId,
  customRubric?: RoleRubric
): ComputedRoleRank {
  const rubric = customRubric ?? ROLE_RUBRICS[roleId]
  let weightedSum = 0
  let weightTotal = 0

  for (const criterion of CV_CRITERIA) {
    const w = rubric.weights[criterion.key] ?? 0
    weightedSum += clampScore(scores[criterion.key]) * w
    weightTotal += w
  }

  const normalized = weightTotal > 0 ? weightedSum / weightTotal : 0
  const weightedScore = Math.round(normalized * 10) / 10

  let bucket: FitBucket = 'not_relevant'
  if (weightedScore >= rubric.thresholds.strongFitMin) {
    bucket = 'strong_fit'
  } else if (weightedScore >= rubric.thresholds.possibleFitMin) {
    bucket = 'possible_fit'
  }

  return {
    roleId,
    weightedScore,
    bucket,
    weightsSnapshot: { ...rubric.weights },
  }
}

export function computeBestRoleRank(scores: CvCriterionScores): ComputedBestRank {
  const sales = computeCvRank(scores, 'bpo_sales')
  const support = computeCvRank(scores, 'bpo_support')
  const best = sales.weightedScore >= support.weightedScore ? sales : support

  return {
    sales,
    support,
    bestRole: best.roleId,
    bestScore: best.weightedScore,
    bestBucket: best.bucket,
  }
}

export const FIT_BUCKET_META: Record<
  FitBucket,
  { label: string; badgeClass: string }
> = {
  strong_fit: {
    label: 'Strong Fit',
    badgeClass: 'bg-emerald-50 text-emerald-700',
  },
  possible_fit: {
    label: 'Possible Fit',
    badgeClass: 'bg-amber-50 text-amber-700',
  },
  not_relevant: {
    label: 'Not Relevant',
    badgeClass: 'bg-slate-100 text-slate-600',
  },
}
