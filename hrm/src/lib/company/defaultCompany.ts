// Single source of truth for the default company (Assorted Staffing) and
// per-company channel / split-currency pricing settings (Step 5 foundation for Step 6).

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

export const ASSORTED_COMPANY_ID = '00000000-0000-4000-8000-000000000001'
export const ASSORTED_COMPANY_SLUG = 'assorted-staffing'

export const OUTREACH_CHANNELS = ['whatsapp', 'sms', 'email', 'manual'] as const
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number]

export const BILLABLE_EVENT_TYPES = [
  'cv_score',
  'voice_screen',
  'call_minute',
  'whatsapp',
  'sms',
  'email',
] as const
export type BillableEventType = (typeof BILLABLE_EVENT_TYPES)[number]

export const OutreachChannelSchema = z.enum(OUTREACH_CHANNELS)

const ContentSidSchema = z
  .string()
  .trim()
  .regex(/^HX[a-f0-9]{32}$/i, 'Twilio ContentSid must start with HX followed by 32 hex chars')

/** Days a voice recording is kept. See loadRetentionDays in lib/screening/voiceRetention. */
export const RetentionDaysSchema = z.number().int().min(7).max(3650).default(180)

export const CompanyChannelSettingsSchema = z
  .object({
    enabledChannels: z.array(OutreachChannelSchema).min(1).max(4),
    fallbackOrder: z.array(OutreachChannelSchema).min(1).max(4),
    dailyMessageCap: z.number().int().min(1).max(10_000).default(150),
    dailyCallCap: z.number().int().min(0).max(1_000).default(30),
    callingHoursStartPkt: z.number().int().min(0).max(23).default(10),
    callingHoursEndPkt: z.number().int().min(1).max(24).default(20),
    retentionDays: RetentionDaysSchema,
    whatsappTemplates: z.record(z.string().trim().min(1).max(64), ContentSidSchema).default({}),
  })
  .refine(
    (s) => new Set(s.enabledChannels).size === s.enabledChannels.length,
    'enabledChannels must not contain duplicates'
  )
  .refine(
    (s) => new Set(s.fallbackOrder).size === s.fallbackOrder.length,
    'fallbackOrder must not contain duplicates'
  )
  .refine(
    (s) => s.callingHoursEndPkt > s.callingHoursStartPkt,
    'callingHoursEndPkt must be after callingHoursStartPkt'
  )

const SplitRateSchema = z.object({
  costUsd: z.number().min(0).max(1000),
  priceLocal: z.number().min(0).max(1_000_000),
})

export const CompanyPricingSettingsSchema = z.object({
  priceCurrency: z.string().trim().toUpperCase().min(3).max(6).default('PKR'),
  fxRateUsdToPrice: z.number().gt(0).max(1_000_000).default(278.5),
  rates: z.object({
    cv_score: SplitRateSchema,
    voice_screen: SplitRateSchema,
    call_minute: SplitRateSchema,
    whatsapp: SplitRateSchema,
    sms: SplitRateSchema,
    email: SplitRateSchema,
  }),
})

export type CompanyChannelSettings = z.infer<typeof CompanyChannelSettingsSchema>
export type CompanyPricingSettings = z.infer<typeof CompanyPricingSettingsSchema>

export const DEFAULT_CHANNEL_SETTINGS: CompanyChannelSettings = {
  enabledChannels: ['whatsapp', 'sms', 'email', 'manual'],
  fallbackOrder: ['whatsapp', 'sms', 'email', 'manual'],
  dailyMessageCap: 150,
  dailyCallCap: 30,
  callingHoursStartPkt: 10,
  callingHoursEndPkt: 20,
  retentionDays: 180,
  whatsappTemplates: {},
}

export const DEFAULT_PRICING_SETTINGS: CompanyPricingSettings = {
  priceCurrency: 'PKR',
  fxRateUsdToPrice: 278.5,
  rates: {
    cv_score: { costUsd: 0.015, priceLocal: 15 },
    voice_screen: { costUsd: 0.06, priceLocal: 70 },
    call_minute: { costUsd: 0.12, priceLocal: 85 },
    whatsapp: { costUsd: 0.015, priceLocal: 12 },
    sms: { costUsd: 0.04, priceLocal: 22 },
    email: { costUsd: 0.001, priceLocal: 2 },
  },
}

export interface CompanyConfig {
  id: string
  slug: string
  name: string
  channelSettings: CompanyChannelSettings
  pricingSettings: CompanyPricingSettings
}

export function resolveEffectiveChannels(settings: CompanyChannelSettings): OutreachChannel[] {
  const enabled = new Set(settings.enabledChannels)
  return settings.fallbackOrder.filter((ch) => enabled.has(ch))
}

/**
 * Checks whether `now` falls inside the company's PKT (UTC+5) calling/outreach window.
 * Step 5 has no automated scheduler yet, so callers surface a warning rather than hard-blocking.
 */
export function checkCallingHoursPkt(
  settings: Pick<CompanyChannelSettings, 'callingHoursStartPkt' | 'callingHoursEndPkt'>,
  now: Date = new Date()
): { withinHours: boolean; currentHourPkt: number; warning: string | null } {
  const utcHour = now.getUTCHours()
  const currentHourPkt = (utcHour + 5) % 24
  const withinHours =
    currentHourPkt >= settings.callingHoursStartPkt &&
    currentHourPkt < settings.callingHoursEndPkt

  const windowLabel = `${String(settings.callingHoursStartPkt).padStart(2, '0')}:00–${String(
    settings.callingHoursEndPkt
  ).padStart(2, '0')}:00 PKT`

  return {
    withinHours,
    currentHourPkt,
    warning: withinHours
      ? null
      : `Outside company outreach hours (${windowLabel}; current time is ${String(
          currentHourPkt
        ).padStart(2, '0')}:00 PKT).`,
  }
}

export async function loadCompanyConfig(
  supabase: SupabaseClient,
  companyId: string = ASSORTED_COMPANY_ID
): Promise<CompanyConfig> {
  const { data, error } = await supabase
    .from('companies')
    .select('id, slug, name, channel_settings, pricing_settings')
    .eq('id', companyId)
    .maybeSingle()

  if (error || !data) {
    return {
      id: companyId,
      slug: ASSORTED_COMPANY_SLUG,
      name: 'Assorted Staffing',
      channelSettings: DEFAULT_CHANNEL_SETTINGS,
      pricingSettings: DEFAULT_PRICING_SETTINGS,
    }
  }

  const parsedChannels = CompanyChannelSettingsSchema.safeParse(data.channel_settings)
  const parsedPricing = CompanyPricingSettingsSchema.safeParse(data.pricing_settings)

  return {
    id: data.id as string,
    slug: data.slug as string,
    name: data.name as string,
    channelSettings: parsedChannels.success ? parsedChannels.data : DEFAULT_CHANNEL_SETTINGS,
    pricingSettings: parsedPricing.success ? parsedPricing.data : DEFAULT_PRICING_SETTINGS,
  }
}

export interface StrictCompanyConfig extends CompanyConfig {
  /** The switch from migration 017. Off while that file is not applied. */
  autoCalls: { enabled: boolean; since: string | null; dailyCap: number }
}

/**
 * For work that nobody watches. loadCompanyConfig() falls back to the defaults
 * when something is wrong; this returns null, and the caller must then not act.
 */
export async function loadCompanyConfigStrict(
  supabase: SupabaseClient,
  companyId: string = ASSORTED_COMPANY_ID
): Promise<StrictCompanyConfig | null> {
  const { data, error } = await supabase.from('companies').select('*').eq('id', companyId).maybeSingle()
  if (error || !data) return null
  const channels = CompanyChannelSettingsSchema.safeParse(data.channel_settings)
  const pricing = CompanyPricingSettingsSchema.safeParse(data.pricing_settings)
  if (!channels.success || !pricing.success) return null
  return {
    id: data.id,
    slug: data.slug,
    name: data.name,
    channelSettings: channels.data,
    pricingSettings: pricing.data,
    autoCalls: {
      enabled: data.auto_calls_enabled === true && data.status === 'active',
      since: data.auto_calls_since ?? null,
      dailyCap: Number(data.auto_calls_daily_cap ?? 0),
    },
  }
}
