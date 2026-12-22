import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { handleTwilioDeliveryStatus } from '@/lib/outreach/dispatcher'
import { readVerifiedTwilioForm } from '@/lib/providers/twilioWebhook'

// Twilio posts application/x-www-form-urlencoded here for StatusCallback updates
// on both WhatsApp and SMS messages (queued, sent, delivered, read, failed, undelivered).
// Verifies Twilio signature; refuses everything when TWILIO_AUTH_TOKEN is unset.
export async function POST(request: NextRequest) {
  const form = await readVerifiedTwilioForm(request)
  if (!form) return new NextResponse('Forbidden', { status: 403 })

  const messageSid = (form.MessageSid ?? form.SmsSid ?? '').trim()
  const messageStatus = (form.MessageStatus ?? form.SmsStatus ?? '').trim()
  const outreachMessageId = request.nextUrl.searchParams.get('msgId')?.trim() || null
  const errorCode = form.ErrorCode?.trim() || null
  const errorMessage = form.ErrorMessage?.trim() || null

  if ((!messageSid && !outreachMessageId) || !messageStatus) {
    return NextResponse.json({ ok: true, ignored: true })
  }

  const supabase = createServiceClient()
  const result = await handleTwilioDeliveryStatus(supabase, {
    messageSid,
    outreachMessageId,
    messageStatus,
    errorCode,
    errorMessage,
  })

  return NextResponse.json({ ok: true, ...result })
}
