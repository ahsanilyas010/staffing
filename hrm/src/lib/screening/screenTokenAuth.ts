// Shared token lookup, expiry handling, and status guards for all public
// `/api/screen/[token]/*` routes. Eliminates duplicated auth/status checks.

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import type { ScreeningSessionStatus } from '@/lib/screening/voiceTypes'

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

export interface LoadedScreenSession {
  id: string
  role_track: 'bpo_sales' | 'bpo_support'
  question_set_version: string
  expires_at: string
  status: ScreeningSessionStatus
  consented_at: string | null
  consent_version: string | null
  started_at: string | null
  submitted_at: string | null
  firstName: string
}

export type ScreenSessionResult =
  | { ok: true; session: LoadedScreenSession }
  | { ok: false; response: NextResponse }

export interface LoadScreenSessionOptions {
  /** If true, returns 403 when `consented_at` is null. */
  requireConsent?: boolean
  /** If true, returns 409 when session is already submitted/evaluated. */
  rejectIfSubmitted?: boolean
}

export async function loadScreeningSessionByToken(
  supabase: SupabaseClient,
  rawToken: string | undefined,
  opts: LoadScreenSessionOptions = {}
): Promise<ScreenSessionResult> {
  if (!rawToken || !TOKEN_RE.test(rawToken)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid screening link' }, { status: 404 }),
    }
  }

  const tokenHash = hashSessionToken(rawToken)
  const { data: row, error } = await supabase
    .from('screening_sessions')
    .select(
      'id, role_track, question_set_version, expires_at, status, consented_at, consent_version, started_at, submitted_at, candidates(first_name)'
    )
    .eq('token_hash', tokenHash)
    .maybeSingle()

  if (error) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Could not load screening session' }, { status: 500 }),
    }
  }

  if (!row) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'This screening link is invalid or was removed.' },
        { status: 404 }
      ),
    }
  }

  const status = row.status as ScreeningSessionStatus

  if (status === 'withdrawn') {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'This voice screening invitation has been withdrawn.', status: 'withdrawn' },
        { status: 410 }
      ),
    }
  }

  const isExpired = new Date(row.expires_at).getTime() < Date.now()
  if (status === 'expired' || (isExpired && (status === 'invited' || status === 'started'))) {
    if (status !== 'expired') {
      await supabase
        .from('screening_sessions')
        .update({ status: 'expired' })
        .eq('id', row.id)
        .in('status', ['invited', 'started'])
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'This screening link has expired. Please ask HR for a fresh link.', status: 'expired' },
        { status: 410 }
      ),
    }
  }

  if (opts.rejectIfSubmitted && (status === 'submitted' || status === 'evaluated')) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'This screening has already been submitted.' },
        { status: 409 }
      ),
    }
  }

  if (opts.requireConsent && !row.consented_at) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Please accept consent before continuing.' },
        { status: 403 }
      ),
    }
  }

  const candidateObj = Array.isArray(row.candidates)
    ? row.candidates[0]
    : (row.candidates as { first_name?: string } | null)

  return {
    ok: true,
    session: {
      id: row.id as string,
      role_track: row.role_track as 'bpo_sales' | 'bpo_support',
      question_set_version: row.question_set_version as string,
      expires_at: row.expires_at as string,
      status,
      consented_at: (row.consented_at as string | null) ?? null,
      consent_version: (row.consent_version as string | null) ?? null,
      started_at: (row.started_at as string | null) ?? null,
      submitted_at: (row.submitted_at as string | null) ?? null,
      firstName: candidateObj?.first_name ?? 'Candidate',
    },
  }
}
