import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase, type FakeSupabaseOptions } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import {
  checkCandidateOptOut,
  isOptedOutContact,
  loadOptedOutContacts,
  recordCandidateOptOut,
  removeCandidateOptOut,
} from '../optOut'

const PHONE = '+920000000001'
const person = { candidateId: 'a', phoneE164: PHONE, email: 'test_one@example.com' }

const optOut = (candidate_id: string, channel = 'all', source = 'hr_manual') => ({
  id: `${candidate_id}-${channel}`,
  company_id: ASSORTED_COMPANY_ID,
  candidate_id,
  channel,
  source,
  reason: null,
  created_at: '2026-12-01T00:00:00Z',
})

function setup(optOuts: Record<string, unknown>[], opts: FakeSupabaseOptions = {}) {
  return createFakeSupabase({
    tables: {
      candidates: [
        { id: 'a', phone_e164: PHONE, email: 'test_one@example.com' },
        { id: 'same-phone', phone_e164: PHONE, email: 'other@example.com' },
        { id: 'same-email', phone_e164: null, email: 'Test_One@Example.com' },
        { id: 'lookalike', phone_e164: null, email: 'testXone@example.com' },
      ],
      candidate_opt_outs: optOuts,
      ...opts.tables,
    },
    failOn: opts.failOn,
  })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('checkCandidateOptOut', () => {
  it('allows someone with no opt-out', async () => {
    expect(await checkCandidateOptOut(setup([]).client, person)).toMatchObject({ optedOut: false, records: [] })
  })

  it.each(['same-phone', 'same-email'])('blocks when the opt-out is on the %s record', async (id) => {
    const res = await checkCandidateOptOut(setup([optOut(id)]).client, person)
    expect(res.optedOut).toBe(true)
    expect(res.records[0].candidateId).toBe(id)
  })

  it('finds a full opt-out on a duplicate even when this record only blocks SMS', async () => {
    const res = await checkCandidateOptOut(
      setup([optOut('a', 'sms'), optOut('same-phone')]).client,
      person
    )
    expect(res.optedOut).toBe(true)
    expect(res.channelsBlocked.sort()).toEqual(['all', 'sms'])
  })

  it('does not read "_" in an email as a wildcard', async () => {
    expect((await checkCandidateOptOut(setup([optOut('lookalike')]).client, person)).optedOut).toBe(false)
  })

  it('blocks only the channel that was opted out of', async () => {
    const db = setup([optOut('a', 'sms')]).client
    expect((await checkCandidateOptOut(db, { ...person, channel: 'sms' })).optedOut).toBe(true)
    expect((await checkCandidateOptOut(db, { ...person, channel: 'email' })).optedOut).toBe(false)
  })

  it.each(['candidates', 'candidate_opt_outs'])('blocks when %s cannot be read', async (table) => {
    const db = setup([], { failOn: (t) => (t === table ? { message: 'timeout' } : null) })
    expect(await checkCandidateOptOut(db.client, person)).toMatchObject({ optedOut: true, records: [] })
  })
})

describe('recording and undoing', () => {
  it('keeps the candidate as the source when HR marks them again', async () => {
    const db = setup([optOut('a', 'all', 'opt_out_link')])
    await recordCandidateOptOut(db.client, { candidateId: 'a', channel: 'all', source: 'hr_manual' })
    expect(db.rows('candidate_opt_outs')).toHaveLength(1)
    expect(db.rows('candidate_opt_outs')[0].source).toBe('opt_out_link')
  })

  it('records the candidate as the source when they opt out after HR did', async () => {
    const db = setup([optOut('a')])
    await recordCandidateOptOut(db.client, { candidateId: 'a', channel: 'all', source: 'candidate_stop' })
    expect(db.rows('candidate_opt_outs')[0].source).toBe('candidate_stop')
  })

  it('removes the opt-outs and the tag of this candidate only', async () => {
    const db = setup([optOut('a'), optOut('a', 'sms'), optOut('same-phone')], {
      tables: {
        tags: [{ id: 'dnc', name: 'Do Not Contact' }, { id: 'vip', name: 'VIP' }],
        candidate_tags: [
          { candidate_id: 'a', tag_id: 'dnc' },
          { candidate_id: 'a', tag_id: 'vip' },
          { candidate_id: 'same-phone', tag_id: 'dnc' },
        ],
      },
    })
    expect(await removeCandidateOptOut(db.client, { candidateId: 'a' })).toEqual({ ok: true, error: null })
    expect(db.rows('candidate_opt_outs').map((r) => r.candidate_id)).toEqual(['same-phone'])
    expect(db.rows('candidate_tags').map((r) => `${r.candidate_id}:${r.tag_id}`)).toEqual([
      'a:vip',
      'same-phone:dnc',
    ])
  })
})

describe('loadOptedOutContacts', () => {
  it('matches people by record, phone and email, past the 1,000-row limit', async () => {
    const many = Array.from({ length: 1100 }, (_, i) => ({
      ...optOut(`c${String(i).padStart(4, '0')}`),
      candidates: { phone_e164: `+92${i}`, email: `Person${i}@Example.com` },
    }))
    const contacts = await loadOptedOutContacts(setup(many).client)
    expect(contacts?.ids.size).toBe(1100)
    const check = (id: string, phone_e164: string | null, email: string | null) =>
      isOptedOutContact(contacts!, { id, phone_e164, email })
    expect(check('c1099', null, null)).toBe(true)
    expect(check('new', '+921099', null)).toBe(true)
    expect(check('new', null, 'person1099@example.com')).toBe(true)
    expect(check('new', null, null)).toBe(false)
  })

  it('returns null when the list does not load', async () => {
    expect(await loadOptedOutContacts(setup([], { failOn: () => ({ message: 'x' }) }).client)).toBeNull()
  })
})
