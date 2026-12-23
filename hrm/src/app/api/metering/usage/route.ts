import { NextRequest, NextResponse } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import {
  loadUsageEvents,
  summarizeUsageEvents,
  usageSummaryToCsv,
} from '@/lib/metering/usageLedger'

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

function monthRangeUtc(monthParam: string | null): { month: string; startIso: string; endIso: string } {
  const now = new Date()
  const fallback = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const match = monthParam ? MONTH_RE.exec(monthParam) : null
  const month = match ? monthParam! : fallback
  const [yearStr, mStr] = month.split('-')
  const year = Number(yearStr)
  const m = Number(mStr) - 1
  const start = new Date(Date.UTC(year, m, 1, 0, 0, 0))
  const end = new Date(Date.UTC(year, m + 1, 1, 0, 0, 0))
  return { month, startIso: start.toISOString(), endIso: end.toISOString() }
}

export async function GET(request: NextRequest) {
  const auth = await requireHrAccess('read')
  if (!auth.ok) return auth.response

  const { month, startIso, endIso } = monthRangeUtc(request.nextUrl.searchParams.get('month'))
  const format = request.nextUrl.searchParams.get('format') ?? 'json'

  const { data: rows, error } = await loadUsageEvents(auth.supabase, {
    companyId: ASSORTED_COMPANY_ID,
    startIso,
    endIso,
  })

  if (!rows) {
    const missingTable = error?.code === '42P01' || error?.code === 'PGRST205'
    return NextResponse.json(
      {
        error: missingTable
          ? 'The usage_events table does not exist yet — run migration 015_companies_and_outreach.sql first.'
          : 'Could not load usage records.',
      },
      { status: missingTable ? 503 : 500 }
    )
  }

  const summary = summarizeUsageEvents(rows)

  if (format === 'csv') {
    const csv = usageSummaryToCsv(summary, month)
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="usage-${month}.csv"`,
      },
    })
  }

  return NextResponse.json({
    month,
    summary,
    recentEvents: rows.slice(0, 100),
  })
}
