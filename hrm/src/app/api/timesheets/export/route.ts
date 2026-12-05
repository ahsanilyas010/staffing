import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'

export async function GET(request: NextRequest) {
  const access = await requireHrAccess('read')
  if (!access.ok) return access.response
  const { supabase } = access

  const { data: timesheets } = await supabase
    .from('timesheets')
    .select(
      'week_start, hours, status, placements(bill_rate_pkr, candidates(first_name,last_name), requisitions(clients(name)))'
    )
    .eq('status', 'approved')
    .order('week_start', { ascending: false })

  const rows = [
    ['Client', 'Candidate', 'Week Start', 'Hours', 'Bill Rate (PKR)', 'Amount (PKR)'],
    ...(timesheets ?? []).map((ts: any) => {
      const billRate = ts.placements?.bill_rate_pkr ?? 0
      const amount = (billRate / 40) * ts.hours // approx hourly from weekly rate assumption
      return [
        ts.placements?.requisitions?.clients?.name ?? '',
        `${ts.placements?.candidates?.first_name ?? ''} ${ts.placements?.candidates?.last_name ?? ''}`,
        ts.week_start,
        ts.hours,
        billRate,
        amount.toFixed(0),
      ]
    }),
  ]

  const csv = rows.map((r) => r.map((v) => `"${v}"`).join(',')).join('\n')

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv',
      'Content-Disposition': 'attachment; filename="timesheets.csv"',
    },
  })
}
