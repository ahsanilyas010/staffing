import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/providers/twilioWebhook', () => ({
  readVerifiedTwilioForm: async () => ({ From: 'whatsapp:+923001234567', Body: 'Hello' }),
}))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

import { POST } from '@/app/api/webhooks/twilio/whatsapp/route'
import { GET } from '@/app/apply/route'

const FORM = 'https://staffing.assorted.group/#apply'

describe('where a new WhatsApp contact is sent', () => {
  it('replies with the website form', async () => {
    const res = await POST(new NextRequest('https://hrm.assorted.group/api/webhooks/twilio/whatsapp', { method: 'POST' }))
    expect(await res.text()).toContain(`here: ${FORM}</Message>`)
  })

  it('opens the same form from /apply, for links already sent', () => {
    expect(GET().headers.get('location')).toBe(FORM)
  })
})
