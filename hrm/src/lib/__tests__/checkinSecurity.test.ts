import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { SlidingWindowRateLimiter } from '@/lib/rateLimit'

const mockRequireHrAccess = vi.fn()
const mockFindCandidateIdsByPhone = vi.fn()
const mockLogActivity = vi.fn()

vi.mock('@/lib/auth/guards', () => ({
  requireHrAccess: (...args: unknown[]) => mockRequireHrAccess(...args),
}))

vi.mock('@/lib/candidatesByPhone', () => ({
  findCandidateIdsByPhone: (...args: unknown[]) => mockFindCandidateIdsByPhone(...args),
}))

vi.mock('@/lib/activity', () => ({
  logActivity: (...args: unknown[]) => mockLogActivity(...args),
}))

import { CHECKIN_GENERIC_ERROR, checkinRateLimiter } from '@/lib/checkin'
import { POST } from '@/app/api/checkin/route'

function makeRequest(phone: unknown, ip = '203.0.113.10'): NextRequest {
  return new NextRequest('https://hrm.assorted.group/api/checkin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify({ phone }),
  })
}

function makeFakeSupabase(interviewRow: { id: string; scheduled_at: string; status: string } | null) {
  const updateEq = vi.fn(async () => ({ error: null }))
  const update = vi.fn(() => ({ eq: updateEq }))
  const maybeSingle = vi.fn(async () => ({ data: interviewRow }))
  const limit = vi.fn(() => ({ maybeSingle }))
  const order = vi.fn(() => ({ limit }))
  const lte = vi.fn(() => ({ order }))
  const gte = vi.fn(() => ({ lte }))
  const eq = vi.fn(() => ({ gte }))
  const inFn = vi.fn(() => ({ eq }))
  const select = vi.fn(() => ({ in: inFn }))

  return {
    from: vi.fn(() => ({ select, update })),
    updateEq,
  }
}

describe('SlidingWindowRateLimiter', () => {
  it('blocks requests over limit and recovers after the window slides', () => {
    const limiter = new SlidingWindowRateLimiter(2, 1000)
    expect(limiter.check('k', 0).allowed).toBe(true)
    expect(limiter.check('k', 100).allowed).toBe(true)
    const blocked = limiter.check('k', 200)
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1)
    expect(limiter.check('k', 1001).allowed).toBe(true)
  })
})

describe('POST /api/checkin security', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    checkinRateLimiter.reset()
  })

  it('refuses unauthenticated callers with 401', async () => {
    mockRequireHrAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    })

    const res = await POST(makeRequest('+923001234567'))
    expect(res.status).toBe(401)
    expect(mockFindCandidateIdsByPhone).not.toHaveBeenCalled()
  })

  it('returns the exact same generic 404 error for unknown phone and known phone without nearby interview', async () => {
    const supabase = makeFakeSupabase(null)
    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })

    // 1. Unknown number
    mockFindCandidateIdsByPhone.mockResolvedValueOnce([])
    const unknownRes = await POST(makeRequest('+923001111111'))
    const unknownBody = await unknownRes.json()

    // 2. Known candidate number, no interview nearby
    mockFindCandidateIdsByPhone.mockResolvedValueOnce(['cand-1'])
    const knownNoInterviewRes = await POST(makeRequest('+923002222222'))
    const knownNoInterviewBody = await knownNoInterviewRes.json()

    expect(unknownRes.status).toBe(404)
    expect(knownNoInterviewRes.status).toBe(404)
    expect(unknownBody.error).toBe(CHECKIN_GENERIC_ERROR)
    expect(knownNoInterviewBody.error).toBe(CHECKIN_GENERIC_ERROR)
    expect(unknownBody).toEqual(knownNoInterviewBody)
  })

  it('checks in a matching interview without returning candidate name (zero PII)', async () => {
    const supabase = makeFakeSupabase({
      id: 'int-1',
      scheduled_at: '2026-12-18T11:00:00.000Z',
      status: 'scheduled',
    })
    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-1' },
      role: 'recruiter',
    })
    mockFindCandidateIdsByPhone.mockResolvedValueOnce(['cand-1'])

    const res = await POST(makeRequest('03001234567'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      checked_in: true,
      scheduled_at: '2026-12-18T11:00:00.000Z',
    })
    expect(body.name).toBeUndefined()
    expect(supabase.updateEq).toHaveBeenCalledWith('id', 'int-1')
  })

  it('enforces rate limiting (429) after 10 attempts in a minute', async () => {
    const supabase = makeFakeSupabase(null)
    mockRequireHrAccess.mockResolvedValue({
      ok: true,
      supabase,
      user: { id: 'hr-2' },
      role: 'recruiter',
    })
    mockFindCandidateIdsByPhone.mockResolvedValue([])

    for (let i = 0; i < 10; i++) {
      const r = await POST(makeRequest(`+92300123456${i}`), )
      expect(r.status).toBe(404)
    }

    const blocked = await POST(makeRequest('+923009999999'))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBeTruthy()
  })
})
