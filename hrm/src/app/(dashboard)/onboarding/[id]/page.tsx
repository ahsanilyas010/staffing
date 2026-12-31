import { notFound } from 'next/navigation'
import OffersClosed from '@/components/OffersClosed'
import OnboardingReview, { type ReviewCase } from '@/components/OnboardingReview'
import { hasHrLevel } from '@/lib/auth/guards'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { createClient } from '@/lib/supabase/server'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { isUuid } from '@/lib/uploads'

export const revalidate = 0

export default async function OnboardingCasePage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: hrUser } = await supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle()
  if (!hasHrLevel(hrUser?.role, 'offers')) return <OffersClosed title="Onboarding" reason="role" />
  if (!isUuid(id)) notFound()

  const { data, error } = await supabase
    .from('onboarding_cases')
    .select(
      `id, status, candidate_id, expires_at, confirmed_at, candidates(first_name, last_name),
       offer:offers(id, job_title, employer_name, start_date, probation_days, pdf_path, pdf_sha256, documents_deleted_at, employees(status, left_at)),
       items:onboarding_items(id, item_key, label, required, position, status, file_path, submitted_at, signed_pdf_sha256, return_reason)`
    )
    .eq('id', id)
    .order('position', { referencedTable: 'items' })
    .maybeSingle()
  if (isMissingTable(error)) return <OffersClosed title="Onboarding" reason="not_set_up" />
  if (error) throw new Error(`Could not load the onboarding: ${error.message}`)
  if (!data) notFound()

  return <OnboardingReview data={data as unknown as ReviewCase} linkExpired={Date.parse(data.expires_at) <= Date.now()} notLive={isLiveSite() ? null : NOT_LIVE_HR} />
}
