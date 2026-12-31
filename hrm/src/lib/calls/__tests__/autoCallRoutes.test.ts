import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID, DEFAULT_CHANNEL_SETTINGS, DEFAULT_PRICING_SETTINGS } from '@/lib/company/defaultCompany'

const mocks = vi.hoisted(() => ({ access: vi.fn(), run: vi.fn(), confirm: vi.fn() }))
vi.mock('@/lib/auth/guards', () => ({ requireHrAccess: mocks.access }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => createFakeSupabase().client }))
vi.mock('../autoCalls', async (original) => ({
  ...(await original<typeof import('../autoCalls')>()), runAutoCalls: mocks.run, confirmAutoCall: mocks.confirm,
}))

import { GET as cron } from '@/app/api/cron/auto-calls/route'
import * as confirmRoute from '@/app/api/confirm-call/[token]/route'
import { PATCH as changeSwitch } from '@/app/api/outreach/auto-calls/route'

const req = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`https://hrm.test${path}`, init)

beforeEach(() => {
  mocks.run.mockReset().mockResolvedValue({ notRun: null })
  mocks.confirm.mockReset().mockResolvedValue({ outcome: 'started' })
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('CRON_SECRET', 'secret')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the scheduled route', () => {
  const call = (authorization?: string) => cron(req('/api/cron/auto-calls', { headers: authorization ? { authorization } : {} }))

  it('runs with the secret, in production', async () => {
    expect((await call('Bearer secret')).status).toBe(200)
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })
  it('refuses a missing or wrong secret, and a server without one', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer nope')).status).toBe(401)
    vi.stubEnv('CRON_SECRET', '')
    expect((await call('Bearer ')).status).toBe(401)
    expect(mocks.run).not.toHaveBeenCalled()
  })
  it.each(['preview', 'development', ''])('refuses to run when VERCEL_ENV is "%s"', async (env) => {
    vi.stubEnv('VERCEL_ENV', env)
    expect((await call('Bearer secret')).status).toBe(403)
    expect(mocks.run).not.toHaveBeenCalled()
  })
})

describe('the button on the link page', () => {
  const press = (body: unknown) =>
    confirmRoute.POST(req('/api/confirm-call/t', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ token: 't' }) })

  it('needs a role and a ticked box', async () => {
    for (const body of [{}, { roleTrack: 'bpo_sales' }, { roleTrack: 'bpo_sales', consent: false }, { consent: true }, { roleTrack: 'ceo', consent: true }]) {
      expect((await press(body)).status).toBe(400)
    }
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(await (await press({ roleTrack: 'bpo_sales', consent: true })).json()).toEqual({ result: 'calling' })
  })
  it('has no GET, so a link preview cannot start a call', () => {
    expect('GET' in confirmRoute).toBe(false)
  })
})

describe('the switch', () => {
  const company = () => createFakeSupabase({ tables: { companies: [{
    id: ASSORTED_COMPANY_ID, slug: 'a', name: 'A', status: 'active', auto_calls_enabled: false,
    channel_settings: DEFAULT_CHANNEL_SETTINGS, pricing_settings: DEFAULT_PRICING_SETTINGS,
  }] } })
  const change = (body: unknown) => changeSwitch(req('/api/outreach/auto-calls', { method: 'PATCH', body: JSON.stringify(body) }))
  const signIn = (db = company()) => {
    mocks.access.mockReset().mockResolvedValue({ ok: true, supabase: db.client })
    return db.rows('companies')[0]
  }

  it('is for admins only', async () => {
    mocks.access.mockReset().mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 403 }) })
    expect((await change({ enabled: true })).status).toBe(403)
    expect(mocks.access).toHaveBeenCalledWith('admin')
  })
  it('stays off while a setting is missing, and names it', async () => {
    const row = signIn()
    const res = await change({ enabled: true })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('VAPI_API_KEY')
    expect(row.auto_calls_enabled).toBe(false)
  })
  it('can only be switched on in production, but always off', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    const row = signIn()
    expect((await change({ enabled: true })).status).toBe(403)
    row.auto_calls_enabled = true
    expect((await change({ enabled: false })).status).toBe(200)
    expect(row.auto_calls_enabled).toBe(false)
  })
  it('keeps the daily limit between 0 and 100', async () => {
    const row = signIn()
    for (const dailyCap of [-1, 101, 1.5, null]) expect((await change({ dailyCap })).status).toBe(400)
    expect((await change({ dailyCap: 5 })).status).toBe(200)
    expect(row.auto_calls_daily_cap).toBe(5)
  })
  it('says so when migration 017 is not applied', async () => {
    signIn(createFakeSupabase({ failOn: (_t, op) => (op === 'update' ? { code: 'PGRST204', message: 'no column' } : null) }))
    const res = await change({ enabled: false })
    expect(res.status).toBe(503)
    expect((await res.json()).error).toContain('017')
  })
})
