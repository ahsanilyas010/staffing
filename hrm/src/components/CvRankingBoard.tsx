'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  FileWarning,
  Play,
  RefreshCw,
  Search,
  Square,
  Users,
  X,
} from 'lucide-react'
import { cn, formatDate, initials } from '@/lib/utils'
import {
  CV_CRITERIA,
  CV_CRITERIA_VERSION,
  FIT_BUCKET_META,
  ROLE_RUBRICS,
  computeBestRoleRank,
  type BpoRoleId,
  type FitBucket,
} from '@/lib/screening/rubrics'
import {
  csvEscapeCell,
  findDuplicateCandidates,
  safeExternalHttpUrl,
} from '@/lib/screening/textUtils'
import type { CvEvaluationRow, ScreeningCandidateRow } from '@/lib/screening/types'

type RoleView = 'best' | BpoRoleId
type LaneTab = 'ranked' | 'no_cv' | 'issues'
type BucketFilter = 'strong_and_possible' | 'all' | FitBucket | 'unscored'
type NoCvFilter = 'all' | 'bpo_keywords' | 'islamabad_rwp'

interface Props {
  candidates: ScreeningCandidateRow[]
  evaluations: CvEvaluationRow[]
  dncCandidateIds: string[]
  canWrite: boolean
  tableMissing: boolean
  evaluatorConfig: { configured: boolean; modelId: string | null; missing: string[] }
}

const BPO_KEYWORD_RE = /\b(bpo|sales|telesales|telemarketing|support|csr|call\s*cent|client\s*serv|customer|business\s*dev|any\s*suitable|open)\b/i
const ISB_RWP_RE = /\b(islamabad|rawalpindi|isb|rwp|bahria|dha|pwd|wah|taxila|chaklala)\b/i

function triggerCsvDownload(filename: string, rows: unknown[][]) {
  const csv = rows.map((r) => r.map(csvEscapeCell).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function CvRankingBoard({
  candidates,
  evaluations,
  dncCandidateIds,
  canWrite,
  tableMissing,
  evaluatorConfig,
}: Props) {
  const router = useRouter()

  const [lane, setLane] = useState<LaneTab>('ranked')
  const [roleView, setRoleView] = useState<RoleView>('best')
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>('strong_and_possible')
  const [noCvFilter, setNoCvFilter] = useState<NoCvFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null)

  // Batch execution state
  const [runningBatch, setRunningBatch] = useState(false)
  const [batchStatus, setBatchStatus] = useState<string | null>(null)
  const [batchError, setBatchError] = useState<string | null>(null)
  const stopRequested = useRef(false)

  // Per-candidate drawer actions
  const [rescoringId, setRescoringId] = useState<string | null>(null)
  const [openingPdf, setOpeningPdf] = useState(false)

  const dncSet = useMemo(() => new Set(dncCandidateIds), [dncCandidateIds])
  const duplicates = useMemo(() => findDuplicateCandidates(candidates), [candidates])

  // Group append-only evaluations by candidate (already ordered newest-first from server)
  const evalsByCandidate = useMemo(() => {
    const map = new Map<string, CvEvaluationRow[]>()
    for (const ev of evaluations) {
      const list = map.get(ev.candidate_id) ?? []
      list.push(ev)
      map.set(ev.candidate_id, list)
    }
    return map
  }, [evaluations])

  // Enrich candidates with live-computed scores (never stored stale)
  const enriched = useMemo(() => {
    return candidates.map((c) => {
      const history = evalsByCandidate.get(c.id) ?? []
      const latest = history[0] ?? null
      const latestMatchesFile = Boolean(latest && c.cv_file_path && latest.cv_file_path === c.cv_file_path)
      const activeEval = latestMatchesFile ? latest : null
      const scored = activeEval?.outcome === 'scored' && activeEval.criterion_scores ? activeEval : null
      const ranks = scored?.criterion_scores ? computeBestRoleRank(scored.criterion_scores) : null

      return {
        candidate: c,
        history,
        activeEval,
        scored,
        ranks,
        isDnc: dncSet.has(c.id),
        dup: duplicates.get(c.id) ?? null,
      }
    })
  }, [candidates, evalsByCandidate, dncSet, duplicates])

  const withCv = useMemo(() => enriched.filter((e) => Boolean(e.candidate.cv_file_path)), [enriched])
  const noCvLane = useMemo(() => enriched.filter((e) => !e.candidate.cv_file_path), [enriched])

  const issuesLane = useMemo(
    () =>
      withCv.filter(
        (e) => e.activeEval?.outcome === 'unreadable' || e.activeEval?.outcome === 'failed'
      ),
    [withCv]
  )

  const rankedLaneAll = useMemo(
    () =>
      withCv.filter(
        (e) => !e.activeEval || e.activeEval.outcome === 'scored'
      ),
    [withCv]
  )

  const stats = useMemo(() => {
    const scoredCount = withCv.filter((e) => e.scored).length
    const unscoredCount = withCv.filter((e) => !e.activeEval && !e.isDnc).length
    const unreadableCount = withCv.filter((e) => e.activeEval?.outcome === 'unreadable').length
    const failedCount = withCv.filter((e) => e.activeEval?.outcome === 'failed').length
    return {
      total: candidates.length,
      withCv: withCv.length,
      scored: scoredCount,
      unscored: unscoredCount,
      unreadable: unreadableCount,
      failed: failedCount,
      noCv: noCvLane.length,
      duplicates: duplicates.size,
    }
  }, [candidates.length, withCv, noCvLane.length, duplicates.size])

  const getScoreForView = (ranks: ReturnType<typeof computeBestRoleRank> | null) => {
    if (!ranks) return null
    if (roleView === 'bpo_sales') {
      return { score: ranks.sales.weightedScore, bucket: ranks.sales.bucket, roleLabel: ROLE_RUBRICS.bpo_sales.shortLabel }
    }
    if (roleView === 'bpo_support') {
      return { score: ranks.support.weightedScore, bucket: ranks.support.bucket, roleLabel: ROLE_RUBRICS.bpo_support.shortLabel }
    }
    return {
      score: ranks.bestScore,
      bucket: ranks.bestBucket,
      roleLabel: ROLE_RUBRICS[ranks.bestRole].shortLabel,
    }
  }

  const filteredRanked = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rankedLaneAll
      .filter((item) => {
        const viewRank = getScoreForView(item.ranks)
        if (bucketFilter === 'strong_and_possible') {
          if (!viewRank) return false
          if (viewRank.bucket !== 'strong_fit' && viewRank.bucket !== 'possible_fit') return false
        } else if (bucketFilter === 'unscored') {
          if (viewRank) return false
        } else if (bucketFilter !== 'all') {
          if (!viewRank || viewRank.bucket !== bucketFilter) return false
        }

        if (!q) return true
        const hay = [
          item.candidate.first_name,
          item.candidate.last_name,
          item.candidate.email,
          item.candidate.preferred_role,
          item.candidate.country,
          item.scored?.parsed_summary,
          ...(item.scored?.extracted_signals?.detected_roles ?? []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(q)
      })
      .sort((a, b) => {
        const sa = getScoreForView(a.ranks)?.score ?? -1
        const sb = getScoreForView(b.ranks)?.score ?? -1
        if (sb !== sa) return sb - sa
        return new Date(b.candidate.created_at).getTime() - new Date(a.candidate.created_at).getTime()
      })
  }, [rankedLaneAll, roleView, bucketFilter, query])

  const filteredNoCv = useMemo(() => {
    const q = query.trim().toLowerCase()
    return noCvLane.filter((item) => {
      if (noCvFilter === 'bpo_keywords') {
        const roleText = `${item.candidate.preferred_role ?? ''} ${item.candidate.department ?? ''}`
        if (!BPO_KEYWORD_RE.test(roleText)) return false
      } else if (noCvFilter === 'islamabad_rwp') {
        if (!ISB_RWP_RE.test(item.candidate.country ?? '')) return false
      }
      if (!q) return true
      const hay = [
        item.candidate.first_name,
        item.candidate.last_name,
        item.candidate.email,
        item.candidate.preferred_role,
        item.candidate.country,
        item.candidate.source,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [noCvLane, noCvFilter, query])

  const selectedItem = useMemo(
    () => (selectedCandidateId ? enriched.find((e) => e.candidate.id === selectedCandidateId) ?? null : null),
    [enriched, selectedCandidateId]
  )

  async function runBatchLoop(mode: 'unscored' | 'retry_failed') {
    if (!canWrite || runningBatch) return
    stopRequested.current = false
    setRunningBatch(true)
    setBatchError(null)
    let totalDone = 0
    let totalScored = 0
    let totalUnreadable = 0
    let totalFailed = 0
    let stoppedNoProgress = false
    let prevRemaining: number | null = null
    const attemptedIds = new Set<string>()

    try {
      while (!stopRequested.current) {
        setBatchStatus(
          totalDone === 0
            ? 'Starting batch evaluation…'
            : `Processed ${totalDone} (${totalScored} scored, ${totalUnreadable} unreadable, ${totalFailed} failed)…`
        )
        const res = await fetch('/api/screening/cv-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            limit: 4,
            excludeCandidateIds: Array.from(attemptedIds),
          }),
        })
        const data = await res.json()
        if (!res.ok) {
          throw new Error(data.error ?? `Batch failed (${res.status})`)
        }
        for (const r of (data.results ?? []) as Array<{ candidate_id?: string }>) {
          if (r.candidate_id) attemptedIds.add(r.candidate_id)
        }
        const roundProcessed = data.processed ?? 0
        const roundScored = data.scored ?? 0
        const roundUnreadable = data.unreadable ?? 0
        const roundFailed = data.failed ?? 0

        totalDone += roundProcessed
        totalScored += roundScored
        totalUnreadable += roundUnreadable
        totalFailed += roundFailed
        router.refresh()

        const remaining = mode === 'unscored' ? data.remainingUnscored : data.remainingFailed
        if (!roundProcessed || remaining <= 0) break

        // Stop immediately in BOTH unscored and retry_failed modes when a round makes
        // zero progress (e.g. bad model ID, quota limit, or repeating error) so we never
        // burn paid calls or write dozens of failed rows across the whole pool.
        const madeProgress = roundScored + roundUnreadable > 0
        if (!madeProgress) {
          stoppedNoProgress = true
          break
        }
        if (prevRemaining !== null && remaining >= prevRemaining) {
          stoppedNoProgress = true
          break
        }
        prevRemaining = remaining
      }

      if (stoppedNoProgress) {
        setBatchError(
          `Stopped after ${totalDone} CV(s): the latest round made no progress (${totalFailed} failed). Check error details in the Unreadable / Failed lane before retrying.`
        )
        setBatchStatus(null)
      } else {
        setBatchStatus(
          stopRequested.current
            ? `Stopped after ${totalDone} CV(s) (${totalScored} scored, ${totalUnreadable} unreadable, ${totalFailed} failed).`
            : `Done: processed ${totalDone} CV(s) (${totalScored} scored, ${totalUnreadable} unreadable, ${totalFailed} failed).`
        )
      }
    } catch (err) {
      setBatchError((err as Error).message)
    } finally {
      setRunningBatch(false)
    }
  }

  async function rescoreSingle(candidateId: string) {
    if (!canWrite || rescoringId) return
    setRescoringId(candidateId)
    setBatchError(null)
    try {
      const res = await fetch('/api/screening/cv-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'rescore_ids', candidateIds: [candidateId], limit: 1 }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Re-score failed')
      router.refresh()
    } catch (err) {
      setBatchError((err as Error).message)
    } finally {
      setRescoringId(null)
    }
  }

  async function openOriginalCv(candidateId: string) {
    setOpeningPdf(true)
    try {
      const res = await fetch(`/api/screening/cv-url/${candidateId}`)
      const data = await res.json()
      if (!res.ok || !data.url) throw new Error(data.error ?? 'Could not open CV')
      window.open(data.url, '_blank', 'noopener,noreferrer')
    } catch (err) {
      setBatchError((err as Error).message)
    } finally {
      setOpeningPdf(false)
    }
  }

  function exportBlindCalibrationCsv() {
    const header = [
      'Candidate ID',
      'Name',
      'Preferred Role',
      'Experience',
      'City / Country',
      'CV File',
      'HR Blind Tier (Strong / Possible / Not Relevant)',
      'HR Notes',
    ]
    const rows = withCv.map(({ candidate: c }) => [
      c.id,
      `${c.first_name} ${c.last_name}`,
      c.preferred_role ?? '',
      c.experience_years ?? '',
      c.country ?? '',
      c.cv_file_name ?? c.cv_file_path ?? '',
      '',
      '',
    ])
    triggerCsvDownload('cv-blind-calibration.csv', [header, ...rows])
  }

  function exportRankedCsv() {
    const header = [
      'Candidate ID',
      'Name',
      'Email',
      'Preferred Role',
      'City / Country',
      'Sales Score',
      'Sales Bucket',
      'Support Score',
      'Support Bucket',
      'Best Role',
      'Duplicate Flag',
      'Summary',
    ]
    const rows = rankedLaneAll
      .filter((e) => e.ranks)
      .sort((a, b) => (b.ranks?.bestScore ?? 0) - (a.ranks?.bestScore ?? 0))
      .map(({ candidate: c, ranks, scored, dup }) => [
        c.id,
        `${c.first_name} ${c.last_name}`,
        c.email,
        c.preferred_role ?? '',
        c.country ?? '',
        ranks!.sales.weightedScore,
        ranks!.sales.bucket,
        ranks!.support.weightedScore,
        ranks!.support.bucket,
        ROLE_RUBRICS[ranks!.bestRole].shortLabel,
        dup ? dup.reasons.join('+') : '',
        scored?.parsed_summary ?? '',
      ])
    triggerCsvDownload(`cv-ranking-${CV_CRITERIA_VERSION}.csv`, [header, ...rows])
  }

  const activeRubric =
    roleView === 'bpo_sales'
      ? ROLE_RUBRICS.bpo_sales
      : roleView === 'bpo_support'
      ? ROLE_RUBRICS.bpo_support
      : null

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">CV Ranking — BPO Sales &amp; Support</h1>
          <p className="text-slate-500 text-sm mt-0.5">
            One paid-tier Gemini pass per CV ({CV_CRITERIA_VERSION}) · weighted scores computed live on read · scores never auto-change pipeline stages
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={exportBlindCalibrationCsv} className="btn-ghost text-xs">
            <Download className="h-3.5 w-3.5" /> Blind Calibration CSV
          </button>
          {stats.scored > 0 && (
            <button onClick={exportRankedCsv} className="btn-ghost text-xs">
              <Download className="h-3.5 w-3.5" /> Export Ranked CSV
            </button>
          )}
          {canWrite && !tableMissing && (
            runningBatch ? (
              <button
                onClick={() => {
                  stopRequested.current = true
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold px-3.5 py-2"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </button>
            ) : (
              <>
                {stats.failed > 0 && (
                  <button
                    onClick={() => runBatchLoop('retry_failed')}
                    disabled={!evaluatorConfig.configured}
                    className="btn-ghost text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Retry {stats.failed} failed
                  </button>
                )}
                <button
                  onClick={() => runBatchLoop('unscored')}
                  disabled={!evaluatorConfig.configured || stats.unscored === 0}
                  className="btn-primary text-xs"
                >
                  <Play className="h-3.5 w-3.5" />
                  {stats.unscored > 0
                    ? `Score ${stats.unscored} unscored CV${stats.unscored === 1 ? '' : 's'}`
                    : 'All CVs scored'}
                </button>
              </>
            )
          )}
        </div>
      </div>

      {/* Setup / Status Banners */}
      {tableMissing && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-semibold">Migration 011 required before scoring</p>
            <p className="text-xs text-amber-800 mt-0.5">
              Run <code className="font-mono">hrm/supabase/migrations/011_cv_evaluations.sql</code> in Supabase SQL Editor (depends only on 001–007). You can still browse your {stats.withCv} CV files and {stats.noCv} No-CV profiles below.
            </p>
          </div>
        </div>
      )}

      {!evaluatorConfig.configured && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-semibold">Paid-tier Gemini configuration missing</p>
            <p className="text-xs text-amber-800 mt-0.5">
              Set <code className="font-mono">{evaluatorConfig.missing.join(', ')}</code> in <code className="font-mono">hrm/.env.local</code> (and Vercel) using a paid-tier Gemini API key and a pinned dated model ID before running CV scoring.
            </p>
          </div>
        </div>
      )}

      {batchStatus && (
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700 flex items-center justify-between">
          <span>{batchStatus}</span>
          {!runningBatch && (
            <button onClick={() => setBatchStatus(null)} className="text-slate-400 hover:text-slate-600">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {batchError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700 flex items-center justify-between">
          <span>{batchError}</span>
          <button onClick={() => setBatchError(null)} className="text-red-500 hover:text-red-700">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total candidates', value: stats.total },
          { label: 'With CV file', value: stats.withCv },
          { label: 'CVs scored', value: stats.scored },
          { label: 'Unscored CVs', value: stats.unscored },
          { label: 'No CV lane', value: stats.noCv },
          { label: 'Unreadable / Failed', value: stats.unreadable + stats.failed },
        ].map(({ label, value }) => (
          <div key={label} className="card px-4 py-3">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="text-2xl font-bold text-slate-900 mt-0.5">{value}</p>
          </div>
        ))}
      </div>

      {/* Lane Tabs */}
      <div className="flex items-center justify-between gap-4 flex-wrap border-b border-slate-200">
        <div className="flex gap-1">
          {(
            [
              { id: 'ranked', label: `Ranked CVs (${rankedLaneAll.length})`, icon: FileText },
              { id: 'no_cv', label: `No CV Lane (${noCvLane.length})`, icon: Users },
              { id: 'issues', label: `Unreadable / Failed (${issuesLane.length})`, icon: FileWarning },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setLane(id)}
              className={cn(
                'inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors',
                lane === id
                  ? 'border-brand-600 text-brand-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>

        <div className="relative mb-2">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, role, city…"
            className="input pl-9 py-1.5 text-sm w-64"
          />
        </div>
      </div>

      {/* LANE 1: RANKED CVs */}
      {lane === 'ranked' && (
        <div className="space-y-4">
          {/* Role Switcher + Bucket Filter */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-lg">
              {(
                [
                  { id: 'best', label: 'Best Fit (Sales / Support)' },
                  { id: 'bpo_sales', label: 'BPO Sales' },
                  { id: 'bpo_support', label: 'BPO Support' },
                ] as const
              ).map((r) => (
                <button
                  key={r.id}
                  onClick={() => setRoleView(r.id)}
                  className={cn(
                    'px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
                    roleView === r.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'strong_and_possible', label: 'Strong + Possible' },
                  { id: 'all', label: 'All with CV' },
                  { id: 'strong_fit', label: 'Strong Fit' },
                  { id: 'possible_fit', label: 'Possible Fit' },
                  { id: 'not_relevant', label: 'Not Relevant' },
                  { id: 'unscored', label: 'Unscored' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setBucketFilter(f.id)}
                  className={cn(
                    'px-2.5 py-1 rounded-full text-xs font-medium border transition-colors',
                    bucketFilter === f.id
                      ? 'bg-brand-50 border-brand-300 text-brand-700'
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Transparent Weights Strip */}
          <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200/80 rounded-lg px-3.5 py-2 flex items-center justify-between gap-4 flex-wrap">
            {activeRubric ? (
              <span>
                <strong className="text-slate-700">{activeRubric.label} weights:</strong>{' '}
                {CV_CRITERIA.map((c) => `${c.shortLabel} ${Math.round(activeRubric.weights[c.key] * 100)}%`).join(' · ')}
                {' · '}
                Cut-offs: Strong ≥ {activeRubric.thresholds.strongFitMin}, Possible ≥ {activeRubric.thresholds.possibleFitMin}
              </span>
            ) : (
              <span>
                <strong className="text-slate-700">Best Fit view:</strong> Shows the higher of each candidate’s live BPO Sales and BPO Support weighted scores (Strong ≥ 70, Possible ≥ 45).
              </span>
            )}
            {evaluatorConfig.modelId && (
              <span className="font-mono text-[11px] text-slate-400">Model: {evaluatorConfig.modelId}</span>
            )}
          </div>

          {/* Table */}
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-100 bg-slate-50">
                <tr>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Candidate</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Target / CV Role</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Score &amp; Fit</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Criteria (0–100)</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Location</th>
                  <th className="text-right px-4 py-3 font-semibold text-slate-600">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRanked.map((item) => {
                  const { candidate: c, scored, ranks, dup, isDnc, history } = item
                  const viewRank = getScoreForView(ranks)
                  const bucketMeta = viewRank ? FIT_BUCKET_META[viewRank.bucket] : null

                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                      onClick={() => setSelectedCandidateId(c.id)}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-8 w-8 rounded-full bg-brand-100 text-brand-700 text-xs font-bold flex items-center justify-center shrink-0">
                            {initials(c.first_name, c.last_name)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-medium text-slate-900">
                                {c.first_name} {c.last_name}
                              </span>
                              {dup && (
                                <span
                                  className="badge bg-amber-50 text-amber-700 text-[10px]"
                                  title={`Duplicate ${dup.reasons.join(' & ')} found`}
                                >
                                  Dup ({dup.reasons.join('/')})
                                </span>
                              )}
                              {isDnc && (
                                <span className="badge bg-red-50 text-red-700 text-[10px]">DNC</span>
                              )}
                            </div>
                            <p className="text-xs text-slate-400 truncate max-w-[220px]">{c.email}</p>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3 text-slate-600 max-w-[220px]">
                        <p className="truncate font-medium text-slate-800">{c.preferred_role ?? '—'}</p>
                        {scored?.extracted_signals?.detected_roles?.length ? (
                          <p className="text-xs text-slate-400 truncate">
                            CV: {scored.extracted_signals.detected_roles.slice(0, 2).join(', ')}
                          </p>
                        ) : (
                          <p className="text-xs text-slate-400">{c.experience_years ?? '—'}</p>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        {viewRank && bucketMeta ? (
                          <div className="flex items-center gap-2">
                            <span className="text-base font-bold text-slate-900">
                              {viewRank.score.toFixed(1)}
                            </span>
                            <div className="flex flex-col gap-0.5">
                              <span className={cn('badge text-[11px]', bucketMeta.badgeClass)}>
                                {bucketMeta.label}
                              </span>
                              <span className="text-[11px] text-slate-400">{viewRank.roleLabel}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="badge bg-slate-100 text-slate-500">Unscored</span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        {scored?.criterion_scores ? (
                          <div className="flex flex-wrap gap-1.5 text-[11px]">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                              Sales {Math.round(scored.criterion_scores.outbound_sales_signals)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                              Supp {Math.round(scored.criterion_scores.customer_support_signals)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                              Eng {Math.round(scored.criterion_scores.english_communication_signals)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                              BPO {Math.round(scored.criterion_scores.bpo_international_readiness)}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {scored?.extracted_signals?.city_mentioned ?? c.country ?? '—'}
                      </td>

                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <span className="text-xs font-medium text-brand-600 hover:underline">
                          {history.length > 1 ? `Evidence (${history.length} runs)` : 'Evidence →'}
                        </span>
                      </td>
                    </tr>
                  )
                })}

                {filteredRanked.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-400">
                      {stats.scored === 0 && bucketFilter === 'strong_and_possible'
                        ? 'No CVs scored yet — switch filter to "All with CV" or click "Score unscored CVs" above.'
                        : 'No candidates match this filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* LANE 2: NO CV LANE */}
      {lane === 'no_cv' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <strong className="text-slate-800">Separate lane for candidates without a CV file ({noCvLane.length}).</strong>{' '}
            These rows (mostly legacy spreadsheet imports) are intentionally kept out of the CV score ranking so they aren’t penalized against applicants who uploaded PDFs. Request a CV or invite BPO-relevant profiles directly to voice screening in Step 4.
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { id: 'all', label: `All (${noCvLane.length})` },
                { id: 'bpo_keywords', label: 'Mentions BPO / Sales / Support / Any' },
                { id: 'islamabad_rwp', label: 'Islamabad / Rawalpindi' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                onClick={() => setNoCvFilter(f.id)}
                className={cn(
                  'px-3 py-1 rounded-full text-xs font-medium border transition-colors',
                  noCvFilter === f.id
                    ? 'bg-brand-50 border-brand-300 text-brand-700'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                )}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-100 bg-slate-50">
                <tr>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Candidate</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Preferred Role</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Experience</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Location</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">LinkedIn</th>
                  <th className="text-left px-4 py-3 font-semibold text-slate-600">Applied</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredNoCv.map(({ candidate: c, dup, isDnc }) => {
                  const safeLinkedin = safeExternalHttpUrl(c.linkedin_url)
                  return (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <Link href={`/candidates/${c.id}`} className="group">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium text-slate-900 group-hover:text-brand-600">
                              {c.first_name} {c.last_name}
                            </span>
                            {dup && (
                              <span className="badge bg-amber-50 text-amber-700 text-[10px]">
                                Dup ({dup.reasons.join('/')})
                              </span>
                            )}
                            {isDnc && (
                              <span className="badge bg-red-50 text-red-700 text-[10px]">DNC</span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400">{c.email}</p>
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-700 max-w-[240px] truncate">
                        {c.preferred_role ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {c.experience_years ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {c.country ?? '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {safeLinkedin !== '#' ? (
                          <a
                            href={safeLinkedin}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"
                          >
                            Profile <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {formatDate(c.created_at)}
                      </td>
                    </tr>
                  )
                })}
                {filteredNoCv.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-400">
                      No candidates in this filter
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* LANE 3: UNREADABLE / FAILED */}
      {lane === 'issues' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-slate-600">Candidate</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-600">File</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-600">Outcome</th>
                <th className="text-left px-4 py-3 font-semibold text-slate-600">Reason</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {issuesLane.map(({ candidate: c, activeEval }) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <Link href={`/candidates/${c.id}`} className="font-medium text-slate-900 hover:text-brand-600">
                      {c.first_name} {c.last_name}
                    </Link>
                    <p className="text-xs text-slate-400">{c.preferred_role ?? '—'}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 max-w-[180px] truncate">
                    {c.cv_file_name ?? c.cv_file_path}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        'badge capitalize',
                        activeEval?.outcome === 'unreadable'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-red-50 text-red-700'
                      )}
                    >
                      {activeEval?.outcome}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 max-w-[320px]">
                    {activeEval?.error_text ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      onClick={() => openOriginalCv(c.id)}
                      className="text-xs text-slate-600 hover:text-brand-600"
                    >
                      Open CV
                    </button>
                    {canWrite && (
                      <button
                        onClick={() => rescoreSingle(c.id)}
                        disabled={rescoringId === c.id || !evaluatorConfig.configured}
                        className="text-xs font-medium text-brand-600 hover:underline disabled:opacity-50"
                      >
                        {rescoringId === c.id ? 'Retrying…' : 'Retry'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {issuesLane.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-slate-400">
                    No unreadable or failed CVs
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* EVIDENCE & SCORE BREAKDOWN DRAWER */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end"
          onClick={() => setSelectedCandidateId(null)}
        >
          <div
            className="w-full max-w-xl bg-white h-full overflow-y-auto shadow-2xl p-6 space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer header */}
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  {selectedItem.candidate.first_name} {selectedItem.candidate.last_name}
                </h2>
                <p className="text-sm text-slate-500">
                  {selectedItem.candidate.preferred_role ?? 'No stated role'} ·{' '}
                  {selectedItem.candidate.country ?? 'Location not listed'}
                </p>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <Link
                    href={`/candidates/${selectedItem.candidate.id}`}
                    className="btn-ghost text-xs py-1 px-2.5"
                  >
                    Full Profile <ExternalLink className="h-3 w-3" />
                  </Link>
                  {selectedItem.candidate.cv_file_path && (
                    <button
                      onClick={() => openOriginalCv(selectedItem.candidate.id)}
                      disabled={openingPdf}
                      className="btn-ghost text-xs py-1 px-2.5"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      {openingPdf ? 'Opening…' : 'Open Original CV'}
                    </button>
                  )}
                  {canWrite && selectedItem.candidate.cv_file_path && (
                    <button
                      onClick={() => rescoreSingle(selectedItem.candidate.id)}
                      disabled={rescoringId === selectedItem.candidate.id || !evaluatorConfig.configured}
                      className="btn-ghost text-xs py-1 px-2.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {rescoringId === selectedItem.candidate.id ? 'Re-scoring…' : 'Re-score (Drift Check)'}
                    </button>
                  )}
                </div>
              </div>
              <button
                onClick={() => setSelectedCandidateId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedItem.dup && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
                Possible duplicate candidate: shares <strong>{selectedItem.dup.reasons.join(' & ')}</strong> with{' '}
                {selectedItem.dup.siblingIds.length} other record(s). Review before inviting.
              </div>
            )}

            {selectedItem.scored && selectedItem.ranks ? (
              <>
                {/* Role Score Cards */}
                <div className="grid grid-cols-2 gap-3">
                  {([selectedItem.ranks.sales, selectedItem.ranks.support] as const).map((r) => {
                    const meta = FIT_BUCKET_META[r.bucket]
                    return (
                      <div key={r.roleId} className="rounded-xl border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">{ROLE_RUBRICS[r.roleId].label}</p>
                        <div className="flex items-baseline justify-between mt-1">
                          <span className="text-2xl font-bold text-slate-900">{r.weightedScore.toFixed(1)}</span>
                          <span className={cn('badge text-xs', meta.badgeClass)}>{meta.label}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Summary & Extracted Signals */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">CV Summary</h3>
                  <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 rounded-lg p-3">
                    {selectedItem.scored.parsed_summary}
                  </p>
                  {selectedItem.scored.extracted_signals && (
                    <div className="flex flex-wrap gap-1.5 pt-1 text-xs">
                      {selectedItem.scored.extracted_signals.has_bpo_experience && (
                        <span className="badge bg-indigo-50 text-indigo-700">BPO Exp</span>
                      )}
                      {selectedItem.scored.extracted_signals.has_sales_experience && (
                        <span className="badge bg-emerald-50 text-emerald-700">Sales Exp</span>
                      )}
                      {selectedItem.scored.extracted_signals.has_support_experience && (
                        <span className="badge bg-sky-50 text-sky-700">Support Exp</span>
                      )}
                      {selectedItem.scored.extracted_signals.has_international_exposure && (
                        <span className="badge bg-purple-50 text-purple-700">International Clients</span>
                      )}
                      {selectedItem.scored.extracted_signals.english_quality_note && (
                        <p className="w-full text-xs text-slate-500 mt-1">
                          <strong>English note:</strong> {selectedItem.scored.extracted_signals.english_quality_note}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Criterion Bars */}
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Raw Criterion Scores (0–100)
                  </h3>
                  {CV_CRITERIA.map((c) => {
                    const val = Math.round(selectedItem.scored!.criterion_scores![c.key] ?? 0)
                    return (
                      <div key={c.key}>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="font-medium text-slate-700">{c.label}</span>
                          <span className="font-semibold text-slate-900">{val}</span>
                        </div>
                        <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={cn(
                              'h-2 rounded-full',
                              val >= 70 ? 'bg-emerald-500' : val >= 45 ? 'bg-amber-500' : 'bg-slate-400'
                            )}
                            style={{ width: `${val}%` }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Evidence Quotes */}
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Evidence Quotes (Checked Against Extracted CV Text)
                  </h3>
                  {(selectedItem.scored.evidence_quotes ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">No evidence quotes returned.</p>
                  ) : (
                    (selectedItem.scored.evidence_quotes ?? []).map((q, idx) => {
                      const label = CV_CRITERIA.find((c) => c.key === q.criterion_key)?.shortLabel ?? q.criterion_key
                      return (
                        <div key={idx} className="rounded-lg border border-slate-200 p-3 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-slate-600">{label}</span>
                            {q.verified ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Verified
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700"
                                title="Quote did not match extracted CV text verbatim after normalization"
                              >
                                <AlertTriangle className="h-3.5 w-3.5" /> Unverified
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-700 italic">&ldquo;{q.quote}&rdquo;</p>
                        </div>
                      )
                    })
                  )}
                </div>

                {/* Append-Only Run History / Drift Comparison */}
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Evaluation Run History ({selectedItem.history.length})
                  </h3>
                  <div className="space-y-1.5">
                    {selectedItem.history.map((run) => {
                      const runRanks = run.criterion_scores ? computeBestRoleRank(run.criterion_scores) : null
                      return (
                        <div
                          key={run.id}
                          className="flex items-center justify-between text-xs bg-slate-50 rounded-lg px-3 py-2"
                        >
                          <div>
                            <span className="font-medium text-slate-800 capitalize">{run.outcome}</span>
                            <span className="text-slate-400 ml-2">{formatDate(run.created_at)}</span>
                            <p className="text-[11px] text-slate-400 font-mono">{run.model_id}</p>
                          </div>
                          {runRanks ? (
                            <div className="text-right">
                              <span className="font-semibold text-slate-800">
                                Sales {runRanks.sales.weightedScore.toFixed(1)} · Supp {runRanks.support.weightedScore.toFixed(1)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-amber-700 truncate max-w-[180px]">{run.error_text}</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 p-6 text-center space-y-3">
                <p className="text-sm text-slate-600">This candidate’s CV has not been scored yet.</p>
                {canWrite && selectedItem.candidate.cv_file_path && (
                  <button
                    onClick={() => rescoreSingle(selectedItem.candidate.id)}
                    disabled={rescoringId === selectedItem.candidate.id || !evaluatorConfig.configured}
                    className="btn-primary text-xs"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {rescoringId === selectedItem.candidate.id ? 'Scoring…' : 'Score This CV Now'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
