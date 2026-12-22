import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { runRetention } from '@/lib/jobs/retention'
import { runProbationReminders } from '@/lib/jobs/probationReminders'
import { refreshCandidateEmbedding } from '@/lib/jobs/refreshEmbedding'
import { runGenerateTimesheets } from '@/lib/jobs/generateTimesheets'
import { safeEqual } from '@/lib/security'

export const maxDuration = 60

async function processQueueJob(supabase: ReturnType<typeof createServiceClient>, job: any) {
  switch (job.job_type) {
    case 'candidate.refresh_embedding': {
      await refreshCandidateEmbedding(supabase, job.payload.candidate_id)
      break
    }

    // Messages go through src/lib/outreach/dispatcher.ts and phone calls through
    // src/lib/calls/phoneCalls.ts. Neither uses this queue.
    default:
      throw new Error(`Unknown job_type: ${job.job_type}`)
  }
}

export async function POST(request: NextRequest) {
  // Fail closed: with no CRON_SECRET configured nobody can run the jobs.
  // (Before, an unset secret made the expected header "Bearer undefined".)
  const secret = process.env.CRON_SECRET
  const auth = request.headers.get('authorization') ?? ''
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()

  const { data: pendingJobs } = await supabase
    .from('jobs_queue')
    .select('*')
    .eq('status', 'pending')
    .lte('run_at', new Date().toISOString())
    .order('run_at')
    .limit(50)

  let processed = 0
  let failed = 0

  for (const job of pendingJobs ?? []) {
    await supabase.from('jobs_queue').update({ status: 'running' }).eq('id', job.id)
    try {
      await processQueueJob(supabase, job)
      await supabase
        .from('jobs_queue')
        .update({ status: 'done', updated_at: new Date().toISOString() })
        .eq('id', job.id)
      processed++
    } catch (err) {
      const attempts = (job.attempts ?? 0) + 1
      const maxAttempts = job.max_attempts ?? 3
      await supabase
        .from('jobs_queue')
        .update({
          status: attempts >= maxAttempts ? 'failed' : 'pending',
          attempts,
          error: (err as Error).message,
          run_at: new Date(Date.now() + attempts * 5 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)
      failed++
    }
  }

  // Retention only needs to run once a day — cheap enough to run every invocation too,
  // but gate it to the first run of the UTC day to avoid redundant work on frequent schedules.
  const currentHourUtc = new Date().getUTCHours()
  const retentionResult = currentHourUtc === 4 ? await runRetention(supabase) : null
  const probationResult = currentHourUtc === 4 ? await runProbationReminders(supabase) : null

  const currentDayUtc = new Date().getUTCDay()
  const timesheetResult = currentDayUtc === 1 && currentHourUtc === 4 ? await runGenerateTimesheets(supabase) : null

  return NextResponse.json({
    processed,
    failed,
    retentionResult,
    probationResult,
    timesheetResult,
  })
}
