import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { withdrawVoiceSession } from '@/lib/screening/voiceRetention'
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

export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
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

  // Withdrawing deletes HR's review as well, so it is never combined with one.
  // It needs the service role: signed-in users cannot change the status column.
  if (hasWithdraw) {
    if (hasReviewUpdate) {
      return NextResponse.json({ error: 'Withdraw a screening on its own' }, { status: 400 })
    }
    const result = await withdrawVoiceSession(createServiceClient(), params.id)
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status })
    }

    const { error: noteErr } = await auth.supabase.from('notes').insert({
      candidate_id: result.candidateId,
      author_id: auth.user.id,
      content:
        'Voice screening withdrawn at the candidate\'s request. Recordings, transcripts and scores were deleted.',
      note_type: 'general',
    })
    if (noteErr) {
      console.error('[voice-withdraw] Could not add the note', { error: noteErr.message })
    }
    return NextResponse.json({ ok: true, filesDeleted: result.filesDeleted })
  }

  reviewPatch.hr_reviewed_by = auth.user.id
  reviewPatch.hr_reviewed_at = new Date().toISOString()

  const { data, error } = await auth.supabase
    .from('screening_sessions')
    .update(reviewPatch)
    .eq('id', params.id)
    .neq('status', 'withdrawn')
    .select('id, status, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at')
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: 'Could not save HR review' }, { status: 500 })
  }
  if (!data) {
    return NextResponse.json(
      { error: 'This screening was withdrawn or no longer exists, so it cannot be reviewed.' },
      { status: 409 }
    )
  }

  return NextResponse.json({ ok: true, session: data })
}
