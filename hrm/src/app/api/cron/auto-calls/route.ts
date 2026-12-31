import { NextRequest, NextResponse } from 'next/server'
import { isProduction } from '@/lib/calls/autoCallChecks'
import { runAutoCalls } from '@/lib/calls/autoCalls'
import { safeEqual } from '@/lib/security'
import { createServiceClient } from '@/lib/supabase/service'

export const maxDuration = 60

// Every 15 minutes through Vercel Schedules (vercel.json), which sends
// `Authorization: Bearer $CRON_SECRET` like Vercel Cron does.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = request.headers.get('authorization') ?? ''
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  // Staging and previews share the live database and keys.
  if (!isProduction()) return NextResponse.json({ error: 'Runs in production only' }, { status: 403 })

  try {
    // One call may still take 20 seconds after the last look at the clock.
    const result = await runAutoCalls(createServiceClient(), { deadlineMs: Date.now() + 30_000 })
    return NextResponse.json(result)
  } catch (err) {
    console.error('[cron/auto-calls]', err instanceof Error ? err.message : 'failed')
    return NextResponse.json({ error: 'The run did not finish' }, { status: 500 })
  }
}
