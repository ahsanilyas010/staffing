// The offer form's rules, for the form and for the server. The limits match
// the CHECK constraints in migration 018.

import { z } from 'zod'

export const MAX_SALARY_PKR = 5_000_000
export const MAX_PROBATION_DAYS = 180

// The PDF's built-in font has only these letters. Anything else, such as Urdu,
// would print as the wrong sign.
const PRINTABLE = /^[\x20-\x7e\u00a1-\u00ff]*$/

export function isPrintable(text: string): boolean {
  return PRINTABLE.test(text)
}

const text = (name: string) =>
  z
    .string({ error: `${name} is missing.` })
    .trim()
    .min(2, `${name} is too short.`)
    .max(120, `${name} can have at most 120 characters.`)
    .refine(isPrintable, `${name}: please use English letters, numbers and plain punctuation.`)

/** Today's date in Pakistan, as YYYY-MM-DD. */
export function todayInPakistan(nowMs: number = Date.now()): string {
  return new Date(nowMs + 5 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export const OfferFormSchema = z.object({
  applicationId: z.uuid('Unknown application.'),
  jobTitle: text('Role'),
  employerName: text('Employer'),
  location: text('Location'),
  salaryPkr: z
    .int('Salary must be a whole number.')
    .min(1, 'Salary must be above 0.')
    .max(MAX_SALARY_PKR, 'Salary can be at most PKR 5,000,000.'),
  startDate: z.iso
    .date('Start date is not a valid date.')
    .refine((date) => date >= todayInPakistan(), 'Start date is in the past.'),
  probationDays: z
    .int('Probation must be a whole number of days.')
    .min(0, 'Probation must be from 0 to 180 days.')
    .max(MAX_PROBATION_DAYS, 'Probation must be from 0 to 180 days.'),
})

export type OfferStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired' | 'withdrawn'

/** A sent offer runs out by itself; the database notices only later. */
export function currentStatus(
  offer: { status: OfferStatus; expires_at: string | null },
  nowMs: number = Date.now()
): OfferStatus {
  return offer.status === 'sent' && Date.parse(offer.expires_at ?? '') <= nowMs ? 'expired' : offer.status
}

export const OFFER_STATUS: Record<OfferStatus, { label: string; className: string }> = {
  draft: { label: 'Not sent', className: 'bg-slate-100 text-slate-600' },
  sent: { label: 'Waiting for answer', className: 'bg-amber-50 text-amber-700' },
  accepted: { label: 'Accepted', className: 'bg-emerald-50 text-emerald-700' },
  declined: { label: 'Declined', className: 'bg-red-50 text-red-700' },
  expired: { label: 'Expired', className: 'bg-slate-100 text-slate-600' },
  withdrawn: { label: 'Withdrawn', className: 'bg-slate-100 text-slate-600' },
}

export function formatPkr(amount: number): string {
  return `PKR ${amount.toLocaleString('en-US')}`
}
