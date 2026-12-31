import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { callingHoursLabel, confirmAutoCall } from '@/lib/calls/autoCalls'
import { loadCompanyConfig } from '@/lib/company/defaultCompany'
import { createServiceClient } from '@/lib/supabase/service'

// Starting a call can take 20 seconds.
export const maxDuration = 60

// Public: the token, sent to the applicant's own phone, is the only key. There
// is no GET here, so a link preview can never start a call.

const ConfirmSchema = z.union([
  z.strictObject({ roleTrack: z.enum(['bpo_sales', 'bpo_support']), consent: z.literal(true) }),
  z.strictObject({ scriptVersionId: z.string().uuid(), consent: z.literal(true) }),
])

export async function POST(request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const parsed = ConfirmSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Please choose a job and tick the box.' }, { status: 400 })
  }

  try {
    const supabase = createServiceClient()
    const attempt = await confirmAutoCall(
      supabase,
      token,
      'scriptVersionId' in parsed.data ? { scriptVersionId: parsed.data.scriptVersionId } : parsed.data.roleTrack
    )
    switch (attempt.outcome) {
      case 'invalid_link':
        return NextResponse.json({ error: 'This link is no longer valid.' }, { status: 404 })
      case 'not_on_offer':
        return NextResponse.json(
          { error: 'This job is no longer on the list. Please open your link again and choose another one.' },
          { status: 409 }
        )
      case 'started':
        return NextResponse.json({ result: 'calling' })
      case 'stopped':
        return NextResponse.json({ result: 'not_possible' })
      case 'waiting': {
        const { channelSettings } = await loadCompanyConfig(supabase)
        return NextResponse.json({ result: 'later', hours: callingHoursLabel(channelSettings) })
      }
    }
  } catch (err) {
    console.error('[confirm-call]', err instanceof Error ? err.message : 'failed')
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
