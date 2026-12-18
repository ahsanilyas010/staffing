import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { SCREENING_AUDIO_BUCKET } from '@/lib/screening/audioSniff'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import {
  buildCandidateFacingTasks,
  CONSENT_COPY,
  getQuestionSet,
  PRACTICE_TASK,
  type VoiceTaskKey,
} from '@/lib/screening/voiceQuestions'

export async function GET(
  _request: NextRequest,
  { params }: { params: { token: string } }
) {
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

  // Mint short-lived signed URLs for the required pre-recorded prompt clips.
  const signedClipUrls: Partial<Record<VoiceTaskKey, string | null>> = {}
  for (const task of questionSet.tasks) {
    if (!task.audioClip) continue
    const { data: signed } = await supabase.storage
      .from(SCREENING_AUDIO_BUCKET)
      .createSignedUrl(task.audioClip.storagePath, 600)
    signedClipUrls[task.key] = signed?.signedUrl ?? null
  }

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
    tasks: buildCandidateFacingTasks(questionSet, signedClipUrls),
    completedTaskKeys: (uploadedAnswers ?? []).map((a) => a.task_key as VoiceTaskKey),
  })
}
