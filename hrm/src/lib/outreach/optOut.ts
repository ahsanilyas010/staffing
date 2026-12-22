// Single source of truth for candidate opt-outs (`public.candidate_opt_outs`).
// A candidate's opt-out ALWAYS wins across every outreach channel.
//
// Existing 'Do Not Contact' tagged candidates are backfilled into
// `candidate_opt_outs` inside migration 015 so there is strictly one opt-out table.

import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ASSORTED_COMPANY_ID, type OutreachChannel } from '@/lib/company/defaultCompany'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import { fetchAllRows } from '@/lib/supabase/fetchAll'

export type OptOutChannel = 'all' | 'whatsapp' | 'sms' | 'email' | 'voice'
export type OptOutSource = 'opt_out_link' | 'candidate_stop' | 'hr_manual' | 'bounce'

/** Adding this tag also records an opt-out (a trigger in migration 015). */
const DO_NOT_CONTACT_TAG = 'Do Not Contact'

const STOP_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'])

export function isStopKeyword(messageBody: string | null | undefined): boolean {
  if (!messageBody) return false
  return STOP_KEYWORDS.has(messageBody.trim().toUpperCase())
}

export function createOptOutToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(16).toString('base64url')
  return { rawToken, tokenHash: hashSessionToken(rawToken) }
}

export function appendOptOutFooter(body: string, optOutUrl: string): string {
  const trimmed = body.trim()
  if (trimmed.includes(optOutUrl)) return trimmed
  return `${trimmed}\n\nOpt out: ${optOutUrl}`
}

/** One opt-out that applies to a person, possibly saved on a duplicate record. */
export interface OptOutRecord {
  candidateId: string
  channel: OptOutChannel
  reason: string | null
  source: OptOutSource
  createdAt: string
}

export interface OptOutCheckResult {
  optedOut: boolean
  missingTables?: boolean
  reason: string | null
  channelsBlocked: OptOutChannel[]
  records: OptOutRecord[]
}

const OPT_OUT_COLUMNS = 'candidate_id, channel, reason, source, created_at'

function toRecord(row: Record<string, unknown>): OptOutRecord {
  return {
    candidateId: row.candidate_id as string,
    channel: row.channel as OptOutChannel,
    reason: (row.reason as string | null) ?? null,
    source: row.source as OptOutSource,
    createdAt: row.created_at as string,
  }
}

function blockedBecauseUnverified(reason: string): OptOutCheckResult {
  return { optedOut: true, reason, channelsBlocked: ['all'], records: [] }
}

/** Ids of other candidate records with the same phone number or email. */
async function findDuplicateCandidateIds(
  supabase: SupabaseClient,
  params: { candidateId: string; phoneE164?: string | null; email?: string | null }
): Promise<{ ids: string[]; error: string | null }> {
  const ids = new Set<string>()
  if (params.phoneE164) {
    const { data, error } = await supabase
      .from('candidates')
      .select('id')
      .eq('phone_e164', params.phoneE164)
      .neq('id', params.candidateId)
      .limit(20)
    if (error) return { ids: [], error: error.message }
    for (const row of data ?? []) ids.add(String(row.id))
  }
  if (params.email) {
    const { data, error } = await supabase
      .from('candidates')
      .select('id')
      // ilike ignores case. Escape its wildcards: "_" is common in emails.
      .ilike('email', params.email.replace(/[\\%_]/g, '\\$&'))
      .neq('id', params.candidateId)
      .limit(20)
    if (error) return { ids: [], error: error.message }
    for (const row of data ?? []) ids.add(String(row.id))
  }
  return { ids: Array.from(ids), error: null }
}

export async function checkCandidateOptOut(
  supabase: SupabaseClient,
  params: {
    companyId?: string
    candidateId: string
    channel?: OutreachChannel | 'voice'
    phoneE164?: string | null
    email?: string | null
  }
): Promise<OptOutCheckResult> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID

  const { data: ownRows, error: ownErr } = await supabase
    .from('candidate_opt_outs')
    .select(OPT_OUT_COLUMNS)
    .eq('company_id', companyId)
    .eq('candidate_id', params.candidateId)

  if (ownErr) {
    // Fail closed even when migration 015 has not been applied yet:
    // never send outreach (including email) before candidate_opt_outs exists.
    if (ownErr.code === '42P01' || ownErr.code === 'PGRST205') {
      return {
        ...blockedBecauseUnverified(
          'Outreach is disabled until migration 015_companies_and_outreach.sql is applied.'
        ),
        missingTables: true,
      }
    }
    console.error('[opt-out] Failed to check candidate_opt_outs', {
      companyId,
      candidateId: params.candidateId,
      error: ownErr.message,
    })
    return blockedBecauseUnverified('Could not verify opt-out status (fail-closed)')
  }

  // The same person may have applied twice, so an opt-out on any record with
  // the same phone number or email counts for all of them.
  const duplicates = await findDuplicateCandidateIds(supabase, params)
  let duplicateRows: Record<string, unknown>[] = []
  let duplicateErr = duplicates.error
  if (duplicates.ids.length > 0) {
    const { data, error } = await supabase
      .from('candidate_opt_outs')
      .select(OPT_OUT_COLUMNS)
      .eq('company_id', companyId)
      .in('candidate_id', duplicates.ids)
    duplicateErr = error?.message ?? null
    duplicateRows = data ?? []
  }
  if (duplicateErr) {
    console.error('[opt-out] Failed to check duplicate candidate records', {
      companyId,
      candidateId: params.candidateId,
      error: duplicateErr,
    })
    return blockedBecauseUnverified(
      'Could not verify opt-out status across matching phone/email (fail-closed)'
    )
  }

  const records = [...(ownRows ?? []), ...duplicateRows].map(toRecord)
  const channelsBlocked = Array.from(new Set(records.map((r) => r.channel)))

  const blocking =
    records.find((r) => r.channel === 'all') ??
    (params.channel && params.channel !== 'manual'
      ? records.find((r) => r.channel === params.channel)
      : undefined)
  if (!blocking) return { optedOut: false, reason: null, channelsBlocked, records }

  return {
    optedOut: true,
    reason:
      blocking.reason ??
      (blocking.channel === 'all'
        ? 'Candidate opted out of all outreach'
        : `Candidate opted out of ${blocking.channel}`),
    channelsBlocked,
    records,
  }
}

/** Contact details of everyone who opted out of all messages, for lists. */
export interface OptedOutContacts {
  ids: Set<string>
  phones: Set<string>
  emails: Set<string>
}

/** Returns null when the list could not be loaded: treat everyone as unverified. */
export async function loadOptedOutContacts(
  supabase: SupabaseClient,
  companyId: string = ASSORTED_COMPANY_ID
): Promise<OptedOutContacts | null> {
  const { data, error } = await fetchAllRows<{
    candidate_id: string
    candidates: OptOutContact | OptOutContact[] | null
  }>((from, to) =>
    supabase
      .from('candidate_opt_outs')
      .select('candidate_id, candidates(phone_e164, email)')
      .eq('company_id', companyId)
      .eq('channel', 'all')
      .order('id', { ascending: true })
      .range(from, to)
  )
  if (!data) {
    console.error('[opt-out] Could not load the opt-out list', { companyId, error: error?.message })
    return null
  }

  const contacts: OptedOutContacts = { ids: new Set(), phones: new Set(), emails: new Set() }
  for (const row of data) {
    contacts.ids.add(row.candidate_id)
    const person = Array.isArray(row.candidates) ? row.candidates[0] : row.candidates
    if (person?.phone_e164) contacts.phones.add(person.phone_e164)
    if (person?.email) contacts.emails.add(person.email.trim().toLowerCase())
  }
  return contacts
}

interface OptOutContact {
  phone_e164: string | null
  email: string | null
}

export function isOptedOutContact(
  contacts: OptedOutContacts,
  candidate: { id: string } & OptOutContact
): boolean {
  return (
    contacts.ids.has(candidate.id) ||
    (candidate.phone_e164 !== null && contacts.phones.has(candidate.phone_e164)) ||
    (candidate.email !== null && contacts.emails.has(candidate.email.trim().toLowerCase()))
  )
}

/** An opt-out the candidate made. HR may not undo one of these on its own. */
export function isCandidateMadeOptOut(source: OptOutSource): boolean {
  return source === 'opt_out_link' || source === 'candidate_stop'
}

export async function recordCandidateOptOut(
  supabase: SupabaseClient,
  params: {
    companyId?: string
    candidateId: string
    channel: OptOutChannel
    reason?: string | null
    source: OptOutSource
    createdBy?: string | null
  }
): Promise<{ ok: boolean; error: string | null }> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID

  const { error } = await supabase
    .from('candidate_opt_outs')
    .upsert(
      {
        company_id: companyId,
        candidate_id: params.candidateId,
        channel: params.channel,
        reason: params.reason ?? null,
        source: params.source,
        created_by: params.createdBy ?? null,
      },
      {
        onConflict: 'company_id,candidate_id,channel',
        // HR marking someone again must not replace the candidate's own opt-out.
        ignoreDuplicates: params.source === 'hr_manual',
      }
    )

  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') {
      return { ok: false, error: 'Migration 015_companies_and_outreach.sql is not applied yet.' }
    }
    console.error('[opt-out] Failed to record candidate_opt_outs', {
      companyId,
      candidateId: params.candidateId,
      error: error.message,
    })
    return { ok: false, error: error.message }
  }

  return { ok: true, error: null }
}

/** Removes every opt-out saved on one candidate record, and its tag. */
export async function removeCandidateOptOut(
  supabase: SupabaseClient,
  params: { companyId?: string; candidateId: string }
): Promise<{ ok: boolean; error: string | null }> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID

  // The tag goes first. If the second step fails, the person stays opted out.
  const { data: tag, error: tagErr } = await supabase
    .from('tags')
    .select('id')
    .eq('name', DO_NOT_CONTACT_TAG)
    .maybeSingle()
  if (tagErr) return { ok: false, error: tagErr.message }
  if (tag) {
    const { error } = await supabase
      .from('candidate_tags')
      .delete()
      .eq('candidate_id', params.candidateId)
      .eq('tag_id', tag.id)
    if (error) return { ok: false, error: error.message }
  }

  const { error } = await supabase
    .from('candidate_opt_outs')
    .delete()
    .eq('company_id', companyId)
    .eq('candidate_id', params.candidateId)
  return { ok: !error, error: error?.message ?? null }
}
