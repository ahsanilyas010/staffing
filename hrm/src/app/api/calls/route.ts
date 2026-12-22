import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { startScreeningCall } from '@/lib/calls/phoneCalls'
import { createServiceClient } from '@/lib/supabase/service'

const CallSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().nullable().optional(),
  roleTrack: z.enum(['bpo_sales', 'bpo_support']),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const parsed = CallSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid call request' }, { status: 400 })

  const result = await startScreeningCall(createServiceClient(), {
    candidateId: parsed.data.candidateId,
    applicationId: parsed.data.applicationId ?? null,
    roleTrack: parsed.data.roleTrack,
    createdBy: auth.user.id,
  })
  return result.ok
    ? NextResponse.json({ id: result.id })
    : NextResponse.json({ error: result.error }, { status: result.status })
}
