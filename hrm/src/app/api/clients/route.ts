import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { optionalAmount } from '@/lib/clients'

const PAYROLL_MODELS = ['assorted_payroll', 'client_payroll']

export async function POST(request: NextRequest) {
  const access = await requireHrAccess('write')
  if (!access.ok) return access.response
  const { supabase } = access

  const body = await request.json().catch(() => null)
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (name.length < 2 || name.length > 150) {
    return NextResponse.json({ error: 'Enter the company name (2 to 150 characters).' }, { status: 400 })
  }
  const payrollModel = body?.payroll_model ?? 'assorted_payroll'
  if (!PAYROLL_MODELS.includes(payrollModel)) {
    return NextResponse.json({ error: 'payroll_model is not valid' }, { status: 400 })
  }
  const markup = optionalAmount(body?.markup_pct)
  const fixedFee = optionalAmount(body?.fixed_fee_pkr)
  if (!markup.ok || !fixedFee.ok) {
    return NextResponse.json({ error: 'Markup and fixed fee must be numbers, zero or more.' }, { status: 400 })
  }

  // The database sets the slug from the name (migration 012).
  const { data: client, error } = await supabase
    .from('clients')
    .insert({
      name,
      payroll_model: payrollModel,
      markup_pct: markup.value,
      fixed_fee_pkr: fixedFee.value,
      billing_terms: typeof body?.billing_terms === 'string' ? body.billing_terms.trim() || null : null,
    })
    .select()
    .single()

  if (error) {
    if (error.code === '23505') {
      return NextResponse.json({ error: `A client named "${name}" already exists.` }, { status: 409 })
    }
    return NextResponse.json({ error: error.message }, { status: 400 })
  }

  return NextResponse.json({ client })
}
