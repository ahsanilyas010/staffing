import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'
import { readVerifiedTwilioForm } from '@/lib/providers/twilioWebhook'

// Twilio posts application/x-www-form-urlencoded for inbound SMS
export async function POST(request: NextRequest) {
  // Only Twilio may call this. Refuses everything while TWILIO_AUTH_TOKEN is unset.
  const form = await readVerifiedTwilioForm(request)
  if (!form) return new NextResponse('Forbidden', { status: 403 })

  const from = (form.From ?? '').replace('whatsapp:', '')
  const body = (form.Body ?? '').trim().toUpperCase()

  const supabase = createServiceClient()

  if (body === 'STOP') {
    const { data: candidates } = await supabase
      .from('candidates')
      .update({ do_not_contact: true })
      .eq('phone', from)
      .select('id')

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
