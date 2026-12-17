import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { hashSessionToken, SCREENING_AUDIO_BUCKET } from '@/lib/screening/audioSniff'
import {
  buildCandidateFacingTasks,
  CONSENT_COPY,
  getQuestionSet,
  PRACTICE_TASK,
  type VoiceTaskKey,
} from '@/lib/screening/voiceQuestions'

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

export async function GET(
  _request: NextRequest,
  { params }: { params: { token: string } }
) {
  if (!TOKEN_RE.test(params.token ?? '')) {
    return NextResponse.json({ error: 'Invalid screening link' }, { status: 404 })
  }

  const supabase = createServiceClient()
  const tokenHash = hashSessionToken(params.token)

  const { data: session, error } = await supabase
    .from('screening_sessions')
    .select(
      'id, role_track, question_set_version, expires_at, status, consented_at, consent_version, submitted_at, candidates(first_name)'
    )
    .eq('token_hash', tokenHash)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: 'Could not load screening session' }, { status: 500 })
  }
  if (!session) {
    return NextResponse.json({ error: 'This screening link is invalid or was removed.' }, { status: 404 })
  }

  const isExpired = new Date(session.expires_at).getTime() < Date.now()
  if (session.status === 'withdrawn') {
    return NextResponse.json(
      { error: 'This voice screening invitation has been withdrawn.', status: 'withdrawn' },
      { status: 410 }
    )
  }

  if (isExpired && (session.status === 'invited' || session.status === 'started')) {
    await supabase
      .from('screening_sessions')
      .update({ status: 'expired' })
      .eq('id', session.id)
    return NextResponse.json(
      { error: 'This screening link has expired. Please ask HR for a fresh link.', status: 'expired' },
      { status: 410 }
    )
  }

  if (session.status === 'expired') {
    return NextResponse.json(
      { error: 'This screening link has expired. Please ask HR for a fresh link.', status: 'expired' },
      { status: 410 }
    )
  }

  const { data: uploadedAnswers } = await supabase
    .from('screening_answers')
    .select('task_key, duration_seconds, uploaded_at')
    .eq('session_id', session.id)
    .order('uploaded_at', { ascending: true })

  const questionSet = getQuestionSet(session.question_set_version)

  // Check if studio/HR prompt audio clips exist in the private bucket;
  // if found, mint short-lived signed URLs for one-time playback.
  const signedClipUrls: Partial<Record<VoiceTaskKey, string | null>> = {}
  for (const task of questionSet.tasks) {
    if (!task.audioClip) continue
    const { data: signed } = await supabase.storage
      .from(SCREENING_AUDIO_BUCKET)
      .createSignedUrl(task.audioClip.storagePath, 600)
    signedClipUrls[task.key] = signed?.signedUrl ?? null
  }

  const candidateObj = Array.isArray(session.candidates)
    ? session.candidates[0]
    : (session.candidates as { first_name?: string } | null)

  return NextResponse.json({
    session: {
      status: session.status,
      roleTrack: session.role_track,
      questionSetVersion: session.question_set_version,
      consentedAt: session.consented_at,
      expiresAt: session.expires_at,
      submittedAt: session.submitted_at,
      firstName: candidateObj?.first_name ?? 'Candidate',
    },
    consent: CONSENT_COPY,
    practiceTask: PRACTICE_TASK,
    tasks: buildCandidateFacingTasks(questionSet, signedClipUrls),
    completedTaskKeys: (uploadedAnswers ?? []).map((a) => a.task_key as VoiceTaskKey),
  })
}
