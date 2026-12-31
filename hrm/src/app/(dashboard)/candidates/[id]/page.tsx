import { notFound } from 'next/navigation'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { createClient } from '@/lib/supabase/server'
import CandidateProfile from '@/components/CandidateProfile'
import type { OfferRow } from '@/components/OfferPanel'
import { hasHrLevel } from '@/lib/auth/guards'
import { loadLiveScripts, loadUsedScripts } from '@/lib/calls/callScriptServer'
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

  // Salaries are for admins and recruiters only.
  const canManageOffers = hasHrLevel(hrUser?.role, 'offers')
  const applicationId = applications?.[0]?.id ?? null
  const { data: offers, error: offersErr } = canManageOffers
    ? await supabase
        .from('offers')
        .select('id, job_title, employer_name, location, salary_pkr, start_date, probation_days, pdf_path, pdf_sha256, status, sent_at, expires_at')
        .eq('candidate_id', params.id)
        .order('created_at', { ascending: false })
        .limit(1)
    : { data: null, error: null }
  const offersNotReady = isMissingTable(offersErr)
    ? 'Offers are not set up yet: database migration 018 has to be applied first.'
    : offersErr
      ? 'Could not load the offer. Please reload the page.'
      : null

  // Both are empty while migration 019 is not applied.
  const [callScripts, usedScripts] = await Promise.all([
    loadLiveScripts(supabase),
    loadUsedScripts(
      supabase,
      'phone_calls',
      ((phoneCalls ?? []) as PhoneCallRow[]).filter((c) => c.role_track === 'general').map((c) => c.id)
    ),
  ])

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
      offer={canManageOffers ? { applicationId, row: (offers?.[0] ?? null) as OfferRow | null, notReady: offersNotReady, notLive: isLiveSite() ? null : NOT_LIVE_HR } : null}
      callScripts={callScripts}
      usedScripts={usedScripts}
      optOut={optOut}
      canWrite={hasHrLevel(hrUser?.role, 'write')}
      isAdmin={hasHrLevel(hrUser?.role, 'admin')}
    />
  )
}
