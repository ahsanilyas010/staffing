import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { logActivity } from '@/lib/activity'
import { parseCandidateCsv } from '@/lib/candidateCsv'
import { normalizeEmail } from '@/lib/clients'
import { fetchAllRows } from '@/lib/supabase/fetchAll'

// Rows are saved one by one, so a full file needs more than the default time.
export const maxDuration = 300

export async function POST(request: NextRequest) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase, user } = access

  const body = await request.json().catch(() => null)
  if (typeof body?.csv !== 'string') {
    return NextResponse.json({ error: 'Choose a CSV file to import.' }, { status: 400 })
  }
  const source = typeof body.source === 'string' && body.source ? body.source : 'csv_import'
  // HR says for each file whether its people agreed. Anything but a clear yes is saved as no.
  const consent = body.consent === true

  const parsed = parseCandidateCsv(body.csv)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  // Importing the same list twice must not add everyone twice.
  const { data: existing, error: existingError } = await fetchAllRows<{ email: string | null }>((from, to) =>
    supabase.from('candidates').select('email').order('id').range(from, to)
  )
  if (existingError || !existing) {
    return NextResponse.json(
      { error: 'Could not check for existing candidates. Nothing was imported.' },
      { status: 500 }
    )
  }
  const knownEmails = new Set(existing.map((c) => c.email?.trim().toLowerCase()))

  let imported = 0
  let skipped = 0
  const errors: string[] = []

  for (const [index, row] of parsed.rows.entries()) {
    const label = row.email || `Row ${index + 2}`
    const email = normalizeEmail(row.email)
    if (!row.first_name || !row.last_name || !email) {
      errors.push(`${label}: needs a first name, a last name and a valid email`)
      skipped++
      continue
    }
    if (knownEmails.has(email)) {
      errors.push(`${label}: already in the system`)
      skipped++
      continue
    }

    const { data: candidate, error: insertError } = await supabase
      .from('candidates')
      .insert({
        first_name: row.first_name,
        last_name: row.last_name,
        email,
        phone: row.phone || null,
        country: row.country || null,
        preferred_role: row.preferred_role || null,
        experience_years: row.experience_years || null,
        consent,
        status: 'new',
        source: row.source || source,
      })
      .select()
      .single()

    if (insertError) {
      errors.push(`${label}: ${insertError.message}`)
      skipped++
      continue
    }

    // candidates_after_insert (migration 003) already created the application row

    await logActivity(supabase, {
      entityType: 'candidate',
      entityId: candidate.id,
      actor: user.id,
      action: 'imported',
      reason: `CSV import: ${source} (consent ${consent ? 'confirmed' : 'not confirmed'})`,
    })

    knownEmails.add(email)
    imported++
  }

  return NextResponse.json({ imported, skipped, errors })
}
