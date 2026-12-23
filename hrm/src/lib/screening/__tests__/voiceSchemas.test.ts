import { describe, expect, it } from 'vitest'
import { VoiceEvalModelOutputSchema } from '../voiceSchemas'
import { VOICE_CRITERIA } from '../voiceRubrics'

const keys = VOICE_CRITERIA.map((c) => c.key)
const evidence = (over: Record<string, unknown> = {}) => ({
  criterion_key: 'fluency',
  task_key: 'intro',
  timestamp_mmss: '00:12',
  quote: 'I have worked in sales',
  ...over,
})

function output(over: Record<string, unknown> = {}) {
  return {
    criterion_scores: Object.fromEntries(keys.map((k) => [k, 70])),
    criterion_confidence: Object.fromEntries(keys.map((k) => [k, 'high'])),
    evidence: [evidence()],
    transcripts: [{ task_key: 'intro', transcript: 'Hello' }],
    integrity_flags: [],
    practical_facts: {
      night_shift_available: 'yes',
      start_date: null,
      salary_expectation: null,
      notes: null,
    },
    summary: 'Clear speaker.',
    ...over,
  }
}

describe('VoiceEvalModelOutputSchema', () => {
  it('drops an empty quote and keeps the run', () => {
    const parsed = VoiceEvalModelOutputSchema.parse(
      output({ evidence: [evidence({ quote: '  ' }), evidence()] })
    )
    expect(parsed.evidence).toHaveLength(1)
  })

  it.each([
    ['1:05', '01:05'],
    ['00:01:14', '01:14'],
    ['01:02:03', '62:03'],
    ['00:14.5', '00:14'],
  ])('reads the timestamp %s as %s', (raw, expected) => {
    const parsed = VoiceEvalModelOutputSchema.parse(
      output({ evidence: [evidence({ timestamp_mmss: raw })] })
    )
    expect(parsed.evidence[0].timestamp_mmss).toBe(expected)
  })

  it('drops evidence with an unusable timestamp or an unknown criterion', () => {
    const parsed = VoiceEvalModelOutputSchema.parse(
      output({
        evidence: [
          evidence({ timestamp_mmss: 'at the start' }),
          evidence({ criterion_key: 'charisma' }),
        ],
      })
    )
    expect(parsed.evidence).toEqual([])
  })

  it('cuts long text and long lists instead of failing', () => {
    const parsed = VoiceEvalModelOutputSchema.parse(
      output({
        summary: 'x'.repeat(900),
        evidence: Array.from({ length: 60 }, () => evidence({ quote: 'y'.repeat(400) })),
      })
    )
    expect(parsed.summary).toHaveLength(700)
    expect(parsed.evidence).toHaveLength(48)
    expect(parsed.evidence[0].quote).toHaveLength(320)
  })

  it('still refuses a missing or impossible score', () => {
    const { fluency: _dropped, ...missing } = output().criterion_scores
    expect(VoiceEvalModelOutputSchema.safeParse(output({ criterion_scores: missing })).success).toBe(false)
    expect(
      VoiceEvalModelOutputSchema.safeParse(
        output({ criterion_scores: { ...output().criterion_scores, fluency: 140 } })
      ).success
    ).toBe(false)
  })
})
