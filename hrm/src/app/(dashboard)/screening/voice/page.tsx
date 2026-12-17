import { createClient } from '@/lib/supabase/server'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import VoiceScreeningBoard, { type VoiceBoardItem } from '@/components/VoiceScreeningBoard'
import type { PipelineStage } from '@/lib/supabase/types'
import type {
  CallEvaluationRow,
  ScreeningAnswerRow,
  ScreeningSessionRow,
} from '@/lib/screening/voiceTypes'

export const revalidate = 0

function computeCvWeightedSideBySide(scores: Record<string, number> | null): {
  sales: number
  support: number
} | null {
  if (!scores) return null
  const num = (k: string) => (typeof scores[k] === 'number' && Number.isFinite(scores[k]) ? scores[k] : 0)
  const sales =
    Math.round(
      (num('outbound_sales_signals') * 0.35 +
        num('english_communication_signals') * 0.25 +
        num('bpo_international_readiness') * 0.2 +
        num('customer_support_signals') * 0.1 +
        num('experience_and_stability') * 0.1) *
        10
    ) / 10
  const support =
    Math.round(
      (num('customer_support_signals') * 0.35 +
        num('english_communication_signals') * 0.25 +
        num('bpo_international_readiness') * 0.2 +
        num('outbound_sales_signals') * 0.1 +
        num('experience_and_stability') * 0.1) *
        10
    ) / 10
  return { sales, support }
}

export default async function VoiceScreeningPage() {
  const supabase = createClient()
  const config = getVoiceEvaluatorConfig()

  const [{ data: sessions, error: sessionsErr }, { data: stages }] = await Promise.all([
    supabase
      .from('screening_sessions')
      .select(
        'id, candidate_id, application_id, role_track, question_set_version, expires_at, status, consented_at, consent_version, invited_by, started_at, submitted_at, evaluated_at, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at, created_at, updated_at, candidates(id, first_name, last_name, email, phone, preferred_role, stage_id, stage:pipeline_stages(id, name, color))'
      )
      .order('created_at', { ascending: false })
      .limit(200),
    supabase.from('pipeline_stages').select('*').order('order_index'),
  ])

  const migrationMissing =
    Boolean(sessionsErr) &&
    (sessionsErr?.code === '42P01' || sessionsErr?.code === 'PGRST205')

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
            row.criterion_scores as Record<string, number> | null
          )
          if (computed) cvByCandidate.set(cid, computed)
        }
      }
    }
  }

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
      latestEvaluation: evList[0] ?? null,
      evaluationRunCount: evList.length,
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
