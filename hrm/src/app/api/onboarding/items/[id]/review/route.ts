import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// submittedAt says which version HR looked at.
const ReviewSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approved'), submittedAt: z.string().min(1) }),
  z.object({
    decision: z.literal('returned'),
    submittedAt: z.string().min(1),
    reason: z.string().trim().min(3, 'Please say what is wrong.').max(500, 'The reason can have at most 500 characters.'),
  }),
])

export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  const parsed = ReviewSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return refuse(400, parsed.error.issues[0]?.message ?? 'Invalid request')
  if (!isUuid(id)) return refuse(404, 'Document not found')

  const { data: result, error } = await createServiceClient().rpc('review_onboarding_item', {
    p_item_id: id,
    p_decision: parsed.data.decision,
    p_submitted_at: parsed.data.submittedAt,
    p_reviewed_by: access.user.id,
    p_reason: parsed.data.decision === 'returned' ? parsed.data.reason : null,
  })
  if (error) return refuse(500, 'The review could not be saved. Please try again.')
  if (result === 'changed') return refuse(409, 'The candidate has sent a new version. Please look at it first.')
  if (result !== 'saved') return refuse(409, 'This document can no longer be reviewed. Please reload the page.')
  return NextResponse.json({ ok: true })
}
