import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { recordCandidateOptOut } from '@/lib/outreach/optOut'
import { createServiceClient } from '@/lib/supabase/service'

const OptOutSchema = z.object({
  candidateId: z.string().uuid(),
  channel: z.enum(['all', 'whatsapp', 'sms', 'email', 'voice']).default('all'),
  reason: z.string().trim().max(300).optional(),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof OptOutSchema>
  try {
    body = OptOutSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid opt-out payload' }, { status: 400 })
  }

  const serviceSupabase = createServiceClient()
  const saved = await recordCandidateOptOut(serviceSupabase, {
    companyId: ASSORTED_COMPANY_ID,
    candidateId: body.candidateId,
    channel: body.channel,
    reason: body.reason ?? 'Recorded by HR',
    source: 'hr_manual',
    createdBy: auth.user.id,
  })

  if (!saved.ok) {
    return NextResponse.json({ error: saved.error ?? 'Could not record opt-out' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
