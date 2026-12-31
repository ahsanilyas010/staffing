import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { addCandidateNote } from '@/lib/candidateNotes'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { createPrivateLink, OFFER_LINK_MS } from '@/lib/offers/links'
import { todayInPakistan } from '@/lib/offers/offerForm'
import { NO_STORE, refuse, sendOfferMessage } from '@/lib/offers/offerServer'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { moveCandidateStage } from '@/lib/stages'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

// The letter HR looked at. If someone changed the draft since, nothing is sent.
const SendSchema = z.object({ pdfSha256: z.string().regex(/^[0-9a-f]{64}$/) })

// Sends a draft, or sends an unanswered offer again. Each time there is a new
// link, valid for 72 hours, and the old one stops working.
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)
  const { id } = await props.params
  const parsed = SendSchema.safeParse(await request.json().catch(() => null))
  if (!isUuid(id) || !parsed.success) return refuse(400, 'Invalid request')

  const supabase = createServiceClient()
  const { data: offer } = await supabase
    .from('offers')
    .select('id, candidate_id, application_id, status, sent_at, start_date, pdf_sha256')
    .eq('id', id)
    .maybeSingle()
  if (!offer) return refuse(404, 'Offer not found')
  if (!['draft', 'sent', 'expired'].includes(offer.status)) return refuse(409, 'This offer can no longer be sent.')
  if (offer.pdf_sha256 !== parsed.data.pdfSha256) {
    return refuse(409, 'Someone changed this offer just now. Please reload the page and read the letter again.')
  }
  if (offer.start_date < todayInPakistan()) {
    return refuse(409, 'The start date has passed. Please prepare a new offer.')
  }

  const [{ data: application }, { data: candidate }] = await Promise.all([
    supabase.from('applications').select('status').eq('id', offer.application_id).maybeSingle(),
    supabase.from('candidates').select('id, email, phone_e164').eq('id', offer.candidate_id).maybeSingle(),
  ])
  if (!candidate || application?.status !== 'active') return refuse(409, 'This application is closed.')
  const optOut = await checkCandidateOptOut(supabase, {
    candidateId: candidate.id,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })
  if (optOut.optedOut) return refuse(409, `Do not contact this candidate. ${optOut.reason ?? ''}`.trim())

  const link = createPrivateLink('offer')
  const now = Date.now()
  const change = supabase
    .from('offers')
    .update({
      status: 'sent',
      token_hash: link.tokenHash,
      sent_at: new Date(now).toISOString(),
      expires_at: new Date(now + OFFER_LINK_MS).toISOString(),
    })
    .eq('id', offer.id)
    .eq('status', offer.status)
    .eq('pdf_sha256', offer.pdf_sha256)
  // A double click: only the first one still finds the row as it was read.
  const { data: changed, error } = await (offer.sent_at
    ? change.eq('sent_at', offer.sent_at)
    : change.is('sent_at', null)
  ).select('id')
  if (error?.code === '23505') return refuse(409, 'This candidate has a newer offer. Please reload the page.')
  if (error) return refuse(500, 'The offer could not be sent. Please try again.')
  if (!changed?.length) return refuse(409, 'This offer changed just now. Please reload the page.')

  if (offer.status === 'draft') {
    const { data: stage } = await supabase
      .from('pipeline_stages').select('id').eq('stage_type', 'offer').order('order_index').limit(1).maybeSingle()
    // The offer is out either way; HR can move the card by hand.
    const moved = stage ? await moveCandidateStage(access.supabase, offer.candidate_id, stage.id) : null
    if (!moved?.ok) console.error('[offers] Could not move the candidate to the offer stage')
  }
  await addCandidateNote(supabase, {
    candidateId: offer.candidate_id,
    authorId: access.user.id,
    content: offer.status === 'draft' ? 'Offer sent.' : 'Offer sent again with a new link.',
  })
  const delivery = await sendOfferMessage(supabase, 'offer_sent', {
    candidateId: offer.candidate_id,
    applicationId: offer.application_id,
    link: link.url,
    createdBy: access.user.id,
  })
  return NextResponse.json(delivery, { headers: NO_STORE })
}
