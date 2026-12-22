// Deterministic measurements & integrity checks computed by our own system
// (not the LLM) so scoring does not rest exclusively with a model provider.
//
// Integrity flags are informational for HR only — they NEVER reject a candidate.

import type { VoiceTaskKey } from './voiceQuestions'

export type AudioWarningCode = 'too_quiet' | 'clipping' | 'very_short' | 'high_silence'

export type IntegrityFlagType =
  | 'sounds_read_or_scripted'
  | 'second_voice_prompting'
  | 'near_identical_transcript'
  | 'long_silence_before_every_answer'
  | 'audio_quality_warning'
  | 'recording_consent_unclear'

export type IntegritySeverity = 'info' | 'warning'

export interface IntegrityFlag {
  flag_type: IntegrityFlagType
  severity: IntegritySeverity
  task_key: VoiceTaskKey | null
  detail: string
  source: 'system' | 'model'
}

export interface BrowserMeasuredAnswerInput {
  taskKey: VoiceTaskKey
  durationSeconds: number
  timeToFirstWordMs: number | null
  silenceRatio: number | null
  audioWarnings: AudioWarningCode[]
}

export interface ComputedAnswerMetrics {
  task_key: VoiceTaskKey
  duration_seconds: number
  time_to_first_word_ms: number | null
  silence_ratio: number | null
  word_count: number
  words_per_minute: number | null
  audio_warnings: AudioWarningCode[]
}

export interface SessionMeasuredMetrics {
  per_answer: ComputedAnswerMetrics[]
  total_duration_seconds: number
  avg_words_per_minute: number | null
  avg_time_to_first_word_ms: number | null
  avg_silence_ratio: number | null
  warning_count: number
}

export function countWords(text: string): number {
  const cleaned = text.trim()
  if (!cleaned) return 0
  return cleaned.split(/\s+/).filter(Boolean).length
}

/**
 * Computes speaking rate (WPM) from transcript word count and effective speaking time.
 * Uses total duration (excluding extreme silence if measured, floored at 30% of duration)
 * to avoid divide-by-zero or absurd spikes on very short clips.
 */
export function computeWordsPerMinute(
  transcript: string,
  durationSeconds: number,
  silenceRatio: number | null
): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds < 2) return null
  const words = countWords(transcript)
  if (words === 0) return 0

  const clampedSilence =
    silenceRatio !== null && Number.isFinite(silenceRatio)
      ? Math.max(0, Math.min(0.7, silenceRatio))
      : 0
  const activeSeconds = Math.max(2, durationSeconds * (1 - clampedSilence))
  return Math.round((words / activeSeconds) * 60)
}

export function deriveAudioWarnings(params: {
  durationSeconds: number
  silenceRatio: number | null
  peakRms?: number | null
  clippedFraction?: number | null
  existing?: AudioWarningCode[]
}): AudioWarningCode[] {
  const set = new Set<AudioWarningCode>(params.existing ?? [])

  if (Number.isFinite(params.durationSeconds) && params.durationSeconds < 5) {
    set.add('very_short')
  }
  if (params.silenceRatio !== null && Number.isFinite(params.silenceRatio) && params.silenceRatio >= 0.72) {
    set.add('high_silence')
  }
  if (params.peakRms !== null && params.peakRms !== undefined && params.peakRms < 0.015) {
    set.add('too_quiet')
  }
  if (
    params.clippedFraction !== null &&
    params.clippedFraction !== undefined &&
    params.clippedFraction >= 0.03
  ) {
    set.add('clipping')
  }

  return Array.from(set)
}

export function computeSessionMeasuredMetrics(
  answers: BrowserMeasuredAnswerInput[],
  transcriptByTask: Partial<Record<VoiceTaskKey, string>>
): SessionMeasuredMetrics {
  const perAnswer: ComputedAnswerMetrics[] = answers.map((ans) => {
    const transcript = transcriptByTask[ans.taskKey] ?? ''
    const wordCount = countWords(transcript)
    const wpm = computeWordsPerMinute(transcript, ans.durationSeconds, ans.silenceRatio)
    const warnings = deriveAudioWarnings({
      durationSeconds: ans.durationSeconds,
      silenceRatio: ans.silenceRatio,
      existing: ans.audioWarnings,
    })

    return {
      task_key: ans.taskKey,
      duration_seconds: Math.round(ans.durationSeconds * 10) / 10,
      time_to_first_word_ms:
        ans.timeToFirstWordMs !== null ? Math.max(0, Math.round(ans.timeToFirstWordMs)) : null,
      silence_ratio:
        ans.silenceRatio !== null ? Math.round(Math.max(0, Math.min(1, ans.silenceRatio)) * 1000) / 1000 : null,
      word_count: wordCount,
      words_per_minute: wpm,
      audio_warnings: warnings,
    }
  })

  const totalDuration = perAnswer.reduce((sum, a) => sum + a.duration_seconds, 0)
  const validWpms = perAnswer
    .map((a) => a.words_per_minute)
    .filter((v): v is number => v !== null && v > 0)
  const validLatencies = perAnswer
    .map((a) => a.time_to_first_word_ms)
    .filter((v): v is number => v !== null)
  const validSilences = perAnswer
    .map((a) => a.silence_ratio)
    .filter((v): v is number => v !== null)

  const avg = (arr: number[], decimals = 0) => {
    if (arr.length === 0) return null
    const raw = arr.reduce((s, n) => s + n, 0) / arr.length
    const factor = 10 ** decimals
    return Math.round(raw * factor) / factor
  }

  return {
    per_answer: perAnswer,
    total_duration_seconds: Math.round(totalDuration * 10) / 10,
    avg_words_per_minute: avg(validWpms, 0),
    avg_time_to_first_word_ms: avg(validLatencies, 0),
    avg_silence_ratio: avg(validSilences, 3),
    warning_count: perAnswer.reduce((sum, a) => sum + a.audio_warnings.length, 0),
  }
}

/**
 * Normalizes a transcript into lowercase word tokens and builds k-word shingles
 * for detecting near-identical answers shared across different candidates.
 */
function buildWordShingles(text: string, k = 4): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const shingles = new Set<string>()
  if (words.length < k) return shingles
  for (let i = 0; i <= words.length - k; i++) {
    shingles.add(words.slice(i, i + k).join(' '))
  }
  return shingles
}

export function transcriptShingleSimilarity(a: string, b: string, shingleSize = 4): number {
  const setA = buildWordShingles(a, shingleSize)
  const setB = buildWordShingles(b, shingleSize)
  if (setA.size === 0 || setB.size === 0) return 0
  let intersection = 0
  setA.forEach((s) => {
    if (setB.has(s)) intersection++
  })
  const union = setA.size + setB.size - intersection
  return union > 0 ? intersection / union : 0
}

export interface PeerTranscriptSample {
  sessionId: string
  candidateId: string
  taskKey: VoiceTaskKey
  transcript: string
}

/**
 * Builds deterministic system integrity flags from measured numbers + cross-candidate similarity.
 */
export function computeSystemIntegrityFlags(params: {
  metrics: SessionMeasuredMetrics
  transcriptByTask: Partial<Record<VoiceTaskKey, string>>
  currentCandidateId: string
  peerTranscripts?: PeerTranscriptSample[]
}): IntegrityFlag[] {
  const flags: IntegrityFlag[] = []

  // 1. Long silence before every (or nearly every) scored answer
  const scoredMetrics = params.metrics.per_answer.filter((m) => m.task_key !== 'practical_facts')
  const withLatency = scoredMetrics.filter((m) => m.time_to_first_word_ms !== null)
  const slowStarts = withLatency.filter((m) => (m.time_to_first_word_ms ?? 0) >= 4500)
  if (withLatency.length >= 3 && slowStarts.length >= Math.min(4, withLatency.length)) {
    const avgSec = ((params.metrics.avg_time_to_first_word_ms ?? 0) / 1000).toFixed(1)
    flags.push({
      flag_type: 'long_silence_before_every_answer',
      severity: 'warning',
      task_key: null,
      detail: `Long pause (4.5s+) before speaking on ${slowStarts.length} of ${withLatency.length} tasks (avg ${avgSec}s).`,
      source: 'system',
    })
  }

  // 2. Audio quality warnings
  for (const m of params.metrics.per_answer) {
    if (m.audio_warnings.length > 0) {
      flags.push({
        flag_type: 'audio_quality_warning',
        severity: 'info',
        task_key: m.task_key,
        detail: `Audio quality notice on ${m.task_key}: ${m.audio_warnings.join(', ')}.`,
        source: 'system',
      })
    }
  }

  // 3. Cross-candidate near-identical transcript check (excluding read_aloud & practical_facts)
  if (params.peerTranscripts && params.peerTranscripts.length > 0) {
    const checkedTasks: VoiceTaskKey[] = ['intro', 'open_question', 'listening', 'sales_pitch', 'objection']
    for (const taskKey of checkedTasks) {
      const candidateText = params.transcriptByTask[taskKey]
      if (!candidateText || countWords(candidateText) < 20) continue

      let bestSim = 0
      for (const peer of params.peerTranscripts) {
        if (peer.candidateId === params.currentCandidateId) continue
        if (peer.taskKey !== taskKey) continue
        if (countWords(peer.transcript) < 20) continue
        const sim = transcriptShingleSimilarity(candidateText, peer.transcript)
        if (sim > bestSim) bestSim = sim
      }

      if (bestSim >= 0.65) {
        flags.push({
          flag_type: 'near_identical_transcript',
          severity: 'warning',
          task_key: taskKey,
          detail: `Answer wording is ${Math.round(bestSim * 100)}% identical (4-gram overlap) to another candidate’s ${taskKey} response.`,
          source: 'system',
        })
      }
    }
  }

  return flags
}

/**
 * Parses an "mm:ss" timestamp string into integer seconds for audio seek.
 */
export function parseTimestampToSeconds(mmss: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(mmss.trim())
  if (!match) return 0
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10)
}

export function formatSecondsToMmss(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
