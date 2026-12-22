import { NextRequest, NextResponse } from 'next/server'
import { syncAndScorePhoneCall } from '@/lib/calls/phoneCalls'
import { isValidWebhookAuth } from '@/lib/providers/voice'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// Copying the recording and scoring it both happen here.
export const maxDuration = 300

// Vapi reports the end of a call. Each call has its own password (see
// providers/voice.ts), and the report is only a signal: the result itself is
// read from Vapi with our own key.
export async function POST(request: NextRequest) {
  const phoneCallId = request.nextUrl.searchParams.get('call') ?? ''
  if (!isUuid(phoneCallId) || !isValidWebhookAuth(phoneCallId, request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await request.json().catch(() => null)
  if (body?.message?.type !== 'end-of-call-report') return NextResponse.json({ ok: true })

  const providerCallId = body.message.call?.id
  await syncAndScorePhoneCall(createServiceClient(), phoneCallId, {
    providerCallId: typeof providerCallId === 'string' ? providerCallId : undefined,
  })
  return NextResponse.json({ ok: true })
}
