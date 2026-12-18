import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { appUrl } from '@/lib/appUrl'
import { findCandidateIdsByPhone } from '@/lib/candidatesByPhone'
import { isStopKeyword, recordCandidateOptOut } from '@/lib/outreach/optOut'
import { readVerifiedTwilioForm } from '@/lib/providers/twilioWebhook'

// Twilio posts application/x-www-form-urlencoded for inbound WhatsApp messages.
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
        reason: `Inbound WhatsApp keyword: ${body.toUpperCase()}`,
        source: 'candidate_stop',
      })
    }

    return new NextResponse('<Response></Response>', {
      status: 200,
      headers: { 'Content-Type': 'text/xml' },
    })
  }

  const replyText = `Thanks for reaching out to Assorted Staffing! Browse open roles and apply here: ${appUrl('/apply')}`
  const twiml = `<Response><Message>${replyText}</Message></Response>`

  return new NextResponse(twiml, {
    status: 200,
    headers: { 'Content-Type': 'text/xml' },
  })
}
