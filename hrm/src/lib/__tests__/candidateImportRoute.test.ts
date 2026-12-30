import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase } from './fakeSupabase'

let db: ReturnType<typeof createFakeSupabase>
vi.mock('@/lib/auth/guards', () => ({
  requireHrAccess: async () => ({ ok: true, supabase: db.client, user: { id: 'hr-1' } }),
}))
import { POST } from '@/app/api/candidates/import/route'

const send = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/candidates/import', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))

beforeEach(() => {
  db = createFakeSupabase({ tables: { candidates: [{ id: 'c1', email: 'Old@Example.com' }], activity_log: [] } })
})

describe('POST /api/candidates/import', () => {
  it('imports new people and skips those already in the system or twice in the file', async () => {
    const res = await send({
      source: 'referral',
      csv: 'first_name,last_name,email,country\nA,One,old@example.com,X\nB,Two,new@example.com,"Lahore, Pakistan"\nB,Two,NEW@example.com,X\nC,Three,,X',
    })
    expect(await res.json()).toMatchObject({ imported: 1, skipped: 3 })
    const added = db.rows('candidates').filter((c) => c.id !== 'c1')
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ email: 'new@example.com', country: 'Lahore, Pakistan', phone: null, source: 'referral' })
  })

  it('answers 400 with a reason instead of failing on a bad request', async () => {
    expect((await send('not json')).status).toBe(400)
    expect((await send({ csv: 'name\nx' })).status).toBe(400)
  })
})
