// Server-only CV text extraction for PDF (pdf-parse v2) and DOCX (mammoth).
// Legacy .doc files and scanned image-only PDFs return `unreadable` rather than
// empty text so they are never scored as weak candidates.

import 'pdf-parse/worker'
import { createHash } from 'crypto'
import { PDFParse } from 'pdf-parse'
import mammoth from 'mammoth'

const MIN_READABLE_NON_SPACE_CHARS = 80

export type ExtractCvTextResult =
  | { ok: true; text: string; hash: string }
  | { ok: false; outcome: 'unreadable' | 'failed'; reason: string; hash: string }

function fileExtension(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : ''
}

export async function extractCvTextFromBuffer(
  buffer: Buffer,
  filePath: string
): Promise<ExtractCvTextResult> {
  const hash = createHash('sha256').update(buffer).digest('hex')
  const ext = fileExtension(filePath)

  if (ext === 'doc') {
    return {
      ok: false,
      outcome: 'unreadable',
      reason: 'Legacy .doc format cannot be extracted automatically — review manually',
      hash,
    }
  }

  if (ext === 'docx') {
    try {
      const result = await mammoth.extractRawText({ buffer })
      const text = (result.value ?? '').trim()
      if (text.replace(/\s+/g, '').length < MIN_READABLE_NON_SPACE_CHARS) {
        return {
          ok: false,
          outcome: 'unreadable',
          reason: 'DOCX file has too little readable text (possibly image-only) — review manually',
          hash,
        }
      }
      return { ok: true, text, hash }
    } catch (err) {
      return {
        ok: false,
        outcome: 'unreadable',
        reason: `Could not read DOCX file: ${(err as Error).message.slice(0, 160)}`,
        hash,
      }
    }
  }

  if (ext === 'pdf') {
    const parser = new PDFParse({ data: buffer })
    try {
      const result = await parser.getText()
      const text = (result.text ?? '').trim()
      if (text.replace(/\s+/g, '').length < MIN_READABLE_NON_SPACE_CHARS) {
        return {
          ok: false,
          outcome: 'unreadable',
          reason: 'Scanned or image-only PDF (no selectable text found) — review manually',
          hash,
        }
      }
      return { ok: true, text, hash }
    } catch (err) {
      return {
        ok: false,
        outcome: 'unreadable',
        reason: `Could not parse PDF: ${(err as Error).message.slice(0, 160)}`,
        hash,
      }
    } finally {
      await parser.destroy().catch(() => {})
    }
  }

  return {
    ok: false,
    outcome: 'unreadable',
    reason: `Unsupported CV file extension (.${ext || 'unknown'})`,
    hash,
  }
}
