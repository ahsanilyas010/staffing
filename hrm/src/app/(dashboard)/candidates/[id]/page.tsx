import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import CandidateProfile from '@/components/CandidateProfile'
import { hasHrLevel } from '@/lib/auth/guards'
import { PHONE_CALL_COLUMNS, type PhoneCallRow } from '@/lib/calls/phoneCalls'
import { checkCandidateOptOut } from '@/lib/outreach/optOut'
import { missingPhoneCallSettings } from '@/lib/providers/voice'
import { isMissingTable } from '@/lib/supabase/missingTable'

export const revalidate = 0

export default async function CandidatePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const [
    { data: hrUser },
    { data: candidate, error: candidateError },
    { data: stages },
    { data: notes },
    { data: interviews },
    { data: applications },
    { data: phoneCalls, error: phoneCallsErr },
  ] = await Promise.all([
    supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle(),
    supabase
      .from('candidates')
      .select('*, stage:pipeline_stages(*), assignee:hr_users(id,full_name,email,role)')
      .eq('id', params.id)
      .maybeSingle(),
    supabase
      .from('pipeline_stages')
      .select('*')
      .order('order_index'),
    supabase
      .from('notes')
      .select('*, author:hr_users(id,full_name,email)')
      .eq('candidate_id', params.id)
      .order('created_at', { ascending: false }),
    supabase
      .from('interviews')
      .select('*, transcript:interview_transcripts(*)')
      .eq('candidate_id', params.id)
      .order('created_at', { ascending: false }),
    supabase
      .from('applications')
      .select('id, status, jobs(title)')
      .eq('candidate_id', params.id)
      .eq('status', 'active')
      .order('applied_at', { ascending: false }),
    supabase
      .from('phone_calls')
      .select(PHONE_CALL_COLUMNS)
      .eq('candidate_id', params.id)
      .order('created_at', { ascending: false })
      .limit(10),
  ])

  // 22P02: the address does not hold a valid id. Any other error is ours.
  if (candidateError && candidateError.code !== '22P02') {
    throw new Error(`Could not load the candidate: ${candidateError.message}`)
  }
  if (!candidate) notFound()

  const optOut = await checkCandidateOptOut(supabase, {
    candidateId: candidate.id,
    phoneE164: candidate.phone_e164,
    email: candidate.email,
  })

  const missingSettings = missingPhoneCallSettings()
  const callsNotReady = isMissingTable(phoneCallsErr)
    ? 'AI calls are not switched on yet: database migration 016 has to be applied first.'
    : missingSettings.length > 0
      ? `AI calls are not switched on yet. Missing in Vercel: ${missingSettings.join(', ')}.`
      : null

  // Fetch signed CV URL if candidate has a CV
  let cvUrl: string | null = null
  if (candidate.cv_file_path) {
    const { data: signed } = await supabase.storage
      .from('cvs')
      .createSignedUrl(candidate.cv_file_path, 3600)
    cvUrl = signed?.signedUrl ?? null
  }

  return (
    <CandidateProfile
      candidate={candidate}
      stages={stages ?? []}
      notes={notes ?? []}
      interviews={interviews ?? []}
      cvUrl={cvUrl}
      applications={(applications ?? []) as any}
      phoneCalls={(phoneCalls ?? []) as PhoneCallRow[]}
      callsNotReady={callsNotReady}
      optOut={optOut}
      canWrite={hasHrLevel(hrUser?.role, 'write')}
      isAdmin={hasHrLevel(hrUser?.role, 'admin')}
    />
  )
}
