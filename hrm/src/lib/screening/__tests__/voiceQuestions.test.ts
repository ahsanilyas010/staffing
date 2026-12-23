import { statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildCandidateFacingTasks,
  CONSENT_COPY,
  getQuestionSet,
  pickNextQuestionSetVersion,
  QUESTION_SET_VERSIONS,
  VOICE_TASK_KEYS,
} from '../voiceQuestions'

describe('voiceQuestions', () => {
  it('has multiple rotating sets, each with all 7 tasks in canonical order', () => {
    expect(QUESTION_SET_VERSIONS.length).toBeGreaterThanOrEqual(3)

    for (const version of QUESTION_SET_VERSIONS) {
      const set = getQuestionSet(version)
      expect(set.tasks.map((t) => t.key)).toEqual([...VOICE_TASK_KEYS])
      expect(set.tasks.map((t) => t.order)).toEqual([1, 2, 3, 4, 5, 6, 7])

      const practical = set.tasks.find((t) => t.key === 'practical_facts')
      expect(practical?.scored).toBe(false)

      const openQ = set.tasks.find((t) => t.key === 'open_question')
      expect(openQ?.hidePromptUntilRecording).toBe(true)

      const pitch = set.tasks.find((t) => t.key === 'sales_pitch')
      expect(pitch?.productCard).toBeDefined()
      expect(pitch?.previewSeconds).toBe(30)

      const readAloud = set.tasks.find((t) => t.key === 'read_aloud')
      expect(readAloud?.readAloudPassage?.length).toBeGreaterThan(50)

      const listening = set.tasks.find((t) => t.key === 'listening')
      expect(listening?.audioClip?.hideScriptFromCandidate).toBe(true)
    }
  })

  it('has a real audio file in the app for every customer clip', () => {
    for (const version of QUESTION_SET_VERSIONS) {
      const clips = getQuestionSet(version).tasks.flatMap((t) => (t.audioClip ? [t.audioClip] : []))
      expect(clips).toHaveLength(2)
      for (const clip of clips) {
        // Under /screen, so the middleware lets a candidate load it without a login.
        expect(clip.src).toMatch(/^\/screen\/clips\//)
        const file = join(process.cwd(), 'public', clip.src)
        expect(statSync(file).size, clip.src).toBeGreaterThan(50_000)
      }
    }
  })

  it('never sends a clip script to the candidate', () => {
    for (const version of QUESTION_SET_VERSIONS) {
      const set = getQuestionSet(version)
      const sent = JSON.stringify(buildCandidateFacingTasks(set))
      for (const task of set.tasks) {
        if (task.audioClip) expect(sent).not.toContain(task.audioClip.script.slice(0, 40))
      }
    }
  })

  it('provides English and Urdu consent copy and deterministic set rotation by seed', () => {
    expect(CONSENT_COPY.en.bullets.length).toBeGreaterThanOrEqual(4)
    expect(CONSENT_COPY.ur.bullets.length).toBeGreaterThanOrEqual(4)

    const picked = new Set([
      pickNextQuestionSetVersion('cand-1'),
      pickNextQuestionSetVersion('cand-2'),
      pickNextQuestionSetVersion('cand-3'),
      pickNextQuestionSetVersion('cand-4'),
      pickNextQuestionSetVersion('cand-5'),
    ])
    expect(picked.size).toBeGreaterThanOrEqual(2)
  })
})
