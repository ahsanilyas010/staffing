import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { recordCandidateOptOut } from '@/lib/outreach/optOut'
import { hashSessionToken } from '@/lib/screening/audioSniff'

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

// POST /api/opt-out/[token] — One-click candidate opt-out.
// Uses POST (not GET) so WhatsApp/email link-preview crawlers cannot accidentally
// unsubscribe a candidate when fetching page metadata.
export async function POST(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  if (!TOKEN_RE.test(params.token ?? '')) {
    return NextResponse.json({ error: 'Invalid opt-out link' }, { status: 404 })
  }

  const supabase = createServiceClient()
  const tokenHash = hashSessionToken(params.token)

  const { data: msg, error } = await supabase
    .from('outreach_messages')
    .select('id, company_id, candidate_id')
    .eq('opt_out_token_hash', tokenHash)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: 'Could not process opt-out right now' }, { status: 500 })
  }
  if (!msg) {
    return NextResponse.json({ error: 'This opt-out link is invalid or expired.' }, { status: 404 })
  }

  const saved = await recordCandidateOptOut(supabase, {
    companyId: msg.company_id as string,
    candidateId: msg.candidate_id as string,
    channel: 'all',
    reason: 'Candidate clicked one-click opt-out link',
    source: 'opt_out_link',
  })

  if (!saved.ok) {
    return NextResponse.json({ error: saved.error ?? 'Could not save opt-out' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
