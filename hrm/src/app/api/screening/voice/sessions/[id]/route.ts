import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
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

  const patch: Record<string, unknown> = {}

  if (body.withdraw === true) {
    patch.status = 'withdrawn'
  }
  if (body.hrRating !== undefined) {
    patch.hr_rating = body.hrRating
  }
  if (body.hrCriterionScores !== undefined) {
    patch.hr_criterion_scores = body.hrCriterionScores
  }
  if (body.hrNotes !== undefined) {
    patch.hr_notes = body.hrNotes
  }
  if (
    body.hrRating !== undefined ||
    body.hrCriterionScores !== undefined ||
    body.hrNotes !== undefined
  ) {
    patch.hr_reviewed_by = auth.user.id
    patch.hr_reviewed_at = new Date().toISOString()
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  const { data, error } = await auth.supabase
    .from('screening_sessions')
    .update(patch)
    .eq('id', params.id)
    .select('id, status, hr_rating, hr_criterion_scores, hr_notes, hr_reviewed_by, hr_reviewed_at')
    .single()

  if (error || !data) {
    return NextResponse.json({ error: 'Could not save HR review' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, session: data })
}
