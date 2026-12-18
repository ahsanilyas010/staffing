import { SlidingWindowRateLimiter } from '@/lib/rateLimit'

export const CHECKIN_GENERIC_ERROR =
  'Unable to check in with this phone number right now — please see the front desk.'

const WINDOW_MS = 60_000
const MAX_ATTEMPTS_PER_MINUTE = 10

export const checkinRateLimiter = new SlidingWindowRateLimiter(
  MAX_ATTEMPTS_PER_MINUTE,
  WINDOW_MS
)
