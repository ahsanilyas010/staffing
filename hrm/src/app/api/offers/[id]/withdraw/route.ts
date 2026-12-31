import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Offer not found')

  const supabase = createServiceClient()
  const { data: offer } = await supabase.from('offers').select('candidate_id').eq('id', id).maybeSingle()
  if (!offer) return refuse(404, 'Offer not found')

  const { data: result, error } = await supabase.rpc('withdraw_offer', { p_offer_id: id })
  if (error) return refuse(500, 'The offer could not be withdrawn. Please try again.')
  if (result !== 'withdrawn') return refuse(409, 'This offer can no longer be withdrawn.')
  await addCandidateNote(supabase, {
    candidateId: offer.candidate_id,
    authorId: access.user.id,
    content: 'Offer withdrawn.',
  })
  return NextResponse.json({ ok: true })
}
