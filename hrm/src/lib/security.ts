import { createHash, timingSafeEqual } from 'crypto'

// Constant-time string comparison. Hashing first gives both sides the same
// length, so neither the content nor the length of the secret leaks via timing.
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

// Escape text before it is placed inside HTML (email bodies). Use it for every
// value that came from a candidate, a job posting or any other stored field.
// Do NOT use it for SMS or WhatsApp text: those are plain text, not HTML.
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
