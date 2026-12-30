import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import {
  isValidAttemptStoragePath,
  MAX_AUDIO_ANSWER_BYTES,
  MIN_AUDIO_ANSWER_BYTES,
  SCREENING_AUDIO_BUCKET,
  sha256Hex,
  sniffAudio,
} from '@/lib/screening/audioSniff'
import { loadScreeningSessionByToken } from '@/lib/screening/screenTokenAuth'
import { deriveAudioWarnings } from '@/lib/screening/voiceMetrics'
import { VoiceTaskKeySchema } from '@/lib/screening/voiceSchemas'

const ConfirmAnswerSchema = z.object({
  taskKey: VoiceTaskKeySchema,
  storagePath: z.string().trim().min(1).max(200),
  durationSeconds: z.number().min(0).max(300),
  timeToFirstWordMs: z.number().int().min(0).max(300_000).nullable().optional(),
  silenceRatio: z.number().min(0).max(1).nullable().optional(),
  audioWarnings: z
    .array(z.enum(['too_quiet', 'clipping', 'very_short', 'high_silence']))
    .max(6)
    .optional(),
})

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  let body: z.infer<typeof ConfirmAnswerSchema>
  try {
    body = ConfirmAnswerSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid answer confirmation payload' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const loaded = await loadScreeningSessionByToken(supabase, params.token, {
    requireConsent: true,
    rejectIfSubmitted: true,
  })
  if (!loaded.ok) return loaded.response
  const { session } = loaded

  // Ensure the storage path strictly matches this session, task, and random attempt format
  if (!isValidAttemptStoragePath(body.storagePath, session.id, body.taskKey)) {
    return NextResponse.json({ error: 'Storage path does not match session task' }, { status: 400 })
  }

  // Verify the uploaded file exists, check real size & magic bytes, and compute SHA-256
  const { data: blob, error: dlErr } = await supabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .download(body.storagePath)

  if (dlErr || !blob) {
    return NextResponse.json(
      { error: 'Uploaded audio file was not found in storage. Please retry.' },
      { status: 400 }
    )
  }

  const bytes = Buffer.from(await blob.arrayBuffer())
  if (bytes.length < MIN_AUDIO_ANSWER_BYTES || bytes.length > MAX_AUDIO_ANSWER_BYTES) {
    await supabase.storage.from(SCREENING_AUDIO_BUCKET).remove([body.storagePath])
    return NextResponse.json(
      { error: 'Audio recording size is outside the allowed limits.' },
      { status: 400 }
    )
  }

  const sniffed = sniffAudio(bytes)
  if (!sniffed) {
    await supabase.storage.from(SCREENING_AUDIO_BUCKET).remove([body.storagePath])
    return NextResponse.json(
      { error: 'Uploaded file is not a supported audio recording.' },
      { status: 400 }
    )
  }

  const fileHash = sha256Hex(bytes)
  const warnings = deriveAudioWarnings({
    durationSeconds: body.durationSeconds,
    silenceRatio: body.silenceRatio ?? null,
    existing: body.audioWarnings,
  })

  const { error: insertErr } = await supabase.from('screening_answers').insert({
    session_id: session.id,
    task_key: body.taskKey,
    storage_path: body.storagePath,
    mime_type: sniffed.mimeType,
    file_size_bytes: bytes.length,
    duration_seconds: Math.round(body.durationSeconds * 10) / 10,
    file_hash: fileHash,
    time_to_first_word_ms: body.timeToFirstWordMs ?? null,
    silence_ratio:
      body.silenceRatio !== null && body.silenceRatio !== undefined
        ? Math.round(body.silenceRatio * 1000) / 1000
        : null,
    audio_warnings: warnings,
  })

  if (insertErr) {
    if (insertErr.code === '23505') {
      // Remove duplicate unconfirmed upload so storage stays clean
      await supabase.storage.from(SCREENING_AUDIO_BUCKET).remove([body.storagePath])
      return NextResponse.json({ error: 'This task was already recorded.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Could not save answer record.' }, { status: 500 })
  }

  return NextResponse.json({
    ok: true,
    taskKey: body.taskKey,
    fileSizeBytes: bytes.length,
    mimeType: sniffed.mimeType,
    warnings,
  })
}
