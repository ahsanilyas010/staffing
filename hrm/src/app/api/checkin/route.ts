import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'
import { findCandidateIdsByPhone } from '@/lib/candidatesByPhone'
import { CHECKIN_GENERIC_ERROR } from '@/lib/checkin'
import { normalizePhone } from '@/lib/phone'

// Check-in lock rules:
//   1. Requires an authenticated HR staff session with write access (no public access).
//   2. Returns ONE identical generic error for unknown numbers, malformed input, or no
//      nearby interview — preventing phone-number enumeration.
//   3. Returns zero candidate PII (no full name) on check-in confirmation.
//   Note: Do not deploy this page on an unattended lobby tablet — a dedicated kiosk
//   credential with check-in-only scope belongs in Step 5.

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const body = await request.json().catch(() => null)
  const rawPhone = typeof body?.phone === 'string' ? body.phone.trim() : ''
  if (!rawPhone || rawPhone.length > 32 || !normalizePhone(rawPhone)) {
    return NextResponse.json({ error: CHECKIN_GENERIC_ERROR }, { status: 404 })
  }

  const ids = await findCandidateIdsByPhone(auth.supabase, rawPhone)
  if (ids.length === 0) {
    return NextResponse.json({ error: CHECKIN_GENERIC_ERROR }, { status: 404 })
  }

  const windowStart = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  const windowEnd = new Date(Date.now() + 30 * 60 * 1000).toISOString()

  const { data: interview } = await auth.supabase
    .from('interviews')
    .select('id, scheduled_at, status')
    .in('candidate_id', ids)
    .eq('status', 'scheduled')
    .gte('scheduled_at', windowStart)
    .lte('scheduled_at', windowEnd)
    .order('scheduled_at')
    .limit(1)
    .maybeSingle()

  if (!interview) {
    return NextResponse.json({ error: CHECKIN_GENERIC_ERROR }, { status: 404 })
  }

  const { error: updateErr } = await auth.supabase
    .from('interviews')
    .update({ checked_in_at: new Date().toISOString() })
    .eq('id', interview.id)

  if (updateErr) {
    return NextResponse.json({ error: CHECKIN_GENERIC_ERROR }, { status: 500 })
  }

  await logActivity(auth.supabase, {
    entityType: 'interview',
    entityId: interview.id,
    actor: auth.user.id,
    action: 'checked_in',
    reason: 'HR check-in',
  })

  return NextResponse.json({
    checked_in: true,
    scheduled_at: interview.scheduled_at,
  })
}
