import { NextRequest, NextResponse } from 'next/server'
import { purgeExpiredVoiceRecordings } from '@/lib/screening/voiceRetention'
import { safeEqual } from '@/lib/security'
import { createServiceClient } from '@/lib/supabase/service'

// Cron-compatible GET endpoint for scheduled voice recording retention cleanup.
// Vercel Cron invokes GET with `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = request.headers.get('authorization') ?? ''
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const serviceSupabase = createServiceClient()
  const result = await purgeExpiredVoiceRecordings(serviceSupabase, { dryRun: false })
  return NextResponse.json(result)
}
