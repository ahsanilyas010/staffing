import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { hasHrLevel, requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import {
  isCandidateMadeOptOut,
  recordCandidateOptOut,
  removeCandidateOptOut,
  type OptOutSource,
} from '@/lib/outreach/optOut'
import { createServiceClient } from '@/lib/supabase/service'

const OptOutSchema = z.object({
  candidateId: z.string().uuid(),
  channel: z.enum(['all', 'whatsapp', 'sms', 'email', 'voice']).default('all'),
  reason: z.string().trim().max(300).optional(),
})

const UndoSchema = z.object({
  candidateId: z.string().uuid(),
  reason: z.string().trim().max(300).optional(),
})

const MIN_UNDO_REASON = 5

// The opt-out row is gone after an undo, so the candidate's notes keep the history.
async function addNote(
  supabase: SupabaseClient,
  params: { candidateId: string; authorId: string; content: string }
) {
  const { error } = await supabase.from('notes').insert({
    candidate_id: params.candidateId,
    author_id: params.authorId,
    content: params.content,
    note_type: 'general',
  })
  if (error) console.error('[opt-out] Could not add the note', { error: error.message })
}

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof OptOutSchema>
  try {
    body = OptOutSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid opt-out payload' }, { status: 400 })
  }

  const reason = body.reason || 'Recorded by HR'
  const serviceSupabase = createServiceClient()
  const saved = await recordCandidateOptOut(serviceSupabase, {
    companyId: ASSORTED_COMPANY_ID,
    candidateId: body.candidateId,
    channel: body.channel,
    reason,
    source: 'hr_manual',
    createdBy: auth.user.id,
  })

  if (!saved.ok) {
    return NextResponse.json({ error: saved.error ?? 'Could not record opt-out' }, { status: 500 })
  }

  await addNote(auth.supabase, {
    candidateId: body.candidateId,
    authorId: auth.user.id,
    content: `Marked "Do Not Contact"${body.channel === 'all' ? '' : ` for ${body.channel}`}. Reason: ${reason}`,
  })
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof UndoSchema>
  try {
    body = UndoSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const serviceSupabase = createServiceClient()
  const { data: rows, error } = await serviceSupabase
    .from('candidate_opt_outs')
    .select('source')
    .eq('company_id', ASSORTED_COMPANY_ID)
    .eq('candidate_id', body.candidateId)
  if (error) {
    return NextResponse.json({ error: 'Could not read the opt-out' }, { status: 500 })
  }
  if (!rows || rows.length === 0) {
    return NextResponse.json({ error: 'This candidate is not marked Do Not Contact' }, { status: 404 })
  }

  // Messaging someone again after they asked us to stop needs their consent.
  const candidateMade = rows.some((r) => isCandidateMadeOptOut(r.source as OptOutSource))
  if (candidateMade && !hasHrLevel(auth.role, 'admin')) {
    return NextResponse.json(
      { error: 'The candidate opted out themselves, so only an admin can undo it.' },
      { status: 403 }
    )
  }
  if (candidateMade && (body.reason ?? '').length < MIN_UNDO_REASON) {
    return NextResponse.json(
      { error: 'Write how the candidate agreed to be contacted again.' },
      { status: 400 }
    )
  }

  const removed = await removeCandidateOptOut(serviceSupabase, {
    companyId: ASSORTED_COMPANY_ID,
    candidateId: body.candidateId,
  })
  if (!removed.ok) {
    console.error('[opt-out] Could not remove the opt-out', { error: removed.error })
    return NextResponse.json({ error: 'Could not undo Do Not Contact' }, { status: 500 })
  }

  await addNote(auth.supabase, {
    candidateId: body.candidateId,
    authorId: auth.user.id,
    content: `"Do Not Contact" removed${candidateMade ? ' (the candidate had opted out themselves)' : ''}.${
      body.reason ? ` Reason: ${body.reason}` : ''
    }`,
  })
  return NextResponse.json({ ok: true })
}
