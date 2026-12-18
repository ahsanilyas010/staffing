import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

const UpdateSessionSchema = z.object({
  hrRating: z.number().int().min(0).max(100).nullable().optional(),
  hrCriterionScores: z
    .record(z.string(), z.number().min(0).max(100))
    .nullable()
    .optional(),
  hrNotes: z.string().trim().max(4000).nullable().optional(),
  withdraw: z.boolean().optional(),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid session id' }, { status: 400 })
  }

  let body: z.infer<typeof UpdateSessionSchema>
  try {
    body = UpdateSessionSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid review update payload' }, { status: 400 })
  }

  // Review columns are updated through the signed-in HR user's own session
  // (enforcing column-level UPDATE grants: HR writers can only edit review fields,
  // never consented_at, consent_version, token_hash, candidate_id, or status).
  const reviewPatch: Record<string, unknown> = {}
  if (body.hrRating !== undefined) reviewPatch.hr_rating = body.hrRating
  if (body.hrCriterionScores !== undefined) reviewPatch.hr_criterion_scores = body.hrCriterionScores
  if (body.hrNotes !== undefined) reviewPatch.hr_notes = body.hrNotes

  const hasReviewUpdate = Object.keys(reviewPatch).length > 0
  const hasWithdraw = body.withdraw === true

  if (!hasReviewUpdate && !hasWithdraw) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  let updatedSession: Record<string, unknown> | null = null

  if (hasReviewUpdate) {
    reviewPatch.hr_reviewed_by = auth.user.id
    reviewPatch.hr_reviewed_at = new Date().toISOString()

    const { data, error } = await auth.supabase
      .from('screening_sessions')
      .update(reviewPatch)
      .eq('id', params.id)
      .select('id, status, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at')
      .single()

    if (error || !data) {
      return NextResponse.json({ error: 'Could not save HR review' }, { status: 500 })
    }
    updatedSession = data
  }

  // Status transitions (such as withdrawing an unsubmitted invite) go through the
  // server's service role after HR write verification, keeping status non-writable
  // to authenticated table UPDATEs.
  if (hasWithdraw) {
    const serviceSupabase = createServiceClient()
    const { data, error } = await serviceSupabase
      .from('screening_sessions')
      .update({ status: 'withdrawn' })
      .eq('id', params.id)
      .in('status', ['invited', 'started'])
      .select('id, status, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at')
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: 'Could not withdraw session' }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Only invited or in-progress sessions can be withdrawn' },
        { status: 409 }
      )
    }
    updatedSession = data
  }

  return NextResponse.json({ ok: true, session: updatedSession })
}
