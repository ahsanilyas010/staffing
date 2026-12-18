import { describe, expect, it } from 'vitest'
import { countSmsSegments } from '../smsSegments'

describe('countSmsSegments', () => {
  it('counts GSM-7 basic characters at 160 single / 153 concatenated', () => {
    expect(countSmsSegments('a'.repeat(160))).toEqual({
      encoding: 'GSM-7',
      units: 160,
      segments: 1,
      maxSingleSegment: 160,
    })
    expect(countSmsSegments('a'.repeat(161))).toEqual({
      encoding: 'GSM-7',
      units: 161,
      segments: 2,
      maxSingleSegment: 160,
    })
    expect(countSmsSegments('a'.repeat(307))).toEqual({
      encoding: 'GSM-7',
      units: 307,
      segments: 3,
      maxSingleSegment: 160,
    })
  })

  it('counts GSM-7 extended characters as 2 septets', () => {
    // 80 euros = 160 septets -> 1 segment; 81 euros = 162 septets -> 2 segments
    expect(countSmsSegments('€'.repeat(80)).segments).toBe(1)
    expect(countSmsSegments('€'.repeat(81))).toEqual({
      encoding: 'GSM-7',
      units: 162,
      segments: 2,
      maxSingleSegment: 160,
    })
  })

  it('switches to UCS-2 (70 single / 67 concatenated) for Urdu messages', () => {
    const urdu70 = 'ا'.repeat(70)
    expect(countSmsSegments(urdu70)).toEqual({
      encoding: 'UCS-2',
      units: 70,
      segments: 1,
      maxSingleSegment: 70,
    })

    const urdu71 = 'ا'.repeat(71)
    expect(countSmsSegments(urdu71)).toEqual({
      encoding: 'UCS-2',
      units: 71,
      segments: 2,
      maxSingleSegment: 70,
    })

    // Mixed English + Urdu switches the entire SMS to UCS-2
    const mixed = `Assorted Staffing: ${'آپ کی وائس اسکریننگ کا لنک یہاں ہے۔ '.repeat(3)}`
    const info = countSmsSegments(mixed)
    expect(info.encoding).toBe('UCS-2')
    expect(info.segments).toBeGreaterThanOrEqual(2)
  })
})
