// Interview times: shared types, wording and the rule that turns "Mon to Fri,
// 2 to 5 PM" into single times. No database access, so the browser can use it.

export const INTERVIEW_MODES = ['in_person', 'video', 'phone'] as const
export type InterviewMode = (typeof INTERVIEW_MODES)[number]

export const INTERVIEW_MODE_LABEL: Record<InterviewMode, string> = {
  in_person: 'In person',
  video: 'Video call',
  phone: 'Phone call',
}

export type BookingStatus =
  | 'invited' | 'booked' | 'cancelled' | 'completed' | 'no_show' | 'replaced'

/** Shortest notice for booking or moving. Same value as in book_interview_slot(). */
export const BOOKING_NOTICE_MS = 2 * 60 * 60 * 1000
export const MAX_SLOTS_PER_REQUEST = 200

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Pakistan is UTC+5 all year, with no summer time. */
export const PKT_OFFSET_MS = 5 * HOUR_MS

/** "Tue 23 Dec, 2:00 PM" in Pakistan time. */
export function formatInterviewTime(iso: string): string {
  const date = new Date(iso)
  const day = date.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Karachi', weekday: 'short', day: 'numeric', month: 'short',
  }).replace(',', '')
  const time = date.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit',
  }).replace(/\s/g, ' ')
  return `${day}, ${time}`
}

export function describePlace(mode: InterviewMode, location: string | null): string {
  if (mode === 'phone') return 'We will call you on your phone number'
  return mode === 'video' ? `Video call: ${location}` : `${location}`
}

export interface SlotPattern {
  /** First and last day, as YYYY-MM-DD in Pakistan time. */
  fromDate: string
  toDate: string
  /** 0 = Sunday ... 6 = Saturday */
  weekdays: number[]
  /** HH:MM in Pakistan time. The last interview ends by endTime. */
  startTime: string
  endTime: string
  minutes: number
}

function minutesOfDay(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

/** Every time the pattern describes, leaving out those that already passed. */
export function buildSlotTimes(
  pattern: SlotPattern,
  nowMs: number = Date.now()
): { startsAt: string; endsAt: string }[] {
  const first = Date.parse(`${pattern.fromDate}T00:00:00Z`)
  const last = Date.parse(`${pattern.toDate}T00:00:00Z`)
  const open = minutesOfDay(pattern.startTime)
  const close = minutesOfDay(pattern.endTime)
  const slots: { startsAt: string; endsAt: string }[] = []

  for (let day = first; day <= last; day += DAY_MS) {
    if (!pattern.weekdays.includes(new Date(day).getUTCDay())) continue
    for (let m = open; m + pattern.minutes <= close; m += pattern.minutes) {
      const start = day + m * 60_000 - PKT_OFFSET_MS
      if (start <= nowMs) continue
      slots.push({
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(start + pattern.minutes * 60_000).toISOString(),
      })
      if (slots.length > MAX_SLOTS_PER_REQUEST) return slots
    }
  }
  return slots
}
