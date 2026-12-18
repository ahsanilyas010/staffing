// Lightweight in-memory sliding-window rate limiter for API route protection.
// Caps map growth by evicting expired buckets when size exceeds MAX_KEYS.

const MAX_KEYS = 2000

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  check(key: string, nowMs: number = Date.now()): RateLimitResult {
    const cutoff = nowMs - this.windowMs
    const prev = this.hits.get(key)
    const recent = prev ? prev.filter((ts) => ts > cutoff) : []

    if (recent.length >= this.limit) {
      const oldestInWindow = recent[0] ?? nowMs
      const retryAfterMs = Math.max(1000, oldestInWindow + this.windowMs - nowMs)
      this.hits.set(key, recent)
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      }
    }

    recent.push(nowMs)
    this.hits.set(key, recent)

    if (this.hits.size > MAX_KEYS) {
      this.prune(cutoff)
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.limit - recent.length),
      retryAfterSeconds: 0,
    }
  }

  reset(): void {
    this.hits.clear()
  }

  private prune(cutoff: number): void {
    this.hits.forEach((timestamps, k) => {
      const kept = timestamps.filter((ts) => ts > cutoff)
      if (kept.length === 0) {
        this.hits.delete(k)
      } else {
        this.hits.set(k, kept)
      }
    })
  }
}

export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return headers.get('x-real-ip')?.trim() || 'unknown'
}
