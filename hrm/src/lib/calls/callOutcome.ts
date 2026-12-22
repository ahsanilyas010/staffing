// What the candidate said about the call itself: may we record, may we call
// again. Applied after scoring, because the same listening pass hears both.

import type { SupabaseClient } from '@supabase/supabase-js'
import { addCandidateNote } from '@/lib/candidateNotes'
import { recordCandidateOptOut } from '@/lib/outreach/optOut'
import { withdrawVoiceSession } from '@/lib/screening/voiceRetention'
import type { CallOutcome } from '@/lib/screening/voiceSchemas'

export const PHONE_CONSENT_VERSION = 'phone-consent-v1'

/** Returns false when the candidate did not agree, so nothing may be kept. */
export async function applyCallOutcome(
  serviceSupabase: SupabaseClient,
  session: { id: string; candidate_id: string },
  outcome: CallOutcome
): Promise<{ keep: boolean; error: string | null }> {
  if (outcome.do_not_call_again) {
    const optOut = await recordCandidateOptOut(serviceSupabase, {
      candidateId: session.candidate_id,
      channel: 'all',
      source: 'candidate_stop',
      reason: 'Asked on the AI phone call not to be contacted again',
    })
    // Without the opt-out someone could call again, so do not carry on as if done.
    if (!optOut.ok) return { keep: true, error: `Could not save the opt-out: ${optOut.error}` }
    await addCandidateNote(serviceSupabase, {
      candidateId: session.candidate_id,
      content: 'Do Not Contact: asked on the AI phone call not to be contacted again.',
    })
  }

  if (outcome.consent === 'no') {
    const withdrawn = await withdrawVoiceSession(serviceSupabase, session.id)
    if (!withdrawn.ok) return { keep: false, error: withdrawn.error }
    const { error } = await serviceSupabase
      .from('phone_calls')
      .update({ status: 'declined' })
      .eq('id', session.id) // a phone session has the id of its call
    return { keep: false, error: error?.message ?? null }
  }

  if (outcome.consent === 'yes') {
    const { error } = await serviceSupabase
      .from('screening_sessions')
      .update({ consented_at: new Date().toISOString(), consent_version: PHONE_CONSENT_VERSION })
      .eq('id', session.id)
      .is('consented_at', null)
    if (error) return { keep: true, error: `Could not save the consent: ${error.message}` }
  }
  return { keep: true, error: null }
}
