import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { findCandidateIdsByPhone } from '@/lib/candidatesByPhone'
import { isStopKeyword, recordCandidateOptOut } from '@/lib/outreach/optOut'
import { readVerifiedTwilioForm } from '@/lib/providers/twilioWebhook'

// Twilio posts application/x-www-form-urlencoded for inbound SMS.
// Note: Pakistani mobile carriers rarely route STOP replies back to international
// Twilio senders, so every outbound message also carries a one-click /opt-out/<token> link.
export async function POST(request: NextRequest) {
  const form = await readVerifiedTwilioForm(request)
  if (!form) return new NextResponse('Forbidden', { status: 403 })

  const from = (form.From ?? '').replace('whatsapp:', '')
  const body = (form.Body ?? '').trim()

  if (isStopKeyword(body)) {
    const supabase = createServiceClient()
    const ids = await findCandidateIdsByPhone(supabase, from)
    for (const candidateId of ids) {
      await recordCandidateOptOut(supabase, {
        candidateId,
        channel: 'all',
        reason: `Inbound SMS keyword: ${body.toUpperCase()}`,
        source: 'candidate_stop',
      })
    }
  }

  return new NextResponse('<Response></Response>', {
    status: 200,
    headers: { 'Content-Type': 'text/xml' },
  })
}
