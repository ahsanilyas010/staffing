import { describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fakeSupabase'
import {
  ASSORTED_COMPANY_ID,
  checkCallingHoursPkt,
  CompanyChannelSettingsSchema,
  CompanyPricingSettingsSchema,
  DEFAULT_PRICING_SETTINGS,
} from '@/lib/company/defaultCompany'
import { isStopKeyword } from '@/lib/outreach/optOut'
import {
  loadUsageEvents,
  recordUsageEvent,
  summarizeUsageEvents,
  usageSummaryToCsv,
  type UsageEventRow,
} from '../usageLedger'

describe('usageLedger & company settings', () => {
  it('computes accurate split-currency cost, price, and margin across mixed FX rates', () => {
    const rows: UsageEventRow[] = [
      {
        id: 'u1',
        company_id: 'c1',
        event_type: 'voice_screen',
        reference_key: 'voice_session:s1',
        quantity: 1,
        unit_cost_usd: 0.06,
        total_cost_usd: 0.06,
        price_currency: 'PKR',
        unit_price: 70,
        total_price: 70,
        fx_rate_usd_to_price: 280, // costLocal = 16.80 PKR
        provider: 'gemini',
        model_or_channel: 'gemini-3.8-flash',
        reference_type: 'screening_session',
        reference_id: 's1',
        created_at: '2026-12-18T10:00:00Z',
      },
      {
        id: 'u2',
        company_id: 'c1',
        event_type: 'sms',
        reference_key: 'outreach_msg:m1',
        quantity: 3, // 3 Urdu SMS segments
        unit_cost_usd: 0.04,
        total_cost_usd: 0.12,
        price_currency: 'PKR',
        unit_price: 22,
        total_price: 66,
        fx_rate_usd_to_price: 275, // costLocal = 33.00 PKR
        provider: 'twilio',
        model_or_channel: 'sms',
        reference_type: 'outreach_message',
        reference_id: 'm1',
        created_at: '2026-12-18T11:00:00Z',
      },
    ]

    const summary = summarizeUsageEvents(rows)
    expect(summary.priceCurrency).toBe('PKR')
    expect(summary.totalCostUsd).toBeCloseTo(0.18, 4)
    expect(summary.totalCostLocal).toBeCloseTo(49.8, 2)
    expect(summary.totalPriceLocal).toBeCloseTo(136, 2)
    expect(summary.marginLocal).toBeCloseTo(86.2, 2)

    const csv = usageSummaryToCsv(summary, '2026-12')
    expect(csv).toContain('Our Cost (USD)')
    expect(csv).toContain('Client Price (PKR)')
    expect(csv).toContain('"SMS Segments",1,3,0.1200')
  })

  it('prevents double billing on duplicate referenceKey and logs loudly on non-42P01 DB errors', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // 1. Duplicate key skipped by ignoreDuplicates -> data: null, error: null
    const dupSupabase = {
      from: () => ({
        upsert: () => ({
          select: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    }
    const dupRes = await recordUsageEvent(dupSupabase as never, {
      eventType: 'voice_screen',
      referenceKey: 'voice_session:s1',
      provider: 'gemini',
      pricingOverride: DEFAULT_PRICING_SETTINGS,
    })
    expect(dupRes).toEqual({ recorded: false, duplicate: true, id: null, error: null })
    expect(errSpy).not.toHaveBeenCalled()

    // 2. Live DB write failure -> MUST log loudly via console.error
    const failSupabase = {
      from: () => ({
        upsert: () => ({
          select: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '42501', message: 'permission denied' },
            }),
          }),
        }),
      }),
    }
    const failRes = await recordUsageEvent(failSupabase as never, {
      eventType: 'cv_score',
      referenceKey: 'cv:cand-1:hash-1',
      provider: 'gemini',
      pricingOverride: DEFAULT_PRICING_SETTINGS,
    })
    expect(failRes.recorded).toBe(false)
    expect(failRes.error).toBe('permission denied')
    expect(errSpy).toHaveBeenCalledTimes(1)

    errSpy.mockRestore()
  })

  it('validates channel settings, split pricing, calling hours PKT warning, and STOP keywords', () => {
    expect(
      CompanyChannelSettingsSchema.safeParse({
        enabledChannels: ['whatsapp', 'whatsapp'],
        fallbackOrder: ['whatsapp'],
      }).success
    ).toBe(false)

    expect(
      CompanyPricingSettingsSchema.safeParse({
        ...DEFAULT_PRICING_SETTINGS,
        fxRateUsdToPrice: 0,
      }).success
    ).toBe(false)

    // 06:00 UTC = 11:00 PKT (inside 10..20)
    expect(
      checkCallingHoursPkt(
        { callingHoursStartPkt: 10, callingHoursEndPkt: 20 },
        new Date('2026-12-18T06:00:00Z')
      ).withinHours
    ).toBe(true)

    // 18:00 UTC = 23:00 PKT (outside 10..20 -> warning)
    const late = checkCallingHoursPkt(
      { callingHoursStartPkt: 10, callingHoursEndPkt: 20 },
      new Date('2026-12-18T18:00:00Z')
    )
    expect(late.withinHours).toBe(false)
    expect(late.warning).toMatch(/Outside company outreach hours/i)

    expect(isStopKeyword(' stop ')).toBe(true)
    expect(isStopKeyword('UNSUBSCRIBE')).toBe(true)
    expect(isStopKeyword('Hello')).toBe(false)
  })
})

describe('loadUsageEvents', () => {
  it('returns every row of a month with more than 1,000 events', async () => {
    const event = (i: number, created_at: string) => ({
      id: `u${String(i).padStart(5, '0')}`,
      company_id: ASSORTED_COMPANY_ID,
      created_at,
    })
    const db = createFakeSupabase({
      tables: {
        usage_events: [
          ...Array.from({ length: 2300 }, (_, i) => event(i, '2026-12-10T00:00:00.000Z')),
          event(9001, '2026-11-30T23:59:59.000Z'),
          event(9002, '2027-01-01T00:00:00.000Z'),
        ],
      },
    })
    const { data } = await loadUsageEvents(db.client, {
      companyId: ASSORTED_COMPANY_ID,
      startIso: '2026-12-01T00:00:00.000Z',
      endIso: '2027-01-01T00:00:00.000Z',
    })
    expect(new Set(data?.map((r) => r.id)).size).toBe(2300)
  })
})
