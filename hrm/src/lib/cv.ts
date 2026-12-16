// Rules for CV files that people who are not signed in upload to the private
// "cvs" bucket. The database enforces the same rules (migrations 004 and 007):
// the storage policy only lets a visitor create a file whose name matches
// CV_PATH_RE, and the bucket only accepts these three types up to 10 MB.
// Keep this file in step with those migrations and with the form on
// staffing.assorted.group (index.html).

export const CV_BUCKET = 'cvs'
export const MAX_CV_BYTES = 10 * 1024 * 1024

export const CV_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const

export type CvExtension = keyof typeof CV_TYPES

// <13-digit millisecond timestamp>_<32 hex characters>.<pdf|doc|docx>
export const CV_PATH_RE = /^[0-9]{13}_[a-f0-9]{32}\.(pdf|docx?)$/

export function cvExtension(fileName: string): CvExtension | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  return ext in CV_TYPES ? (ext as CvExtension) : null
}

export function isCvPath(value: unknown): value is string {
  return typeof value === 'string' && CV_PATH_RE.test(value)
}

/** A new storage name in the only format the upload rule accepts. Browser and server. */
export function newCvPath(ext: CvExtension): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${Date.now()}_${hex}.${ext}`
}
