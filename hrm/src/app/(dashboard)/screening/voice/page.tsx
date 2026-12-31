import { createClient } from '@/lib/supabase/server'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import { computeBestRoleRank, type CvCriterionScores } from '@/lib/screening/rubrics'
import { loadUsedScripts } from '@/lib/calls/callScriptServer'
import VoiceScreeningBoard, { type VoiceBoardItem } from '@/components/VoiceScreeningBoard'
import LoadError from '@/components/LoadError'
import type { PipelineStage } from '@/lib/supabase/types'
import type {
  CallEvaluationRow,
  ScreeningAnswerRow,
  ScreeningSessionRow,
} from '@/lib/screening/voiceTypes'

export const revalidate = 0

function computeCvWeightedSideBySide(scores: CvCriterionScores | null): {
  sales: number
  support: number
} | null {
  if (!scores) return null
  const rank = computeBestRoleRank(scores)
  return {
    sales: rank.sales.weightedScore,
    support: rank.support.weightedScore,
  }
}

export default async function VoiceScreeningPage() {
  const supabase = createClient()
  const config = getVoiceEvaluatorConfig()

  const [{ data: sessions, error: sessionsErr }, { data: stages }] = await Promise.all([
    supabase
      .from('screening_sessions')
      .select(
        'id, candidate_id, application_id, role_track, question_set_version, expires_at, status, consented_at, consent_version, invited_by, started_at, submitted_at, evaluated_at, audio_purged_at, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at, created_at, updated_at, candidates(id, first_name, last_name, email, phone, preferred_role, stage_id, stage:pipeline_stages(id, name, color))'
      )
      .order('created_at', { ascending: false })
      .limit(200),
    supabase.from('pipeline_stages').select('*').order('order_index'),
  ])

  const migrationMissing =
    Boolean(sessionsErr) &&
    (sessionsErr?.code === '42P01' || sessionsErr?.code === 'PGRST205')

  if (!migrationMissing && !sessions) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Voice Screening</h1>
        <LoadError what="the voice screenings" />
      </div>
    )
  }

  if (migrationMissing || !sessions) {
    return (
      <VoiceScreeningBoard
        items={[]}
        stages={(stages ?? []) as PipelineStage[]}
        evaluatorConfigured={config.configured}
        evaluatorMissing={config.missing}
        modelId={config.modelId}
        migrationMissing={migrationMissing}
      />
    )
  }

  const sessionIds = sessions.map((s) => s.id as string)
  const candidateIds = Array.from(new Set(sessions.map((s) => s.candidate_id as string)))

  const [{ data: allAnswers }, { data: allEvals }] =
    sessionIds.length > 0
      ? await Promise.all([
          supabase
            .from('screening_answers')
            .select(
              'id, session_id, task_key, storage_path, mime_type, file_size_bytes, duration_seconds, file_hash, time_to_first_word_ms, silence_ratio, audio_warnings, uploaded_at'
            )
            .in('session_id', sessionIds)
            .order('uploaded_at', { ascending: true }),
          supabase
            .from('call_evaluations')
            .select('*')
            .in('session_id', sessionIds)
            .order('created_at', { ascending: false }),
        ])
      : [{ data: [] }, { data: [] }]

  // Defensively query Step 3's cv_evaluations for side-by-side display if 011 is applied.
  const cvByCandidate = new Map<string, { sales: number; support: number }>()
  if (candidateIds.length > 0) {
    const { data: cvEvals, error: cvErr } = await supabase
      .from('cv_evaluations')
      .select('candidate_id, criterion_scores, outcome, created_at')
      .in('candidate_id', candidateIds)
      .eq('outcome', 'scored')
      .order('created_at', { ascending: false })

    if (!cvErr && cvEvals) {
      for (const row of cvEvals) {
        const cid = row.candidate_id as string
        if (!cvByCandidate.has(cid)) {
          const computed = computeCvWeightedSideBySide(
            row.criterion_scores as CvCriterionScores | null
          )
          if (computed) cvByCandidate.set(cid, computed)
        }
      }
    }
  }

  const usedScripts = await loadUsedScripts(
    supabase,
    'screening_sessions',
    sessions.filter((s) => s.role_track === 'general').map((s) => s.id as string)
  )

  const answersBySession = new Map<string, ScreeningAnswerRow[]>()
  for (const ans of (allAnswers ?? []) as ScreeningAnswerRow[]) {
    const list = answersBySession.get(ans.session_id) ?? []
    list.push(ans)
    answersBySession.set(ans.session_id, list)
  }

  const evalsBySession = new Map<string, CallEvaluationRow[]>()
  for (const ev of (allEvals ?? []) as CallEvaluationRow[]) {
    const list = evalsBySession.get(ev.session_id) ?? []
    list.push(ev)
    evalsBySession.set(ev.session_id, list)
  }

  const items: VoiceBoardItem[] = []
  for (const raw of sessions) {
    const cand = Array.isArray(raw.candidates) ? raw.candidates[0] : raw.candidates
    if (!cand) continue
    const stageObj = Array.isArray(cand.stage) ? cand.stage[0] : cand.stage
    const evList = evalsBySession.get(raw.id) ?? []
    items.push({
      session: raw as unknown as ScreeningSessionRow,
      candidate: {
        id: cand.id,
        first_name: cand.first_name,
        last_name: cand.last_name,
        email: cand.email,
        phone: cand.phone,
        preferred_role: cand.preferred_role,
        stage_id: cand.stage_id,
        stage: stageObj
          ? { id: stageObj.id, name: stageObj.name, color: stageObj.color }
          : null,
      },
      answers: answersBySession.get(raw.id) ?? [],
      // A failed re-run must not hide the score from an earlier run.
      latestEvaluation: evList.find((e) => e.outcome === 'scored') ?? evList[0] ?? null,
      evaluationRunCount: evList.length,
      script: usedScripts[raw.id] ?? null,
      cvScoreSideBySide: cvByCandidate.get(cand.id) ?? null,
    })
  }

  return (
    <VoiceScreeningBoard
      items={items}
      stages={(stages ?? []) as PipelineStage[]}
      evaluatorConfigured={config.configured}
      evaluatorMissing={config.missing}
      modelId={config.modelId}
      migrationMissing={false}
    />
  )
}
