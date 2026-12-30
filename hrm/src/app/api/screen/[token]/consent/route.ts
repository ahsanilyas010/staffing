import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import { CONSENT_VERSION } from '@/lib/screening/voiceQuestions'

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  const body = await request.json().catch(() => null)
  if (body?.accepted !== true) {
    return NextResponse.json({ error: 'Consent must be accepted before starting.' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const loaded = await loadScreeningSessionByToken(supabase, params.token)
  if (!loaded.ok) return loaded.response
  const { session } = loaded

  if (session.status === 'submitted' || session.status === 'evaluated') {
    return NextResponse.json({ ok: true, alreadySubmitted: true })
  }

  const now = new Date().toISOString()
  const { error: updateErr } = await supabase
    .from('screening_sessions')
    .update({
      status: 'started',
      consented_at: session.consented_at ?? now,
      consent_version: CONSENT_VERSION,
      started_at: session.started_at ?? now,
    })
    .eq('id', session.id)
    .in('status', ['invited', 'started'])

  if (updateErr) {
    return NextResponse.json({ error: 'Could not record consent. Please try again.' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, consentedAt: session.consented_at ?? now })
}
