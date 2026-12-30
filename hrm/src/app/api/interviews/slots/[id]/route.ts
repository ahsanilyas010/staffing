import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { createServiceClient } from '@/lib/supabase/service'

export async function DELETE(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response
  const supabase = createServiceClient()

  // A cancelled booking must not keep the time open for others. Its time stays
  // in the candidate's notes. Live and past interviews keep theirs, and the
  // foreign key then refuses the delete below.
  const { error: releaseErr } = await supabase
    .from('interview_bookings')
    .update({ slot_id: null })
    .eq('slot_id', params.id)
    .eq('status', 'cancelled')
  if (releaseErr) return NextResponse.json({ error: 'Could not remove the time.' }, { status: 500 })

  const { data, error } = await supabase
    .from('interview_slots')
    .delete()
    .eq('id', params.id)
    .select('id')
  if (error) {
    return error.code === '23503'
      ? NextResponse.json({ error: 'Someone has booked this time, so it cannot be removed.' }, { status: 409 })
      : NextResponse.json({ error: 'Could not remove the time.' }, { status: 500 })
  }
  if (!data || data.length === 0) return NextResponse.json({ error: 'Time not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
