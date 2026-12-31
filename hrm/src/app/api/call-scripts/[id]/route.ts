import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { SCRIPTS_NOT_SET_UP } from '@/lib/calls/callScriptServer'
import { isMissingTable } from '@/lib/supabase/missingTable'
import { createServiceClient } from '@/lib/supabase/service'

const PatchSchema = z
  .strictObject({ isActive: z.boolean().optional(), offeredToApplicants: z.boolean().optional() })
  .refine((p) => p.isActive !== undefined || p.offeredToApplicants !== undefined)

/** Switches a script on or off, or puts it on the applicants' list. Admins only. */
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const auth = await requireHrAccess('admin')
  if (!auth.ok) return auth.response

  const { id } = await props.params
  const parsed = PatchSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  const { isActive, offeredToApplicants } = parsed.data
  const { data, error } = await createServiceClient()
    .from('call_scripts')
    .update({
      ...(isActive === undefined ? {} : { is_active: isActive }),
      ...(offeredToApplicants === undefined ? {} : { offered_to_applicants: offeredToApplicants }),
    })
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (isMissingTable(error)) return NextResponse.json({ error: SCRIPTS_NOT_SET_UP }, { status: 503 })
  if (error) return NextResponse.json({ error: 'Could not save the change. Please try again.' }, { status: 500 })
  return data
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'This script does not exist any more.' }, { status: 404 })
}
