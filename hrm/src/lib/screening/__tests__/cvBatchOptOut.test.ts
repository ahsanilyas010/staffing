import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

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
  optOutRows?: Array<{ candidate_id: string }> | null
  optOutError?: { code: string; message: string } | null
}) {
  return {
    from: (table: string) => {
      if (table === 'candidates') {
        return {
          select: () => ({
            not: () => ({
              order: async () => ({ data: opts.candidates ?? [], error: null }),
            }),
          }),
        }
      }

      if (table === 'cv_evaluations') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: opts.existingEvals ?? [], error: null }),
            }),
          }),
          insert: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: { id: 'eval-1' }, error: null }),
            }),
          }),
        }
      }

      if (table === 'candidate_opt_outs') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: opts.optOutError ? null : (opts.optOutRows ?? []),
                error: opts.optOutError ?? null,
              }),
            }),
          }),
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    },
    storage: {
      from: () => ({
        download: async () => ({ data: new Blob(['fake cv']), error: null }),
      }),
    },
  }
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

  it('returns 500 and fails closed when candidate_opt_outs lookup errors', async () => {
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

    expect(res.status).toBe(500)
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
})
