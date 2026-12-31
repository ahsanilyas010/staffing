import { NextRequest, NextResponse } from 'next/server'
import { deleteQueuedFiles } from '@/lib/offers/fileDeletions'
import { isLiveSite } from '@/lib/offers/liveSite'
import { purgeExpiredVoiceRecordings } from '@/lib/screening/voiceRetention'
import { safeEqual } from '@/lib/security'
import { createServiceClient } from '@/lib/supabase/service'

// Daily clean-up: voice recordings past their retention time, and the offer and
// onboarding files that the database has queued for deletion.
// Vercel Cron invokes GET with `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = request.headers.get('authorization') ?? ''
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const serviceSupabase = createServiceClient()
  const files = isLiveSite() ? await deleteQueuedFiles(serviceSupabase) : null
  const result = await purgeExpiredVoiceRecordings(serviceSupabase, { dryRun: false })
  return NextResponse.json({ ...result, files })
}
