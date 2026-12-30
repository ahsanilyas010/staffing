// Pure text helpers for CV PII stripping, evidence-quote checking,
// duplicate flagging (reusing PR #9's shared normalizePhone), and safe paths.

import { normalizePhone } from '@/lib/phone'

const MAX_CV_CHARS_FOR_MODEL = 24_000

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Best-effort removal of direct personal identifiers (name, email, phone,
 * URLs, CNIC, street address lines) before sending CV text to an external LLM.
 * Keeps skills, employers, roles, cities, education, and accomplishments intact.
 */
export function stripCvPii(
  rawText: string,
  candidate?: {
    first_name?: string | null
    last_name?: string | null
    email?: string | null
    phone?: string | null
  }
): string {
  let text = rawText.replace(/\u0000/g, '').replace(/\r\n/g, '\n')

  // Emails
  text = text.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL]')

  // URLs and LinkedIn handles
  text = text.replace(/https?:\/\/[^\s)>,]+/gi, '[URL]')
  text = text.replace(/\bwww\.[^\s)>,]+/gi, '[URL]')
  text = text.replace(/\blinkedin\.com\/[^\s)>,]+/gi, '[URL]')

  // Pakistan CNIC pattern (12345-1234567-1)
  text = text.replace(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/g, '[ID]')

  // Protect date expressions (year ranges & month-year hyphen/dot dates) before
  // phone redaction so:
  //   1. "01-2019 - 12-2021" / "2019-01 - 2021-12" / "01.2019 - 12.2021" stay intact.
  //   2. A phone number sitting right after a year range on the same line
  //      ("2019 - 2021 0300-1112233") does not merge with the years into >15 digits
  //      and escape phone redaction.
  const protectedDates: string[] = []
  const stashDate = (match: string) => {
    const idx = protectedDates.push(match) - 1
    return `\uE000DATE_${idx}\uE001`
  }

  // Month-year dates with hyphens or dots (e.g. 01-2019, 2019-01, 01.2019, 2019.01)
  text = text.replace(
    /\b(?:(?:0?[1-9]|1[0-2])[-.](?:19|20)\d{2}|(?:19|20)\d{2}[-.](?:0?[1-9]|1[0-2]))\b/g,
    stashDate
  )
  // Year ranges (e.g. 2019 - 2021, 2022 - Present)
  text = text.replace(
    /\b(?:19|20)\d{2}[ \t]*[-–—][ \t]*(?:(?:19|20)\d{2}|present|current|now)\b/gi,
    stashDate
  )

  // Phone numbers (international or local 9-15 digit sequences on a single line only —
  // never cross line breaks and never redact sequences made entirely of 4-digit calendar years)
  text = text.replace(
    /(?:\+?\d{1,3}[ \t().-]*)?(?:\(?\d{2,4}\)?[ \t().-]*){2,4}\d{3,4}/g,
    (match) => {
      const digits = match.replace(/\D/g, '')
      if (digits.length < 9 || digits.length > 15) return match
      const groups = match.match(/\d+/g) ?? []
      if (groups.length >= 2 && groups.every((g) => /^(?:19|20)\d{2}$/.test(g))) {
        return match
      }
      return '[PHONE]'
    }
  )

  // Restore protected date expressions
  text = text.replace(/\uE000DATE_(\d+)\uE001/g, (_m, i) => protectedDates[Number(i)] ?? '')

  // Explicit street address lines (keep standalone city names for context)
  text = text.replace(
    /^(?:\s*(?:address|residential address|permanent address|house\s*#|h\s*#|flat\s*#|street\s*#|st\s*#)\s*[:.-]?\s*).*$/gim,
    '[ADDRESS]'
  )

  // Candidate's own stored identifiers (name tokens >= 3 chars, exact email/phone)
  if (candidate?.email?.trim()) {
    text = text.replace(new RegExp(escapeRegex(candidate.email.trim()), 'gi'), '[EMAIL]')
  }
  if (candidate?.phone?.trim()) {
    const digits = candidate.phone.replace(/\D/g, '')
    if (digits.length >= 7) {
      text = text.replace(new RegExp(escapeRegex(candidate.phone.trim()), 'gi'), '[PHONE]')
    }
  }

  const nameTokens = [candidate?.first_name, candidate?.last_name]
    .filter((v): v is string => Boolean(v && v.trim()))
    .flatMap((v) => v.trim().split(/\s+/))
    .map((t) => t.replace(/[^a-zA-Z'-]/g, ''))
    .filter((t) => t.length >= 3)

  for (const token of new Set(nameTokens)) {
    text = text.replace(new RegExp(`\\b${escapeRegex(token)}\\b`, 'gi'), '[CANDIDATE]')
  }

  // Collapse excessive blank lines & cap length
  text = text.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length > MAX_CV_CHARS_FOR_MODEL) {
    text = text.slice(0, MAX_CV_CHARS_FOR_MODEL)
  }
  return text
}

function normalizeForMatch(s: string, hyphenMode: 'join' | 'space'): string {
  let out = s
    .replace(/\u00AD/g, '') // soft hyphen
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    // Always rejoin words split across PDF line breaks ("communi-\ncation" -> "communication")
    .replace(/-\s*\n\s*/g, '')

  if (hyphenMode === 'join') {
    out = out.replace(/-/g, '')
  } else {
    out = out.replace(/-/g, ' ')
  }

  return out
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'`.,;:!?()[\]•·\-]+|[\s"'`.,;:!?()[\]•·\-]+$/g, '')
    .trim()
}

/**
 * Checks whether a model-returned evidence quote actually appears in the
 * extracted CV text after normalizing whitespace, line wraps, and hyphens.
 * Returns false ("unverified") if it cannot be matched verbatim.
 */
export function verifyEvidenceQuote(quote: string, sourceText: string): boolean {
  const qSpace = normalizeForMatch(quote, 'space')
  if (qSpace.length < 4) return false

  const srcSpace = normalizeForMatch(sourceText, 'space')
  if (srcSpace.includes(qSpace)) return true

  const qJoin = normalizeForMatch(quote, 'join')
  const srcJoin = normalizeForMatch(sourceText, 'join')
  if (qJoin.length >= 4 && srcJoin.includes(qJoin)) return true

  return false
}

export interface DuplicateFlag {
  reasons: ('email' | 'phone')[]
  siblingIds: string[]
}

/**
 * Flags candidates sharing the same normalized email OR normalized phone
 * (preferring Postgres's generated phone_e164 from migration 010) so HR can
 * review duplicates before inviting (never auto-merges, since family members
 * sometimes share a phone number).
 */
export function findDuplicateCandidates(
  candidates: Array<{
    id: string
    email?: string | null
    phone?: string | null
    phone_e164?: string | null
  }>
): Map<string, DuplicateFlag> {
  const byEmail = new Map<string, string[]>()
  const byPhone = new Map<string, string[]>()

  for (const c of candidates) {
    const email = c.email?.trim().toLowerCase()
    if (email) {
      const list = byEmail.get(email) ?? []
      list.push(c.id)
      byEmail.set(email, list)
    }
    const phone = c.phone_e164 ?? normalizePhone(c.phone)
    if (phone) {
      const list = byPhone.get(phone) ?? []
      list.push(c.id)
      byPhone.set(phone, list)
    }
  }

  const flags = new Map<string, DuplicateFlag>()

  const markGroup = (ids: string[], reason: 'email' | 'phone') => {
    if (ids.length < 2) return
    for (const id of ids) {
      const existing = flags.get(id) ?? { reasons: [], siblingIds: [] }
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason)
      for (const other of ids) {
        if (other !== id && !existing.siblingIds.includes(other)) {
          existing.siblingIds.push(other)
        }
      }
      flags.set(id, existing)
    }
  }

  for (const ids of byEmail.values()) markGroup(ids, 'email')
  for (const ids of byPhone.values()) markGroup(ids, 'phone')

  return flags
}

export function isSafeCvStoragePath(path: string | null | undefined): path is string {
  if (!path) return false
  if (path.includes('..') || path.startsWith('/') || path.includes('\\') || /\s/.test(path)) {
    return false
  }
  return /\.(pdf|docx?)$/i.test(path)
}

/**
 * The address to put in a link, or '#' when there is none. Candidates often type
 * "www.linkedin.com/in/name" without https://, or paste a sentence around the
 * address, so both are repaired. Only http(s) ever comes out.
 */
export function safeExternalHttpUrl(url: string | null | undefined): string {
  let text = url?.trim()
  if (!text) return '#'
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(text)) text = `https://${text}`
  else if (!/^https?:/i.test(text)) text = text.match(/https?:\/\/\S+/i)?.[0] ?? text
  try {
    const parsed = new URL(text)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '#'
  } catch {
    return '#'
  }
}

/**
 * Escapes a value for CSV export and neutralizes Excel/Sheets formula injection
 * on untrusted applicant text (names, preferred roles, filenames).
 */
export function csvEscapeCell(value: unknown): string {
  let s = String(value ?? '')
  if (/^[\t\r]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) {
    s = `'${s}`
  }
  return `"${s.replace(/"/g, '""')}"`
}
