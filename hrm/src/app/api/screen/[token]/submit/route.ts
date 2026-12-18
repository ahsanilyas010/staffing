import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { runVoiceSessionEvaluation } from '@/lib/screening/voiceSessionServer'

export const maxDuration = 300

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

export async function POST(
  _request: NextRequest,
  { params }: { params: { token: string } }
) {
  if (!TOKEN_RE.test(params.token ?? '')) {
    return NextResponse.json({ error: 'Invalid screening link' }, { status: 404 })
  }

  const supabase = createServiceClient()
  const tokenHash = hashSessionToken(params.token)

  const { data: session } = await supabase
    .from('screening_sessions')
    .select('id, status, expires_at, consented_at')
    .eq('token_hash', tokenHash)
    .maybeSingle()

  if (!session) {
    return NextResponse.json({ error: 'Screening link not found' }, { status: 404 })
  }

  if (session.status === 'submitted' || session.status === 'evaluated') {
    return NextResponse.json({ ok: true, status: session.status })
  }

  if (session.status === 'withdrawn' || session.status === 'expired' || new Date(session.expires_at).getTime() < Date.now()) {
    return NextResponse.json({ error: 'This screening link is no longer active.' }, { status: 410 })
  }

  if (!session.consented_at) {
    return NextResponse.json({ error: 'Consent is required before submitting.' }, { status: 403 })
  }

  const { count: answerCount } = await supabase
    .from('screening_answers')
    .select('id', { count: 'exact', head: true })
    .eq('session_id', session.id)

  if (!answerCount || answerCount === 0) {
    return NextResponse.json(
      { error: 'Please record at least one answer before submitting.' },
      { status: 400 }
    )
  }

  const now = new Date().toISOString()
  const { error: submitErr } = await supabase
    .from('screening_sessions')
    .update({ status: 'submitted', submitted_at: now })
    .eq('id', session.id)

  if (submitErr) {
    return NextResponse.json({ error: 'Could not mark session submitted.' }, { status: 500 })
  }

  // Trigger Gemini native-audio evaluation immediately when configured.
  // If unconfigured or an error occurs, the session stays cleanly in `submitted`
  // so HR can evaluate it via the "Evaluate pending" button; candidate always
  // sees a clean completion confirmation.
  const config = getVoiceEvaluatorConfig()
  let evaluated = false
  if (config.configured) {
    const res = await runVoiceSessionEvaluation(supabase, {
      sessionId: session.id,
      evaluatedBy: null,
    })
    evaluated = res.outcome === 'scored'
  }

  return NextResponse.json({
    ok: true,
    status: evaluated ? 'evaluated' : 'submitted',
    submittedAt: now,
  })
}
