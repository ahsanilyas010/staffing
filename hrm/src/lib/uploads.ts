// Checks for files that arrive from people who are not signed in.
// The type is decided from the first bytes of the file, never from the file
// name or the content type the browser sent, because the sender controls both.

// Vercel refuses request bodies over 4.5 MB before they reach the app, so a
// larger limit here could never be reached.
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
export const MAX_SIGNATURE_BYTES = 1024 * 1024

export type SniffedFile = { ext: 'pdf' | 'jpg' | 'png'; contentType: 'application/pdf' | 'image/jpeg' | 'image/png' }

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false
  return signature.every((value, index) => bytes[index] === value)
}

// Returns the real type for a PDF, JPEG or PNG, otherwise null.
export function sniffFile(bytes: Uint8Array): SniffedFile | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { ext: 'pdf', contentType: 'application/pdf' } // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { ext: 'jpg', contentType: 'image/jpeg' }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: 'png', contentType: 'image/png' }
  return null
}

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,'

// Decodes a canvas signature ("data:image/png;base64,...."). Returns null
// unless it is a PNG within the size limit.
export function decodePngDataUrl(dataUrl: unknown, maxBytes: number = MAX_SIGNATURE_BYTES): Buffer | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return null
  const base64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length)
  // 4 base64 characters carry 3 bytes; refuse before decoding if it cannot fit.
  if (base64.length === 0 || base64.length > Math.ceil(maxBytes / 3) * 4) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length === 0 || bytes.length > maxBytes) return null
  return sniffFile(bytes)?.ext === 'png' ? bytes : null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

// Keys become part of a storage path, so only plain characters are allowed.
const STORAGE_KEY_RE = /^[a-z0-9_-]{1,64}$/i

export function isSafeStorageKey(value: unknown): value is string {
  return typeof value === 'string' && STORAGE_KEY_RE.test(value)
}
