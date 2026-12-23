import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { appUrl } from '@/lib/appUrl'
import { requireHrAccess } from '@/lib/auth/guards'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { hashSessionToken } from '@/lib/screening/audioSniff'
import {
  pickNextQuestionSetVersion,
  QUESTION_SET_VERSIONS,
} from '@/lib/screening/voiceQuestions'

const InviteRequestSchema = z.object({
  candidateId: z.string().uuid(),
  roleTrack: z.enum(['bpo_sales', 'bpo_support']).default('bpo_sales'),
  applicationId: z.string().uuid().nullable().optional(),
  questionSetVersion: z.string().trim().optional(),
  expiresInDays: z.number().int().min(1).max(30).default(7),
})

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof InviteRequestSchema>
  try {
    body = InviteRequestSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid invite request' }, { status: 400 })
  }

  // Confirm candidate exists
  const { data: candidate, error: candErr } = await auth.supabase
    .from('candidates')
    .select('id, first_name, last_name, phone, phone_e164, email')
    .eq('id', body.candidateId)
    .maybeSingle()

  if (candErr || !candidate) {
    return NextResponse.json({ error: 'Candidate not found' }, { status: 404 })
  }

  // The invite comes with a message to copy, so stop here, not only when sending.
  const optOut = await checkCandidateOptOut(auth.supabase, {
    candidateId: candidate.id,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })
  if (optOut.optedOut) {
    return NextResponse.json(
      { error: `Do not contact this candidate. ${optOut.reason ?? ''}`.trim() },
      { status: 409 }
    )
  }

  // Look up active application if not explicitly supplied
  let applicationId: string | null = body.applicationId ?? null
  if (!applicationId) {
    const { data: activeApp } = await auth.supabase
      .from('applications')
      .select('id')
      .eq('candidate_id', candidate.id)
      .eq('status', 'active')
      .order('applied_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    applicationId = activeApp?.id ?? null
  }

  const questionSetVersion =
    body.questionSetVersion && QUESTION_SET_VERSIONS.includes(body.questionSetVersion)
      ? body.questionSetVersion
      : pickNextQuestionSetVersion(`${candidate.id}:${Date.now()}`)

  // Generate 256-bit URL-safe token; store ONLY its SHA-256 hash in Postgres
  const rawToken = randomBytes(32).toString('base64url')
  const tokenHash = hashSessionToken(rawToken)
  const expiresAt = new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000).toISOString()

  const { data: created, error: insertErr } = await auth.supabase
    .from('screening_sessions')
    .insert({
      candidate_id: candidate.id,
      application_id: applicationId,
      role_track: body.roleTrack,
      question_set_version: questionSetVersion,
      token_hash: tokenHash,
      expires_at: expiresAt,
      status: 'invited',
      invited_by: auth.user.id,
    })
    .select('id, role_track, question_set_version, expires_at, status, created_at')
    .single()

  if (insertErr || !created) {
    const missingTable = insertErr?.code === '42P01' || insertErr?.code === 'PGRST205'
    return NextResponse.json(
      {
        error: missingTable
          ? 'The screening_sessions table does not exist yet — run migration 014_voice_screening.sql first.'
          : 'Could not create voice screening invitation.',
      },
      { status: missingTable ? 503 : 500 }
    )
  }

  return NextResponse.json({
    sessionId: created.id,
    inviteUrl: appUrl(`/screen/${rawToken}`),
    expiresAt: created.expires_at,
    questionSetVersion: created.question_set_version,
    roleTrack: created.role_track,
    candidateName: `${candidate.first_name} ${candidate.last_name}`.trim(),
    candidatePhone: candidate.phone,
    candidateEmail: candidate.email,
  })
}
