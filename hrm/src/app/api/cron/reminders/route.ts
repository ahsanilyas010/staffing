import { NextRequest, NextResponse } from 'next/server'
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

  const reminders = await runReminders(createServiceClient())
  if (reminders.notRun) console.error('[cron/reminders]', reminders.notRun)
  return NextResponse.json({ reminders })
}
