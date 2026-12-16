import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'
import { readVerifiedTwilioForm } from '@/lib/providers/twilioWebhook'
import { findCandidateIdsByPhone } from '@/lib/candidatesByPhone'

// Twilio posts application/x-www-form-urlencoded for inbound SMS
export async function POST(request: NextRequest) {
  // Only Twilio may call this. Refuses everything while TWILIO_AUTH_TOKEN is unset.
  const form = await readVerifiedTwilioForm(request)
  if (!form) return new NextResponse('Forbidden', { status: 403 })

  const from = (form.From ?? '').replace('whatsapp:', '')
  const body = (form.Body ?? '').trim().toUpperCase()

  const supabase = createServiceClient()

  if (body === 'STOP') {
    // Twilio sends the number in E.164. Stored numbers are typed many ways,
    // so match on the normalised number, not on the text.
    const ids = await findCandidateIdsByPhone(supabase, from)
    const { data: candidates } = ids.length
      ? await supabase.from('candidates').update({ do_not_contact: true }).in('id', ids).select('id')
      : { data: [] as { id: string }[] }

    for (const c of candidates ?? []) {
      await logActivity(supabase, {
        entityType: 'candidate',
        entityId: c.id,
        action: 'opted_out',
        reason: 'Replied STOP',
      })
    }
  }

  // Twilio expects TwiML (or empty 200) — empty response is fine for a one-way inbound handler
  return new NextResponse('<Response></Response>', {
    status: 200,
    headers: { 'Content-Type': 'text/xml' },
  })
}
