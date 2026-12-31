import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isLiveSite, NOT_LIVE_CANDIDATE } from '@/lib/offers/liveSite'
import { linkHash } from '@/lib/offers/links'
import { isPrintable } from '@/lib/offers/offerForm'
import { itemKind } from '@/lib/offers/onboardingItems'
import { downloadOfferPdf, INVALID_LINK, loadCaseByToken, NO_STORE, refuse, removeFiles } from '@/lib/offers/offerServer'
import { renderEmergencyContactPdf } from '@/lib/pdf/offerLetter'
import { normalizePhone } from '@/lib/phone'
import { createServiceClient } from '@/lib/supabase/service'
import { decodePngDataUrl, isSafeStorageKey, MAX_UPLOAD_BYTES, sniffFile } from '@/lib/uploads'

// Reached without a login, through the candidate's private link, and it writes
// with the service role. So every input is checked before anything is stored:
//   - the link must be open and the item on its list
//   - a file must really be a PDF, JPEG or PNG, and at most 4 MB
//   - the storage path is built only from checked values
//   - an item HR already approved cannot be replaced
// It only ever marks an item as submitted. HR approves, and HR hires.

const APPROVED = 'HR has already approved this, so it cannot be changed.'

const line = (name: string) =>
  z.string().trim().min(2, `${name} is missing.`).max(120, `${name} is too long.`)
    .refine(isPrintable, `${name}: please use English letters.`)
const ContactSchema = z.object({
  name: line('Name'),
  relationship: line('Relationship'),
  phone: z.string().trim().max(30).refine((phone) => normalizePhone(phone) !== null, 'Please check the phone number.'),
})

type Submission =
  | { kind: 'acknowledge'; itemKey: string }
  | { kind: 'signature'; itemKey: string; bytes: Uint8Array; pdfSha256: unknown }
  | { kind: 'contact'; itemKey: string; contact: z.infer<typeof ContactSchema> }
  | { kind: 'document'; itemKey: string; bytes: Uint8Array }

type Refusal = { status: number; error: string }

async function readSubmission(request: NextRequest): Promise<Submission | Refusal> {
  const contentType = request.headers.get('content-type') ?? ''

  if (contentType.includes('application/json')) {
    const body = await request.json().catch(() => null)
    const itemKey = body?.item_key
    if (!isSafeStorageKey(itemKey)) return { status: 400, error: 'Unknown item' }
    if (body?.acknowledged === true) return { kind: 'acknowledge', itemKey }
    if (body?.contact) {
      const contact = ContactSchema.safeParse(body.contact)
      return contact.success
        ? { kind: 'contact', itemKey, contact: contact.data }
        : { status: 400, error: contact.error.issues[0]?.message ?? 'Please check the contact.' }
    }
    const bytes = decodePngDataUrl(body?.signature_data_url)
    if (!bytes) return { status: 400, error: 'The signature could not be read. Please sign again.' }
    return { kind: 'signature', itemKey, bytes, pdfSha256: body?.pdf_sha256 }
  }

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null)
    const itemKey = form?.get('item_key')
    if (!isSafeStorageKey(itemKey)) return { status: 400, error: 'Unknown item' }
    const file = form?.get('file')
    if (!file || typeof file === 'string') return { status: 400, error: 'No file was attached' }
    if (file.size === 0) return { status: 400, error: 'The file is empty' }
    if (file.size > MAX_UPLOAD_BYTES) return { status: 413, error: 'The file is larger than 4 MB' }
    return { kind: 'document', itemKey, bytes: new Uint8Array(await file.arrayBuffer()) }
  }

  return { status: 415, error: 'Unsupported request' }
}

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  if (!isLiveSite()) return refuse(403, NOT_LIVE_CANDIDATE)
  const { token } = await props.params
  const hash = linkHash(token)
  if (!hash) return refuse(404, INVALID_LINK)

  // Refuse an oversized body before reading it (multipart adds a little overhead).
  const declaredLength = Number(request.headers.get('content-length') ?? 0)
  if (declaredLength > MAX_UPLOAD_BYTES + 64 * 1024) return refuse(413, 'The file is larger than 4 MB')

  const supabase = createServiceClient()
  const found = await loadCaseByToken(supabase, token)
  if (!found) return refuse(404, INVALID_LINK)

  const submission = await readSubmission(request)
  if ('error' in submission) return refuse(submission.status, submission.error)
  const { itemKey } = submission

  const item = found.items.find((i) => i.item_key === itemKey)
  if (!item) return refuse(400, 'Unknown item')
  if (item.status === 'approved') return refuse(409, APPROVED)
  if (submission.kind !== itemKind(itemKey)) return refuse(400, 'This item cannot be completed this way')

  let signedSha256: string | null = null
  let bytes: Uint8Array | null = null
  if (submission.kind === 'signature') {
    // What was signed is the stored file itself, not what the database says about it.
    const letter = await downloadOfferPdf(supabase, found.offer.pdf_path)
    if (!letter) return refuse(500, 'The offer letter could not be read. Please try again.')
    if (submission.pdfSha256 !== letter.sha256) return refuse(409, 'Please reload the page and read the letter again.')
    signedSha256 = letter.sha256
    bytes = submission.bytes
  } else if (submission.kind === 'contact') {
    bytes = new Uint8Array(await renderEmergencyContactPdf(submission.contact))
  } else if (submission.kind === 'document') {
    bytes = submission.bytes
  }

  let filePath: string | null = null
  if (bytes) {
    const type = sniffFile(bytes)
    if (!type) return refuse(400, 'Only PDF, JPG or PNG files are accepted')
    filePath = `${found.id}/${itemKey}_${randomUUID()}.${type.ext}`
    const { error } = await supabase.storage
      .from('onboarding')
      .upload(filePath, bytes, { contentType: type.contentType, upsert: false })
    if (error) {
      console.error('[onboard] Could not store a file')
      return refuse(500, 'The file could not be saved. Please try again.')
    }
  }

  const { data, error } = await supabase.rpc('submit_onboarding_item', {
    p_token_hash: hash,
    p_item_key: itemKey,
    p_file_path: filePath,
    p_signed_pdf_sha256: signedSha256,
  })
  const saved = data as { result: string; previous_path?: string | null } | null
  if (error || saved?.result !== 'submitted') {
    await removeFiles(supabase, 'onboarding', [filePath])
    if (saved?.result === 'invalid') return refuse(404, INVALID_LINK)
    if (saved?.result === 'approved') return refuse(409, APPROVED)
    console.error('[onboard] Could not save an item', { code: error?.code, result: saved?.result })
    return refuse(500, 'This could not be saved. Please try again.')
  }
  await removeFiles(supabase, 'onboarding', [saved.previous_path])
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
