// Reads the CSV that HR uploads on the Import Candidates page.

export const MAX_IMPORT_ROWS = 500

/**
 * Splits CSV text into rows of trimmed cells. Handles quoted cells, which may
 * hold commas ("Islamabad, Pakistan"), line breaks and doubled quotes, and the
 * byte-order mark and Windows line ends that Excel writes.
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  const endCell = () => { row.push(cell.trim()); cell = '' }
  const endRow = () => {
    endCell()
    if (row.some((c) => c !== '')) rows.push(row)
    row = []
  }

  const input = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch !== '"') cell += ch
      else if (input[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && cell.trim() === '') { quoted = true; cell = '' }
    else if (ch === ',') endCell()
    else if (ch === '\n') endRow()
    else if (ch !== '\r') cell += ch
  }
  endRow()
  return rows
}

const REQUIRED = ['first_name', 'last_name', 'email'] as const

export type ParsedCandidates =
  | { ok: true; rows: Record<string, string>[] }
  | { ok: false; error: string }

/** One object per row, keyed by column. "First Name" is read as first_name. */
export function parseCandidateCsv(text: string): ParsedCandidates {
  const [header, ...body] = parseCsvRows(text)
  if (!header) return { ok: false, error: 'The file is empty.' }

  const columns = header.map((h) => h.toLowerCase().replace(/[\s-]+/g, '_'))
  const missing = REQUIRED.filter((c) => !columns.includes(c))
  if (missing.length > 0) {
    return { ok: false, error: `The first row must name the columns. Missing: ${missing.join(', ')}.` }
  }
  if (body.length === 0) return { ok: false, error: 'The file has column names but no candidates.' }
  if (body.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `The file has ${body.length} candidates. Import at most ${MAX_IMPORT_ROWS} at a time.`,
    }
  }
  return {
    ok: true,
    rows: body.map((cells) => Object.fromEntries(columns.map((c, i) => [c, cells[i] ?? '']))),
  }
}
