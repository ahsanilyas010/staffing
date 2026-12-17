import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { CONSENT_VERSION } from '@/lib/screening/voiceQuestions'

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

export async function POST(
  request: NextRequest,
  { params }: { params: { token: string } }
) {
  if (!TOKEN_RE.test(params.token ?? '')) {
    return NextResponse.json({ error: 'Invalid screening link' }, { status: 404 })
  }

  const body = await request.json().catch(() => null)
  if (body?.accepted !== true) {
    return NextResponse.json({ error: 'Consent must be accepted before starting.' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const tokenHash = hashSessionToken(params.token)

  const { data: session } = await supabase
    .from('screening_sessions')
    .select('id, status, expires_at, consented_at, started_at')
    .eq('token_hash', tokenHash)
    .maybeSingle()

  if (!session) {
    return NextResponse.json({ error: 'Screening link not found' }, { status: 404 })
  }

  if (session.status === 'withdrawn' || session.status === 'expired') {
    return NextResponse.json({ error: 'This screening link is no longer active.' }, { status: 410 })
  }

  if (new Date(session.expires_at).getTime() < Date.now()) {
    await supabase.from('screening_sessions').update({ status: 'expired' }).eq('id', session.id)
    return NextResponse.json({ error: 'This screening link has expired.' }, { status: 410 })
  }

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

  if (updateErr) {
    return NextResponse.json({ error: 'Could not record consent. Please try again.' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, consentedAt: session.consented_at ?? now })
}
