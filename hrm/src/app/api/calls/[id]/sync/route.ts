import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { syncAndScorePhoneCall } from '@/lib/calls/phoneCalls'
import { missingPhoneCallSettings } from '@/lib/providers/voice'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

export const maxDuration = 300

export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Call not found' }, { status: 404 })

  const missing = missingPhoneCallSettings()
  if (missing.length > 0) {
    return NextResponse.json({ error: `Missing in Vercel: ${missing.join(', ')}` }, { status: 503 })
  }

  const call = await syncAndScorePhoneCall(createServiceClient(), params.id)
  return call
    ? NextResponse.json({ status: call.status })
    : NextResponse.json({ error: 'Call not found' }, { status: 404 })
}
