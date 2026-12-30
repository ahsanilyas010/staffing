import { NextRequest, NextResponse } from 'next/server'
import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ access: vi.fn(), start: vi.fn(), sync: vi.fn() }))
vi.mock('@/lib/auth/guards', () => ({ requireHrAccess: mocks.access }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
vi.mock('../phoneCalls', () => ({ startScreeningCall: mocks.start, syncAndScorePhoneCall: mocks.sync }))

import { POST as startCall } from '@/app/api/calls/route'
import { POST as checkResult } from '@/app/api/calls/[id]/sync/route'
import { POST as vapiReport } from '@/app/api/webhooks/vapi/route'

const ID = '11111111-1111-4111-8111-111111111111'
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`https://hrm.test${path}`, { method: 'POST', body: JSON.stringify(body), headers })

beforeEach(() => {
  vi.stubEnv('VAPI_API_KEY', 'key')
  vi.stubEnv('VAPI_PHONE_NUMBER_ID', 'number')
  vi.stubEnv('VAPI_WEBHOOK_SECRET', 'secret')
  mocks.access.mockReset().mockResolvedValue({ ok: true, user: { id: 'hr1' } })
  mocks.start.mockReset().mockResolvedValue({ ok: true, id: ID })
  mocks.sync.mockReset().mockResolvedValue({ id: ID, status: 'completed' })
})
afterEach(() => vi.unstubAllEnvs())

describe('HR routes', () => {
  const body = { candidateId: ID, applicationId: null, roleTrack: 'bpo_sales' }

  it('starts a call as the signed-in person', async () => {
    expect((await startCall(post('/api/calls', body))).status).toBe(200)
    expect(mocks.start.mock.calls[0][1]).toEqual({ ...body, createdBy: 'hr1' })
  })

  it('refuses people without write access', async () => {
    mocks.access.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 403 }) })
    expect((await startCall(post('/api/calls', body))).status).toBe(403)
    expect((await checkResult(post(`/api/calls/${ID}/sync`, {}), { params: Promise.resolve({ id: ID }) })).status).toBe(403)
    expect(mocks.access).toHaveBeenCalledWith('write')
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it('refuses a made-up role or id', async () => {
    expect((await startCall(post('/api/calls', { ...body, roleTrack: 'ceo' }))).status).toBe(400)
    expect((await checkResult(post('/api/calls/x/sync', {}), { params: Promise.resolve({ id: 'x' }) })).status).toBe(404)
  })
})

describe('the report from Vapi', () => {
  const password = `Bearer ${createHmac('sha256', 'secret').update(ID).digest('hex')}`
  const report = { message: { type: 'end-of-call-report', call: { id: 'vapi-1' } } }

  it('settles the call it belongs to', async () => {
    const res = await vapiReport(post(`/api/webhooks/vapi?call=${ID}`, report, { authorization: password }))
    expect(res.status).toBe(200)
    expect(mocks.sync).toHaveBeenCalledWith({}, ID, { providerCallId: 'vapi-1' })
  })

  it.each([
    ['no password', `?call=${ID}`, {}],
    ['a wrong password', `?call=${ID}`, { authorization: 'Bearer nope' }],
    ['the password of another call', '?call=22222222-2222-4222-8222-222222222222', { authorization: password }],
    ['no call', '', { authorization: password }],
  ])('is refused with %s', async (_why, query, headers) => {
    expect((await vapiReport(post(`/api/webhooks/vapi${query}`, report, headers as Record<string, string>))).status).toBe(401)
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it('ignores every other kind of message', async () => {
    const other = { message: { type: 'status-update' } }
    expect((await vapiReport(post(`/api/webhooks/vapi?call=${ID}`, other, { authorization: password }))).status).toBe(200)
    expect(mocks.sync).not.toHaveBeenCalled()
  })
})
