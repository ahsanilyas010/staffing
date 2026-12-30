import { describe, expect, it } from 'vitest'
import { MAX_IMPORT_ROWS, parseCandidateCsv, parseCsvRows } from '@/lib/candidateCsv'

describe('parseCsvRows', () => {
  it('keeps a quoted comma, line break and doubled quote inside one cell', () => {
    expect(parseCsvRows('a,"Islamabad, Pakistan","line 1\nline 2","say ""hi"""')).toEqual([
      ['a', 'Islamabad, Pakistan', 'line 1\nline 2', 'say "hi"'],
    ])
  })

  it('reads a file saved by Excel on Windows', () => {
    expect(parseCsvRows('\uFEFFfirst_name,email\r\nSana,s@example.com\r\n\r\n')).toEqual([
      ['first_name', 'email'],
      ['Sana', 's@example.com'],
    ])
  })
})

describe('parseCandidateCsv', () => {
  it('does not shift columns after a city with a comma', () => {
    const result = parseCandidateCsv(
      'First Name,Last Name,Email,Country,Preferred Role\nSana,Test,s@example.com,"Lahore, Pakistan",Sales'
    )
    expect(result).toEqual({
      ok: true,
      rows: [{
        first_name: 'Sana', last_name: 'Test', email: 's@example.com',
        country: 'Lahore, Pakistan', preferred_role: 'Sales',
      }],
    })
  })

  it('says what is wrong with a file it cannot use', () => {
    expect(parseCandidateCsv('')).toMatchObject({ ok: false })
    expect(parseCandidateCsv('name,email\nSana,s@example.com')).toEqual({
      ok: false,
      error: 'The first row must name the columns. Missing: first_name, last_name.',
    })
    expect(parseCandidateCsv('first_name,last_name,email')).toMatchObject({ ok: false })
    const many = 'first_name,last_name,email\n' + 'a,b,c@example.com\n'.repeat(MAX_IMPORT_ROWS + 1)
    expect(parseCandidateCsv(many)).toMatchObject({ ok: false })
  })
})
