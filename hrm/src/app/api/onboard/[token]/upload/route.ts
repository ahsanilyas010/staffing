import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'
import {
  MAX_UPLOAD_BYTES,
  decodePngDataUrl,
  isSafeStorageKey,
  isUuid,
  sniffFile,
} from '@/lib/uploads'

// This route is reached without a login, by the link sent to a new hire
// (token === application id), and it writes with the service role. So every
// input is checked here before anything is stored:
//   - the item must already exist on this application's checklist
//   - a file must really be a PDF, JPEG or PNG, and at most 4 MB
//   - the storage path is built only from checked values
//   - an item HR already approved cannot be replaced

// How each kind of checklist item is completed.
const SIGNATURE_ITEMS = new Set(['signed_contract'])
const ACKNOWLEDGE_ITEMS = new Set(['induction_video', 'policy_ack'])

type Submission =
  | { kind: 'acknowledge'; itemKey: string }
  | { kind: 'signature'; itemKey: string; bytes: Buffer }
  | { kind: 'document'; itemKey: string; bytes: Buffer }

type Refusal = { status: number; error: string }

function refuse(status: number, error: string) {
  return NextResponse.json({ error }, { status })
}

async function readSubmission(request: NextRequest): Promise<Submission | Refusal> {
  const contentType = request.headers.get('content-type') ?? ''

  if (contentType.includes('application/json')) {
    const body = await request.json().catch(() => null)
    const itemKey = body?.item_key
    if (!isSafeStorageKey(itemKey)) return { status: 400, error: 'Unknown checklist item' }

    if (body?.acknowledged === true) return { kind: 'acknowledge', itemKey }

    const bytes = decodePngDataUrl(body?.signature_data_url)
    if (!bytes) return { status: 400, error: 'The signature could not be read. Please sign again.' }
    return { kind: 'signature', itemKey, bytes }
  }

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null)
    const itemKey = form?.get('item_key')
    if (!isSafeStorageKey(itemKey)) return { status: 400, error: 'Unknown checklist item' }

    const file = form?.get('file')
    if (!file || typeof file === 'string') return { status: 400, error: 'No file was attached' }
    if (file.size === 0) return { status: 400, error: 'The file is empty' }
    if (file.size > MAX_UPLOAD_BYTES) return { status: 413, error: 'The file is larger than 4 MB' }

    return { kind: 'document', itemKey, bytes: Buffer.from(await file.arrayBuffer()) }
  }

  return { status: 415, error: 'Unsupported request' }
}

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params
  if (!isUuid(params.token)) return refuse(404, 'Not found')

  // Refuse an oversized body before reading it (multipart adds a little overhead).
  const declaredLength = Number(request.headers.get('content-length') ?? 0)
  if (declaredLength > MAX_UPLOAD_BYTES + 64 * 1024) return refuse(413, 'The file is larger than 4 MB')

  const submission = await readSubmission(request)
  if ('error' in submission) return refuse(submission.status, submission.error)
  const { itemKey } = submission

  const supabase = createServiceClient()

  // Nothing is stored unless this item is on this application's checklist.
  const { data: item } = await supabase
    .from('onboarding_items')
    .select('id, status')
    .eq('application_id', params.token)
    .eq('item_key', itemKey)
    .maybeSingle()

  if (!item) return refuse(404, 'Not found')
  if (item.status === 'approved') return refuse(409, 'This item is already approved and cannot be changed')

  // The kind of submission has to match the kind of item.
  const expected = SIGNATURE_ITEMS.has(itemKey) ? 'signature' : ACKNOWLEDGE_ITEMS.has(itemKey) ? 'acknowledge' : 'document'
  if (submission.kind !== expected) return refuse(400, 'This item cannot be completed this way')

  let fileUrl: string | null = null

  if (submission.kind !== 'acknowledge') {
    // A signature was already verified as a PNG when it was decoded.
    const type = sniffFile(submission.bytes)
    if (!type) return refuse(400, 'Only PDF, JPG or PNG files are accepted')

    const fileName = `${params.token}/${itemKey}_${Date.now()}.${type.ext}`
    const { error: uploadError } = await supabase.storage.from('onboarding').upload(fileName, submission.bytes, {
      contentType: type.contentType,
      upsert: false,
    })
    if (uploadError) {
      console.error('onboarding upload failed', uploadError.message)
      return refuse(500, 'The file could not be saved. Please try again.')
    }
    fileUrl = fileName
  }

  const { data: updated, error: updateError } = await supabase
    .from('onboarding_items')
    .update({ status: 'submitted', file_url: fileUrl, completed_at: new Date().toISOString() })
    .eq('id', item.id)
    .neq('status', 'approved')
    .select('id')

  if (updateError) {
    console.error('onboarding item update failed', updateError.message)
    return refuse(500, 'Your submission could not be saved. Please try again.')
  }
  if (!updated || updated.length === 0) return refuse(409, 'This item is already approved and cannot be changed')

  await logActivity(supabase, {
    entityType: 'onboarding',
    entityId: item.id,
    action: 'onboarding_item_submitted',
    reason: itemKey,
  })

  // Check if all required items are done — if so, complete onboarding
  const { data: remaining } = await supabase
    .from('onboarding_items')
    .select('id')
    .eq('application_id', params.token)
    .eq('required', true)
    .neq('status', 'submitted')
    .neq('status', 'approved')

  if (remaining && remaining.length === 0) {
    await completeOnboarding(supabase, params.token)
  }

  return NextResponse.json({ ok: true })
}

async function completeOnboarding(supabase: ReturnType<typeof createServiceClient>, applicationId: string) {
  const { data: application } = await supabase
    .from('applications')
    .select('id, status, candidate_id, job_id, jobs(entity_id, client_id)')
    .eq('id', applicationId)
    .single()

  if (!application || application.status === 'hired') return

  const job = (application as any).jobs
  const isClientPlacement = !!job?.client_id

  const { data: stage } = await supabase
    .from('pipeline_stages')
    .select('id')
    .eq('stage_type', isClientPlacement ? 'placed' : 'hired')
    .single()

  // Only the request that flips the application to 'hired' goes on to create
  // the employee. A repeat upload, or two uploads at once, changes no row here
  // and stops, so one hire can never produce two employee records.
  const { data: flipped } = await supabase
    .from('applications')
    .update({
      stage_id: stage?.id ?? undefined,
      status: 'hired',
      hired_at: new Date().toISOString(),
    })
    .eq('id', applicationId)
    .neq('status', 'hired')
    .select('id')

  if (!flipped || flipped.length === 0) return

  const joiningDate = new Date()
  const probationEnd = new Date(joiningDate)
  probationEnd.setDate(probationEnd.getDate() + 90)

  const { error: employeeError } = await supabase.from('employees').insert({
    candidate_id: application.candidate_id,
    entity_id: job?.entity_id ?? null,
    job_id: application.job_id,
    application_id: applicationId,
    joining_date: joiningDate.toISOString().slice(0, 10),
    probation_end: probationEnd.toISOString().slice(0, 10),
    status: 'on_probation',
  })
  if (employeeError) console.error('employee record was not created', applicationId, employeeError.message)

  await logActivity(supabase, {
    entityType: 'application',
    entityId: applicationId,
    action: 'onboarding_completed',
    reason: employeeError
      ? 'All required onboarding items submitted — employee record could NOT be created, check manually'
      : 'All required onboarding items submitted — employee record created',
  })
}
