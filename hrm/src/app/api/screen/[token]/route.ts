import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import {
  buildCandidateFacingTasks,
  CONSENT_COPY,
  getQuestionSet,
  PRACTICE_TASK,
  type VoiceTaskKey,
} from '@/lib/screening/voiceQuestions'

export async function GET(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  const supabase = createServiceClient()
  const loaded = await loadScreeningSessionByToken(supabase, params.token)
  if (!loaded.ok) return loaded.response
  const { session } = loaded

  const { data: uploadedAnswers } = await supabase
    .from('screening_answers')
    .select('task_key, duration_seconds, uploaded_at')
    .eq('session_id', session.id)
    .order('uploaded_at', { ascending: true })

  const questionSet = getQuestionSet(session.question_set_version)

  return NextResponse.json({
    session: {
      status: session.status,
      roleTrack: session.role_track,
      questionSetVersion: session.question_set_version,
      consentedAt: session.consented_at,
      expiresAt: session.expires_at,
      submittedAt: session.submitted_at,
      firstName: session.firstName,
    },
    consent: CONSENT_COPY,
    practiceTask: PRACTICE_TASK,
    tasks: buildCandidateFacingTasks(questionSet),
    completedTaskKeys: (uploadedAnswers ?? []).map((a) => a.task_key as VoiceTaskKey),
  })
}
