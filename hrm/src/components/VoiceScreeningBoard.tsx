'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flag,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Volume2,
} from 'lucide-react'
import QuestionResults from '@/components/QuestionResults'
import WithdrawScreeningButton from '@/components/WithdrawScreeningButton'
import { averageRating, BUILT_IN_CALLS } from '@/lib/calls/callScripts'
import type { UsedScript } from '@/lib/calls/callScriptServer'
import { createClient } from '@/lib/supabase/client'
import { moveCandidateStage } from '@/lib/stages'
import type { PipelineStage } from '@/lib/supabase/types'
import {
  formatSecondsToMmss,
  parseTimestampToSeconds,
} from '@/lib/screening/voiceMetrics'
import { PHONE_QUESTION_SET_VERSION, type VoiceTaskKey } from '@/lib/screening/voiceQuestions'
import {
  computeVoiceRank,
  VOICE_CRITERIA,
  VOICE_FIT_BUCKET_META,
  VOICE_ROLE_RUBRICS,
  type BpoRoleId,
  type VoiceCriterionKey,
  type VoiceCriterionScores,
} from '@/lib/screening/voiceRubrics'
import type {
  CallEvaluationRow,
  ScreeningAnswerRow,
  ScreeningSessionRow,
} from '@/lib/screening/voiceTypes'
import { cn, formatDate, formatRelative, initials } from '@/lib/utils'

export interface VoiceBoardItem {
  session: ScreeningSessionRow
  candidate: {
    id: string
    first_name: string
    last_name: string
    email: string
    phone: string | null
    preferred_role: string | null
    stage_id: string | null
    stage?: { id: string; name: string; color: string } | null
  }
  answers: ScreeningAnswerRow[]
  latestEvaluation: CallEvaluationRow | null
  evaluationRunCount: number
  /** Optional Step 3 CV weighted score shown side-by-side (never combined). */
  cvScoreSideBySide: { sales: number; support: number } | null
  /** The script version that the call used. Null for sales and support. */
  script: UsedScript | null
}

interface Props {
  items: VoiceBoardItem[]
  stages: PipelineStage[]
  evaluatorConfigured: boolean
  evaluatorMissing: string[]
  modelId: string | null
  migrationMissing: boolean
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  invited: { label: 'Invited', cls: 'bg-slate-100 text-slate-600' },
  started: { label: 'In Progress', cls: 'bg-blue-50 text-blue-700' },
  submitted: { label: 'Pending Eval', cls: 'bg-amber-50 text-amber-800' },
  evaluated: { label: 'Evaluated', cls: 'bg-emerald-50 text-emerald-700' },
  expired: { label: 'Expired', cls: 'bg-slate-100 text-slate-400' },
  withdrawn: { label: 'Withdrawn', cls: 'bg-red-50 text-red-600' },
}

// Audio links work for 10 minutes. Fetch a new one a minute early.
const AUDIO_URL_REUSE_MS = 9 * 60_000

const CONF_BADGE: Record<string, string> = {
  high: 'bg-emerald-50 text-emerald-700',
  medium: 'bg-amber-50 text-amber-700',
  low: 'bg-red-50 text-red-700',
}

function isPhoneCall(item: VoiceBoardItem): boolean {
  return item.session.question_set_version === PHONE_QUESTION_SET_VERSION
}

/** A call with one of HR's own scripts. It has no sales or support score. */
function isJobCall(item: VoiceBoardItem): boolean {
  return item.session.role_track === 'general'
}

function callName(item: VoiceBoardItem): string {
  if (item.session.role_track === 'bpo_sales') return 'Sales'
  if (item.session.role_track === 'bpo_support') return 'Support'
  return item.script ? `${item.script.name}, version ${item.script.versionNumber}` : 'Job script'
}

export default function VoiceScreeningBoard({
  items: initItems,
  stages,
  evaluatorConfigured,
  evaluatorMissing,
  modelId,
  migrationMissing,
}: Props) {
  const router = useRouter()
  const [items, setItems] = useState(initItems)
  // router.refresh() sends new props but keeps this state, so copy them over.
  useEffect(() => setItems(initItems), [initItems])
  const [activeRole, setActiveRole] = useState<BpoRoleId>('bpo_sales')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [scriptFilter, setScriptFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    initItems[0]?.session.id ?? null
  )

  // Batch / single evaluation
  const [evalBusy, setEvalBusy] = useState(false)
  const [evalMessage, setEvalMessage] = useState<string | null>(null)

  // Audio playback state (short-lived signed URLs cached per answerId)
  const audioElRef = useRef<HTMLAudioElement | null>(null)
  const [signedUrls, setSignedUrls] = useState<Record<string, { url: string; fetchedAt: number }>>({})
  const [activeAudio, setActiveAudio] = useState<{
    answerId: string
    taskKey: VoiceTaskKey
    url: string
    label: string
  } | null>(null)
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null)

  // HR review draft state
  const selectedItem = useMemo(
    () => items.find((i) => i.session.id === selectedSessionId) ?? null,
    [items, selectedSessionId]
  )
  const [hrRatingInput, setHrRatingInput] = useState<string>(
    selectedItem?.session.hr_rating !== null && selectedItem?.session.hr_rating !== undefined
      ? String(selectedItem.session.hr_rating)
      : ''
  )
  const [hrNotesInput, setHrNotesInput] = useState<string>(
    selectedItem?.session.hr_notes ?? ''
  )
  const [showCalibrationInputs, setShowCalibrationInputs] = useState(false)
  const [hrCriterionDraft, setHrCriterionDraft] = useState<Partial<VoiceCriterionScores>>(
    selectedItem?.session.hr_criterion_scores ?? {}
  )
  const [savingReview, setSavingReview] = useState(false)
  const [reviewSavedNotice, setReviewSavedNotice] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [movingStageId, setMovingStageId] = useState<string | null>(null)

  function selectSession(item: VoiceBoardItem) {
    setSelectedSessionId(item.session.id)
    setHrRatingInput(
      item.session.hr_rating !== null && item.session.hr_rating !== undefined
        ? String(item.session.hr_rating)
        : ''
    )
    setHrNotesInput(item.session.hr_notes ?? '')
    setHrCriterionDraft(item.session.hr_criterion_scores ?? {})
    setReviewSavedNotice(null)
    setReviewError(null)
    setActiveAudio(null)
  }

  const pendingCount = useMemo(
    () => items.filter((i) => i.session.status === 'submitted').length,
    [items]
  )

  const rankedItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items
      .filter((item) => {
        if (statusFilter !== 'all') {
          if (statusFilter === 'failed') {
            if (item.latestEvaluation?.outcome !== 'failed') return false
          } else if (item.session.status !== statusFilter) {
            return false
          }
        }
        if (scriptFilter !== 'all' && scriptFilter !== (item.script?.scriptId ?? item.session.role_track)) return false
        if (q) {
          const hay = `${item.candidate.first_name} ${item.candidate.last_name} ${item.candidate.email} ${item.candidate.phone ?? ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      .map((item) => {
        const scored = item.latestEvaluation?.outcome === 'scored' ? item.latestEvaluation : null
        const scores = isJobCall(item) ? null : (scored?.criterion_scores ?? null)
        const computed = scores ? computeVoiceRank(scores, activeRole) : null
        const average = isJobCall(item) ? averageRating(scored?.question_results) : null
        return { item, computed, average }
      })
      .sort((a, b) => {
        const sa = a.computed?.weightedScore ?? -1
        const sb = b.computed?.weightedScore ?? -1
        if (sb !== sa) return sb - sa
        // Job calls have their own scale, so they come after, sorted among themselves.
        const byAverage = (b.average ?? -1) - (a.average ?? -1)
        if (byAverage !== 0) return byAverage
        return (
          new Date(b.item.session.created_at).getTime() -
          new Date(a.item.session.created_at).getTime()
        )
      })
  }, [items, activeRole, statusFilter, scriptFilter, search])

  const usedScripts = useMemo(
    () => Array.from(new Map(items.flatMap((i) => (i.script ? [[i.script.scriptId, i.script.name] as const] : [])))),
    [items]
  )

  async function evaluatePending() {
    setEvalBusy(true)
    setEvalMessage(null)
    try {
      const res = await fetch('/api/screening/voice/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pending', limit: 3 }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Evaluation failed')
      setEvalMessage(
        [
          `Processed ${json.processed} session(s): ${json.scored} scored, ${json.failed} failed.`,
          json.inProgress > 0 && `${json.inProgress} just submitted and being scored now.`,
          json.stuck > 0 &&
            `${json.stuck} failed several times. Open each one and press Re-run to try again.`,
        ]
          .filter(Boolean)
          .join(' ')
      )
      router.refresh()
    } catch (err) {
      setEvalMessage(err instanceof Error ? err.message : 'Evaluation failed')
    } finally {
      setEvalBusy(false)
    }
  }

  async function rerunSingleSession(sessionId: string) {
    setEvalBusy(true)
    setEvalMessage(null)
    try {
      const res = await fetch('/api/screening/voice/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'rescore_session', sessionId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Re-evaluation failed')
      setEvalMessage(
        json.scored
          ? 'New score added.'
          : `The new run failed. ${json.results?.[0]?.errorText ?? ''}`.trim()
      )
      router.refresh()
    } catch (err) {
      setEvalMessage(err instanceof Error ? err.message : 'Re-evaluation failed')
    } finally {
      setEvalBusy(false)
    }
  }

  async function playTaskAtTimestamp(
    answers: ScreeningAnswerRow[],
    taskKey: VoiceTaskKey,
    timestampMmss?: string
  ) {
    const answer = answers.find((a) => a.task_key === taskKey)
    if (!answer) return

    const cached = signedUrls[answer.id]
    let url = cached && Date.now() - cached.fetchedAt < AUDIO_URL_REUSE_MS ? cached.url : null
    if (!url) {
      setLoadingAudioId(answer.id)
      try {
        const res = await fetch(`/api/screening/voice/audio/${answer.id}`)
        const json = await res.json().catch(() => ({}))
        if (!res.ok || !json.signedUrl) {
          alert(json.error ?? 'Could not load audio file.')
          return
        }
        const freshUrl = json.signedUrl as string
        url = freshUrl
        setSignedUrls((prev) => ({
          ...prev,
          [answer.id]: { url: freshUrl, fetchedAt: Date.now() },
        }))
      } catch {
        alert('Could not reach the server. Check your connection and try again.')
        return
      } finally {
        setLoadingAudioId(null)
      }
    }

    const seekSeconds = timestampMmss ? parseTimestampToSeconds(timestampMmss) : 0
    const label = `${taskKey}${timestampMmss ? ` @ ${timestampMmss}` : ''}`
    setActiveAudio({ answerId: answer.id, taskKey, url, label })

    // Seek & play once audio metadata is ready
    window.setTimeout(() => {
      const el = audioElRef.current
      if (!el) return
      const seekAndPlay = () => {
        try {
          el.currentTime = Math.min(seekSeconds, Number.isFinite(el.duration) ? el.duration : seekSeconds)
        } catch {
          // ignore
        }
        void el.play().catch(() => {})
      }
      if (el.readyState >= 1) {
        seekAndPlay()
      } else {
        el.onloadedmetadata = () => {
          el.onloadedmetadata = null
          seekAndPlay()
        }
      }
    }, 60)
  }

  async function saveHrReview(sessionId: string) {
    setSavingReview(true)
    setReviewSavedNotice(null)
    setReviewError(null)
    try {
      const parsedRating =
        hrRatingInput.trim() === ''
          ? null
          : Math.max(0, Math.min(100, Math.round(Number(hrRatingInput))))
      const cleanedCriteria: Record<string, number> = {}
      for (const [k, v] of Object.entries(hrCriterionDraft)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          cleanedCriteria[k] = Math.max(0, Math.min(100, Math.round(v)))
        }
      }

      const res = await fetch(`/api/screening/voice/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hrRating: parsedRating,
          hrCriterionScores: Object.keys(cleanedCriteria).length > 0 ? cleanedCriteria : null,
          hrNotes: hrNotesInput.trim() || null,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save review')

      setItems((prev) =>
        prev.map((it) =>
          it.session.id === sessionId
            ? {
                ...it,
                session: {
                  ...it.session,
                  hr_rating: parsedRating,
                  hr_criterion_scores:
                    Object.keys(cleanedCriteria).length > 0
                      ? (cleanedCriteria as Partial<VoiceCriterionScores>)
                      : null,
                  hr_notes: hrNotesInput.trim() || null,
                },
              }
            : it
        )
      )
      setReviewSavedNotice('HR review saved.')
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSavingReview(false)
    }
  }

  function handleWithdrawn() {
    setHrRatingInput('')
    setHrNotesInput('')
    setHrCriterionDraft({})
    setReviewSavedNotice(null)
    setActiveAudio(null)
    router.refresh()
  }

  async function handleMoveStage(candidateId: string, stageId: string) {
    setMovingStageId(candidateId)
    const result = await moveCandidateStage(createClient(), candidateId, stageId)
    setMovingStageId(null)
    if (!result.ok) {
      alert(`Could not move stage: ${result.message}`)
      return
    }
    const nextStage = stages.find((s) => s.id === stageId)
    setItems((prev) =>
      prev.map((it) =>
        it.candidate.id === candidateId
          ? {
              ...it,
              candidate: {
                ...it.candidate,
                stage_id: stageId,
                stage: nextStage
                  ? { id: nextStage.id, name: nextStage.name, color: nextStage.color }
                  : it.candidate.stage,
              },
            }
          : it
      )
    )
    router.refresh()
  }

  if (migrationMissing) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Voice Screening</h1>
        <div className="card p-6 border-amber-200 bg-amber-50/70 space-y-2">
          <p className="font-semibold text-amber-900">Migration 014 is not applied yet</p>
          <p className="text-sm text-amber-800">
            Run <code>014_voice_screening.sql</code> and create the private{' '}
            <code>screening-audio</code> storage bucket to activate browser voice screening.
          </p>
        </div>
      </div>
    )
  }

  const selectedEval = selectedItem?.latestEvaluation ?? null
  const selectedRank =
    selectedItem && !isJobCall(selectedItem) && selectedEval?.outcome === 'scored' && selectedEval.criterion_scores
      ? computeVoiceRank(selectedEval.criterion_scores, activeRole)
      : null

  const selectedIsJob = selectedItem !== null && isJobCall(selectedItem)
  const selectedAverage = selectedIsJob ? averageRating(selectedEval?.question_results) : null

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <AudioLines className="h-6 w-6 text-brand-600" />
            Voice Screening
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Native audio scoring with timestamped evidence. AI assists review — HR makes every stage move.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Role weight toggle (compute on read) */}
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            {(['bpo_sales', 'bpo_support'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setActiveRole(r)}
                className={cn(
                  'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                  activeRole === r
                    ? 'bg-brand-500 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {VOICE_ROLE_RUBRICS[r].shortLabel}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={evaluatePending}
            disabled={evalBusy || !evaluatorConfigured || pendingCount === 0}
            className="btn-primary text-xs"
            title={
              !evaluatorConfigured
                ? `Missing env vars: ${evaluatorMissing.join(', ')}`
                : undefined
            }
          >
            {evalBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Evaluate pending ({pendingCount})
          </button>
        </div>
      </div>

      {/* Config / status notices */}
      {!evaluatorConfigured && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Gemini voice evaluator is not configured yet (missing{' '}
            <strong>{evaluatorMissing.join(', ')}</strong>). Candidates can still record & upload;
            add the keys in Vercel and click <strong>Evaluate pending</strong>.
          </span>
        </div>
      )}

      {evalMessage && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-xs text-brand-800">
          {evalMessage}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search candidate by name, email, or phone…"
          className="input max-w-xs"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="input max-w-[180px]"
          aria-label="Filter by screening status"
        >
          <option value="all">All statuses ({items.length})</option>
          <option value="evaluated">Evaluated</option>
          <option value="submitted">Pending evaluation</option>
          <option value="started">In progress</option>
          <option value="invited">Invited</option>
          <option value="failed">Eval failed</option>
          <option value="expired">Expired</option>
          <option value="withdrawn">Withdrawn</option>
        </select>
        <select
          value={scriptFilter}
          onChange={(e) => setScriptFilter(e.target.value)}
          className="input max-w-[200px]"
          aria-label="Filter by script"
        >
          <option value="all">All scripts</option>
          {BUILT_IN_CALLS.map((b) => <option key={b.id} value={b.id}>{b.en}</option>)}
          {usedScripts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {modelId && (
          <span className="text-xs text-slate-400 ml-auto">
            Model: <code className="font-mono text-slate-600">{modelId}</code>
          </span>
        )}
      </div>

      {/* Main split layout: Ranking table + Detail Review panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Ranked Sessions List */}
        <div className="xl:col-span-5 card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="text-left px-4 py-3 font-semibold">Candidate</th>
                <th className="text-right px-3 py-3 font-semibold">Voice</th>
                <th className="text-right px-3 py-3 font-semibold">CV</th>
                <th className="text-right px-4 py-3 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rankedItems.map(({ item, computed, average }) => {
                const isSelected = item.session.id === selectedSessionId
                const badge = STATUS_BADGE[item.session.status] ?? STATUS_BADGE.invited
                const flagCount = item.latestEvaluation?.integrity_flags?.length ?? 0
                const cvSide = item.cvScoreSideBySide && !isJobCall(item)
                  ? activeRole === 'bpo_sales'
                    ? item.cvScoreSideBySide.sales
                    : item.cvScoreSideBySide.support
                  : null

                return (
                  <tr
                    key={item.session.id}
                    onClick={() => selectSession(item)}
                    className={cn(
                      'cursor-pointer transition-colors',
                      isSelected ? 'bg-brand-50/70' : 'hover:bg-slate-50'
                    )}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="h-8 w-8 rounded-full bg-brand-100 text-brand-700 text-xs font-bold flex items-center justify-center shrink-0">
                          {initials(item.candidate.first_name, item.candidate.last_name)}
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">
                            {item.candidate.first_name} {item.candidate.last_name}
                          </p>
                          <div className="flex items-center gap-1.5 text-xs text-slate-400">
                            <span>{callName(item)}</span>
                            <span>·</span>
                            <span>{isPhoneCall(item) ? 'Phone call' : `${item.answers.length}/7 clips`}</span>
                            {flagCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-amber-600 font-medium">
                                <Flag className="h-3 w-3" /> {flagCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right">
                      {computed ? (
                        <div>
                          <span className="font-bold text-slate-900">
                            {computed.weightedScore.toFixed(0)}
                          </span>
                          <div>
                            <span
                              className={cn(
                                'badge text-[10px] px-1.5 py-0',
                                VOICE_FIT_BUCKET_META[computed.bucket].badgeClass
                              )}
                            >
                              {VOICE_FIT_BUCKET_META[computed.bucket].label}
                            </span>
                          </div>
                        </div>
                      ) : average !== null ? (
                        <div>
                          <span className="font-bold text-slate-900">{average.toFixed(1)}</span>
                          <p className="text-[10px] text-slate-500">of 4</p>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right text-xs text-slate-600">
                      {cvSide !== null ? (
                        <span className="font-medium">{cvSide.toFixed(0)}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={cn('badge', badge.cls)}>{badge.label}</span>
                      {item.session.hr_rating !== null && (
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          HR: {item.session.hr_rating}
                        </p>
                      )}
                    </td>
                  </tr>
                )
              })}

              {rankedItems.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-12 text-center text-slate-400">
                    No voice screenings yet. Invite a candidate from{' '}
                    <Link href="/candidates" className="text-brand-600 underline">
                      Candidates
                    </Link>
                    .
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Right: Detailed HR Review Panel */}
        <div className="xl:col-span-7 space-y-5">
          {!selectedItem ? (
            <div className="card p-10 text-center text-sm text-slate-400">
              Select a candidate on the left to listen, inspect scores & evidence, and save your HR rating.
            </div>
          ) : (
            <>
              {/* Candidate header + stage move + side-by-side CV & Voice scores */}
              <div className="card p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold text-slate-900">
                        {selectedItem.candidate.first_name} {selectedItem.candidate.last_name}
                      </h2>
                      <Link
                        href={`/candidates/${selectedItem.candidate.id}`}
                        className="text-xs text-brand-600 inline-flex items-center gap-1 hover:underline"
                      >
                        Profile <ExternalLink className="h-3 w-3" />
                      </Link>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {isPhoneCall(selectedItem)
                        ? `AI phone call · ${callName(selectedItem)} ·`
                        : `Set: ${selectedItem.session.question_set_version} · Invited`}{' '}
                      {formatRelative(selectedItem.session.created_at)}
                      {selectedItem.evaluationRunCount > 1
                        ? ` · ${selectedItem.evaluationRunCount} eval runs stored`
                        : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Move candidate pipeline stage"
                      value={selectedItem.candidate.stage_id ?? ''}
                      disabled={movingStageId === selectedItem.candidate.id}
                      onChange={(e) =>
                        void handleMoveStage(selectedItem.candidate.id, e.target.value)
                      }
                      className="input w-auto text-xs"
                    >
                      {!selectedItem.candidate.stage_id && (
                        <option value="" disabled>No stage yet</option>
                      )}
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void rerunSingleSession(selectedItem.session.id)}
                      disabled={evalBusy || !evaluatorConfigured || selectedItem.answers.length === 0}
                      className="btn-ghost border border-slate-200 text-xs"
                      title="Appends a new evaluation row without overwriting prior runs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Re-run
                    </button>
                  </div>
                </div>

                <WithdrawScreeningButton
                  key={selectedItem.session.id}
                  sessionId={selectedItem.session.id}
                  withdrawn={selectedItem.session.status === 'withdrawn'}
                  deletionPending={
                    selectedItem.session.status === 'withdrawn' &&
                    !selectedItem.session.audio_purged_at
                  }
                  onWithdrawn={handleWithdrawn}
                />

                {/* Score summary strip: Voice vs CV side-by-side (never added together) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                  {selectedIsJob ? (
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">Average of answers</p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">
                      {selectedAverage !== null ? `${selectedAverage.toFixed(1)} / 4` : '—'}
                    </p>
                  </div>
                  ) : (
                  <>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">
                      Voice ({VOICE_ROLE_RUBRICS[activeRole].shortLabel})
                    </p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">
                      {selectedRank ? `${selectedRank.weightedScore.toFixed(1)} / 100` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">
                      CV Score (Side-by-Side)
                    </p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">
                      {selectedItem.cvScoreSideBySide
                        ? `${(activeRole === 'bpo_sales'
                            ? selectedItem.cvScoreSideBySide.sales
                            : selectedItem.cvScoreSideBySide.support
                          ).toFixed(1)} / 100`
                        : 'No CV score'}
                    </p>
                  </div>
                  </>
                  )}
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">
                      HR Rating
                    </p>
                    <p className="text-xl font-bold text-brand-700 mt-0.5">
                      {selectedItem.session.hr_rating !== null
                        ? `${selectedItem.session.hr_rating} / 100`
                        : 'Unrated'}
                    </p>
                  </div>
                  {!(selectedIsJob && !selectedItem.script?.english_matters) && (
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">
                      Speaking Rate
                    </p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">
                      {selectedEval?.measured_metrics?.avg_words_per_minute
                        ? `${selectedEval.measured_metrics.avg_words_per_minute} wpm`
                        : '—'}
                    </p>
                  </div>
                  )}
                </div>
              </div>

              {/* Sticky Audio Player + Task Clips */}
              <div className="card p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
                    <Volume2 className="h-4 w-4 text-brand-600" />
                    Audio Recordings
                    {!isPhoneCall(selectedItem) && ` (${selectedItem.answers.length} / 7)`}
                  </h3>
                  {activeAudio && (
                    <span className="badge bg-brand-50 text-brand-700">
                      Playing: {activeAudio.label}
                    </span>
                  )}
                </div>

                {activeAudio && (
                  <audio
                    ref={audioElRef}
                    controls
                    src={activeAudio.url}
                    className="w-full h-10"
                  />
                )}

                <div className="flex flex-wrap gap-2">
                  {selectedItem.answers.map((ans) => (
                    <button
                      key={ans.id}
                      type="button"
                      onClick={() => void playTaskAtTimestamp(selectedItem.answers, ans.task_key)}
                      disabled={loadingAudioId === ans.id}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                        activeAudio?.answerId === ans.id
                          ? 'border-brand-500 bg-brand-50 text-brand-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      )}
                    >
                      {loadingAudioId === ans.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      <span>{ans.task_key}</span>
                      <span className="text-slate-400">
                        {formatSecondsToMmss(Number(ans.duration_seconds))}
                      </span>
                    </button>
                  ))}
                  {selectedItem.answers.length === 0 && (
                    <p className="text-xs text-slate-400">No answers uploaded yet.</p>
                  )}
                </div>
              </div>

              {/* Evaluation Error notice if latest failed */}
              {selectedEval && selectedEval.outcome !== 'scored' && (
                <div className="card p-4 border-red-200 bg-red-50 text-sm text-red-800">
                  <strong>Last evaluation ({selectedEval.outcome}):</strong> {selectedEval.error_text}
                </div>
              )}

              {/* Integrity Flags (never auto-reject) */}
              {selectedEval?.integrity_flags && selectedEval.integrity_flags.length > 0 && (
                <div className="card p-5 border-amber-200 bg-amber-50/50 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-amber-900 text-sm flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4" />
                      Integrity & Audio Flags ({selectedEval.integrity_flags.length})
                    </h3>
                    <span className="text-[11px] text-amber-700">
                      For HR review only — never auto-rejects
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {selectedEval.integrity_flags.map((flag, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg bg-white border border-amber-200 px-3 py-2 text-xs flex items-start justify-between gap-2"
                      >
                        <div>
                          <span className="font-semibold text-slate-900">{flag.flag_type}</span>
                          {flag.task_key && (
                            <span className="ml-1.5 text-slate-500">({flag.task_key})</span>
                          )}
                          <p className="text-slate-600 mt-0.5">{flag.detail}</p>
                        </div>
                        <span className="badge bg-slate-100 text-slate-600 shrink-0">
                          {flag.source}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 8 Criteria Scores + Clickable Timestamp Evidence */}
              {selectedIsJob && selectedEval?.outcome === 'scored' && (
                <div className="card p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-slate-900 text-sm">Questions and answers</h3>
                    <span className="text-xs text-slate-400">
                      {selectedEval.model_id} · {formatDate(selectedEval.created_at)}
                    </span>
                  </div>
                  {selectedEval.summary && (
                    <p className="text-sm text-slate-700 bg-slate-50 rounded-lg p-3">{selectedEval.summary}</p>
                  )}
                  <QuestionResults
                    results={selectedEval.question_results ?? []}
                    questions={selectedItem.script?.questions ?? []}
                    onPlay={(at) => void playTaskAtTimestamp(selectedItem.answers, 'phone_call', at)}
                  />
                  {selectedEval.criterion_scores && (
                    <p className="border-t border-slate-100 pt-3 text-sm text-slate-700">
                      <span className="font-medium">Spoken English, not part of the average:</span>{' '}
                      {VOICE_CRITERIA.filter((c) => selectedEval.criterion_scores?.[c.key] !== undefined)
                        .map((c) => `${c.shortLabel} ${selectedEval.criterion_scores?.[c.key]} of 100`)
                        .join(', ')}
                    </p>
                  )}
                </div>
              )}

              {!selectedIsJob && selectedEval?.outcome === 'scored' && selectedEval.criterion_scores && (
                <div className="card p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-slate-900 text-sm">
                      Criterion Scores & Timestamped Evidence
                    </h3>
                    <span className="text-xs text-slate-400">
                      {selectedEval.model_id} · {formatDate(selectedEval.created_at)}
                    </span>
                  </div>

                  {selectedEval.summary && (
                    <p className="text-sm text-slate-700 bg-slate-50 rounded-lg p-3">
                      {selectedEval.summary}
                    </p>
                  )}

                  <div className="space-y-3">
                    {VOICE_CRITERIA.map((c) => {
                      const score = selectedEval.criterion_scores?.[c.key] ?? 0
                      const conf = selectedEval.criterion_confidence?.[c.key] ?? 'medium'
                      const weightPct = Math.round(
                        VOICE_ROLE_RUBRICS[activeRole].weights[c.key] * 100
                      )
                      const quotes = (selectedEval.evidence ?? []).filter(
                        (e) => e.criterion_key === c.key
                      )

                      return (
                        <div key={c.key} className="rounded-xl border border-slate-100 p-3 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <span className="text-sm font-semibold text-slate-900">{c.label}</span>
                              <span className="ml-2 text-xs text-slate-400">
                                ({weightPct}% weight)
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className={cn('badge text-[10px]', CONF_BADGE[conf])}>
                                {conf} conf
                              </span>
                              <span className="text-sm font-bold tabular-nums text-slate-900">
                                {score}/100
                              </span>
                            </div>
                          </div>

                          <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={cn(
                                'h-full rounded-full',
                                score >= 72
                                  ? 'bg-emerald-500'
                                  : score >= 50
                                    ? 'bg-amber-400'
                                    : 'bg-red-400'
                              )}
                              style={{ width: `${Math.max(2, score)}%` }}
                            />
                          </div>

                          {quotes.map((ev, idx) => (
                            <div
                              key={idx}
                              className="flex items-start gap-2 text-xs text-slate-600 pt-1"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  void playTaskAtTimestamp(
                                    selectedItem.answers,
                                    ev.task_key,
                                    ev.timestamp_mmss
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded bg-brand-50 px-1.5 py-0.5 font-mono text-[11px] text-brand-700 hover:bg-brand-100 shrink-0"
                                title={`Play ${ev.task_key} starting at ${ev.timestamp_mmss}`}
                              >
                                <Play className="h-2.5 w-2.5" />
                                {ev.task_key} {ev.timestamp_mmss}
                              </button>
                              <span className="italic">“{ev.quote}”</span>
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Practical Facts (recorded, not scored) */}
              {selectedEval?.practical_facts && (
                <div className="card p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-slate-900 text-sm">
                      Practical Facts (Not Scored — Informational Only)
                    </h3>
                  </div>
                  <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm pt-1">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Night Shift</dt>
                      <dd className="font-semibold text-slate-900 capitalize mt-0.5">
                        {selectedEval.practical_facts.night_shift_available}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Start Date</dt>
                      <dd className="font-semibold text-slate-900 mt-0.5">
                        {selectedEval.practical_facts.start_date ?? '—'}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Salary Expectation</dt>
                      <dd className="font-semibold text-slate-900 mt-0.5">
                        {selectedEval.practical_facts.salary_expectation ?? '—'}
                      </dd>
                    </div>
                  </dl>
                  {selectedEval.practical_facts.notes && (
                    <p className="text-xs text-slate-500">{selectedEval.practical_facts.notes}</p>
                  )}
                </div>
              )}

              {/* Our Own Measured Numbers + Transcripts */}
              {selectedEval?.measured_metrics && (
                <div className="card p-5 space-y-3">
                  <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-slate-500" />
                    System-Measured Delivery Metrics (Non-LLM)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="border-b border-slate-100 text-slate-500">
                        <tr>
                          <th className="text-left py-2 pr-3">Task</th>
                          <th className="text-right py-2 px-2">Length</th>
                          <th className="text-right py-2 px-2">First Word</th>
                          <th className="text-right py-2 px-2">Silence</th>
                          <th className="text-right py-2 px-2">WPM</th>
                          <th className="text-left py-2 pl-2">Warnings</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {selectedEval.measured_metrics.per_answer.map((m) => (
                          <tr key={m.task_key}>
                            <td className="py-2 pr-3 font-medium text-slate-800">{m.task_key}</td>
                            <td className="py-2 px-2 text-right tabular-nums">
                              {m.duration_seconds}s
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums">
                              {m.time_to_first_word_ms !== null
                                ? `${(m.time_to_first_word_ms / 1000).toFixed(1)}s`
                                : '—'}
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums">
                              {m.silence_ratio !== null
                                ? `${Math.round(m.silence_ratio * 100)}%`
                                : '—'}
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums">
                              {m.words_per_minute ?? '—'}
                            </td>
                            <td className="py-2 pl-2 text-amber-700">
                              {m.audio_warnings.length > 0 ? m.audio_warnings.join(', ') : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Transcripts */}
              {selectedEval?.transcripts && Object.keys(selectedEval.transcripts).length > 0 && (
                <details className="card p-5">
                  <summary className="cursor-pointer font-semibold text-sm text-slate-900">
                    Full Transcripts ({Object.keys(selectedEval.transcripts).length} tasks)
                  </summary>
                  <div className="mt-3 space-y-3">
                    {Object.entries(selectedEval.transcripts).map(([key, text]) => (
                      <div key={key} className="border-l-2 border-slate-200 pl-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">{key}</p>
                        <p className="text-sm text-slate-700 mt-0.5 whitespace-pre-wrap">{text}</p>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* HR Own Rating & Calibration Notes */}
              <div className="card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-slate-900 text-sm">
                    HR Review & Calibration Rating
                  </h3>
                  {!selectedIsJob && <button
                    type="button"
                    onClick={() => setShowCalibrationInputs((v) => !v)}
                    className="text-xs text-brand-600 hover:underline"
                  >
                    {showCalibrationInputs
                      ? 'Hide per-criterion calibration'
                      : 'Score individual criteria (calibration)'}
                  </button>}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="label" htmlFor="hr-rating-input">
                      Overall HR Rating (0–100)
                    </label>
                    <input
                      id="hr-rating-input"
                      type="number"
                      min={0}
                      max={100}
                      value={hrRatingInput}
                      onChange={(e) => setHrRatingInput(e.target.value)}
                      placeholder="e.g. 78"
                      className="input"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label" htmlFor="hr-notes-input">
                      HR Notes
                    </label>
                    <textarea
                      id="hr-notes-input"
                      rows={2}
                      value={hrNotesInput}
                      onChange={(e) => setHrNotesInput(e.target.value)}
                      placeholder="Vocal impression, follow-up questions for live interview, calibration comments…"
                      className="input resize-none"
                    />
                  </div>
                </div>

                {showCalibrationInputs && !selectedIsJob && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100">
                    {VOICE_CRITERIA.map((c) => {
                      const val = hrCriterionDraft[c.key as VoiceCriterionKey]
                      const modelVal = selectedEval?.criterion_scores?.[c.key]
                      const delta =
                        typeof val === 'number' && typeof modelVal === 'number'
                          ? val - modelVal
                          : null
                      return (
                        <div key={c.key} className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-600 block">
                            {c.shortLabel}
                            {delta !== null && (
                              <span
                                className={cn(
                                  'ml-1',
                                  Math.abs(delta) <= 15 ? 'text-emerald-600' : 'text-amber-600'
                                )}
                              >
                                ({delta >= 0 ? `+${delta}` : delta})
                              </span>
                            )}
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={val ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value
                              setHrCriterionDraft((prev) => ({
                                ...prev,
                                [c.key]: raw === '' ? undefined : Number(raw),
                              }))
                            }}
                            placeholder={modelVal !== undefined ? `AI: ${modelVal}` : '0-100'}
                            className="input py-1 text-xs"
                          />
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between gap-3">
                  {reviewError ? (
                    <span role="alert" className="text-xs text-red-600">{reviewError}</span>
                  ) : reviewSavedNotice ? (
                    <span className="text-xs text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="h-3.5 w-3.5" /> {reviewSavedNotice}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">
                      Model never moves stages — use the stage selector above to advance or reject.
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void saveHrReview(selectedItem.session.id)}
                    disabled={savingReview || selectedItem.session.status === 'withdrawn'}
                    className="btn-primary text-xs"
                  >
                    {savingReview ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    Save HR Review
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
