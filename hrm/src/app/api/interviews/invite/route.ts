import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { createInterviewInvite, sendInterviewMessage } from '@/lib/interviews/bookings'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { createServiceClient } from '@/lib/supabase/service'

const InviteSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().nullable().optional(),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const parsed = InviteSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid invitation request' }, { status: 400 })
  const { candidateId } = parsed.data
  const applicationId = parsed.data.applicationId ?? null

  const { data: candidate } = await auth.supabase
    .from('candidates')
    .select('id, email, phone_e164')
    .eq('id', candidateId)
    .maybeSingle()
  if (!candidate) return NextResponse.json({ error: 'Candidate not found' }, { status: 404 })

  const optOut = await checkCandidateOptOut(auth.supabase, {
    candidateId,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })
  if (optOut.optedOut) {
    return NextResponse.json(
      { error: `Do not contact this candidate. ${optOut.reason ?? ''}`.trim() },
      { status: 409 }
    )
  }

  const serviceSupabase = createServiceClient()
  const invite = await createInterviewInvite(serviceSupabase, {
    candidateId,
    applicationId,
    invitedBy: auth.user.id,
  })
  if (!invite.ok) return NextResponse.json({ error: invite.error }, { status: invite.status })

  const sent = await sendInterviewMessage(serviceSupabase, 'interview_invite', {
    candidateId,
    applicationId,
    link: invite.link,
    createdBy: auth.user.id,
  })
  // The invitation exists even if no channel could send it, so HR gets the link.
  return NextResponse.json({
    link: invite.link,
    sent: sent.ok,
    channel: sent.channel,
    error: sent.ok ? null : sent.error,
    quietHoursWarning: sent.quietHoursWarning,
  })
}
