// Versioned BPO voice screening criteria + freely editable role weight profiles.
//
// Design rules (Step 4):
//   • Kept separate from Step 3's `rubrics.ts` so the two branches never conflict.
//     Once Step 3 is merged, `BpoRoleId` and `FitBucket` can be imported from `./rubrics`.
//   • `VOICE_CRITERIA_VERSION` versions ONLY what the model was asked to score.
//   • Role weights and bucket thresholds live here in code and are computed on read:
//     changing a weight immediately re-ranks everyone without re-running Gemini.
//   • The model never rejects anyone and never moves a pipeline stage.

export const VOICE_CRITERIA_VERSION = 'bpo-voice-criteria-v1'
export const VOICE_PROMPT_VERSION = 'bpo-voice-prompt-v1'
export const VOICE_SCHEMA_VERSION = 1

export type BpoRoleId = 'bpo_sales' | 'bpo_support'
export type FitBucket = 'strong_fit' | 'possible_fit' | 'not_relevant'
export type ConfidenceLevel = 'low' | 'medium' | 'high'

export const VOICE_CRITERIA = [
  {
    key: 'confidence',
    label: 'Confidence',
    shortLabel: 'Confidence',
    description:
      'Steady voice, commits to answers, minimal excessive hedging or false restarts under timed conditions.',
  },
  {
    key: 'fluency',
    label: 'Fluency',
    shortLabel: 'Fluency',
    description:
      'Smooth spoken flow, natural pacing and pauses, few long awkward gaps or disruptive filler chains.',
  },
  {
    key: 'pitch_intonation',
    label: 'Pitch & Intonation',
    shortLabel: 'Intonation',
    description:
      'Varied, natural vocal tone, emphasis, and conversational energy (not flat or monotone), evaluated relative to the candidate’s own read-aloud baseline.',
  },
  {
    key: 'spontaneity',
    label: 'Talking, Not Reading',
    shortLabel: 'Spontaneous',
    description:
      'Genuinely spontaneous spoken delivery versus recited, memorised, or read-from-screen speech, compared against the candidate’s deliberate read-aloud sample.',
  },
  {
    key: 'listening',
    label: 'Listening',
    shortLabel: 'Listening',
    description:
      'Accurately captures the specific details of the recorded customer call played once, restates the issue clearly, and addresses what was actually asked.',
  },
  {
    key: 'clarity',
    label: 'Clarity (Intelligibility)',
    shortLabel: 'Clarity',
    description:
      'Easy to understand on an international phone call (articulation, volume, pronunciation intelligibility). A Pakistani or regional accent alone is NEVER penalised.',
  },
  {
    key: 'answer_quality',
    label: 'Answer Quality',
    shortLabel: 'Answer Quality',
    description:
      'Relevant, coherent, well-structured answers that directly address the prompt rather than giving generic filler.',
  },
  {
    key: 'role_effectiveness',
    label: 'Sales Persuasion / Customer Empathy',
    shortLabel: 'Role Skill',
    description:
      'Persuasive, value-focused product pitching and confident objection handling (for BPO Sales); calm, empathetic, solution-oriented customer resolution (for BPO Support).',
  },
] as const

export type VoiceCriterionKey = (typeof VOICE_CRITERIA)[number]['key']
export type VoiceCriterionScores = Record<VoiceCriterionKey, number>
export type VoiceCriterionConfidence = Record<VoiceCriterionKey, ConfidenceLevel>

export interface VoiceRoleRubric {
  id: BpoRoleId
  label: string
  shortLabel: string
  weights: Record<VoiceCriterionKey, number>
  thresholds: {
    strongFitMin: number
    possibleFitMin: number
  }
}

export const VOICE_ROLE_RUBRICS: Record<BpoRoleId, VoiceRoleRubric> = {
  bpo_sales: {
    id: 'bpo_sales',
    label: 'BPO Sales / Telesales',
    shortLabel: 'BPO Sales',
    weights: {
      role_effectiveness: 0.2,
      confidence: 0.16,
      fluency: 0.14,
      clarity: 0.14,
      spontaneity: 0.12,
      pitch_intonation: 0.1,
      answer_quality: 0.08,
      listening: 0.06,
    },
    thresholds: {
      strongFitMin: 72,
      possibleFitMin: 50,
    },
  },
  bpo_support: {
    id: 'bpo_support',
    label: 'BPO Customer Support / CSR',
    shortLabel: 'BPO Support',
    weights: {
      listening: 0.18,
      clarity: 0.16,
      role_effectiveness: 0.16,
      fluency: 0.14,
      spontaneity: 0.12,
      answer_quality: 0.1,
      confidence: 0.08,
      pitch_intonation: 0.06,
    },
    thresholds: {
      strongFitMin: 72,
      possibleFitMin: 50,
    },
  },
}

export interface ComputedVoiceRoleRank {
  roleId: BpoRoleId
  weightedScore: number
  bucket: FitBucket
  weightsSnapshot: Record<VoiceCriterionKey, number>
}

export interface ComputedBestVoiceRank {
  sales: ComputedVoiceRoleRank
  support: ComputedVoiceRoleRank
  bestRole: BpoRoleId
  bestScore: number
  bestBucket: FitBucket
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

export function computeVoiceRank(
  scores: VoiceCriterionScores,
  roleId: BpoRoleId,
  customRubric?: VoiceRoleRubric
): ComputedVoiceRoleRank {
  const rubric = customRubric ?? VOICE_ROLE_RUBRICS[roleId]
  let weightedSum = 0
  let weightTotal = 0

  for (const criterion of VOICE_CRITERIA) {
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

export function computeBestVoiceRank(scores: VoiceCriterionScores): ComputedBestVoiceRank {
  const sales = computeVoiceRank(scores, 'bpo_sales')
  const support = computeVoiceRank(scores, 'bpo_support')
  const best = sales.weightedScore >= support.weightedScore ? sales : support

  return {
    sales,
    support,
    bestRole: best.roleId,
    bestScore: best.weightedScore,
    bestBucket: best.bucket,
  }
}

export const VOICE_FIT_BUCKET_META: Record<FitBucket, { label: string; badgeClass: string }> = {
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

export function isValidBpoRole(value: unknown): value is BpoRoleId {
  return value === 'bpo_sales' || value === 'bpo_support'
}
