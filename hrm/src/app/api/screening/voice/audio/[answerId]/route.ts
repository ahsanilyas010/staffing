import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { SCREENING_AUDIO_BUCKET } from '@/lib/screening/audioSniff'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

export async function GET(_request: NextRequest, props: { params: Promise<{ answerId: string }> }) {
  const params = await props.params
  const auth = await requireHrAccess('read')
  if (!auth.ok) return auth.response

  if (!isUuid(params.answerId)) {
    return NextResponse.json({ error: 'Invalid answer id' }, { status: 400 })
  }

  const { data: answer, error } = await auth.supabase
    .from('screening_answers')
    .select('id, task_key, storage_path, mime_type, duration_seconds')
    .eq('id', params.answerId)
    .maybeSingle()

  if (error || !answer) {
    return NextResponse.json({ error: 'Recording not found' }, { status: 404 })
  }

  const serviceSupabase = createServiceClient()
  const { data: signed, error: signErr } = await serviceSupabase.storage
    .from(SCREENING_AUDIO_BUCKET)
    .createSignedUrl(answer.storage_path, 600)

  if (signErr || !signed?.signedUrl) {
    return NextResponse.json({ error: 'Could not generate audio playback link' }, { status: 500 })
  }

  return NextResponse.json({
    answerId: answer.id,
    taskKey: answer.task_key,
    mimeType: answer.mime_type,
    durationSeconds: Number(answer.duration_seconds) || 0,
    signedUrl: signed.signedUrl,
    expiresInSeconds: 600,
  })
}
