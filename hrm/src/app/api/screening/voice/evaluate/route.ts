import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { getVoiceEvaluatorConfig } from '@/lib/providers/voiceEvaluator'
import { findPendingVoiceSessions } from '@/lib/screening/voicePending'
import { runVoiceSessionEvaluation } from '@/lib/screening/voiceSessionServer'
import { createServiceClient } from '@/lib/supabase/service'

export const maxDuration = 300

const EvaluateRequestSchema = z.object({
  mode: z.enum(['pending', 'rescore_session']).default('pending'),
  sessionId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(5).default(3),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const config = getVoiceEvaluatorConfig()
  if (!config.configured || !config.modelId) {
    return NextResponse.json(
      {
        error: `Voice evaluator is not configured. Set ${config.missing.join(' and ')} in your environment.`,
      },
      { status: 503 }
    )
  }

  let body: z.infer<typeof EvaluateRequestSchema>
  try {
    const raw = await request.json().catch(() => ({}))
    body = EvaluateRequestSchema.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid evaluation request' }, { status: 400 })
  }

  const serviceSupabase = createServiceClient()
  let targetSessionIds: string[] = []
  let stuck = 0
  let inProgress = 0

  if (body.mode === 'rescore_session') {
    if (!body.sessionId) {
      return NextResponse.json({ error: 'sessionId is required for rescore_session' }, { status: 400 })
    }
    targetSessionIds = [body.sessionId]
  } else {
    const { data: pending, error } = await findPendingVoiceSessions(serviceSupabase, {
      limit: body.limit,
    })

    if (!pending) {
      const missingTable = error?.code === '42P01' || error?.code === 'PGRST205'
      return NextResponse.json(
        {
          error: missingTable
            ? 'The screening_sessions table does not exist yet — run migration 014_voice_screening.sql first.'
            : 'Could not query pending voice screenings.',
        },
        { status: missingTable ? 503 : 500 }
      )
    }

    targetSessionIds = pending.ids
    stuck = pending.stuck
    inProgress = pending.inProgress
  }

  const results = []
  for (const sessionId of targetSessionIds) {
    const res = await runVoiceSessionEvaluation(serviceSupabase, {
      sessionId,
      evaluatedBy: auth.user.id,
    })
    results.push(res)
  }

  const scored = results.filter((r) => r.outcome === 'scored').length
  const failed = results.filter((r) => r.outcome === 'failed').length
  const unscorable = results.filter((r) => r.outcome === 'unscorable').length

  return NextResponse.json({
    processed: results.length,
    scored,
    failed,
    unscorable,
    stuck,
    inProgress,
    results,
  })
}
