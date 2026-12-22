import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { buildSlotTimes, INTERVIEW_MODES, MAX_SLOTS_PER_REQUEST } from '@/lib/interviews/slots'
import { safeHttpUrl } from '@/lib/security'
import { createServiceClient } from '@/lib/supabase/service'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)))
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

const SlotsSchema = z
  .object({
    fromDate: date,
    toDate: date,
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    startTime: time,
    endTime: time,
    minutes: z.number().int().min(10).max(240),
    capacity: z.number().int().min(1).max(50),
    mode: z.enum(INTERVIEW_MODES),
    location: z.string().trim().max(300).default(''),
  })
  .refine((s) => s.toDate >= s.fromDate, 'The last day is before the first day.')
  .refine((s) => s.endTime > s.startTime, 'The end time is before the start time.')
  .refine((s) => s.mode !== 'in_person' || s.location.length > 0, 'Enter the address.')
  .refine((s) => s.mode !== 'video' || safeHttpUrl(s.location) !== '#', 'Enter the meeting link, starting with https://')

export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  const parsed = SlotsSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    const custom = parsed.error.issues.find((i) => i.code === 'custom')
    return NextResponse.json(
      { error: custom?.message ?? 'Please check the dates and times.' },
      { status: 400 }
    )
  }
  const { mode, location, capacity, ...pattern } = parsed.data

  const times = buildSlotTimes(pattern)
  if (times.length === 0) {
    return NextResponse.json({ error: 'No future times match these days and hours.' }, { status: 400 })
  }
  if (times.length > MAX_SLOTS_PER_REQUEST) {
    return NextResponse.json(
      { error: `That is more than ${MAX_SLOTS_PER_REQUEST} times. Choose fewer days.` },
      { status: 400 }
    )
  }

  const { data, error } = await createServiceClient()
    .from('interview_slots')
    .upsert(
      times.map((t) => ({
        company_id: ASSORTED_COMPANY_ID,
        starts_at: t.startsAt,
        ends_at: t.endsAt,
        mode,
        location: mode === 'phone' ? null : location,
        capacity,
        created_by: auth.user.id,
      })),
      { onConflict: 'company_id,starts_at,mode', ignoreDuplicates: true }
    )
    .select('id')
  if (error) {
    return isMissingTable(error)
      ? NextResponse.json({ error: 'Interview booking needs migration 016 first.' }, { status: 503 })
      : NextResponse.json({ error: 'Could not save the times.' }, { status: 500 })
  }
  const added = data?.length ?? 0
  return NextResponse.json({ added, alreadyThere: times.length - added })
}
