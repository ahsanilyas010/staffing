import { describe, expect, it } from 'vitest'
import { currentStatus, OfferFormSchema, todayInPakistan } from '../offerForm'
import { createPrivateLink, linkHash, offerMessage } from '../links'

const good = {
  applicationId: '11111111-1111-4111-8111-111111111111',
  jobTitle: 'Sales Agent', employerName: 'Example Ltd', location: 'Islamabad',
  salaryPkr: 1000, startDate: todayInPakistan(), probationDays: 90,
}
const accepts = (change: Record<string, unknown>) => OfferFormSchema.safeParse({ ...good, ...change }).success

describe('the offer form', () => {
  it('accepts the limits themselves', () => {
    expect(accepts({})).toBe(true)
    expect(accepts({ salaryPkr: 1, probationDays: 0 })).toBe(true)
    expect(accepts({ salaryPkr: 5_000_000, probationDays: 180 })).toBe(true)
  })

  it.each([
    { salaryPkr: 0 }, { salaryPkr: -5 }, { salaryPkr: 5_000_001 }, { salaryPkr: 1.5 }, { salaryPkr: '1000' }, { salaryPkr: NaN },
    { startDate: '2020-01-01' }, { startDate: '2027-02-30' }, { startDate: 'soon' }, { startDate: undefined },
    { probationDays: -1 }, { probationDays: 181 }, { probationDays: null },
    { jobTitle: ' ' }, { location: 'x'.repeat(121) }, { employerName: 'اسٹافنگ' }, { applicationId: 'x' },
  ])('refuses %j', (change) => {
    expect(accepts(change)).toBe(false)
  })

  it('uses the date in Pakistan', () => {
    expect(todayInPakistan(Date.parse('2027-01-01T20:00:00Z'))).toBe('2027-01-02')
  })
})

describe('private links', () => {
  it('are random, and only their hash can be stored', () => {
    const a = createPrivateLink('offer')
    const b = createPrivateLink('offer')
    const token = a.url.split('/offer/')[1]
    expect(a.url).not.toBe(b.url)
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    expect(a.tokenHash).not.toContain(token)
    expect(linkHash(token)).toBe(a.tokenHash)
  })

  it('never match an application id', () => {
    expect(linkHash('11111111-1111-4111-8111-111111111111')).toBeNull()
  })

  it('are the only detail in a message', () => {
    for (const key of ['offer_sent', 'onboarding_invite', 'onboarding_returned'] as const) {
      const { body } = offerMessage(key, 'Test', 'https://x.test/offer/abc')
      expect(body).toContain('https://x.test/offer/abc')
      expect(body).not.toMatch(/PKR|salary/i)
    }
  })
})

it('an unanswered offer runs out by itself', () => {
  const past = new Date(Date.now() - 1000).toISOString()
  expect(currentStatus({ status: 'sent', expires_at: past })).toBe('expired')
  expect(currentStatus({ status: 'accepted', expires_at: past })).toBe('accepted')
})
