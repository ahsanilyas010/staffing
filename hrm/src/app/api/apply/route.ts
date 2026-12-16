import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { logActivity } from '@/lib/activity'
import { CV_BUCKET, isCvPath } from '@/lib/cv'
import { normalizePhone } from '@/lib/phone'

// Public route: anyone can post here, and it writes with the server's full
// rights. The database trigger that checks the website form only runs for
// visitors writing directly (role "anon"), so every check a visitor's input
// needs has to happen in this file.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/
const REFERRAL_RE = /^[A-Za-z0-9_-]{1,64}$/

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return bad('Invalid request')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Invalid request')

  // Honeypot: the form hides this field, so only a script fills it in.
  if (text(body.website, 200)) return NextResponse.json({ ok: true })

  const first_name = text(body.first_name, 100)
  const last_name = text(body.last_name, 100)
  const email = text(body.email, 254)?.toLowerCase() ?? null
  const phone = normalizePhone(text(body.phone, 40))

  if (!first_name || !last_name || !email || body.consent !== true) {
    return bad('Missing required fields')
  }
  if (!EMAIL_RE.test(email)) return bad('Please enter a valid email address.')
  if (!phone) {
    return bad('Please enter a valid phone number, for example 0300 1234567 or +92 300 1234567.')
  }

  const job_slug = text(body.job_slug, 100)
  if (job_slug && !SLUG_RE.test(job_slug)) return bad('This job is no longer open.', 404)
  const referral = text(body.referral_code, 64)
  const referral_code = referral && REFERRAL_RE.test(referral) ? referral : null

  const supabase = createServiceClient()

  let job: { id: string; title: string } | null = null
  if (job_slug) {
    const { data } = await supabase
      .from('jobs')
      .select('id, title, status')
      .eq('slug', job_slug)
      .maybeSingle()
    // Same rule as the apply page: only an open job takes applications.
    if (!data || data.status !== 'open') return bad('This job is no longer open.', 404)
    job = { id: data.id, title: data.title }
  }

  // The CV was uploaded by the browser straight into the private bucket. Only
  // accept a name in the generated format, that exists, and that no other
  // candidate already points at.
  let cv_file_path: string | null = null
  let cv_file_name: string | null = null
  if (body.cv_file_path != null && body.cv_file_path !== '') {
    const name = body.cv_file_path
    if (!isCvPath(name)) return bad('Please upload your CV again.')

    const { data: found, error: listError } = await supabase.storage
      .from(CV_BUCKET)
      .list('', { search: name, limit: 5 })
    if (listError || !found?.some((f) => f.name === name)) return bad('Please upload your CV again.')

    const { data: used } = await supabase.from('candidates').select('id').eq('cv_file_path', name).limit(1)
    if (used?.length) return bad('Please upload your CV again.')

    cv_file_path = name
    cv_file_name = text(body.cv_file_name, 255) ?? name
  }

  // Same person applying twice within a day: say so instead of creating a twin.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const { data: recent } = await supabase
    .from('candidates')
    .select('id')
    .eq('email', email)
    .gt('created_at', since)
    .limit(1)
  if (recent?.length) {
    return bad('We already received your application today. Our team will contact you.', 409)
  }

  const preferred_role = job?.title ?? text(body.preferred_role, 200)

  const { data: candidate, error: candidateError } = await supabase
    .from('candidates')
    .insert({
      first_name,
      last_name,
      email,
      phone,
      country: text(body.country, 100),
      relocation_pref: text(body.relocation_pref, 100),
      preferred_role,
      experience_years: text(body.experience_years, 50),
      salary_expectation: text(body.salary_expectation, 100),
      cv_file_path,
      cv_file_name,
      consent: true,
      status: 'new',
      source: job ? 'apply_page' : 'website_form',
      referral_code,
    })
    .select('id')
    .single()

  if (candidateError || !candidate) {
    console.error('apply: candidate insert failed', candidateError?.code, candidateError?.message)
    return bad('We could not save your application. Please try again.', 500)
  }

  // candidates_after_insert (migration 003) already created an application row
  // for this candidate. Fill it in with the job and referral details instead
  // of inserting a second one.
  const { data: application, error: applicationError } = await supabase
    .from('applications')
    .update({
      job_id: job?.id ?? null,
      referral_code,
      next_call_at: new Date(Date.now() + 60 * 1000).toISOString(),
    })
    .eq('candidate_id', candidate.id)
    .select('id')
    .single()

  if (applicationError || !application) {
    console.error('apply: application update failed', applicationError?.code, applicationError?.message)
    return bad('We could not save your application. Please try again.', 500)
  }

  await logActivity(supabase, {
    entityType: 'candidate',
    entityId: candidate.id,
    action: 'applied',
    reason: job ? `Applied to ${job.title}` : 'Applied via website form',
  })

  await supabase.from('outbound_messages').insert({
    candidate_id: candidate.id,
    application_id: application.id,
    channel: 'sms',
    template_key: 'applyThanks',
    payload: { role: preferred_role ?? 'a role', entity: 'Assorted Group' },
    scheduled_for: new Date().toISOString(),
  })

  return NextResponse.json({ candidate_id: candidate.id, application_id: application.id })
}
