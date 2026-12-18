import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import {
  ASSORTED_COMPANY_ID,
  CompanyChannelSettingsSchema,
  CompanyPricingSettingsSchema,
  loadCompanyConfig,
} from '@/lib/company/defaultCompany'

const PatchSettingsSchema = z.object({
  channelSettings: CompanyChannelSettingsSchema.optional(),
  pricingSettings: CompanyPricingSettingsSchema.optional(),
})

export async function GET() {
  const auth = await requireHrAccess('read')
  if (!auth.ok) return auth.response

  const config = await loadCompanyConfig(auth.supabase, ASSORTED_COMPANY_ID)
  return NextResponse.json({
    company: config,
    canEdit: auth.role === 'admin',
  })
}

export async function PATCH(request: NextRequest) {
  const auth = await requireHrAccess('admin')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof PatchSettingsSchema>
  try {
    body = PatchSettingsSchema.parse(await request.json())
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid settings payload' },
      { status: 400 }
    )
  }

  const patch: Record<string, unknown> = {}
  if (body.channelSettings) patch.channel_settings = body.channelSettings
  if (body.pricingSettings) patch.pricing_settings = body.pricingSettings
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  const { data, error } = await auth.supabase
    .from('companies')
    .update(patch)
    .eq('id', ASSORTED_COMPANY_ID)
    .select('id, slug, name, channel_settings, pricing_settings')
    .single()

  if (error || !data) {
    const missingTable = error?.code === '42P01' || error?.code === 'PGRST205'
    return NextResponse.json(
      {
        error: missingTable
          ? 'The companies table does not exist yet — run migration 015_companies_and_outreach.sql first.'
          : 'Could not save company settings.',
      },
      { status: missingTable ? 503 : 500 }
    )
  }

  return NextResponse.json({
    ok: true,
    company: {
      id: data.id,
      slug: data.slug,
      name: data.name,
      channelSettings: data.channel_settings,
      pricingSettings: data.pricing_settings,
    },
  })
}
