import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'
import { currentStatus, isPrintable, OfferFormSchema, type OfferStatus } from '@/lib/offers/offerForm'
import { OFFERS_NOT_SET_UP, refuse, removeFiles } from '@/lib/offers/offerServer'
import { renderOfferLetterPdf } from '@/lib/pdf/offerLetter'
import { sha256Hex } from '@/lib/screening/audioSniff'
import { createServiceClient } from '@/lib/supabase/service'
import { isMissingTable } from '@/lib/supabase/missingTable'

// Saves an offer as a draft with its PDF. Nothing is sent: HR reads the PDF
// first, then presses Send. Saving again replaces the draft.
export async function POST(request: NextRequest) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  if (!isLiveSite()) return refuse(403, NOT_LIVE_HR)

  const parsed = OfferFormSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return refuse(400, parsed.error.issues[0]?.message ?? 'Please check the form.')
  const form = parsed.data

  const supabase = createServiceClient()
  const { data: open, error: openErr } = await supabase
    .from('offers')
    .select('id, status, expires_at, pdf_path')
    .eq('application_id', form.applicationId)
    .in('status', ['draft', 'sent', 'accepted'])
    .maybeSingle()
  if (openErr) {
    return isMissingTable(openErr) ? refuse(503, OFFERS_NOT_SET_UP) : refuse(500, 'Could not load the offers. Please try again.')
  }
  if (open?.status === 'accepted') return refuse(409, 'This candidate has already accepted an offer. Withdraw it first.')
  if (open?.status === 'sent') {
    if (currentStatus(open as { status: OfferStatus; expires_at: string }) !== 'expired') {
      return refuse(409, 'An offer is waiting for an answer. Withdraw it first.')
    }
    await supabase.from('offers').update({ status: 'expired' }).eq('id', open.id).eq('status', 'sent')
  }

  const { data: application } = await supabase
    .from('applications')
    .select('id, candidate_id, status')
    .eq('id', form.applicationId)
    .maybeSingle()
  if (!application) return refuse(404, 'Application not found')
  if (application.status !== 'active') return refuse(409, 'This application is closed.')
  const { data: candidate } = await supabase
    .from('candidates')
    .select('first_name, last_name')
    .eq('id', application.candidate_id)
    .maybeSingle()
  if (!candidate) return refuse(404, 'Candidate not found')
  const candidateName = `${candidate.first_name ?? ''} ${candidate.last_name ?? ''}`.trim()
  if (!isPrintable(candidateName)) {
    return refuse(400, "The offer letter can only print English letters. Please correct the candidate's name first.")
  }

  const pdf = await renderOfferLetterPdf({
    entityName: form.employerName,
    candidateName,
    role: form.jobTitle,
    salaryPkr: form.salaryPkr,
    startDate: form.startDate,
    probationDays: form.probationDays,
    location: form.location,
  })
  const pdfPath = `${application.id}/${randomUUID()}.pdf`
  const { error: uploadErr } = await supabase.storage
    .from('offers')
    .upload(pdfPath, pdf, { contentType: 'application/pdf', upsert: false })
  if (uploadErr) return refuse(500, 'The offer letter could not be saved. Please try again.')

  const values = {
    job_title: form.jobTitle,
    employer_name: form.employerName,
    location: form.location,
    salary_pkr: form.salaryPkr,
    start_date: form.startDate,
    probation_days: form.probationDays,
    pdf_path: pdfPath,
    pdf_sha256: sha256Hex(pdf),
    created_by: access.user.id,
  }
  const draft = open?.status === 'draft' ? open : null
  const { data: saved, error: saveErr } = draft
    ? await supabase
        .from('offers')
        .update(values)
        .eq('id', draft.id)
        .eq('status', 'draft')
        .eq('pdf_path', draft.pdf_path)
        .select('id')
    : await supabase
        .from('offers')
        .insert({ ...values, candidate_id: application.candidate_id, application_id: application.id, status: 'draft' })
        .select('id')
  if (saveErr || !saved?.length) {
    await removeFiles(supabase, 'offers', [pdfPath])
    if (saveErr && saveErr.code !== '23505') return refuse(500, 'The offer could not be saved. Please try again.')
    return refuse(409, 'Someone else changed this offer just now. Please reload the page.')
  }
  await removeFiles(supabase, 'offers', [draft?.pdf_path])
  return NextResponse.json({ id: saved[0].id })
}
