import { describe, expect, it } from 'vitest'
import { normalizePhone } from '@/lib/phone'
import {
  csvEscapeCell,
  findDuplicateCandidates,
  isSafeCvStoragePath,
  safeExternalHttpUrl,
  stripCvPii,
  verifyEvidenceQuote,
} from '@/lib/screening/textUtils'

describe('stripCvPii', () => {
  it('strips personal identifiers while keeping roles, dates, and city context', () => {
    const raw = `
      Zainab Tariq
      Email: zainab.test@example.com | Phone: +92 300-1112233
      LinkedIn: https://www.linkedin.com/in/zainab-test
      CNIC: 61101-1234567-2
      Address: House # 14, Street # 5, Sector F-10, Islamabad
      EXPERIENCE
      Telesales Executive — Acme BPO, Islamabad (2021 - 2024)
      Handled 80+ outbound US calls daily and exceeded sales targets by 25%.
    `
    const stripped = stripCvPii(raw, {
      first_name: 'Zainab',
      last_name: 'Tariq',
      email: 'zainab.test@example.com',
      phone: '+92 300-1112233',
    })

    expect(stripped).not.toContain('Zainab')
    expect(stripped).not.toContain('Tariq')
    expect(stripped).not.toContain('zainab.test@example.com')
    expect(stripped).not.toContain('300-1112233')
    expect(stripped).not.toContain('61101-1234567-2')
    expect(stripped).not.toContain('House # 14')
    expect(stripped).not.toContain('linkedin.com')
    // Non-PII hiring context preserved
    expect(stripped).toContain('Telesales Executive')
    expect(stripped).toContain('2021 - 2024')
    expect(stripped).toContain('outbound US calls')
  })

  it('never treats job dates across line breaks or spaces as phone numbers', () => {
    const raw = [
      'Customer Support Executive',
      '2019 - 2021',
      '2022 - Present',
      '2021 2022 2023 targets met consistently',
      'Phone: 0300-1112233',
    ].join('\n')

    const stripped = stripCvPii(raw)
    expect(stripped).toContain('2019 - 2021')
    expect(stripped).toContain('2022 - Present')
    expect(stripped).toContain('2021 2022 2023 targets met consistently')
    expect(stripped).not.toContain('0300-1112233')
    expect(stripped).toContain('[PHONE]')
  })

  it('preserves hyphen/dot month-year date ranges and still redacts a phone directly after a year range', () => {
    const raw = [
      'Sales Rep 01-2019 - 12-2021',
      'Team Lead 2019-01 - 2021-12',
      'CSR 03.2020 - 08.2022',
      '2019 - 2021 0300-1112233',
      '2020 - 2023 +92 311 4445566',
    ].join('\n')

    const stripped = stripCvPii(raw)
    expect(stripped).toContain('01-2019 - 12-2021')
    expect(stripped).toContain('2019-01 - 2021-12')
    expect(stripped).toContain('03.2020 - 08.2022')
    expect(stripped).toContain('2019 - 2021 [PHONE]')
    expect(stripped).toContain('2020 - 2023 [PHONE]')
    expect(stripped).not.toContain('0300-1112233')
    expect(stripped).not.toContain('4445566')
  })
})

describe('csvEscapeCell', () => {
  it('neutralizes Excel/Sheets formula prefixes while preserving safe values', () => {
    expect(csvEscapeCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`)
    expect(csvEscapeCell('+SUM(A1:A2)')).toBe(`"'+SUM(A1:A2)"`)
    expect(csvEscapeCell('-1+1')).toBe(`"'-1+1"`)
    expect(csvEscapeCell('@HYPERLINK("http://evil")')).toBe(`"'@HYPERLINK(""http://evil"")"`)
    expect(csvEscapeCell('\t=1+1')).toBe(`"'\t=1+1"`)
    expect(csvEscapeCell('Senior Sales Rep')).toBe(`"Senior Sales Rep"`)
    expect(csvEscapeCell(78.5)).toBe(`"78.5"`)
  })
})

describe('verifyEvidenceQuote', () => {
  it('matches verbatim quotes even across PDF line-wraps, hyphens, and curly quotes', () => {
    const pdfText = `
      Senior Customer Support\nRepresentative — handled high-volume
      communi-\ncation for UK clients using “Zendesk” and Salesforce.
    `
    expect(verifyEvidenceQuote('Senior Customer Support Representative', pdfText)).toBe(true)
    expect(verifyEvidenceQuote('handled high volume communication for UK clients', pdfText)).toBe(true)
    expect(verifyEvidenceQuote('using "Zendesk" and Salesforce', pdfText)).toBe(true)
    expect(verifyEvidenceQuote('Managed 50 outbound agents in Dubai', pdfText)).toBe(false)
    expect(verifyEvidenceQuote('ok', pdfText)).toBe(false)
  })
})

describe('normalizePhone (PR #9 shared helper, invented sample numbers)', () => {
  it('normalizes messy Pakistan and international phone formats to E.164', () => {
    expect(normalizePhone('3001112222')).toBe('+923001112222')
    expect(normalizePhone('03001112222')).toBe('+923001112222')
    expect(normalizePhone('923001112222')).toBe('+923001112222')
    expect(normalizePhone('+92 300-111-2222')).toBe('+923001112222')
    expect(normalizePhone('0092 300 1112222')).toBe('+923001112222')
    expect(normalizePhone('9203001112222')).toBe('+923001112222')
    expect(normalizePhone('+44 7700 900123')).toBe('+447700900123')
    expect(normalizePhone('12345')).toBeNull()
    expect(normalizePhone('')).toBeNull()
  })
})

describe('findDuplicateCandidates', () => {
  it('flags candidates sharing email OR normalized/generated phone_e164 without auto-merging', () => {
    const flags = findDuplicateCandidates([
      { id: 'c1', email: 'test.one@example.com', phone: '03001112222', phone_e164: '+923001112222' },
      { id: 'c2', email: 'other@example.com', phone: '+92 300-1112222', phone_e164: null }, // falls back to normalizePhone
      { id: 'c3', email: 'TEST.ONE@example.com', phone: '03119998888', phone_e164: '+923119998888' },
      { id: 'c4', email: 'unique@example.com', phone: '03215556666', phone_e164: '+923215556666' },
    ])

    expect(flags.get('c1')?.reasons.sort()).toEqual(['email', 'phone'])
    expect(flags.get('c1')?.siblingIds.sort()).toEqual(['c2', 'c3'])
    expect(flags.get('c2')?.reasons).toEqual(['phone'])
    expect(flags.get('c3')?.reasons).toEqual(['email'])
    expect(flags.has('c4')).toBe(false)
  })
})

describe('isSafeCvStoragePath', () => {
  it('accepts safe CV filenames and rejects traversal or invalid extensions', () => {
    expect(isSafeCvStoragePath('1789647796000_0123456789abcdef0123456789abcdef.pdf')).toBe(true)
    expect(isSafeCvStoragePath('resume.docx')).toBe(true)
    expect(isSafeCvStoragePath('../secret.pdf')).toBe(false)
    expect(isSafeCvStoragePath('/abs/path.pdf')).toBe(false)
    expect(isSafeCvStoragePath('malware.exe')).toBe(false)
    expect(isSafeCvStoragePath(null)).toBe(false)
  })
})

describe('safeExternalHttpUrl', () => {
  it('adds https:// when the candidate left it out', () => {
    expect(safeExternalHttpUrl('www.linkedin.com/in/test-person')).toBe('https://www.linkedin.com/in/test-person')
    expect(safeExternalHttpUrl(' linkedin.com/in/test-person ')).toBe('https://linkedin.com/in/test-person')
  })

  it('finds the address inside a pasted sentence', () => {
    expect(safeExternalHttpUrl('Check out this profile https://www.linkedin.com/in/test-person')).toBe(
      'https://www.linkedin.com/in/test-person'
    )
  })

  it('never returns anything but http(s)', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'my profile', 'test-person', '', null, undefined]) {
      expect(safeExternalHttpUrl(bad)).toBe('#')
    }
  })
})
