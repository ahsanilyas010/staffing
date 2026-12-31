import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// The only route that makes someone an employee. The database function checks
// the documents and does everything in one step.
export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Onboarding not found')

  const supabase = createServiceClient()
  const { data: result, error } = await supabase.rpc('confirm_hire', { p_case_id: id, p_confirmed_by: access.user.id })
  if (error) {
    console.error('[onboarding] Could not confirm a hire', { code: error.code })
    return refuse(500, 'The hire could not be confirmed. Please try again.')
  }
  if (result === 'not_ready') return refuse(409, 'Approve every required document first.')
  if (result === 'not_possible') return refuse(409, 'This hire cannot be confirmed: the offer or the application is closed.')
  if (result === 'hired') {
    const { data: found } = await supabase.from('onboarding_cases').select('candidate_id').eq('id', id).maybeSingle()
    if (found) {
      await addCandidateNote(supabase, {
        candidateId: found.candidate_id,
        authorId: access.user.id,
        content: 'Hire confirmed. The candidate is now an employee.',
      })
    }
  }
  return NextResponse.json({ ok: true })
}
