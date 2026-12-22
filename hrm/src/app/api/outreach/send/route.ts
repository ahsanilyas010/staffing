import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { sendCandidateOutreach } from '@/lib/outreach/dispatcher'
import { createServiceClient } from '@/lib/supabase/service'

const SendOutreachSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().nullable().optional(),
  templateKey: z.string().trim().min(1).max(64).default('voice_invite'),
  templateVars: z.record(z.string(), z.string().max(500)).optional(),
  subject: z.string().trim().min(1).max(200),
  bodyText: z.string().trim().min(1).max(2000),
  actionUrl: z.string().trim().url().max(500).nullable().optional(),
  taskTitle: z.string().trim().max(200).optional(),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof SendOutreachSchema>
  try {
    body = SendOutreachSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid outreach request payload' }, { status: 400 })
  }

  const serviceSupabase = createServiceClient()
  const result = await sendCandidateOutreach(serviceSupabase, {
    companyId: ASSORTED_COMPANY_ID,
    candidateId: body.candidateId,
    applicationId: body.applicationId ?? null,
    templateKey: body.templateKey,
    templateVars: body.templateVars,
    subject: body.subject,
    bodyText: body.bodyText,
    actionUrl: body.actionUrl ?? null,
    taskTitle: body.taskTitle,
    createdBy: auth.user.id,
  })

  if (!result.ok && result.status === 'opted_out') {
    return NextResponse.json(result, { status: 409 })
  }

  return NextResponse.json(result, { status: result.ok ? 200 : 502 })
}
