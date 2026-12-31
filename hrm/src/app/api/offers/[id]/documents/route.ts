import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { deleteQueuedFiles } from '@/lib/offers/fileDeletions'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// Deletes the letter and all documents of one offer for good. The database
// function allows it only when the offer was declined or withdrawn, or the
// employee left. The record of the offer itself stays.
export async function DELETE(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('admin')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Offer not found')

  const supabase = createServiceClient()
  const { data: result, error } = await supabase.rpc('delete_offer_documents', {
    p_offer_id: id,
    p_deleted_by: access.user.id,
  })
  if (error) return refuse(500, 'The documents could not be deleted. Please try again.')
  if (result === 'not_possible') {
    return refuse(409, 'Documents can only be deleted when the offer was declined or withdrawn, or the employee left.')
  }

  const files = await deleteQueuedFiles(supabase)
  if (result === 'deleted') {
    const { data: offer } = await supabase.from('offers').select('candidate_id').eq('id', id).maybeSingle()
    if (offer) {
      await addCandidateNote(supabase, {
        candidateId: offer.candidate_id,
        authorId: access.user.id,
        content: 'Offer letter and onboarding documents deleted.',
      })
    }
  }
  return NextResponse.json({ filesDeleted: files.complete })
}
