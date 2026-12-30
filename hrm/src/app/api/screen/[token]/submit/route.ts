import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import { runVoiceSessionEvaluation } from '@/lib/screening/voiceSessionServer'

export const maxDuration = 300

export async function POST(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  const supabase = createServiceClient()
  const loaded = await loadScreeningSessionByToken(supabase, params.token, {
    requireConsent: true,
  })
  if (!loaded.ok) return loaded.response
  const { session } = loaded

  if (session.status === 'submitted' || session.status === 'evaluated') {
    return NextResponse.json({ ok: true, status: session.status })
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

  // Atomic conditional flip: only the single request that transitions the row
  // from invited/started -> submitted goes on to invoke Gemini. Prevents two
  // quick taps on Submit from triggering duplicate paid evaluations.
  const now = new Date().toISOString()
  const { data: flipped, error: submitErr } = await supabase
    .from('screening_sessions')
    .update({ status: 'submitted', submitted_at: now })
    .eq('id', session.id)
    .in('status', ['invited', 'started'])
    .select('id')

  if (submitErr) {
    return NextResponse.json({ error: 'Could not mark session submitted.' }, { status: 500 })
  }

  if (!flipped || flipped.length === 0) {
    return NextResponse.json({ ok: true, status: 'submitted', duplicate: true })
  }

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
