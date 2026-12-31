import { NextRequest } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { openFileForHr, refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Offer not found')

  const supabase = createServiceClient()
  const { data: offer } = await supabase.from('offers').select('id, pdf_path').eq('id', id).maybeSingle()
  if (!offer?.pdf_path) return refuse(404, 'This letter does not exist any more')
  return openFileForHr(supabase, { bucket: 'offers', path: offer.pdf_path, offerId: offer.id, userId: access.user.id })
}
