import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { addCandidateNote } from '@/lib/candidateNotes'
import { isLiveSite, NOT_LIVE_CANDIDATE } from '@/lib/offers/liveSite'
import { createPrivateLink, linkHash } from '@/lib/offers/links'
import { INVALID_LINK, NO_STORE, refuse, sendOfferMessage } from '@/lib/offers/offerServer'
import { ONBOARDING_ITEMS } from '@/lib/offers/onboardingItems'
import { createServiceClient } from '@/lib/supabase/service'

// Public: the link is the only key. Only this POST answers an offer, so opening
// the link or a preview of it never does.
const AnswerSchema = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('accepted'), agreed: z.literal(true) }),
  z.object({ answer: z.literal('declined') }),
])

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  if (!isLiveSite()) return refuse(403, NOT_LIVE_CANDIDATE)
  const { token } = await props.params
  const parsed = AnswerSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return refuse(400, 'Please tick the box to accept the offer.')
  const hash = linkHash(token)
  if (!hash) return refuse(404, INVALID_LINK)
  const { answer } = parsed.data

  const supabase = createServiceClient()
  const onboarding = createPrivateLink('onboard')
  const { data, error } = await supabase.rpc('respond_to_offer', {
    p_token_hash: hash,
    p_answer: answer,
    p_onboarding_token_hash: answer === 'accepted' ? onboarding.tokenHash : null,
    p_items: answer === 'accepted' ? ONBOARDING_ITEMS.map(({ key, label, required }) => ({ key, label, required })) : null,
  })
  if (error) {
    console.error('[offer] Could not save the answer', { code: error.code })
    return refuse(500, 'Your answer could not be saved. Please try again.')
  }
  const saved = data as { result: string; candidate_id: string; application_id: string }
  if (saved.result !== answer) return refuse(404, INVALID_LINK)

  // The answer stands from here on, whatever happens to the note and the message.
  if (answer === 'declined') {
    await addCandidateNote(supabase, { candidateId: saved.candidate_id, content: 'Candidate declined the offer.' })
  } else {
    const delivery = await sendOfferMessage(supabase, 'onboarding_invite', {
      candidateId: saved.candidate_id,
      applicationId: saved.application_id,
      link: onboarding.url,
      createdBy: null,
    })
    const reached = delivery.sent && delivery.channel !== 'manual'
    await addCandidateNote(supabase, {
      candidateId: saved.candidate_id,
      content: reached
        ? 'Candidate accepted the offer. The link for documents was sent.'
        : 'Candidate accepted the offer. The link for documents could not be sent: make a new one on the Onboarding page.',
    })
  }
  return NextResponse.json({ result: answer }, { headers: NO_STORE })
}
