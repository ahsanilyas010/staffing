// Telecom SMS segment counter (GSM-7 vs UCS-2 / Urdu).
//
// Rules:
//   • GSM-7 basic table characters count as 1 septet; extended table characters
//     (^, {, }, \, [, ~, ], |, €) count as 2 septets (escape + char).
//     Single segment: <= 160 septets; concatenated: ceil(septets / 153).
//   • Any non-GSM-7 character (Urdu, Arabic, smart quotes, emojis) switches the
//     entire SMS to UCS-2 (UTF-16 code units).
//     Single segment: <= 70 units; concatenated: ceil(units / 67).

const GSM7_BASIC = new Set([
  '@', '£', '$', '¥', 'è', 'é', 'ù', 'ì', 'ò', 'Ç', '\n', 'Ø', 'ø', '\r', 'Å', 'å',
  'Δ', '_', 'Φ', 'Γ', 'Λ', 'Ω', 'Π', 'Ψ', 'Σ', 'Θ', 'Ξ', 'Æ', 'æ', 'ß', 'É', ' ',
  '!', '"', '#', '¤', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', ':', ';', '<', '=', '>', '?',
  '¡', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O',
  'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Ä', 'Ö', 'Ñ', 'Ü', '§',
  '¿', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
  'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'ä', 'ö', 'ñ', 'ü', 'à',
])

const GSM7_EXTENDED = new Set(['\f', '^', '{', '}', '\\', '[', '~', ']', '|', '€'])

export type SmsEncoding = 'GSM-7' | 'UCS-2'

export interface SmsSegmentInfo {
  encoding: SmsEncoding
  units: number
  segments: number
  maxSingleSegment: 160 | 70
}

export function countSmsSegments(text: string): SmsSegmentInfo {
  if (!text) {
    return { encoding: 'GSM-7', units: 0, segments: 1, maxSingleSegment: 160 }
  }

  let isGsm7 = true
  let septets = 0

  for (const ch of text) {
    if (GSM7_BASIC.has(ch)) {
      septets += 1
    } else if (GSM7_EXTENDED.has(ch)) {
      septets += 2
    } else {
      isGsm7 = false
      break
    }
  }

  if (isGsm7) {
    const segments = septets <= 160 ? 1 : Math.ceil(septets / 153)
    return { encoding: 'GSM-7', units: septets, segments, maxSingleSegment: 160 }
  }

  // UCS-2 counts UTF-16 code units (JS string.length, where surrogate-pair emoji = 2)
  const units = text.length
  const segments = units <= 70 ? 1 : Math.ceil(units / 67)
  return { encoding: 'UCS-2', units, segments, maxSingleSegment: 70 }
}
