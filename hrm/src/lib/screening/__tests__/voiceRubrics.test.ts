import { describe, expect, it } from 'vitest'
import {
  computeBestVoiceRank,
  computeVoiceRank,
  VOICE_CRITERIA,
  VOICE_ROLE_RUBRICS,
  type VoiceCriterionScores,
} from '../voiceRubrics'

const BASE_SCORES: VoiceCriterionScores = {
  confidence: 80,
  fluency: 76,
  pitch_intonation: 74,
  spontaneity: 82,
  listening: 68,
  clarity: 84,
  answer_quality: 75,
  role_effectiveness: 85,
}

describe('voiceRubrics', () => {
  it('defines all 8 criteria and role weights summing to 1.0', () => {
    expect(VOICE_CRITERIA).toHaveLength(8)

    for (const rubric of Object.values(VOICE_ROLE_RUBRICS)) {
      const sum = VOICE_CRITERIA.reduce((acc, c) => acc + rubric.weights[c.key], 0)
      expect(sum).toBeCloseTo(1, 5)
    }
  })

  it('computes role-specific weighted ranks and buckets on read', () => {
    const salesHeavy: VoiceCriterionScores = {
      confidence: 92,
      fluency: 80,
      pitch_intonation: 88,
      spontaneity: 85,
      listening: 45,
      clarity: 80,
      answer_quality: 72,
      role_effectiveness: 95,
    }
    const supportHeavy: VoiceCriterionScores = {
      confidence: 60,
      fluency: 82,
      pitch_intonation: 65,
      spontaneity: 80,
      listening: 96,
      clarity: 92,
      answer_quality: 84,
      role_effectiveness: 82,
    }

    const salesBest = computeBestVoiceRank(salesHeavy)
    expect(salesBest.bestRole).toBe('bpo_sales')
    expect(salesBest.sales.weightedScore).toBeGreaterThan(salesBest.support.weightedScore)
    expect(salesBest.sales.bucket).toBe('strong_fit')

    const supportBest = computeBestVoiceRank(supportHeavy)
    expect(supportBest.bestRole).toBe('bpo_support')
    expect(supportBest.support.weightedScore).toBeGreaterThan(supportBest.sales.weightedScore)
    expect(supportBest.support.bucket).toBe('strong_fit')
  })

  it('re-ranks cleanly when weights change without altering stored scores', () => {
    const original = computeVoiceRank(BASE_SCORES, 'bpo_sales')
    const custom = computeVoiceRank(BASE_SCORES, 'bpo_sales', {
      ...VOICE_ROLE_RUBRICS.bpo_sales,
      weights: {
        ...VOICE_ROLE_RUBRICS.bpo_sales.weights,
        listening: 0.9,
        role_effectiveness: 0.1,
        confidence: 0,
        fluency: 0,
        pitch_intonation: 0,
        spontaneity: 0,
        clarity: 0,
        answer_quality: 0,
      },
    })
    expect(custom.weightedScore).toBeLessThan(original.weightedScore)
    expect(custom.weightedScore).toBeCloseTo(69.7, 1)
  })

  it('clamps out-of-range and NaN scores safely', () => {
    const extreme: VoiceCriterionScores = {
      confidence: 150,
      fluency: -20,
      pitch_intonation: Number.NaN,
      spontaneity: 50,
      listening: 50,
      clarity: 50,
      answer_quality: 50,
      role_effectiveness: 50,
    }
    const rank = computeVoiceRank(extreme, 'bpo_support')
    expect(rank.weightedScore).toBeGreaterThanOrEqual(0)
    expect(rank.weightedScore).toBeLessThanOrEqual(100)
  })
})
