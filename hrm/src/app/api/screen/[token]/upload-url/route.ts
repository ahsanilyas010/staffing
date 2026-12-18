import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import {
  buildAnswerStoragePath,
  hashSessionToken,
  isValidAudioExtension,
  MAX_AUDIO_ANSWER_BYTES,
  SCREENING_AUDIO_BUCKET,
} from '@/lib/screening/audioSniff'
import { VoiceTaskKeySchema } from '@/lib/screening/voiceSchemas'

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

const UploadUrlRequestSchema = z.object({
  taskKey: VoiceTaskKeySchema,
  ext: z.string().trim().toLowerCase().refine(isValidAudioExtension, 'Unsupported audio format'),
})

export async function POST(
  request: NextRequest,
  { params }: { params: { token: string } }
) {
  if (!TOKEN_RE.test(params.token ?? '')) {
    return NextResponse.json({ error: 'Invalid screening link' }, { status: 404 })
  }

  let body: z.infer<typeof UploadUrlRequestSchema>
  try {
    body = UploadUrlRequestSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid task or audio format' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const tokenHash = hashSessionToken(params.token)

  const { data: session } = await supabase
    .from('screening_sessions')
    .select('id, status, expires_at, consented_at')
    .eq('token_hash', tokenHash)
    .maybeSingle()

  if (!session) {
    return NextResponse.json({ error: 'Screening link not found' }, { status: 404 })
  }

  if (session.status === 'withdrawn' || session.status === 'expired' || new Date(session.expires_at).getTime() < Date.now()) {
    return NextResponse.json({ error: 'This screening link is no longer active.' }, { status: 410 })
  }

  if (session.status === 'submitted' || session.status === 'evaluated') {
    return NextResponse.json({ error: 'This screening has already been submitted.' }, { status: 409 })
  }

  if (!session.consented_at) {
    return NextResponse.json({ error: 'Please accept consent before recording.' }, { status: 403 })
  }

  // Enforce one take per task: refuse if this task is already confirmed.
  const { data: existingAnswer } = await supabase
    .from('screening_answers')
    .select('id')
    .eq('session_id', session.id)
    .eq('task_key', body.taskKey)
    .maybeSingle()

  if (existingAnswer) {
    return NextResponse.json(
      { error: 'This task has already been recorded and cannot be retaken.' },
      { status: 409 }
    )
  }

  const storagePath = buildAnswerStoragePath(session.id, body.taskKey, body.ext)

  const { data: signed, error: signErr } = await supabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .createSignedUploadUrl(storagePath, { upsert: true })

  if (signErr || !signed) {
    return NextResponse.json(
      { error: 'Could not prepare upload link. Please check your connection and retry.' },
      { status: 500 }
    )
  }

  return NextResponse.json({
    path: signed.path,
    signedUrl: signed.signedUrl,
    token: signed.token,
    maxBytes: MAX_AUDIO_ANSWER_BYTES,
  })
}
