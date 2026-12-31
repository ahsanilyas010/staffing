import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { createPrivateLink, ONBOARDING_LINK_MS } from '@/lib/offers/links'
import { NO_STORE, refuse, sendOfferMessage } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// Sends the candidate a new link for their documents, valid for 14 days. The
// old one stops working. When HR returned something, the message says so.
export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'Onboarding not found')

  const supabase = createServiceClient()
  const link = createPrivateLink('onboard')
  const { data: changed, error } = await supabase
    .from('onboarding_cases')
    .update({ token_hash: link.tokenHash, expires_at: new Date(Date.now() + ONBOARDING_LINK_MS).toISOString() })
    .eq('id', id)
    .eq('status', 'open')
    .select('id, candidate_id, offer_id')
  if (error) return refuse(500, 'The link could not be made. Please try again.')
  if (!changed?.length) return refuse(409, 'This onboarding is closed.')

  const [{ data: offer }, { data: returned }] = await Promise.all([
    supabase.from('offers').select('application_id').eq('id', changed[0].offer_id).maybeSingle(),
    supabase.from('onboarding_items').select('id').eq('case_id', id).eq('status', 'returned').limit(1),
  ])
  const delivery = await sendOfferMessage(supabase, returned?.length ? 'onboarding_returned' : 'onboarding_invite', {
    candidateId: changed[0].candidate_id,
    applicationId: offer?.application_id,
    link: link.url,
    createdBy: access.user.id,
  })
  return NextResponse.json(delivery, { headers: NO_STORE })
}
