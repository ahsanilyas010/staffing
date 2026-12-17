import { describe, expect, it } from 'vitest'
import {
  computeBestRoleRank,
  computeCvRank,
  ROLE_RUBRICS,
  type CvCriterionScores,
} from '@/lib/screening/rubrics'
import { CvEvalModelOutputSchema } from '@/lib/screening/schemas'

describe('computeCvRank', () => {
  it('computes deterministic weighted scores for BPO Sales vs BPO Support', () => {
    const salesHeavy: CvCriterionScores = {
      outbound_sales_signals: 90,
      customer_support_signals: 40,
      english_communication_signals: 80,
      bpo_international_readiness: 80,
      experience_and_stability: 70,
    }

    const sales = computeCvRank(salesHeavy, 'bpo_sales')
    const support = computeCvRank(salesHeavy, 'bpo_support')

    // Sales: 90*0.35 + 80*0.25 + 80*0.20 + 40*0.10 + 70*0.10 = 31.5 + 20 + 16 + 4 + 7 = 78.5
    expect(sales.weightedScore).toBe(78.5)
    expect(sales.bucket).toBe('strong_fit')

    // Support: 40*0.35 + 80*0.25 + 80*0.20 + 90*0.10 + 70*0.10 = 14 + 20 + 16 + 9 + 7 = 66.0
    expect(support.weightedScore).toBe(66)
    expect(support.bucket).toBe('possible_fit')
  })

  it('assigns exact bucket thresholds', () => {
    const makeAll = (n: number): CvCriterionScores => ({
      outbound_sales_signals: n,
      customer_support_signals: n,
      english_communication_signals: n,
      bpo_international_readiness: n,
      experience_and_stability: n,
    })

    expect(computeCvRank(makeAll(70), 'bpo_sales').bucket).toBe('strong_fit')
    expect(computeCvRank(makeAll(69.9), 'bpo_sales').bucket).toBe('possible_fit')
    expect(computeCvRank(makeAll(45), 'bpo_sales').bucket).toBe('possible_fit')
    expect(computeCvRank(makeAll(44.9), 'bpo_sales').bucket).toBe('not_relevant')
  })

  it('re-ranks candidates immediately when rubric weights change without touching raw scores', () => {
    const englishStrongFresher: CvCriterionScores = {
      outbound_sales_signals: 50,
      customer_support_signals: 50,
      english_communication_signals: 95,
      bpo_international_readiness: 40,
      experience_and_stability: 50,
    }
    const experiencedSalesRep: CvCriterionScores = {
      outbound_sales_signals: 90,
      customer_support_signals: 50,
      english_communication_signals: 55,
      bpo_international_readiness: 70,
      experience_and_stability: 80,
    }

    // Default sales weights favor experiencedSalesRep
    expect(computeCvRank(experiencedSalesRep, 'bpo_sales').weightedScore).toBeGreaterThan(
      computeCvRank(englishStrongFresher, 'bpo_sales').weightedScore
    )

    // Custom weights prioritizing English flip the ranking immediately
    const englishPriorityRubric = {
      ...ROLE_RUBRICS.bpo_sales,
      weights: {
        outbound_sales_signals: 0.15,
        customer_support_signals: 0.05,
        english_communication_signals: 0.6,
        bpo_international_readiness: 0.1,
        experience_and_stability: 0.1,
      },
    }
    expect(
      computeCvRank(englishStrongFresher, 'bpo_sales', englishPriorityRubric).weightedScore
    ).toBeGreaterThan(
      computeCvRank(experiencedSalesRep, 'bpo_sales', englishPriorityRubric).weightedScore
    )
  })

  it('picks the better-fitting role in computeBestRoleRank', () => {
    const supportStar: CvCriterionScores = {
      outbound_sales_signals: 25,
      customer_support_signals: 92,
      english_communication_signals: 84,
      bpo_international_readiness: 80,
      experience_and_stability: 75,
    }
    const best = computeBestRoleRank(supportStar)
    expect(best.bestRole).toBe('bpo_support')
    expect(best.bestBucket).toBe('strong_fit')
    expect(best.bestScore).toBe(best.support.weightedScore)
  })

  it('validates structured model output via Zod and rejects out-of-range scores', () => {
    const valid = {
      criterion_scores: {
        outbound_sales_signals: 75,
        customer_support_signals: 60,
        english_communication_signals: 85,
        bpo_international_readiness: 70,
        experience_and_stability: 65,
      },
      evidence_quotes: [{ criterion_key: 'outbound_sales_signals', quote: 'Exceeded monthly sales quota by 120%' }],
      extracted_signals: {
        detected_roles: ['Telesales Representative'],
        experience_summary: '2 years outbound US solar sales',
        has_bpo_experience: true,
        has_sales_experience: true,
        has_support_experience: false,
        has_international_exposure: true,
        city_mentioned: 'Islamabad',
        english_quality_note: 'Clear and concise business English',
      },
      parsed_summary: 'Two years of outbound US telesales experience in Islamabad with strong written English.',
    }
    expect(() => CvEvalModelOutputSchema.parse(valid)).not.toThrow()

    const invalid = {
      ...valid,
      criterion_scores: { ...valid.criterion_scores, outbound_sales_signals: 140 },
    }
    expect(() => CvEvalModelOutputSchema.parse(invalid)).toThrow()
  })
})
