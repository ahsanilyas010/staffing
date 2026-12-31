// The two private links of an offer: one to answer it, one to send documents.
// The database keeps only a hash of each. The dispatcher uses this file too, so
// it must not import the dispatcher.

import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { appUrl } from '@/lib/appUrl'
import { isLiveSite } from '@/lib/offers/liveSite'
import { hashSessionToken } from '@/lib/screening/audioSniff'

const HOUR_MS = 60 * 60 * 1000
export const OFFER_LINK_MS = 72 * HOUR_MS
/** respond_to_offer() in migration 018 gives the first link the same time. */
export const ONBOARDING_LINK_MS = 14 * 24 * HOUR_MS

export type OfferMessage = 'offer_sent' | 'onboarding_invite' | 'onboarding_returned'

export function isOfferMessage(templateKey: string): templateKey is OfferMessage {
  return templateKey === 'offer_sent' || templateKey === 'onboarding_invite' || templateKey === 'onboarding_returned'
}

export function createPrivateLink(path: 'offer' | 'onboard'): { url: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url')
  return { url: appUrl(`/${path}/${token}`), tokenHash: hashSessionToken(token) }
}

/** The hash to look a link up by, or null when it cannot be one of ours. */
export function linkHash(token: string): string | null {
  // 32 random bytes in base64url are always 43 characters.
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? hashSessionToken(token) : null
}

/** The words of each message. No salary, job or document in any of them. */
export function offerMessage(
  message: OfferMessage,
  firstName: string | null | undefined,
  link: string
): { subject: string; body: string } {
  const hello = `Hi ${firstName?.trim() || 'there'},`
  switch (message) {
    case 'offer_sent':
      return {
        subject: 'Your job offer - Assorted Staffing',
        body: `${hello} you have a job offer from Assorted Staffing. Please read it and answer within 72 hours: ${link}\n\nThis link is private. Please do not share it.`,
      }
    case 'onboarding_invite':
      return {
        subject: 'Your joining documents - Assorted Staffing',
        body: `${hello} please send us your joining documents through this private link within 14 days: ${link}\n\nPlease do not share the link.`,
      }
    case 'onboarding_returned':
      return {
        subject: 'Please check your joining documents - Assorted Staffing',
        body: `${hello} some of your joining documents need to be sent again. Please open your new private link to see which ones: ${link}\n\nYour earlier link no longer works. Please do not share this one.`,
      }
  }
}

/**
 * A message could not be delivered: gives the offer or the onboarding a new
 * link, which replaces the lost one. Returns null when it is no longer open.
 */
export async function renewOfferLink(
  serviceSupabase: SupabaseClient,
  message: OfferMessage,
  applicationId: string | null
): Promise<string | null> {
  if (!applicationId || !isLiveSite()) return null
  const now = Date.now()
  const { data: offer } = await serviceSupabase
    .from('offers')
    .select('id')
    .eq('application_id', applicationId)
    .eq('status', message === 'offer_sent' ? 'sent' : 'accepted')
    .maybeSingle()
  if (!offer) return null

  const link = createPrivateLink(message === 'offer_sent' ? 'offer' : 'onboard')
  const change =
    message === 'offer_sent'
      ? serviceSupabase
          .from('offers')
          .update({ token_hash: link.tokenHash, expires_at: new Date(now + OFFER_LINK_MS).toISOString() })
          .eq('id', offer.id)
          .eq('status', 'sent')
      : serviceSupabase
          .from('onboarding_cases')
          .update({ token_hash: link.tokenHash, expires_at: new Date(now + ONBOARDING_LINK_MS).toISOString() })
          .eq('offer_id', offer.id)
          .eq('status', 'open')
  const { data: changed } = await change.gte('expires_at', new Date(now).toISOString()).select('id')
  return changed && changed.length > 0 ? link.url : null
}
