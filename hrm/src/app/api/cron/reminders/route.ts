import { NextRequest, NextResponse } from 'next/server'
import { sweepPhoneCalls } from '@/lib/calls/phoneCalls'
import { runReminders } from '@/lib/interviews/reminders'
import { safeEqual } from '@/lib/security'
import { createServiceClient } from '@/lib/supabase/service'

export const maxDuration = 60

// Runs once a day at about 10 AM Pakistan time (vercel.json).
// Vercel Cron invokes GET with `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = request.headers.get('authorization') ?? ''
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()
  const startedMs = Date.now()
  const reminders = await runReminders(supabase, { deadlineMs: startedMs + 30_000 })
  if (reminders.notRun) console.error('[cron/reminders]', reminders.notRun)
  // Calls whose result never reached us. A missed one waits for tomorrow or
  // for HR's "Check result".
  const phoneCalls = await sweepPhoneCalls(supabase, startedMs + 40_000)
  if (phoneCalls.error) console.error('[cron/reminders] phone calls', phoneCalls.error)
  return NextResponse.json({ reminders, phoneCalls })
}
