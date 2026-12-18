import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { purgeExpiredVoiceRecordings } from '@/lib/screening/voiceRetention'
import { createServiceClient } from '@/lib/supabase/service'

const PurgeRequestSchema = z.object({
  dryRun: z.boolean().default(true),
  retentionDays: z.number().int().min(7).max(3650).optional(),
})

// Admin-only endpoint to preview (dryRun: true) or execute audio retention cleanup.
export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('admin')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof PurgeRequestSchema>
  try {
    const raw = await request.json().catch(() => ({}))
    body = PurgeRequestSchema.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid purge request' }, { status: 400 })
  }

  const serviceSupabase = createServiceClient()
  const result = await purgeExpiredVoiceRecordings(serviceSupabase, {
    dryRun: body.dryRun,
    retentionDays: body.retentionDays,
  })

  return NextResponse.json(result)
}
