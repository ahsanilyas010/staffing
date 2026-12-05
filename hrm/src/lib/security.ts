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

// Turn a plain-text message into safe HTML for an email body: escape it, then
// keep its line breaks. Use this when the same text is also sent by SMS.
export function textToHtml(text: unknown): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>')
}

// Only http(s) links may be placed in an href. Anything else (for example a
// "javascript:" address from a mistyped APP_BASE_URL) becomes '#'.
export function safeHttpUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '#'
  } catch {
    return '#'
  }
}
