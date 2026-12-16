// One rule for phone numbers, used wherever a number is dialled, texted or
// matched. It mirrors public.normalize_phone() in
// supabase/migrations/010_phone_e164_and_stage_moves.sql, which fills
// candidates.phone_e164. Change both together.

// Urdu / Arabic digits (U+0660-0669 and U+06F0-06F9) to 0-9.
function asciiDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0)
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660)
  })
}

/**
 * A phone number as people type it -> E.164 (+923001234567).
 * Numbers without a country code are read as Pakistani.
 * Returns null when the number cannot be understood, so the caller can skip
 * the call or message instead of sending it to a wrong number.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (input == null) return null

  let d = asciiDigits(String(input)).replace(/[^0-9+]/g, '')
  if (!d) return null

  if (d.startsWith('+')) {
    // written with a country code: +92 300 1234567, +1 202 555 0123
    d = d.replace(/\+/g, '')
  } else if (d.startsWith('00')) {
    // 0092 300 1234567
    d = d.replace(/\+/g, '').slice(2)
  } else {
    d = d.replace(/\+/g, '')
    if (/^0[1-9][0-9]{8,9}$/.test(d)) {
      d = '92' + d.slice(1) // 0300 1234567, 051 1234567
    } else if (/^92[0-9]{9,11}$/.test(d)) {
      // 92 300 1234567, the plus left out
    } else if (/^3[0-9]{9}$/.test(d)) {
      d = '92' + d // 300 1234567
    } else {
      return null // no country code and not a Pakistani shape
    }
  }

  // Pakistan: a trunk zero written after the country code (+92 0300 ...)
  if (/^920/.test(d)) d = '92' + d.slice(3)

  if (d.startsWith('92')) {
    // mobile: 92 3xx xxxxxxx. Landline: 92, area code 2x-9x, 9 or 10 digits in all.
    return /^923[0-9]{9}$/.test(d) || /^92[24-9][0-9]{8,9}$/.test(d) ? '+' + d : null
  }

  // any other country: E.164 allows 8 to 15 digits
  return /^[1-9][0-9]{7,14}$/.test(d) ? '+' + d : null
}

/** True for a Pakistani mobile number in E.164 (the only kind SMS and WhatsApp reach). */
export function isPakistanMobile(e164: string | null | undefined): boolean {
  return typeof e164 === 'string' && /^\+923[0-9]{9}$/.test(e164)
}
