import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { CV_BUCKET } from '@/lib/cv'
import { recordUsageEvent } from '@/lib/metering/usageLedger'
import { isOptedOutContact, loadOptedOutContacts } from '@/lib/outreach/optOut'
import { evaluateCv, getCvEvaluatorConfig } from '@/lib/providers/cvEvaluator'
import { extractCvTextFromBuffer } from '@/lib/screening/cvTextExtractor'
import { CV_CRITERIA_VERSION, CV_SCHEMA_VERSION } from '@/lib/screening/rubrics'
import { isSafeCvStoragePath, stripCvPii } from '@/lib/screening/textUtils'
import type { CvEvaluationOutcome } from '@/lib/screening/types'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { createServiceClient } from '@/lib/supabase/service'

export const maxDuration = 60

const BatchRequestSchema = z.object({
  mode: z.enum(['unscored', 'retry_failed', 'rescore_ids']).default('unscored'),
  candidateIds: z.array(z.string().uuid()).max(10).optional(),
  excludeCandidateIds: z.array(z.string().uuid()).max(500).optional(),
  limit: z.number().int().min(1).max(10).default(4),
})

interface CandidateBatchRow {
  id: string
  first_name: string
  last_name: string
  email: string
  phone: string | null
  phone_e164: string | null
  preferred_role: string | null
  experience_years: string | null
  cv_file_path: string | null
  cv_file_name: string | null
}

interface ExistingEvalLite {
  candidate_id: string
  cv_file_path: string
  outcome: CvEvaluationOutcome
  created_at: string
}

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const config = getCvEvaluatorConfig()
  if (!config.configured || !config.modelId) {
    return NextResponse.json(
      {
        error: `CV evaluator is not configured. Set ${config.missing.join(' and ')} in your environment.`,
      },
      { status: 503 }
    )
  }

  let body: z.infer<typeof BatchRequestSchema>
  try {
    const raw = await request.json().catch(() => ({}))
    body = BatchRequestSchema.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  // Every row is needed here: past the 1,000-row limit a missing evaluation
  // would look like an unscored CV and be paid for again.
  const [
    { data: candidates, error: candErr },
    { data: existingEvals, error: evalErr },
    optedOut,
  ] = await Promise.all([
    fetchAllRows<CandidateBatchRow>((from, to) =>
      auth.supabase
        .from('candidates')
        .select(
          'id, first_name, last_name, email, phone, phone_e164, preferred_role, experience_years, cv_file_path, cv_file_name'
        )
        .not('cv_file_path', 'is', null)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    fetchAllRows<ExistingEvalLite>((from, to) =>
      auth.supabase
        .from('cv_evaluations')
        .select('candidate_id, cv_file_path, outcome, created_at')
        .eq('criteria_version', CV_CRITERIA_VERSION)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    loadOptedOutContacts(auth.supabase),
  ])

  if (candErr) {
    return NextResponse.json({ error: 'Could not load candidates' }, { status: 500 })
  }
  if (evalErr) {
    const missingTable = evalErr.code === '42P01' || evalErr.code === 'PGRST205'
    return NextResponse.json(
      {
        error: missingTable
          ? 'The cv_evaluations table does not exist yet — run migration 011_cv_evaluations.sql first.'
          : 'Could not load existing CV evaluations',
      },
      { status: missingTable ? 503 : 500 }
    )
  }
  if (!optedOut) {
    return NextResponse.json(
      {
        error:
          'Could not verify candidate opt-outs (fail-closed); CV scoring aborted. If this keeps happening, check that migration 015 is applied.',
      },
      { status: 503 }
    )
  }

  // Latest evaluation per candidate for the active criteria version
  const latestByCandidate = new Map<string, ExistingEvalLite>()
  for (const row of existingEvals ?? []) {
    if (!latestByCandidate.has(row.candidate_id)) {
      latestByCandidate.set(row.candidate_id, row)
    }
  }

  // Someone who opted out on one record is left out on every record that has
  // the same phone number or email.
  const allWithCv = (candidates ?? []).filter((c) => !isOptedOutContact(optedOut, c))

  const isUnscored = (c: CandidateBatchRow): boolean => {
    const latest = latestByCandidate.get(c.id)
    if (!latest) return true
    // Re-score if candidate later uploaded a different CV file
    return latest.cv_file_path !== c.cv_file_path
  }

  const isFailed = (c: CandidateBatchRow): boolean => {
    const latest = latestByCandidate.get(c.id)
    return Boolean(latest && latest.outcome === 'failed' && latest.cv_file_path === c.cv_file_path)
  }

  const excluded = new Set(body.excludeCandidateIds ?? [])

  let queue: CandidateBatchRow[] = []
  if (body.mode === 'rescore_ids') {
    const wanted = new Set(body.candidateIds ?? [])
    queue = allWithCv.filter((c) => wanted.has(c.id)).slice(0, body.limit)
  } else if (body.mode === 'retry_failed') {
    queue = allWithCv.filter((c) => !excluded.has(c.id) && isFailed(c)).slice(0, body.limit)
  } else {
    queue = allWithCv.filter((c) => !excluded.has(c.id) && isUnscored(c)).slice(0, body.limit)
  }

  const modelId = config.modelId

  const evaluateOne = async (
    candidate: CandidateBatchRow
  ): Promise<{ candidate_id: string; outcome: CvEvaluationOutcome; error?: string }> => {
    const cvPath = candidate.cv_file_path ?? ''

    if (!isSafeCvStoragePath(cvPath)) {
      const reason = 'Invalid CV storage path format — review manually'
      await auth.supabase.from('cv_evaluations').insert({
        candidate_id: candidate.id,
        criteria_version: CV_CRITERIA_VERSION,
        cv_file_path: cvPath || 'invalid',
        cv_file_hash: null,
        outcome: 'unreadable',
        error_text: reason,
        schema_version: CV_SCHEMA_VERSION,
        model_id: 'extractor',
        evaluated_by: auth.user.id,
      })
      return { candidate_id: candidate.id, outcome: 'unreadable', error: reason }
    }

    let fileHash: string | null = null
    try {
      const { data: blob, error: dlErr } = await auth.supabase.storage
        .from(CV_BUCKET)
        .download(cvPath)

      if (dlErr || !blob) {
        const msg = `Could not download CV from storage: ${dlErr?.message ?? 'file missing'}`
        await auth.supabase.from('cv_evaluations').insert({
          candidate_id: candidate.id,
          criteria_version: CV_CRITERIA_VERSION,
          cv_file_path: cvPath,
          cv_file_hash: null,
          outcome: 'failed',
          error_text: msg.slice(0, 400),
          schema_version: CV_SCHEMA_VERSION,
          model_id: modelId,
          evaluated_by: auth.user.id,
        })
        return { candidate_id: candidate.id, outcome: 'failed', error: msg }
      }

      const buffer = Buffer.from(await blob.arrayBuffer())
      const extracted = await extractCvTextFromBuffer(buffer, cvPath)
      fileHash = extracted.hash

      if (!extracted.ok) {
        await auth.supabase.from('cv_evaluations').insert({
          candidate_id: candidate.id,
          criteria_version: CV_CRITERIA_VERSION,
          cv_file_path: cvPath,
          cv_file_hash: fileHash,
          outcome: extracted.outcome,
          error_text: extracted.reason.slice(0, 400),
          schema_version: CV_SCHEMA_VERSION,
          model_id: 'extractor',
          evaluated_by: auth.user.id,
        })
        return { candidate_id: candidate.id, outcome: extracted.outcome, error: extracted.reason }
      }

      const strippedText = stripCvPii(extracted.text, candidate)
      const evalResult = await evaluateCv({
        strippedText,
        rawTextForVerification: extracted.text,
        preferredRoleHint: candidate.preferred_role,
        experienceHint: candidate.experience_years,
      })

      const { data: savedEval, error: insertErr } = await auth.supabase
        .from('cv_evaluations')
        .insert({
          candidate_id: candidate.id,
          criteria_version: CV_CRITERIA_VERSION,
          cv_file_path: cvPath,
          cv_file_hash: fileHash,
          outcome: 'scored',
          error_text: null,
          schema_version: CV_SCHEMA_VERSION,
          criterion_scores: evalResult.criterionScores,
          evidence_quotes: evalResult.evidenceQuotes,
          extracted_signals: evalResult.extractedSignals,
          parsed_summary: evalResult.parsedSummary,
          model_id: evalResult.modelId,
          evaluated_by: auth.user.id,
        })
        .select('id')
        .maybeSingle()

      if (insertErr) {
        throw new Error(`Could not save evaluation: ${insertErr.message}`)
      }

      // Idempotent billable usage record keyed by candidate + CV content hash
      // so re-scoring the exact same CV file never bills twice.
      const serviceSupabase = createServiceClient()
      await recordUsageEvent(serviceSupabase, {
        companyId: ASSORTED_COMPANY_ID,
        eventType: 'cv_score',
        referenceKey: `cv:${candidate.id}:${fileHash ?? cvPath}`,
        quantity: 1,
        provider: 'gemini',
        modelOrChannel: evalResult.modelId,
        referenceType: 'cv_evaluation',
        referenceId: (savedEval?.id as string | undefined) ?? null,
        createdBy: auth.user.id,
      })

      return { candidate_id: candidate.id, outcome: 'scored' }
    } catch (err) {
      const msg = (err as Error).message.slice(0, 400)
      await auth.supabase.from('cv_evaluations').insert({
        candidate_id: candidate.id,
        criteria_version: CV_CRITERIA_VERSION,
        cv_file_path: cvPath,
        cv_file_hash: fileHash,
        outcome: 'failed',
        error_text: msg,
        schema_version: CV_SCHEMA_VERSION,
        model_id: modelId,
        evaluated_by: auth.user.id,
      })
      return { candidate_id: candidate.id, outcome: 'failed', error: msg }
    }
  }

  const settled = await Promise.allSettled(queue.map(evaluateOne))
  const results = settled.map((s, idx) =>
    s.status === 'fulfilled'
      ? s.value
      : {
          candidate_id: queue[idx].id,
          outcome: 'failed' as CvEvaluationOutcome,
          error: (s.reason as Error)?.message ?? 'Unexpected error',
        }
  )

  const scored = results.filter((r) => r.outcome === 'scored').length
  const unreadable = results.filter((r) => r.outcome === 'unreadable').length
  const failed = results.filter((r) => r.outcome === 'failed').length

  const processedIds = new Set(results.map((r) => r.candidate_id))
  const skipInRemaining = new Set([...excluded, ...processedIds])
  const remainingUnscored = allWithCv.filter((c) => !skipInRemaining.has(c.id) && isUnscored(c)).length
  const remainingFailed = allWithCv.filter((c) => !skipInRemaining.has(c.id) && isFailed(c)).length

  return NextResponse.json({
    processed: results.length,
    scored,
    unreadable,
    failed,
    remainingUnscored,
    remainingFailed,
    results,
  })
}
