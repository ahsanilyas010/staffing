import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

export async function POST(request: NextRequest) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  const { name, payroll_model, markup_pct, fixed_fee_pkr, billing_terms } = await request.json()

  const { data: client, error } = await supabase
    .from('clients')
    .insert({
      name,
      slug: slugify(name),
      payroll_model: payroll_model ?? 'assorted_payroll',
      markup_pct,
      fixed_fee_pkr,
      billing_terms,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  return NextResponse.json({ client })
}
