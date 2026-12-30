import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { CV_BUCKET } from '@/lib/cv'
import { isSafeCvStoragePath } from '@/lib/screening/textUtils'

export async function GET(_request: NextRequest, props: { params: Promise<{ candidateId: string }> }) {
  const params = await props.params
  const auth = await requireHrAccess('read')
  if (!auth.ok) return auth.response

  const { data: candidate, error } = await auth.supabase
    .from('candidates')
    .select('id, cv_file_path, cv_file_name')
    .eq('id', params.candidateId)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: 'Could not load candidate' }, { status: 500 })
  }
  if (!candidate || !isSafeCvStoragePath(candidate.cv_file_path)) {
    return NextResponse.json({ error: 'CV file not found' }, { status: 404 })
  }

  const { data: signed, error: signError } = await auth.supabase.storage
    .from(CV_BUCKET)
    .createSignedUrl(candidate.cv_file_path, 3600)

  if (signError || !signed?.signedUrl) {
    return NextResponse.json({ error: 'Could not create signed CV link' }, { status: 500 })
  }

  return NextResponse.json({
    url: signed.signedUrl,
    file_name: candidate.cv_file_name ?? candidate.cv_file_path,
  })
}
