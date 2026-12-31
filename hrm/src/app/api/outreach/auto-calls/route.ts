import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { isProduction, missingAutoCallSettings } from '@/lib/calls/autoCallChecks'
import { ASSORTED_COMPANY_ID, loadCompanyConfigStrict } from '@/lib/company/defaultCompany'

const PatchSchema = z
  .object({ enabled: z.boolean().optional(), dailyCap: z.number().int().min(0).max(100).optional() })
  .refine((b) => b.enabled !== undefined || b.dailyCap !== undefined)

/** The switch and the daily limit for automatic AI calls. Admins only. */
export async function PATCH(request: NextRequest) {
  const auth = await requireHrAccess('admin')
  if (!auth.ok) return auth.response

  const parsed = PatchSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'The daily limit must be a whole number from 0 to 100.' }, { status: 400 })
  }
  const { enabled, dailyCap } = parsed.data

  // Switching off is never refused.
  if (enabled) {
    if (!isProduction()) {
      return NextResponse.json({ error: 'Automatic calls can only be switched on from the live site.' }, { status: 403 })
    }
    const company = await loadCompanyConfigStrict(auth.supabase)
    if (!company) return NextResponse.json({ error: 'Could not load the company settings.' }, { status: 500 })
    const missing = missingAutoCallSettings(company.channelSettings)
    if (missing.length > 0) {
      return NextResponse.json({ error: `Not switched on. Missing: ${missing.join(', ')}.` }, { status: 409 })
    }
  }

  // With the admin's own login, so the database checks the role as well. It
  // also sets auto_calls_since, to its own current time.
  const { data, error } = await auth.supabase
    .from('companies')
    .update({
      ...(enabled !== undefined ? { auto_calls_enabled: enabled } : {}),
      ...(dailyCap !== undefined ? { auto_calls_daily_cap: dailyCap } : {}),
    })
    .eq('id', ASSORTED_COMPANY_ID)
    .select('auto_calls_enabled, auto_calls_since, auto_calls_daily_cap')
    .maybeSingle()
  if (error || !data) {
    const notReady = error?.code === '42703' || error?.code === 'PGRST204'
    return NextResponse.json(
      { error: notReady ? 'Database migration 017 has to be applied first.' : 'Could not save the change.' },
      { status: notReady ? 503 : 500 }
    )
  }
  return NextResponse.json({
    enabled: data.auto_calls_enabled,
    since: data.auto_calls_since,
    dailyCap: data.auto_calls_daily_cap,
  })
}
