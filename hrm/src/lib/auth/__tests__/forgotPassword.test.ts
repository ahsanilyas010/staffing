import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'

const state = vi.hoisted(() => ({ service: null as unknown, sendEmail: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.service }))
vi.mock('@/lib/providers/email', () => ({ sendEmail: state.sendEmail }))

import { POST } from '@/app/api/forgot-password/route'

const generateLink = vi.fn()
let user: Record<string, unknown>

const ask = (email: unknown) =>
  POST(new NextRequest('https://evil.example/api/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }))

beforeEach(() => {
  vi.unstubAllEnvs()
  vi.stubEnv('APP_BASE_URL', 'https://hrm.assorted.group')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.sendEmail.mockReset().mockResolvedValue({ id: 'm1' })
  user = { id: 'hr-1', email: 'hr_one@example.com' }
  generateLink.mockReset().mockImplementation(async () => ({
    data: { user, properties: { hashed_token: 'tok' } },
    error: null,
  }))
  const db = createFakeSupabase({ tables: { hr_users: [{ id: 'hr-1', email: 'hr_one@example.com' }] } })
  state.service = Object.assign(db.client, {
    auth: { admin: { getUserById: async () => ({ data: { user }, error: null }), generateLink } },
  })
})

describe('POST /api/forgot-password', () => {
  it('emails the login a one-time link on our own address', async () => {
    expect((await ask('HR_One@example.com')).status).toBe(200)
    expect(generateLink).toHaveBeenCalledWith({ type: 'recovery', email: 'hr_one@example.com' })
    const mail = state.sendEmail.mock.calls[0][0]
    expect(mail.to).toBe('hr_one@example.com')
    expect(mail.html).toContain('href="https://hrm.assorted.group/reset-password#token_hash=tok&amp;type=recovery"')
  })

  it('keeps the link on the preview when staging sends it', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('VERCEL_BRANCH_URL', 'hrm-git-staging.vercel.app')
    await ask('hr_one@example.com')
    expect(state.sendEmail.mock.calls[0][0].html).toContain('https://hrm-git-staging.vercel.app/reset-password#')
  })

  // "_" is a wildcard in the lookup, so hrXone must not match hr_one.
  it.each(['stranger@example.com', 'hrXone@example.com', '%'.concat('@example.com')])(
    'sends nothing for %s, and answers the same',
    async (email) => {
      const known = await (await ask('hr_one@example.com')).text()
      state.sendEmail.mockClear()
      const res = await ask(email)
      if (res.status === 200) expect(await res.text()).toBe(known)
      expect(state.sendEmail).not.toHaveBeenCalled()
    }
  )

  it('sends one email when the form is sent again and again', async () => {
    user.recovery_sent_at = new Date(Date.now() - 30_000).toISOString()
    expect((await ask('hr_one@example.com')).status).toBe(200)
    expect(generateLink).not.toHaveBeenCalled()

    user.recovery_sent_at = new Date(Date.now() - 180_000).toISOString()
    await ask('hr_one@example.com')
    expect(state.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('does not reveal a login when the email fails', async () => {
    state.sendEmail.mockRejectedValue(new Error('Resend failed'))
    expect((await ask('hr_one@example.com')).status).toBe(200)
  })

  it('refuses something that is not an email', async () => {
    expect((await ask('nope')).status).toBe(400)
  })
})
