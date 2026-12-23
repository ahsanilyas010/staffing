import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'

const state = vi.hoisted(() => ({ role: 'recruiter', db: null as unknown }))
vi.mock('@/lib/auth/guards', async (original) => ({
  ...(await original<typeof import('@/lib/auth/guards')>()),
  requireHrAccess: async () => ({ ok: true, supabase: state.db, user: { id: 'u1' }, role: state.role }),
}))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db }))

import { DELETE } from '@/app/api/outreach/opt-out/route'

const CANDIDATE = '11111111-1111-4111-8111-111111111111'

function undo(reason?: string) {
  return DELETE(
    new NextRequest('https://example.com/api/outreach/opt-out', {
      method: 'DELETE',
      body: JSON.stringify({ candidateId: CANDIDATE, reason }),
    })
  )
}

function setup(source: string, role: string) {
  const db = createFakeSupabase({
    tables: {
      candidate_opt_outs: [
        { id: '1', company_id: ASSORTED_COMPANY_ID, candidate_id: CANDIDATE, channel: 'all', source },
      ],
    },
  })
  state.role = role
  state.db = db.client
  return db
}

describe('undoing Do Not Contact', () => {
  beforeEach(() => {
    state.db = null
  })

  it('lets a recruiter undo what HR recorded, and leaves a note', async () => {
    const db = setup('hr_manual', 'recruiter')
    expect((await undo()).status).toBe(200)
    expect(db.rows('candidate_opt_outs')).toEqual([])
    expect(db.rows('notes')).toHaveLength(1)
  })

  it.each(['opt_out_link', 'candidate_stop'])(
    'needs an admin and a reason when the candidate opted out (%s)',
    async (source) => {
      const db = setup(source, 'recruiter')
      expect((await undo('They agreed by phone')).status).toBe(403)
      state.role = 'admin'
      expect((await undo()).status).toBe(400)
      expect(db.rows('candidate_opt_outs')).toHaveLength(1)
      expect((await undo('They agreed by phone')).status).toBe(200)
      expect(db.rows('candidate_opt_outs')).toEqual([])
    }
  )
})
