// Append-only, split-currency, idempotent billable usage ledger.
//
// Rules:
//   • Cost is ALWAYS recorded in USD (what providers charge).
//   • Client price is recorded in each company's own currency (PKR default) with
//     `fx_rate_usd_to_price` snapshotted on every row so margins stay accurate.
//   • `unique(company_id, event_type, reference_key)` prevents double billing on
//     CV re-scores, "Evaluate pending" retries, or duplicate delivery webhooks.
//   • Missing table (42P01 / PGRST205 before 015 runs) is skipped cleanly; ANY
//     other write error is logged loudly via console.error and returned.

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  ASSORTED_COMPANY_ID,
  BILLABLE_EVENT_TYPES,
  loadCompanyConfig,
  type BillableEventType,
  type CompanyPricingSettings,
} from '@/lib/company/defaultCompany'
import { fetchAllRows } from '@/lib/supabase/fetchAll'

export interface RecordUsageParams {
  companyId?: string
  eventType: BillableEventType
  /** Unique idempotency key per billable item (e.g., `cv:<cid>:<hash>`, `voice_session:<sid>`, `outreach_msg:<mid>`). */
  referenceKey: string
  quantity?: number
  provider: string
  modelOrChannel?: string | null
  referenceType?: string | null
  referenceId?: string | null
  metadata?: Record<string, unknown>
  createdBy?: string | null
  pricingOverride?: CompanyPricingSettings
}

export interface RecordUsageResult {
  recorded: boolean
  duplicate: boolean
  id: string | null
  error: string | null
}

export interface UsageEventRow {
  id: string
  company_id: string
  event_type: BillableEventType
  reference_key: string
  quantity: number
  unit_cost_usd: number
  total_cost_usd: number
  price_currency: string
  unit_price: number
  total_price: number
  fx_rate_usd_to_price: number
  provider: string
  model_or_channel: string | null
  reference_type: string | null
  reference_id: string | null
  created_at: string
}

/** Every usage row from `startIso` up to, but not including, `endIso`. */
export async function loadUsageEvents(
  supabase: SupabaseClient,
  params: { companyId: string; startIso: string; endIso: string }
) {
  return fetchAllRows<UsageEventRow>((from, to) =>
    supabase
      .from('usage_events')
      .select(
        'id, company_id, event_type, reference_key, quantity, unit_cost_usd, total_cost_usd, price_currency, unit_price, total_price, fx_rate_usd_to_price, provider, model_or_channel, reference_type, reference_id, created_at'
      )
      .eq('company_id', params.companyId)
      .gte('created_at', params.startIso)
      .lt('created_at', params.endIso)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to)
  )
}

export interface UsageBreakdownRow {
  eventType: BillableEventType
  eventCount: number
  totalQuantity: number
  totalCostUsd: number
  totalCostLocal: number
  totalPriceLocal: number
  marginLocal: number
  marginUsd: number
}

export interface MonthlyUsageSummary {
  priceCurrency: string
  totalEvents: number
  totalCostUsd: number
  totalCostLocal: number
  totalPriceLocal: number
  marginLocal: number
  marginUsd: number
  breakdown: UsageBreakdownRow[]
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  return Boolean(error && (error.code === '42P01' || error.code === 'PGRST205'))
}

export async function recordUsageEvent(
  supabase: SupabaseClient,
  params: RecordUsageParams
): Promise<RecordUsageResult> {
  const companyId = params.companyId ?? ASSORTED_COMPANY_ID
  const quantity = params.quantity ?? 1
  const referenceKey = params.referenceKey.trim()

  if (!referenceKey) {
    console.error('[metering] Refused usage_event with empty referenceKey', {
      companyId,
      eventType: params.eventType,
    })
    return { recorded: false, duplicate: false, id: null, error: 'referenceKey is required' }
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    console.error('[metering] Refused usage_event with non-positive quantity', {
      companyId,
      eventType: params.eventType,
      referenceKey,
      quantity,
    })
    return { recorded: false, duplicate: false, id: null, error: 'Quantity must be positive' }
  }

  const pricing =
    params.pricingOverride ?? (await loadCompanyConfig(supabase, companyId)).pricingSettings
  const rate = pricing.rates[params.eventType]

  const { data, error } = await supabase
    .from('usage_events')
    .upsert(
      {
        company_id: companyId,
        event_type: params.eventType,
        reference_key: referenceKey,
        quantity: Math.round(quantity * 1000) / 1000,
        unit_cost_usd: rate.costUsd,
        price_currency: pricing.priceCurrency,
        unit_price: rate.priceLocal,
        fx_rate_usd_to_price: pricing.fxRateUsdToPrice,
        provider: params.provider,
        model_or_channel: params.modelOrChannel ?? null,
        reference_type: params.referenceType ?? null,
        reference_id: params.referenceId ?? null,
        metadata: params.metadata ?? {},
        created_by: params.createdBy ?? null,
      },
      {
        onConflict: 'company_id,event_type,reference_key',
        ignoreDuplicates: true,
      }
    )
    .select('id')
    .maybeSingle()

  if (error) {
    if (isMissingTableError(error)) {
      return { recorded: false, duplicate: false, id: null, error: null }
    }
    console.error('[metering] Failed to record usage_event', {
      companyId,
      eventType: params.eventType,
      referenceKey,
      code: error.code,
      message: error.message,
    })
    return { recorded: false, duplicate: false, id: null, error: error.message }
  }

  // When ignoreDuplicates skips an existing unique key, PostgREST returns null data without error.
  if (!data) {
    return { recorded: false, duplicate: true, id: null, error: null }
  }

  return { recorded: true, duplicate: false, id: data.id as string, error: null }
}

export function summarizeUsageEvents(rows: UsageEventRow[]): MonthlyUsageSummary {
  const map = new Map<BillableEventType, UsageBreakdownRow>()
  for (const t of BILLABLE_EVENT_TYPES) {
    map.set(t, {
      eventType: t,
      eventCount: 0,
      totalQuantity: 0,
      totalCostUsd: 0,
      totalCostLocal: 0,
      totalPriceLocal: 0,
      marginLocal: 0,
      marginUsd: 0,
    })
  }

  let priceCurrency = 'PKR'
  let totalCostUsd = 0
  let totalCostLocal = 0
  let totalPriceLocal = 0
  let totalPriceUsd = 0

  for (const r of rows) {
    if (r.price_currency) priceCurrency = r.price_currency
    const bucket = map.get(r.event_type)
    if (!bucket) continue

    const qty = Number(r.quantity) || 0
    const fx = Number(r.fx_rate_usd_to_price) || 1
    const costUsd = Number(r.total_cost_usd) || round4(qty * (Number(r.unit_cost_usd) || 0))
    const priceLocal = Number(r.total_price) || round4(qty * (Number(r.unit_price) || 0))
    const costLocal = round4(costUsd * fx)
    const priceUsd = fx > 0 ? round4(priceLocal / fx) : 0

    bucket.eventCount += 1
    bucket.totalQuantity = Math.round((bucket.totalQuantity + qty) * 1000) / 1000
    bucket.totalCostUsd = round4(bucket.totalCostUsd + costUsd)
    bucket.totalCostLocal = round2(bucket.totalCostLocal + costLocal)
    bucket.totalPriceLocal = round2(bucket.totalPriceLocal + priceLocal)
    bucket.marginLocal = round2(bucket.totalPriceLocal - bucket.totalCostLocal)
    bucket.marginUsd = round4(bucket.marginUsd + (priceUsd - costUsd))

    totalCostUsd = round4(totalCostUsd + costUsd)
    totalCostLocal = round2(totalCostLocal + costLocal)
    totalPriceLocal = round2(totalPriceLocal + priceLocal)
    totalPriceUsd = round4(totalPriceUsd + priceUsd)
  }

  return {
    priceCurrency,
    totalEvents: rows.length,
    totalCostUsd,
    totalCostLocal,
    totalPriceLocal,
    marginLocal: round2(totalPriceLocal - totalCostLocal),
    marginUsd: round4(totalPriceUsd - totalCostUsd),
    breakdown: BILLABLE_EVENT_TYPES.map((t) => map.get(t)!),
  }
}

export function usageSummaryToCsv(summary: MonthlyUsageSummary, month: string): string {
  const header = [
    'Month',
    'Event Type',
    'Events',
    'Quantity',
    'Our Cost (USD)',
    `Our Cost (${summary.priceCurrency})`,
    `Client Price (${summary.priceCurrency})`,
    `Margin (${summary.priceCurrency})`,
    'Margin (USD)',
  ]
  const lines = [header.join(',')]
  for (const row of summary.breakdown) {
    lines.push(
      [
        month,
        `"${EVENT_TYPE_LABELS[row.eventType]}"`,
        row.eventCount,
        row.totalQuantity,
        row.totalCostUsd.toFixed(4),
        row.totalCostLocal.toFixed(2),
        row.totalPriceLocal.toFixed(2),
        row.marginLocal.toFixed(2),
        row.marginUsd.toFixed(4),
      ].join(',')
    )
  }
  lines.push(
    [
      month,
      '"TOTAL"',
      summary.totalEvents,
      '',
      summary.totalCostUsd.toFixed(4),
      summary.totalCostLocal.toFixed(2),
      summary.totalPriceLocal.toFixed(2),
      summary.marginLocal.toFixed(2),
      summary.marginUsd.toFixed(4),
    ].join(',')
  )
  return lines.join('\n')
}

export const EVENT_TYPE_LABELS: Record<BillableEventType, string> = {
  cv_score: 'CV Scored',
  voice_screen: 'Voice Screen Evaluated',
  call_minute: 'AI Call Minutes',
  whatsapp: 'WhatsApp Delivered',
  sms: 'SMS Segments',
  email: 'Emails Sent',
}
