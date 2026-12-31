import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// Records that an employee no longer works here. It deletes nothing.
export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Onboarding not found')

  const supabase = createServiceClient()
  const { data: found } = await supabase.from('onboarding_cases').select('offer_id').eq('id', id).maybeSingle()
  if (!found) return refuse(404, 'Onboarding not found')
  const { data: changed, error } = await supabase
    .from('employees')
    .update({ status: 'left', left_at: new Date().toISOString() })
    .eq('offer_id', found.offer_id)
    .in('status', ['on_probation', 'active'])
    .select('candidate_id')
  if (error) return refuse(500, 'This could not be saved. Please try again.')
  if (!changed?.length) return refuse(409, 'There is no current employee here. Please reload the page.')
  await addCandidateNote(supabase, {
    candidateId: changed[0].candidate_id,
    authorId: access.user.id,
    content: 'Marked as left: no longer an employee.',
  })
  return NextResponse.json({ ok: true })
}
