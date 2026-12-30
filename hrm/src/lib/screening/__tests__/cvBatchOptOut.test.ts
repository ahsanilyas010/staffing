import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { CV_CRITERIA_VERSION } from '@/lib/screening/rubrics'

const mockRequireHrAccess = vi.fn()
const mockGetCvEvaluatorConfig = vi.fn()
const mockEvaluateCv = vi.fn()
const mockExtractCvTextFromBuffer = vi.fn()
const mockRecordUsageEvent = vi.fn()
const mockCreateServiceClient = vi.fn()

vi.mock('@/lib/auth/guards', () => ({
  requireHrAccess: (...args: unknown[]) => mockRequireHrAccess(...args),
}))

vi.mock('@/lib/providers/cvEvaluator', () => ({
  getCvEvaluatorConfig: (...args: unknown[]) => mockGetCvEvaluatorConfig(...args),
  evaluateCv: (...args: unknown[]) => mockEvaluateCv(...args),
}))

vi.mock('@/lib/screening/cvTextExtractor', () => ({
  extractCvTextFromBuffer: (...args: unknown[]) => mockExtractCvTextFromBuffer(...args),
}))

vi.mock('@/lib/metering/usageLedger', () => ({
  recordUsageEvent: (...args: unknown[]) => mockRecordUsageEvent(...args),
}))

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: (...args: unknown[]) => mockCreateServiceClient(...args),
}))

import { POST } from '@/app/api/screening/cv-batch/route'

const OPTED_OUT_CANDIDATE_ID = '11111111-1111-4111-8111-111111111111'

function makeRequest(payload: Record<string, unknown>): NextRequest {
  return new NextRequest('https://hrm.assorted.group/api/screening/cv-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

function makeFakeSupabase(opts: {
  candidates?: Array<Record<string, unknown>>
  existingEvals?: Array<Record<string, unknown>>
  /** `candidates` holds the contact details of the record that opted out. */
  optOutRows?: Array<{
    candidate_id: string
    candidates?: { phone_e164: string | null; email: string | null }
  }>
  optOutError?: { code: string; message: string }
}) {
  return createFakeSupabase({
    tables: {
      candidates: opts.candidates ?? [],
      cv_evaluations: (opts.existingEvals ?? []).map((e) => ({ criteria_version: CV_CRITERIA_VERSION, ...e })),
      candidate_opt_outs: (opts.optOutRows ?? []).map((o, i) => ({
        id: `o${i}`,
        company_id: ASSORTED_COMPANY_ID,
        channel: 'all',
        candidates: null,
        ...o,
      })),
    },
    failOn: (table) => (table === 'candidate_opt_outs' ? (opts.optOutError ?? null) : null),
  }).client
}

describe('POST /api/screening/cv-batch opt-out enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCvEvaluatorConfig.mockReturnValue({
      configured: true,
      modelId: 'gemini-test-model',
      missing: [],
    })
  })

  it('returns 503 and does not call Gemini when candidate_opt_outs table is missing (011 without 015)', async () => {
    const supabase = makeFakeSupabase({
      candidates: [
        {
          id: OPTED_OUT_CANDIDATE_ID,
          first_name: 'Ayesha',
          last_name: 'Khan',
          email: 'ayesha@example.com',
          phone: '03001234567',
          preferred_role: 'BPO Sales',
          experience_years: '2',
          cv_file_path: 'cvs/ayesha.pdf',
          cv_file_name: 'ayesha.pdf',
        },
      ],
      optOutError: { code: '42P01', message: 'relation "public.candidate_opt_outs" does not exist' },
    })

    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })

    const res = await POST(makeRequest({ mode: 'unscored' }))
    const json = await res.json()

    expect(res.status).toBe(503)
    expect(String(json.error)).toContain('015')
    expect(mockEvaluateCv).not.toHaveBeenCalled()
  })

  it('returns 503 and fails closed when candidate_opt_outs lookup errors', async () => {
    const supabase = makeFakeSupabase({
      candidates: [
        {
          id: OPTED_OUT_CANDIDATE_ID,
          first_name: 'Ayesha',
          last_name: 'Khan',
          email: 'ayesha@example.com',
          phone: '03001234567',
          preferred_role: 'BPO Sales',
          experience_years: '2',
          cv_file_path: 'cvs/ayesha.pdf',
          cv_file_name: 'ayesha.pdf',
        },
      ],
      optOutError: { code: '500', message: 'db timeout' },
    })

    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })

    const res = await POST(makeRequest({ mode: 'unscored' }))
    const json = await res.json()

    expect(res.status).toBe(503)
    expect(String(json.error).toLowerCase()).toContain('fail-closed')
    expect(mockEvaluateCv).not.toHaveBeenCalled()
  })

  it('skips opted-out candidates in retry_failed mode and excludes them from remainingFailed', async () => {
    const supabase = makeFakeSupabase({
      candidates: [
        {
          id: OPTED_OUT_CANDIDATE_ID,
          first_name: 'Ayesha',
          last_name: 'Khan',
          email: 'ayesha@example.com',
          phone: '03001234567',
          preferred_role: 'BPO Sales',
          experience_years: '2',
          cv_file_path: 'cvs/ayesha.pdf',
          cv_file_name: 'ayesha.pdf',
        },
      ],
      existingEvals: [
        {
          candidate_id: OPTED_OUT_CANDIDATE_ID,
          cv_file_path: 'cvs/ayesha.pdf',
          outcome: 'failed',
          created_at: '2026-12-20T00:00:00Z',
        },
      ],
      optOutRows: [{ candidate_id: OPTED_OUT_CANDIDATE_ID }],
    })

    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })

    const res = await POST(makeRequest({ mode: 'retry_failed' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.processed).toBe(0)
    expect(json.remainingFailed).toBe(0)
    expect(mockEvaluateCv).not.toHaveBeenCalled()
  })

  it('skips opted-out candidates in rescore_ids mode even when explicitly requested', async () => {
    const supabase = makeFakeSupabase({
      candidates: [
        {
          id: OPTED_OUT_CANDIDATE_ID,
          first_name: 'Ayesha',
          last_name: 'Khan',
          email: 'ayesha@example.com',
          phone: '03001234567',
          preferred_role: 'BPO Sales',
          experience_years: '2',
          cv_file_path: 'cvs/ayesha.pdf',
          cv_file_name: 'ayesha.pdf',
        },
      ],
      optOutRows: [{ candidate_id: OPTED_OUT_CANDIDATE_ID }],
    })

    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })

    const res = await POST(
      makeRequest({
        mode: 'rescore_ids',
        candidateIds: [OPTED_OUT_CANDIDATE_ID],
      })
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.processed).toBe(0)
    expect(mockEvaluateCv).not.toHaveBeenCalled()
  })

  describe('the same person on a second record', () => {
    const person = (n: number, over: Record<string, unknown>) => ({
      id: `${n}0000000-0000-4000-8000-000000000000`,
      first_name: 'Ayesha', last_name: 'Khan', email: `p${n}@example.com`, phone: null, phone_e164: null,
      preferred_role: null, experience_years: null, cv_file_path: 'bad path', cv_file_name: null, ...over,
    })
    // Neither record is the one that opted out; only the contact details match.
    const run = async (payload: Record<string, unknown>, candidates: Record<string, unknown>[]) => {
      const supabase = makeFakeSupabase({
        candidates,
        optOutRows: [
          { candidate_id: OPTED_OUT_CANDIDATE_ID, candidates: { phone_e164: '+923001234567', email: 'Ayesha@Example.com' } },
        ],
      })
      mockRequireHrAccess.mockResolvedValue({ ok: true, supabase, user: { id: 'hr-1' }, role: 'recruiter' })
      return (await POST(makeRequest(payload))).json()
    }

    it.each([
      ['phone number', { phone_e164: '+923001234567' }],
      ['email, whatever its capitals', { email: 'ayesha@example.com' }],
    ])('is skipped when it has the same %s', async (_label, over) => {
      const match = person(2, over)
      for (const payload of [{ mode: 'unscored' }, { mode: 'rescore_ids', candidateIds: [match.id] }]) {
        const json = await run(payload, [match])
        expect(json.processed).toBe(0)
        expect(json.remainingUnscored).toBe(0)
      }
    })

    it('does not hold back anyone else', async () => {
      const json = await run({ mode: 'unscored' }, [person(2, {}), person(3, { phone_e164: '+923009999999' })])
      expect(json.processed).toBe(2)
    })
  })

  it('sees an evaluation that lies past the first 1,000 rows', async () => {
    const newer = Array.from({ length: 1000 }, (_, i) => ({
      id: `e${i}`, candidate_id: `other-${i}`, cv_file_path: 'x', outcome: 'scored', created_at: '2026-12-21T00:00:00Z',
    }))
    const id = '40000000-0000-4000-8000-000000000000'
    const supabase = makeFakeSupabase({
      candidates: [{ id, email: 'a@example.com', phone_e164: null, cv_file_path: 'cv.pdf' }],
      existingEvals: [
        ...newer,
        { id: 'old', candidate_id: id, cv_file_path: 'cv.pdf', outcome: 'scored', created_at: '2026-12-01T00:00:00Z' },
      ],
    })
    mockRequireHrAccess.mockResolvedValue({ ok: true, supabase, user: { id: 'hr-1' }, role: 'recruiter' })
    const json = await (await POST(makeRequest({ mode: 'unscored' }))).json()
    expect(json.processed).toBe(0)
  })
})
