import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import {
  buildAttemptStoragePath,
  isValidAudioExtension,
  MAX_AUDIO_ANSWER_BYTES,
  SCREENING_AUDIO_BUCKET,
} from '@/lib/screening/audioSniff'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import { VoiceTaskKeySchema } from '@/lib/screening/voiceSchemas'

const UploadUrlRequestSchema = z.object({
  taskKey: VoiceTaskKeySchema,
  ext: z.string().trim().toLowerCase().refine(isValidAudioExtension, 'Unsupported audio format'),
})

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  let body: z.infer<typeof UploadUrlRequestSchema>
  try {
    body = UploadUrlRequestSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid task or audio format' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const loaded = await loadScreeningSessionByToken(supabase, params.token, {
    requireConsent: true,
    rejectIfSubmitted: true,
  })
  if (!loaded.ok) return loaded.response
  const { session } = loaded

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

  // Fresh unique path per attempt + upsert: false prevents a reused 2-hour signed
  // upload URL from ever overwriting a previously confirmed recording.
  const storagePath = buildAttemptStoragePath(session.id, body.taskKey, body.ext)

  const { data: signed, error: signErr } = await supabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .createSignedUploadUrl(storagePath, { upsert: false })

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
