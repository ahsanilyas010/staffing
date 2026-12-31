// Offers and onboarding on the server (tables and functions of migration 018).
//
// Everything here uses the service role, so each caller must first check who is
// asking: requireHrAccess('offers') for HR, the link itself for a candidate.
// Never log a link, a salary or a file's contents.

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendCandidateOutreach } from '@/lib/outreach/dispatcher'
import { sha256Hex } from '@/lib/screening/audioSniff'
import { linkHash, offerMessage, type OfferMessage } from './links'

export const OFFERS_NOT_SET_UP = 'Offers and onboarding are not set up yet: database migration 018 has to be applied first.'

/** The one answer for unknown, expired, withdrawn and used links. */
export const INVALID_LINK = 'This link is not valid. It may have expired or been used already. Please ask HR for a new one.'

export const NO_STORE = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  'Referrer-Policy': 'no-referrer',
}

export function refuse(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status, headers: NO_STORE })
}

export interface LinkedOffer {
  id: string
  job_title: string
  employer_name: string
  location: string
  salary_pkr: number
  start_date: string
  probation_days: number
  pdf_path: string
  expires_at: string
}

/** The offer behind a link that can still be answered. Only reads. */
export async function loadOfferByToken(serviceSupabase: SupabaseClient, token: string): Promise<LinkedOffer | null> {
  const hash = linkHash(token)
  if (!hash) return null
  const { data, error } = await serviceSupabase
    .from('offers')
    .select('id, job_title, employer_name, location, salary_pkr, start_date, probation_days, pdf_path, pdf_sha256, expires_at')
    .eq('token_hash', hash)
    .eq('status', 'sent')
    .gte('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) console.error('[offer] Could not load the offer', { code: error.code })
  return data as LinkedOffer | null
}

export interface LinkedItem {
  item_key: string
  label: string
  required: boolean
  status: 'pending' | 'submitted' | 'approved' | 'returned'
  return_reason: string | null
}

export interface LinkedCase {
  id: string
  candidate_id: string
  expires_at: string
  offer: { job_title: string; employer_name: string; pdf_path: string; pdf_sha256: string }
  items: LinkedItem[]
}

/** The onboarding behind a link that is still open. Only reads. */
export async function loadCaseByToken(serviceSupabase: SupabaseClient, token: string): Promise<LinkedCase | null> {
  const hash = linkHash(token)
  if (!hash) return null
  const { data: found, error } = await serviceSupabase
    .from('onboarding_cases')
    .select('id, candidate_id, offer_id, expires_at')
    .eq('token_hash', hash)
    .eq('status', 'open')
    .gte('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) console.error('[onboard] Could not load the onboarding', { code: error.code })
  if (!found) return null

  const [{ data: offer }, { data: items }] = await Promise.all([
    serviceSupabase
      .from('offers')
      .select('job_title, employer_name, pdf_path, pdf_sha256')
      .eq('id', found.offer_id)
      .maybeSingle(),
    serviceSupabase
      .from('onboarding_items')
      .select('item_key, label, required, status, return_reason')
      .eq('case_id', found.id)
      .order('position'),
  ])
  if (!offer || !items) throw new Error('Could not load the onboarding.')
  return { id: found.id, candidate_id: found.candidate_id, expires_at: found.expires_at, offer, items: items as LinkedItem[] }
}

/** The stored offer letter, or null when it is missing. */
export async function downloadOfferPdf(
  serviceSupabase: SupabaseClient,
  path: string
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string } | null> {
  const { data, error } = await serviceSupabase.storage.from('offers').download(path)
  if (error || !data) {
    console.error('[offer] Could not read the offer letter')
    return null
  }
  const bytes = new Uint8Array(await data.arrayBuffer())
  return { bytes, sha256: sha256Hex(bytes) }
}

/** Sends the letter itself, so that no storage address ends up in a browser's history. */
export function pdfResponse(bytes: Uint8Array<ArrayBuffer>): NextResponse {
  return new NextResponse(bytes, {
    headers: { ...NO_STORE, 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="offer-letter.pdf"' },
  })
}

/** Deletes files that nothing points to any more. A failure is only logged. */
export async function removeFiles(serviceSupabase: SupabaseClient, bucket: 'offers' | 'onboarding', paths: (string | null | undefined)[]) {
  const existing = paths.filter((path): path is string => Boolean(path))
  if (existing.length === 0) return
  const { error } = await serviceSupabase.storage.from(bucket).remove(existing)
  if (error) console.error('[offers] Could not delete a replaced file', { bucket })
}

/** Records who opens the file, then sends them to a link that works for a minute. */
export async function openFileForHr(
  serviceSupabase: SupabaseClient,
  file: { bucket: 'offers' | 'onboarding'; path: string; offerId?: string; itemId?: string; userId: string }
): Promise<NextResponse> {
  const { error: recordErr } = await serviceSupabase
    .from('hr_file_opens')
    .insert({ offer_id: file.offerId ?? null, item_id: file.itemId ?? null, opened_by: file.userId })
  if (recordErr) {
    console.error('[offers] Could not record who opened a file', { code: recordErr.code })
    return refuse(500, 'The file could not be opened. Please try again.')
  }
  const { data, error } = await serviceSupabase.storage.from(file.bucket).createSignedUrl(file.path, 60)
  if (error || !data?.signedUrl) return refuse(500, 'The file could not be opened. Please try again.')
  return NextResponse.redirect(data.signedUrl, { status: 303, headers: NO_STORE })
}

export interface LinkDelivery {
  /** Shown to HR once. It is not stored anywhere. */
  link: string
  sent: boolean
  channel: string | null
  error: string | null
  quietHoursWarning: string | null
}

export async function sendOfferMessage(
  serviceSupabase: SupabaseClient,
  message: OfferMessage,
  params: { candidateId: string; applicationId: string; link: string; createdBy: string | null }
): Promise<LinkDelivery> {
  try {
    const { data: candidate } = await serviceSupabase
      .from('candidates')
      .select('first_name')
      .eq('id', params.candidateId)
      .maybeSingle()
    const text = offerMessage(message, candidate?.first_name, params.link)
    const result = await sendCandidateOutreach(serviceSupabase, {
      candidateId: params.candidateId,
      applicationId: params.applicationId,
      templateKey: message,
      subject: text.subject,
      bodyText: text.body,
      actionUrl: params.link,
      createdBy: params.createdBy,
    })
    return {
      link: params.link,
      sent: result.ok,
      channel: result.channel,
      error: result.ok ? null : result.error,
      quietHoursWarning: result.quietHoursWarning,
    }
  } catch {
    console.error('[offers] Could not send a message', { message })
    return { link: params.link, sent: false, channel: null, error: 'the message could not be sent', quietHoursWarning: null }
  }
}
