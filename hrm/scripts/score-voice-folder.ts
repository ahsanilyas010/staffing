#!/usr/bin/env tsx
/**
 * Offline voice calibration CLI tool (Step 4).
 *
 * Scores a local folder of recorded task audio files using the exact same
 * Gemini audio evaluator, rubric, and deterministic checks as the web app,
 * so HR calibration can run before any candidate screen is live.
 *
 * Expected filenames inside <folder>:
 *   intro.<ext>, read_aloud.<ext>, open_question.<ext>, listening.<ext>,
 *   sales_pitch.<ext>, objection.<ext>, practical_facts.<ext>
 *   (supported extensions: webm, mp4, m4a, ogg, wav, mp3, aac)
 *
 * Usage:
 *   npm run voice:score -- ./calibration/sample-01 --set v1-set-a --role bpo_sales --runs 2 --out ./out.json
 */

import fs from 'fs'
import path from 'path'
import { evaluateVoiceSession, type VoiceAnswerAudioInput } from '../src/lib/providers/voiceEvaluator'
import { sha256Hex, sniffAudio } from '../src/lib/screening/audioSniff'
import {
  isValidVoiceTaskKey,
  QUESTION_SET_VERSIONS,
  type VoiceTaskKey,
} from '../src/lib/screening/voiceQuestions'
import {
  computeBestVoiceRank,
  isValidBpoRole,
  VOICE_CRITERIA,
  type BpoRoleId,
} from '../src/lib/screening/voiceRubrics'

function parseArgs(argv: string[]) {
  const args = argv.slice(2)
  let folder = ''
  let questionSetVersion = 'v1-set-a'
  let roleTrack: BpoRoleId = 'bpo_sales'
  let runs = 1
  let outPath: string | null = null

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--set' && args[i + 1]) {
      questionSetVersion = args[++i]
    } else if (a === '--role' && args[i + 1]) {
      const r = args[++i]
      if (!isValidBpoRole(r)) {
        throw new Error(`Invalid --role "${r}". Use bpo_sales or bpo_support.`)
      }
      roleTrack = r
    } else if (a === '--runs' && args[i + 1]) {
      runs = Math.max(1, Math.min(5, parseInt(args[++i], 10) || 1))
    } else if (a === '--out' && args[i + 1]) {
      outPath = args[++i]
    } else if (!a.startsWith('--') && !folder) {
      folder = a
    }
  }

  if (!folder) {
    console.error(
      'Usage: npm run voice:score -- <audio-folder> [--set v1-set-a] [--role bpo_sales|bpo_support] [--runs 1|2] [--out result.json]'
    )
    console.error(`Available question sets: ${QUESTION_SET_VERSIONS.join(', ')}`)
    process.exit(1)
  }

  return { folder: path.resolve(folder), questionSetVersion, roleTrack, runs, outPath }
}

function loadAudioFolder(folderPath: string): {
  answers: VoiceAnswerAudioInput[]
  hashes: Partial<Record<VoiceTaskKey, string>>
} {
  if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
    throw new Error(`Folder does not exist: ${folderPath}`)
  }

  const entries = fs.readdirSync(folderPath)
  const answers: VoiceAnswerAudioInput[] = []
  const hashes: Partial<Record<VoiceTaskKey, string>> = {}

  for (const name of entries) {
    const base = path.basename(name, path.extname(name))
    if (!isValidVoiceTaskKey(base)) continue

    const fullPath = path.join(folderPath, name)
    if (!fs.statSync(fullPath).isFile()) continue

    const bytes = fs.readFileSync(fullPath)
    const sniffed = sniffAudio(bytes)
    if (!sniffed) {
      console.warn(`Skipping ${name}: unsupported or unrecognized audio header`)
      continue
    }

    answers.push({
      taskKey: base,
      mimeType: sniffed.geminiMimeType,
      audioBytes: bytes,
    })
    hashes[base] = sha256Hex(bytes)
  }

  return { answers, hashes }
}

async function main() {
  const { folder, questionSetVersion, roleTrack, runs, outPath } = parseArgs(process.argv)
  const { answers, hashes } = loadAudioFolder(folder)

  if (answers.length === 0) {
    throw new Error(
      `No valid task audio files found in ${folder}. Name files like intro.mp3, read_aloud.m4a, open_question.webm, etc.`
    )
  }

  console.log(
    `Loaded ${answers.length} audio file(s) from ${path.basename(folder)} [${answers.map((a) => a.taskKey).join(', ')}]`
  )
  console.log(`Question set: ${questionSetVersion} | Role track: ${roleTrack} | Runs: ${runs}\n`)

  const results = []
  for (let run = 1; run <= runs; run++) {
    console.log(`--- Run ${run} of ${runs} ---`)
    const res = await evaluateVoiceSession({
      questionSetVersion,
      roleTrack,
      answers,
    })
    const rank = computeBestVoiceRank(res.criterionScores)
    results.push({ run, result: res, rank })

    console.log(`Model: ${res.modelId}`)
    console.log(
      `Weighted Scores → BPO Sales: ${rank.sales.weightedScore} (${rank.sales.bucket}) | BPO Support: ${rank.support.weightedScore} (${rank.support.bucket})`
    )
    console.log('\nCriterion Scores:')
    for (const c of VOICE_CRITERIA) {
      const score = res.criterionScores[c.key]
      const conf = res.criterionConfidence[c.key]
      console.log(`  ${c.label.padEnd(36)} ${String(score).padStart(3)}/100  (${conf})`)
    }
    if (res.modelIntegrityFlags.length > 0) {
      console.log('\nIntegrity Flags:')
      for (const f of res.modelIntegrityFlags) {
        console.log(`  [${f.severity}] ${f.flag_type}${f.task_key ? ` (${f.task_key})` : ''}: ${f.detail}`)
      }
    }
    console.log(`\nSummary: ${res.summary}\n`)
  }

  if (results.length >= 2) {
    console.log('=== Repeat-Run Drift (Run 1 vs Run 2) ===')
    for (const c of VOICE_CRITERIA) {
      const s1 = results[0].result.criterionScores[c.key]
      const s2 = results[1].result.criterionScores[c.key]
      const diff = Math.abs(s1 - s2)
      console.log(`  ${c.label.padEnd(36)} Δ ${String(diff).padStart(2)} pts (${s1} vs ${s2})`)
    }
  }

  if (outPath) {
    fs.writeFileSync(
      path.resolve(outPath),
      JSON.stringify({ questionSetVersion, roleTrack, fileHashes: hashes, runs: results }, null, 2),
      'utf8'
    )
    console.log(`\nWrote full JSON report to ${outPath}`)
  }
}

main().catch((err) => {
  console.error('Error:', err instanceof Error ? err.message : err)
  process.exit(1)
})
