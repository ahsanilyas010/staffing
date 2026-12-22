import InterviewsBoard, { type BoardBooking, type BoardSlot } from '@/components/InterviewsBoard'
import { hasHrLevel } from '@/lib/auth/guards'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { PKT_OFFSET_MS } from '@/lib/interviews/slots'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { createClient } from '@/lib/supabase/server'

export const revalidate = 0

const DAY_MS = 24 * 60 * 60 * 1000

export default async function InterviewsPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const nowMs = Date.now()

  const [{ data: hrUser }, slotsRes, bookingsRes] = await Promise.all([
    supabase.from('hr_users').select('role').eq('id', user?.id ?? '').maybeSingle(),
    supabase
      .from('interview_slots')
      .select('id, starts_at, mode, location, capacity')
      .gte('starts_at', new Date(nowMs).toISOString())
      .order('starts_at')
      .limit(500),
    fetchAllRows((from, to) =>
      supabase
        .from('interview_bookings')
        .select('id, candidate_id, status, created_at, expires_at, slot_id, candidates(first_name, last_name), slot:interview_slots(starts_at, mode, location)')
        .neq('status', 'replaced')
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
  ])

  const failed = slotsRes.error ?? bookingsRes.error
  const bookings: BoardBooking[] = []
  const taken = new Map<string, number>()
  for (const row of (bookingsRes.data ?? []) as any[]) {
    if (row.status === 'booked') taken.set(row.slot_id, (taken.get(row.slot_id) ?? 0) + 1)
    const isOpen = row.status === 'invited' || row.status === 'booked'
    if (!isOpen && Date.parse(row.slot?.starts_at ?? row.created_at) < nowMs - 30 * DAY_MS) continue
    bookings.push({
      id: row.id,
      candidateId: row.candidate_id,
      candidateName: `${row.candidates?.first_name ?? ''} ${row.candidates?.last_name ?? ''}`.trim() || 'Candidate',
      status: row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      startsAt: row.slot?.starts_at ?? null,
      mode: row.slot?.mode ?? null,
      location: row.slot?.location ?? null,
    })
  }
  bookings.sort((a, b) => (a.startsAt ?? a.createdAt).localeCompare(b.startsAt ?? b.createdAt))

  const slots: BoardSlot[] = (slotsRes.data ?? []).map((s: any) => ({
    id: s.id,
    startsAt: s.starts_at,
    mode: s.mode,
    location: s.location,
    capacity: s.capacity,
    taken: taken.get(s.id) ?? 0,
  }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Interviews</h1>
        <p className="text-slate-500 text-sm mt-0.5">Candidates choose their own time from the times you offer. All times are Pakistan time.</p>
      </div>
      {failed ? (
        <p className="card p-5 text-sm text-slate-700">
          {isMissingTable(failed)
            ? 'Interview booking is not switched on yet: database migration 016 has to be applied first.'
            : 'Could not load the interviews. Please reload the page.'}
        </p>
      ) : (
        <InterviewsBoard
          bookings={bookings}
          slots={slots}
          nowMs={nowMs}
          today={new Date(nowMs + PKT_OFFSET_MS).toISOString().slice(0, 10)}
          canWrite={hasHrLevel(hrUser?.role, 'write')}
        />
      )}
    </div>
  )
}
