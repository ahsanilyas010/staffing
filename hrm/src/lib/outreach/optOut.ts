// Single source of truth for candidate opt-outs (`public.candidate_opt_outs`).
// A candidate's opt-out ALWAYS wins across every outreach channel.
//
// Existing 'Do Not Contact' tagged candidates are backfilled into
// `candidate_opt_outs` inside migration 015 so there is strictly one opt-out table.

import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ASSORTED_COMPANY_ID, type OutreachChannel } from '@/lib/company/defaultCompany'
import { hashSessionToken } from '@/lib/screening/audioSniff'

export type OptOutChannel = 'all' | 'whatsapp' | 'sms' | 'email' | 'voice'
export type OptOutSource = 'opt_out_link' | 'candidate_stop' | 'hr_manual' | 'bounce'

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

export interface OptOutCheckResult {
  optedOut: boolean
  missingTables?: boolean
  reason: string | null
  channelsBlocked: OptOutChannel[]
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

  const { data: optRows, error: optErr } = await supabase
    .from('candidate_opt_outs')
    .select('channel, reason')
    .eq('company_id', companyId)
    .eq('candidate_id', params.candidateId)

  if (optErr) {
    // Fail closed even when migration 015 has not been applied yet:
    // never send outreach (including email) before candidate_opt_outs exists.
    if (optErr.code === '42P01' || optErr.code === 'PGRST205') {
      return {
        optedOut: true,
        missingTables: true,
        reason: 'Outreach is disabled until migration 015_companies_and_outreach.sql is applied.',
        channelsBlocked: ['all'],
      }
    }
    console.error('[opt-out] Failed to check candidate_opt_outs', {
      companyId,
      candidateId: params.candidateId,
      error: optErr.message,
    })
    return {
      optedOut: true,
      reason: 'Could not verify opt-out status (fail-closed)',
      channelsBlocked: ['all'],
    }
  }

  let effectiveRows = optRows ?? []

  // Also check duplicate candidate records sharing the same phone_e164 or email
  if (effectiveRows.length === 0 && (params.phoneE164 || params.email)) {
    const relatedIds = new Set<string>()
    if (params.phoneE164) {
      const { data: phonePeers } = await supabase
        .from('candidates')
        .select('id')
        .eq('phone_e164', params.phoneE164)
        .neq('id', params.candidateId)
        .limit(20)
      for (const p of phonePeers ?? []) {
        if (p?.id) relatedIds.add(String(p.id))
      }
    }
    if (params.email) {
      const { data: emailPeers } = await supabase
        .from('candidates')
        .select('id')
        .ilike('email', params.email)
        .neq('id', params.candidateId)
        .limit(20)
      for (const p of emailPeers ?? []) {
        if (p?.id) relatedIds.add(String(p.id))
      }
    }

    if (relatedIds.size > 0) {
      const { data: peerOpts, error: peerErr } = await supabase
        .from('candidate_opt_outs')
        .select('channel, reason')
        .eq('company_id', companyId)
        .in('candidate_id', Array.from(relatedIds))

      if (peerErr) {
        console.error('[opt-out] Failed to check peer candidate_opt_outs', {
          companyId,
          candidateId: params.candidateId,
          error: peerErr.message,
        })
        return {
          optedOut: true,
          reason: 'Could not verify opt-out status across matching phone/email (fail-closed)',
          channelsBlocked: ['all'],
        }
      }
      if (peerOpts && peerOpts.length > 0) {
        effectiveRows = peerOpts
      }
    }
  }

  if (effectiveRows.length === 0) {
    return { optedOut: false, reason: null, channelsBlocked: [] }
  }

  const channels = effectiveRows.map((r) => r.channel as OptOutChannel)
  if (channels.includes('all')) {
    const match = effectiveRows.find((r) => r.channel === 'all')
    return {
      optedOut: true,
      reason: (match?.reason as string | null) ?? 'Candidate opted out of all outreach',
      channelsBlocked: channels,
    }
  }

  if (params.channel && params.channel !== 'manual' && channels.includes(params.channel)) {
    const match = effectiveRows.find((r) => r.channel === params.channel)
    return {
      optedOut: true,
      reason: (match?.reason as string | null) ?? `Candidate opted out of ${params.channel}`,
      channelsBlocked: channels,
    }
  }

  return { optedOut: false, reason: null, channelsBlocked: channels }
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
      { onConflict: 'company_id,candidate_id,channel' }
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
