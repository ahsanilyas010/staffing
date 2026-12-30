import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { getCvEvaluatorConfig } from '@/lib/providers/cvEvaluator'
import { isOptedOutContact, loadOptedOutContacts } from '@/lib/outreach/optOut'
import { CV_CRITERIA_VERSION } from '@/lib/screening/rubrics'
import type { CvEvaluationRow, ScreeningCandidateRow } from '@/lib/screening/types'
import LoadError from '@/components/LoadError'
import CvRankingBoard from '@/components/CvRankingBoard'

export const revalidate = 0

export default async function CvRankingPage() {
  const supabase = createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Query only 001–007 columns so Step 3 works cleanly before 009 is applied
  const [
    { data: hrUser },
    { data: candidates, error: candidatesError },
    { data: evaluations, error: evalError },
    optedOut,
  ] = await Promise.all([
    user
      ? supabase.from('hr_users').select('role').eq('id', user.id).maybeSingle()
      : Promise.resolve({ data: null }),
    fetchAllRows<ScreeningCandidateRow>((from, to) => supabase
      .from('candidates')
      .select(
        'id, created_at, first_name, last_name, email, phone, phone_e164, country, preferred_role, experience_years, salary_expectation, cv_file_path, cv_file_name, linkedin_url, source, source_site, department, stage_id, stage:pipeline_stages(id,name,color,stage_type)'
      )
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
    ),
    fetchAllRows<CvEvaluationRow>((from, to) => supabase
      .from('cv_evaluations')
      .select('*')
      .eq('criteria_version', CV_CRITERIA_VERSION)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
    ),
    loadOptedOutContacts(supabase),
  ])

  const tableMissing = Boolean(
    evalError && (evalError.code === '42P01' || evalError.code === 'PGRST205')
  )
  // Without the scores everyone would look unscored, and HR might pay to score them again.
  if (candidatesError || (evalError && !tableMissing)) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">CV Ranking</h1>
        <LoadError what="the CV ranking" />
      </div>
    )
  }

  const canWrite = ['admin', 'recruiter', 'hiring_manager'].includes(hrUser?.role ?? '')
  const evaluatorConfig = getCvEvaluatorConfig()

  // If the opt-out list did not load, mark everyone rather than no one.
  const dncCandidateIds = (candidates ?? [])
    .filter((c) => !optedOut || isOptedOutContact(optedOut, c))
    .map((c) => c.id)

  return (
    <CvRankingBoard
      candidates={candidates ?? []}
      evaluations={tableMissing ? [] : (evaluations ?? [])}
      dncCandidateIds={dncCandidateIds}
      canWrite={canWrite}
      tableMissing={tableMissing}
      evaluatorConfig={evaluatorConfig}
    />
  )
}
