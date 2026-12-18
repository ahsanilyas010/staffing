import { describe, expect, it } from 'vitest'
import {
  computeSessionMeasuredMetrics,
  computeSystemIntegrityFlags,
  computeWordsPerMinute,
  deriveAudioWarnings,
  formatSecondsToMmss,
  parseTimestampToSeconds,
  transcriptShingleSimilarity,
} from '../voiceMetrics'

describe('voiceMetrics', () => {
  it('calculates speaking rate (WPM) accounting for silence ratio', () => {
    const sixtyWords = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
    expect(computeWordsPerMinute(sixtyWords, 30, 0)).toBe(120)
    expect(computeWordsPerMinute(sixtyWords, 30, 0.25)).toBe(160)
    expect(computeWordsPerMinute('hi', 1, 0)).toBeNull()
  })

  it('derives audio quality warnings accurately', () => {
    expect(
      deriveAudioWarnings({
        durationSeconds: 3,
        silenceRatio: 0.8,
        peakRms: 0.008,
        clippedFraction: 0.05,
      })
    ).toEqual(expect.arrayContaining(['very_short', 'high_silence', 'too_quiet', 'clipping']))
  })

  it('flags long silence before every answer and near-identical peer transcripts', () => {
    const sharedAnswer =
      'When I worked at my previous call center in Islamabad we had a major outage during peak hours and I personally called every waiting client back with a clear timeline and resolved every ticket before midnight.'

    const metrics = computeSessionMeasuredMetrics(
      [
        { taskKey: 'intro', durationSeconds: 40, timeToFirstWordMs: 5200, silenceRatio: 0.2, audioWarnings: [] },
        { taskKey: 'read_aloud', durationSeconds: 22, timeToFirstWordMs: 5000, silenceRatio: 0.1, audioWarnings: [] },
        { taskKey: 'open_question', durationSeconds: 55, timeToFirstWordMs: 6100, silenceRatio: 0.18, audioWarnings: [] },
        { taskKey: 'listening', durationSeconds: 50, timeToFirstWordMs: 4900, silenceRatio: 0.22, audioWarnings: [] },
      ],
      {
        intro: 'Hello my name is Ali and I have two years of sales experience.',
        read_aloud: 'Thank you for calling Horizon Care.',
        open_question: sharedAnswer,
        listening: 'The customer David Miller ordered two headsets.',
      }
    )

    const flags = computeSystemIntegrityFlags({
      metrics,
      transcriptByTask: {
        open_question: sharedAnswer,
      },
      currentCandidateId: 'cand-a',
      peerTranscripts: [
        {
          sessionId: 'sess-other',
          candidateId: 'cand-b',
          taskKey: 'open_question',
          transcript: sharedAnswer,
        },
        // Same candidate's older attempt must NOT self-flag
        {
          sessionId: 'sess-self',
          candidateId: 'cand-a',
          taskKey: 'open_question',
          transcript: sharedAnswer,
        },
      ],
    })

    expect(flags.some((f) => f.flag_type === 'long_silence_before_every_answer')).toBe(true)
    expect(flags.some((f) => f.flag_type === 'near_identical_transcript' && f.task_key === 'open_question')).toBe(true)
  })

  it('computes 4-gram shingle similarity and parses mm:ss timestamps', () => {
    const text = 'one two three four five six seven eight nine ten'
    expect(transcriptShingleSimilarity(text, text)).toBe(1)
    expect(transcriptShingleSimilarity(text, 'completely unrelated words here nothing matches')).toBe(0)

    expect(parseTimestampToSeconds('01:23')).toBe(83)
    expect(parseTimestampToSeconds('0:09')).toBe(9)
    expect(parseTimestampToSeconds('invalid')).toBe(0)
    expect(formatSecondsToMmss(83)).toBe('01:23')
  })
})
