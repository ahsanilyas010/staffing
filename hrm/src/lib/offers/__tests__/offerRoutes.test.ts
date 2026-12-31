// The routes with a fake database, bucket and message sender. The rules inside
// the database functions are tested in supabase/tests/018_offers_onboarding.sh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeSupabase, type FakeSupabaseOptions } from '@/lib/__tests__/fakeSupabase'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { hashSessionToken, sha256Hex } from '@/lib/screening/audioSniff'

const state = vi.hoisted(() => ({ db: null as any, role: 'recruiter' as string | null, signedIn: true, send: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: state.signedIn ? { id: 'hr-1' } : null }, error: null }) },
    from: (table: string) =>
      table === 'hr_users'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.role ? { role: state.role } : null }) }) }) }
        : state.db.from(table),
    rpc: (...args: unknown[]) => state.db.rpc(...args),
  }),
}))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db }))
vi.mock('@/lib/outreach/dispatcher', () => ({ sendCandidateOutreach: state.send }))

import { POST as saveOffer } from '@/app/api/offers/route'
import { GET as offerPdf } from '@/app/api/offers/[id]/pdf/route'
import { POST as sendOffer } from '@/app/api/offers/[id]/send/route'
import { POST as withdraw } from '@/app/api/offers/[id]/withdraw/route'
import { GET as candidatePdf } from '@/app/api/offer/[token]/pdf/route'
import { POST as respond } from '@/app/api/offer/[token]/respond/route'
import { GET as contract } from '@/app/api/onboard/[token]/contract/route'
import { POST as upload } from '@/app/api/onboard/[token]/upload/route'
import { GET as openFile } from '@/app/api/onboarding/items/[id]/file/route'
import { POST as review } from '@/app/api/onboarding/items/[id]/review/route'
import { POST as newLink } from '@/app/api/onboarding/cases/[id]/link/route'
import { POST as confirmHire } from '@/app/api/onboarding/cases/[id]/confirm-hire/route'
import { DELETE as deleteDocuments } from '@/app/api/offers/[id]/documents/route'
import { POST as markLeft } from '@/app/api/onboarding/cases/[id]/left/route'
import { GET as dailyCleanUp } from '@/app/api/cron/voice-retention/route'
import { deleteQueuedFiles } from '../fileDeletions'
import { NOT_LIVE_CANDIDATE, NOT_LIVE_HR } from '../liveSite'
import { INVALID_LINK, loadOfferByToken } from '../offerServer'
import { todayInPakistan } from '../offerForm'

const TOKEN = 'a'.repeat(43)
const APP = '11111111-1111-4111-8111-111111111111'
const CANDIDATE = '22222222-2222-4222-8222-222222222222'
const OFFER = '33333333-3333-4333-8333-333333333333'
const CASE = '44444444-4444-4444-8444-444444444444'
const ITEM = '55555555-5555-4555-8555-555555555555'
const LETTER = new TextEncoder().encode('%PDF-1.4 made-up letter')
const ahead = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const MISSING = { code: 'PGRST205', message: 'Could not find the table' }

const offer = (extra = {}) => ({
  id: OFFER, candidate_id: CANDIDATE, application_id: APP, job_title: 'Agent', employer_name: 'Example Ltd',
  location: 'Islamabad', salary_pkr: 1234, start_date: todayInPakistan(), probation_days: 30,
  pdf_path: 'letter.pdf', pdf_sha256: sha256Hex(LETTER), status: 'sent', token_hash: hashSessionToken(TOKEN),
  sent_at: ahead(-1), expires_at: ahead(10), created_at: ahead(-2), ...extra,
})
const draft = { status: 'draft', token_hash: null, sent_at: null, expires_at: null }

function setup(offers: object[] = [], caseExtra: object | null = null, more: Partial<FakeSupabaseOptions> = {}) {
  const items = ['cnic_copy', 'emergency_contact', 'signed_contract', 'policy_ack'].map((key, position) => ({
    id: key === 'cnic_copy' ? ITEM : `item-${key}`, case_id: CASE, item_key: key, label: key, required: true, position,
    status: 'pending', file_path: null as string | null, return_reason: null,
  }))
  const db = createFakeSupabase({
    files: { 'letter.pdf': { bytes: LETTER } },
    ...more,
    tables: {
      candidates: [{ id: CANDIDATE, first_name: 'Test', last_name: 'Person', email: 't@example.com', phone_e164: null }],
      applications: [{ id: APP, candidate_id: CANDIDATE, status: 'active' }],
      candidate_opt_outs: [], notes: [], employees: [], hr_file_opens: [], pipeline_stages: [],
      offers: offers as never[],
      onboarding_cases: caseExtra
        ? [{ id: CASE, candidate_id: CANDIDATE, offer_id: OFFER, status: 'open', token_hash: hashSessionToken(TOKEN), expires_at: ahead(10), ...caseExtra }]
        : [],
      onboarding_items: caseExtra ? items : [],
      ...more.tables,
    },
    rpc: {
      submit_onboarding_item: (a) => {
        const item = items.find((i) => i.item_key === a.p_item_key)
        if (!item) return { result: 'invalid' }
        if (item.status === 'approved') return { result: 'approved' }
        const previous_path = item.file_path
        Object.assign(item, { status: 'submitted', file_path: a.p_file_path, signed_pdf_sha256: a.p_signed_pdf_sha256 })
        return { result: 'submitted', previous_path }
      },
      ...more.rpc,
    },
  })
  state.db = db.client
  return { db, items }
}

const ctx = <K extends string>(key: K, value: string) => ({ params: Promise.resolve({ [key]: value } as Record<K, string>) })
const req = (body?: unknown) =>
  new NextRequest('https://x.test/', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const uploadFile = (bytes: Uint8Array, name = 'cnic.pdf') => {
  const form = new FormData()
  form.append('item_key', 'cnic_copy')
  form.append('file', new File([bytes as BlobPart], name, { type: 'application/pdf' }))
  return upload(new NextRequest('https://x.test/', { method: 'POST', body: form }), ctx('token', TOKEN))
}
const form = (extra = {}) => ({
  applicationId: APP, jobTitle: 'Agent', employerName: 'Example Ltd', location: 'Islamabad',
  salaryPkr: 1234, startDate: todayInPakistan(), probationDays: 30, ...extra,
})

afterEach(() => {
  vi.unstubAllEnvs()
})
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', 'production')
  Object.assign(state, { role: 'recruiter', signedIn: true })
  state.send.mockReset()
  state.send.mockResolvedValue({ ok: true, status: 'sent', channel: 'email', quietHoursWarning: null, error: null })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('who may use the HR routes', () => {
  const routes = {
    'save an offer': () => saveOffer(req(form())),
    'open the letter': () => offerPdf(req(), ctx('id', OFFER)),
    'send an offer': () => sendOffer(req({ pdfSha256: sha256Hex(LETTER) }), ctx('id', OFFER)),
    'withdraw an offer': () => withdraw(req({}), ctx('id', OFFER)),
    'open a document': () => openFile(req(), ctx('id', ITEM)),
    'review a document': () => review(req({ decision: 'approved', submittedAt: 'x' }), ctx('id', ITEM)),
    'make a new link': () => newLink(req({}), ctx('id', CASE)),
    'confirm a hire': () => confirmHire(req({}), ctx('id', CASE)),
  }
  it.each(Object.entries(routes))('only admins and recruiters can %s', async (_name, call) => {
    const { db } = setup([offer()], {})
    const before = JSON.stringify([db.rows('offers'), db.rows('onboarding_cases'), db.filePaths()])
    for (const role of ['viewer', 'hiring_manager', null]) {
      state.role = role // null: a client's login
      expect((await call()).status).toBe(403)
    }
    state.signedIn = false
    expect((await call()).status).toBe(401)
    expect(JSON.stringify([db.rows('offers'), db.rows('onboarding_cases'), db.filePaths()])).toBe(before)
    expect(db.rows('hr_file_opens')).toHaveLength(0)
    expect(state.send).not.toHaveBeenCalled()
  })
})

describe('preparing and sending an offer', () => {
  it.each([{ salaryPkr: 0 }, { salaryPkr: 5_000_001 }, { startDate: '2020-01-01' }, { probationDays: 181 }])('refuses %j', async (bad) => {
    const { db } = setup()
    expect((await saveOffer(req(form(bad)))).status).toBe(400)
    expect(db.rows('offers')).toHaveLength(0)
  })

  it('saves a draft with its PDF, sends nothing, and replaces the PDF on a change', async () => {
    const { db } = setup()
    expect((await saveOffer(req(form()))).status).toBe(200)
    const first = db.rows('offers')[0].pdf_path
    expect(db.rows('offers')[0]).toMatchObject({ status: 'draft', created_by: 'hr-1', salary_pkr: 1234 })
    expect((await saveOffer(req(form({ probationDays: 60 })))).status).toBe(200)
    expect(db.rows('offers')).toHaveLength(1)
    expect(db.filePaths()).toEqual(['letter.pdf', db.rows('offers')[0].pdf_path].sort())
    expect(db.filePaths()).not.toContain(first)
    expect(state.send).not.toHaveBeenCalled()
  })

  it('refuses a second offer while one is open', async () => {
    setup([offer()])
    expect((await saveOffer(req(form()))).status).toBe(409)
  })

  it('sends a link that is stored only as a hash, without the salary', async () => {
    const { db } = setup([offer(draft)])
    const res = await sendOffer(req({ pdfSha256: sha256Hex(LETTER) }), ctx('id', OFFER))
    const token = (await res.json()).link.split('/offer/')[1]
    const row = db.rows('offers')[0]
    expect(row).toMatchObject({ status: 'sent', token_hash: hashSessionToken(token) })
    expect(JSON.stringify([row, db.rows('notes')])).not.toContain(token)
    expect(Date.parse(row.expires_at as string) - Date.now()).toBeGreaterThan(71.9 * 3_600_000)
    expect(Date.parse(row.expires_at as string) - Date.now()).toBeLessThanOrEqual(72 * 3_600_000)
    expect(JSON.stringify(state.send.mock.calls[0][1])).not.toContain('1234')
  })

  it('cancels the old link when it sends a new one', async () => {
    setup([offer()])
    await sendOffer(req({ pdfSha256: sha256Hex(LETTER) }), ctx('id', OFFER))
    expect(await loadOfferByToken(state.db, TOKEN)).toBeNull()
  })

  it('sends nothing if the letter changed after HR read it', async () => {
    setup([offer(draft)])
    expect((await sendOffer(req({ pdfSha256: '0'.repeat(64) }), ctx('id', OFFER))).status).toBe(409)
    expect(state.send).not.toHaveBeenCalled()
  })

  it('sends nothing to someone who opted out', async () => {
    const { db } = setup([offer(draft)], null, {
      tables: { candidate_opt_outs: [{ company_id: ASSORTED_COMPANY_ID, candidate_id: CANDIDATE, channel: 'all', reason: null, source: 'hr_manual', created_at: ahead(-1) }] },
    })
    expect((await sendOffer(req({ pdfSha256: sha256Hex(LETTER) }), ctx('id', OFFER))).status).toBe(409)
    expect(db.rows('offers')[0].status).toBe('draft')
    expect(state.send).not.toHaveBeenCalled()
  })
})

describe('the offer link', () => {
  it('changes nothing when it is opened', async () => {
    const { db } = setup([offer()])
    const before = JSON.stringify(db.rows('offers'))
    expect(await loadOfferByToken(state.db, TOKEN)).toMatchObject({ job_title: 'Agent' })
    const res = await candidatePdf(req(), ctx('token', TOKEN))
    expect(res.status).toBe(200)
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(JSON.stringify(db.rows('offers'))).toBe(before)
  })

  it.each([
    ['unknown', { token_hash: 'other' }], ['expired', { expires_at: ahead(-1) }], ['withdrawn', { status: 'withdrawn' }],
    ['accepted', { status: 'accepted' }], ['declined', { status: 'declined' }],
  ])('gives the same answer for a link that is %s', async (_name, extra) => {
    setup([offer(extra)], null, { rpc: { respond_to_offer: () => ({ result: 'invalid' }) } })
    for (const res of [
      await candidatePdf(req(), ctx('token', TOKEN)),
      await respond(req({ answer: 'accepted', agreed: true }), ctx('token', TOKEN)),
    ]) {
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: INVALID_LINK })
    }
    expect(state.send).not.toHaveBeenCalled()
  })

  it('needs the tick to accept', async () => {
    const rpc = vi.fn()
    setup([offer()], null, { rpc: { respond_to_offer: rpc } })
    expect((await respond(req({ answer: 'accepted' }), ctx('token', TOKEN))).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('sends a different link for the documents after acceptance', async () => {
    const rpc = vi.fn((_args: any) => ({ result: 'accepted', candidate_id: CANDIDATE, application_id: APP }))
    const { db } = setup([offer()], null, { rpc: { respond_to_offer: rpc } })
    const res = await respond(req({ answer: 'accepted', agreed: true }), ctx('token', TOKEN))
    const sent = state.send.mock.calls[0][1]
    const token = sent.actionUrl.split('/onboard/')[1]
    expect(token).not.toBe(TOKEN)
    expect(rpc.mock.calls[0][0].p_onboarding_token_hash).toBe(hashSessionToken(token))
    expect(rpc.mock.calls[0][0].p_items).toHaveLength(6)
    expect(await res.json()).toEqual({ result: 'accepted' })
    expect(JSON.stringify(db.rows('notes'))).not.toContain(token)
  })

  it('does not move or reject a candidate who declines', async () => {
    const move = vi.fn()
    const { db } = setup([offer()], null, {
      rpc: { respond_to_offer: () => ({ result: 'declined', candidate_id: CANDIDATE, application_id: APP }), move_candidate_stage: move },
    })
    expect((await respond(req({ answer: 'declined' }), ctx('token', TOKEN))).status).toBe(200)
    expect(move).not.toHaveBeenCalled()
    expect(db.rows('applications')[0].status).toBe('active')
    expect(state.send).not.toHaveBeenCalled()
  })
})

describe('the onboarding link', () => {
  const accepted = [offer({ status: 'accepted' })]

  it('is not the application id', async () => {
    setup(accepted, {})
    for (const id of [APP, CASE, OFFER]) {
      expect((await contract(req(), ctx('token', id))).status).toBe(404)
      expect((await upload(req({ item_key: 'policy_ack', acknowledged: true }), ctx('token', id))).status).toBe(404)
    }
  })

  it.each([{ expires_at: ahead(-1) }, { status: 'cancelled' }, { status: 'hired' }])('is refused when the case is %j', async (extra) => {
    const { db } = setup(accepted, extra)
    expect((await uploadFile(LETTER)).status).toBe(404)
    expect(db.filePaths()).toEqual(['letter.pdf'])
  })

  it('refuses a renamed file and one over 4 MB', async () => {
    const { db } = setup(accepted, {})
    expect((await uploadFile(new TextEncoder().encode('MZ not a pdf'))).status).toBe(400)
    const large = new Uint8Array(4 * 1024 * 1024 + 1)
    large.set(LETTER)
    expect((await uploadFile(large)).status).toBe(413)
    expect(db.filePaths()).toEqual(['letter.pdf'])
  })

  it('replaces a file and deletes the old one', async () => {
    const { db, items } = setup(accepted, {})
    await uploadFile(LETTER)
    const first = items[0].file_path!
    expect((await uploadFile(LETTER)).status).toBe(200)
    expect(items[0].file_path).not.toBe(first)
    expect(db.filePaths()).toEqual([items[0].file_path!, 'letter.pdf'].sort())
  })

  it('keeps an approved document', async () => {
    const { db, items } = setup(accepted, {})
    Object.assign(items[0], { status: 'approved', file_path: 'kept.pdf' })
    expect((await uploadFile(LETTER)).status).toBe(409)
    expect(items[0].file_path).toBe('kept.pdf')
    expect(db.filePaths()).toEqual(['letter.pdf'])
  })

  it('hires nobody when the last document arrives', async () => {
    const hire = vi.fn()
    const { db, items } = setup(accepted, {}, { rpc: { confirm_hire: hire } })
    for (const item of items.slice(1)) item.status = 'submitted'
    expect((await uploadFile(LETTER)).status).toBe(200)
    expect(items.every((i) => i.status === 'submitted')).toBe(true)
    expect(hire).not.toHaveBeenCalled()
    expect(db.rows('employees')).toHaveLength(0)
    expect(db.rows('applications')[0].status).toBe('active')
  })

  it('takes a signature only with the letter that was shown', async () => {
    const { items } = setup(accepted, {})
    const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64')}`
    const sign = (pdf_sha256: string) => upload(req({ item_key: 'signed_contract', signature_data_url: png, pdf_sha256 }), ctx('token', TOKEN))
    expect((await sign('0'.repeat(64))).status).toBe(409)
    expect((await sign(sha256Hex(LETTER))).status).toBe(200)
    expect(items[2]).toMatchObject({ status: 'submitted', signed_pdf_sha256: sha256Hex(LETTER) })
  })

  it('does not take a tick in place of a document', async () => {
    const { items } = setup(accepted, {})
    expect((await upload(req({ item_key: 'cnic_copy', acknowledged: true }), ctx('token', TOKEN))).status).toBe(400)
    expect(items[0].status).toBe('pending')
  })
})

describe('HR review', () => {
  it('records who opened a file, and the link lasts at most 5 minutes', async () => {
    const { db, items } = setup([offer({ status: 'accepted' })], {})
    items[0].file_path = 'some.pdf'
    const res = await openFile(req(), ctx('id', ITEM))
    expect(res.status).toBe(303)
    expect(Number(new URL(res.headers.get('location')!).searchParams.get('seconds'))).toBeLessThanOrEqual(300)
    expect(db.rows('hr_file_opens')[0]).toMatchObject({ item_id: ITEM, opened_by: 'hr-1' })
  })

  it('does not open a file that cannot be recorded', async () => {
    const { items } = setup([], {}, { failOn: (table) => (table === 'hr_file_opens' ? { message: 'down' } : null) })
    items[0].file_path = 'some.pdf'
    expect((await openFile(req(), ctx('id', ITEM))).status).toBe(500)
  })

  it('needs a reason to return a document', async () => {
    const rpc = vi.fn(() => 'saved')
    setup([], {}, { rpc: { review_onboarding_item: rpc } })
    const send = (body: object) => review(req({ submittedAt: 'x', ...body }), ctx('id', ITEM))
    expect((await send({ decision: 'returned', reason: ' ' })).status).toBe(400)
    expect((await send({ decision: 'returned', reason: 'Too dark' })).status).toBe(200)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('says why a hire is refused, and passes on the checked user', async () => {
    const rpc = vi.fn((_args: any) => 'not_ready')
    setup([], {}, { rpc: { confirm_hire: rpc } })
    const res = await confirmHire(req({}), ctx('id', CASE))
    expect(res.status).toBe(409)
    expect(rpc.mock.calls[0][0]).toEqual({ p_case_id: CASE, p_confirmed_by: 'hr-1' })
  })

  it('replaces the link and says that something was returned', async () => {
    const { db, items } = setup([offer({ status: 'accepted' })], {})
    items[0].status = 'returned'
    const { link } = await (await newLink(req({}), ctx('id', CASE))).json()
    expect(db.rows('onboarding_cases')[0].token_hash).toBe(hashSessionToken(link.split('/onboard/')[1]))
    expect(state.send.mock.calls[0][1].templateKey).toBe('onboarding_returned')
  })
})

describe('on staging, which uses the live database', () => {
  const token = ctx('token', TOKEN)
  const hr = {
    'saving an offer': () => saveOffer(req(form())),
    'sending an offer': () => sendOffer(req({ pdfSha256: sha256Hex(LETTER) }), ctx('id', OFFER)),
    'withdrawing an offer': () => withdraw(req({}), ctx('id', OFFER)),
    'an onboarding link': () => newLink(req({}), ctx('id', CASE)),
    'a review': () => review(req({ decision: 'approved', submittedAt: 'x' }), ctx('id', ITEM)),
    'Confirm hire': () => confirmHire(req({}), ctx('id', CASE)),
    'Mark as left': () => markLeft(req({}), ctx('id', CASE)),
    'deleting documents': () => deleteDocuments(req({}), ctx('id', OFFER)),
  }
  const candidate = {
    'an answer': () => respond(req({ answer: 'accepted', agreed: true }), token),
    'an upload': () => uploadFile(LETTER),
    'a tick': () => upload(req({ item_key: 'policy_ack', acknowledged: true }), token),
  }
  const all = [
    ...Object.entries(hr).map(([name, call]) => [name, call, NOT_LIVE_HR] as const),
    ...Object.entries(candidate).map(([name, call]) => [name, call, NOT_LIVE_CANDIDATE] as const),
  ]
  it.each(all)('%s is refused with a clear message and changes nothing', async (_name, call, message) => {
    const rpc = vi.fn()
    const names = ['respond_to_offer', 'withdraw_offer', 'submit_onboarding_item', 'review_onboarding_item', 'confirm_hire', 'delete_offer_documents']
    const { db } = setup([offer()], {}, { rpc: Object.fromEntries(names.map((n) => [n, rpc])) })
    state.role = 'admin'
    const all = () => JSON.stringify([db.rows('offers'), db.rows('onboarding_cases'), db.rows('onboarding_items'), db.rows('notes'), db.filePaths()])
    const before = all()
    for (const env of ['preview', 'development', '']) {
      vi.stubEnv('VERCEL_ENV', env)
      const res = await call()
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: message })
    }
    expect(all()).toBe(before)
    expect(rpc).not.toHaveBeenCalled()
    expect(state.send).not.toHaveBeenCalled()
  })
})

describe('deleting files', () => {
  const queue = () => [
    { id: 1, bucket: 'offers', path: 'letter.pdf' },
    { id: 2, bucket: 'onboarding', path: 'cnic.pdf' },
  ]

  it('deletes what the database queued, and nothing else', async () => {
    const { db } = setup([], null, {
      tables: { storage_deletions: queue() },
      files: { 'letter.pdf': {}, 'cnic.pdf': {}, 'keep.pdf': {} },
    })
    expect(await deleteQueuedFiles(state.db)).toEqual({ deleted: 2, complete: true })
    expect(db.filePaths()).toEqual(['keep.pdf'])
    expect(db.rows('storage_deletions')).toEqual([])
  })

  it('keeps files queued when storage is down', async () => {
    const { db } = setup([], null, { tables: { storage_deletions: queue() }, failRemove: true })
    expect((await deleteQueuedFiles(state.db)).complete).toBe(false)
    expect(db.rows('storage_deletions')).toHaveLength(2)
  })

  it.each([['production', []], ['preview', ['letter.pdf']]])('the daily run in %s leaves %j', async (env, left) => {
    vi.stubEnv('VERCEL_ENV', env)
    vi.stubEnv('CRON_SECRET', 'made-up')
    const { db } = setup([], null, { tables: { storage_deletions: queue() } })
    const run = (secret: string) => dailyCleanUp(new NextRequest('https://x.test/', { headers: { authorization: `Bearer ${secret}` } }))
    expect((await run('wrong')).status).toBe(401)
    expect(db.filePaths()).toEqual(['letter.pdf'])
    await run('made-up')
    expect(db.filePaths()).toEqual(left)
  })

  it('lets only an admin delete the documents of an offer', async () => {
    const rpc = vi.fn((_args: any) => 'deleted')
    const { db } = setup([offer({ status: 'declined' })], null, {
      rpc: { delete_offer_documents: rpc }, tables: { storage_deletions: queue() },
    })
    for (const role of ['recruiter', 'hiring_manager', 'viewer', null]) {
      state.role = role
      expect((await deleteDocuments(req({}), ctx('id', OFFER))).status).toBe(403)
    }
    expect(rpc).not.toHaveBeenCalled()
    state.role = 'admin'
    const res = await deleteDocuments(req({}), ctx('id', OFFER))
    expect(await res.json()).toEqual({ filesDeleted: true })
    expect(rpc.mock.calls[0][0]).toEqual({ p_offer_id: OFFER, p_deleted_by: 'hr-1' })
    expect(db.filePaths()).toEqual([])
  })

  it('refuses while the documents are still needed', async () => {
    const { db } = setup([offer()], null, { rpc: { delete_offer_documents: () => 'not_possible' } })
    state.role = 'admin'
    expect((await deleteDocuments(req({}), ctx('id', OFFER))).status).toBe(409)
    expect(db.filePaths()).toEqual(['letter.pdf'])
  })

  it('marks an employee as left once', async () => {
    const { db } = setup([offer({ status: 'accepted' })], { status: 'hired' }, {
      tables: { employees: [{ id: 'e1', offer_id: OFFER, candidate_id: CANDIDATE, status: 'active' }] },
    })
    expect((await markLeft(req({}), ctx('id', CASE))).status).toBe(200)
    expect(db.rows('employees')[0]).toMatchObject({ status: 'left', left_at: expect.any(String) })
    expect((await markLeft(req({}), ctx('id', CASE))).status).toBe(409)
  })
})

describe('without migration 018', () => {
  it('says so, and stores nothing', async () => {
    const { db } = setup([], null, { failOn: (table) => (/^(offers|onboarding|employees|hr_file|storage_deletions)/.test(table) ? MISSING : null) })
    const res = await saveOffer(req(form()))
    expect(res.status).toBe(503)
    expect((await res.json()).error).toContain('018')
    expect((await candidatePdf(req(), ctx('token', TOKEN))).status).toBe(404)
    expect((await contract(req(), ctx('token', TOKEN))).status).toBe(404)
    expect((await respond(req({ answer: 'declined' }), ctx('token', TOKEN))).status).toBe(500)
    expect(await deleteQueuedFiles(state.db)).toEqual({ deleted: 0, complete: true })
    expect(db.filePaths()).toEqual(['letter.pdf'])
  })
})
