// Call scripts that HR writes for a job: their shape, limits and checks. No
// server code in here: the editor and the server use the same rules, and the
// server's answer is the one that counts.

import type { BpoRoleId } from '@/lib/screening/voiceRubrics'
import { findForbiddenTopic } from './forbiddenTopics'

/** `general` is a call with one of HR's scripts. */
export type CallRoleTrack = BpoRoleId | 'general'

export type ScriptVersionStatus = 'draft' | 'approved' | 'retired'

export interface ScriptQuestion {
  /** Fixed: the score of a question is saved under it. */
  key: string
  question: string
  /** For the scorer only. Never sent to the phone assistant. */
  good_answer: string
  follow_up: boolean
}

export interface ScriptContent {
  job_description: string
  questions: ScriptQuestion[]
  english_matters: boolean
  ask_night_shift: boolean
}

export interface ScriptVersionRow extends ScriptContent {
  id: string
  script_id: string
  version_number: number
  status: ScriptVersionStatus
  created_at: string
  approved_at: string | null
  updated_at: string
}

export interface ScriptRow {
  id: string
  name_en: string
  name_ur: string
  job_id: string | null
  is_active: boolean
  offered_to_applicants: boolean
}

/** A script that can be used in a call right now. */
export interface LiveScript {
  versionId: string
  scriptId: string
  nameEn: string
  nameUr: string
  versionNumber: number
}

/** The two calls that live in code, not in the database. */
export const BUILT_IN_CALLS: readonly { id: BpoRoleId; en: string; ur: string }[] = [
  { id: 'bpo_sales', en: 'Sales', ur: 'سیلز' },
  { id: 'bpo_support', en: 'Customer support', ur: 'کسٹمر سپورٹ' },
]

export const SCRIPT_LIMITS = {
  name: 80,
  jobDescription: 300,
  question: 200,
  goodAnswer: 300,
  minQuestions: 2,
  maxQuestions: 6,
} as const

export const TOPIC_RULE =
  'Never ask about age, religion, sect, caste, ethnicity, marriage, children, pregnancy, health, disability, politics, CNIC, passport or bank details.'

const RESERVED_NAMES = BUILT_IN_CALLS.flatMap((call) => [call.en.toLowerCase(), call.ur])

/**
 * One line of plain text. HR's words go into the AI's instructions, so they may
 * not hold line breaks, hidden characters, or the marks that Vapi and our own
 * data block give a meaning to.
 */
export function cleanScriptText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}{}<>]/gu, ' ')
    // Hidden formatting characters, except the two joiners that Urdu needs.
    .replace(/(?![\u200c\u200d])\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Rough times, in seconds. HR only needs to know when a script gets long.
const OPENING_SECONDS = 25
const CLOSING_SECONDS = 35
const NIGHT_SHIFT_SECONDS = 12
const ANSWER_SECONDS = 25
const FOLLOW_UP_SECONDS = 20
const WORDS_PER_SECOND = 2.5
export const LONG_CALL_SECONDS = 240

export function estimateCallSeconds(
  script: Pick<ScriptContent, 'ask_night_shift'> & { questions: Pick<ScriptQuestion, 'question' | 'follow_up'>[] }
): number {
  const questions = script.questions.reduce((sum, q) => {
    const words = q.question.trim().split(/\s+/).filter(Boolean).length
    return sum + words / WORDS_PER_SECOND + ANSWER_SECONDS + (q.follow_up ? FOLLOW_UP_SECONDS : 0)
  }, 0)
  return Math.round(OPENING_SECONDS + questions + (script.ask_night_shift ? NIGHT_SHIFT_SECONDS : 0) + CLOSING_SECONDS)
}

/** Checks and cleans what HR wrote. Used before saving and again before approval. */
export function checkScriptContent(
  input: ScriptContent
): { ok: true; content: ScriptContent } | { ok: false; error: string } {
  const problem = (label: string, text: string, min: number, max: number): string | null => {
    if (text.length < min) return `${label} is too short.`
    if (text.length > max) return `${label} is too long: ${text.length} of ${max} characters.`
    const topic = findForbiddenTopic(text)
    return topic ? `${label} mentions ${topic}, which is not allowed. ${TOPIC_RULE}` : null
  }

  const content: ScriptContent = {
    job_description: cleanScriptText(input.job_description),
    english_matters: input.english_matters,
    ask_night_shift: input.ask_night_shift,
    questions: input.questions.map((q) => ({
      key: q.key,
      question: cleanScriptText(q.question),
      good_answer: cleanScriptText(q.good_answer),
      follow_up: q.follow_up,
    })),
  }

  const { minQuestions, maxQuestions } = SCRIPT_LIMITS
  if (content.questions.length < minQuestions || content.questions.length > maxQuestions) {
    return { ok: false, error: `Write ${minQuestions} to ${maxQuestions} questions.` }
  }
  const errors = [
    problem('The job description', content.job_description, 5, SCRIPT_LIMITS.jobDescription),
    ...content.questions.flatMap((q, i) => [
      problem(`Question ${i + 1}`, q.question, 5, SCRIPT_LIMITS.question),
      problem(`The good answer of question ${i + 1}`, q.good_answer, 2, SCRIPT_LIMITS.goodAnswer),
    ]),
  ]
  const error = errors.find(Boolean)
  return error ? { ok: false, error } : { ok: true, content }
}

export function checkScriptNames(
  nameEn: string,
  nameUr: string
): { ok: true; nameEn: string; nameUr: string } | { ok: false; error: string } {
  const en = cleanScriptText(nameEn)
  const ur = cleanScriptText(nameUr)
  for (const [label, name] of [['The English name', en], ['The Urdu name', ur]] as const) {
    if (name.length < 2 || name.length > SCRIPT_LIMITS.name) {
      return { ok: false, error: `${label} must have 2 to ${SCRIPT_LIMITS.name} characters.` }
    }
    if (RESERVED_NAMES.includes(name.toLowerCase())) {
      return { ok: false, error: `${label} is already used by a built-in call.` }
    }
  }
  if (!/\p{Script=Arabic}/u.test(ur)) return { ok: false, error: 'Please write the Urdu name in Urdu letters.' }
  return { ok: true, nameEn: en, nameUr: ur }
}

// ── Results ─────────────────────────────────────────────────────────────

export type QuestionStatus = 'answered' | 'partly' | 'not_answered' | 'not_asked' | 'not_clear'

/** One entry of `call_evaluations.question_results`. */
export interface QuestionResult {
  key: string
  status: QuestionStatus
  /** 0 to 4. Null when the question was not asked or could not be heard. */
  rating: number | null
  summary: string
  quote: string | null
  timestamp_mmss: string | null
}

export const QUESTION_STATUS_LABEL: Record<QuestionStatus, string> = {
  answered: 'Answered',
  partly: 'Partly answered',
  not_answered: 'Not answered',
  not_asked: 'Not asked',
  not_clear: 'Not clear',
}

export const RATING_LABEL = ['No useful answer', 'Weak', 'Fair', 'Good', 'Very good'] as const

/** The average of the rated questions, with one decimal. Null when none is rated. */
export function averageRating(results: readonly Pick<QuestionResult, 'rating'>[] | null | undefined): number | null {
  const ratings = (results ?? []).flatMap((r) => (typeof r.rating === 'number' ? [r.rating] : []))
  if (ratings.length === 0) return null
  return Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10
}
