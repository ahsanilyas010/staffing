// Server-side audio magic-byte validation and hashing.
// Never trust browser-reported MIME types or filenames on unauthenticated uploads.

import { createHash, randomBytes } from 'crypto'

export const SCREENING_AUDIO_BUCKET = 'screening-audio'

// 3 MB per answer comfortably covers 90 s of voice-quality Opus/AAC (~360 KB at 32 kbps)
// and keeps a full 7-answer session safely under Gemini's 20 MB inline limit after base64.
export const MAX_AUDIO_ANSWER_BYTES = 3 * 1024 * 1024
export const MAX_SESSION_AUDIO_BYTES = 14 * 1024 * 1024
export const MIN_AUDIO_ANSWER_BYTES = 256

export interface SniffedAudio {
  ext: 'webm' | 'mp4' | 'm4a' | 'ogg' | 'wav' | 'mp3' | 'aac'
  mimeType: string
  geminiMimeType: string
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false
  return signature.every((value, idx) => bytes[offset + idx] === value)
}

/**
 * Inspects the first bytes of a buffer to identify supported audio containers.
 * Returns null for unrecognized or non-audio files.
 */
export function sniffAudio(bytes: Uint8Array): SniffedAudio | null {
  if (bytes.length < 12) return null

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { ext: 'webm', mimeType: 'audio/webm', geminiMimeType: 'audio/webm' }
  }

  // ISO Base Media File Format (MP4 / M4A): "ftyp" at offset 4
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
    if (brand === 'M4A ' || brand === 'M4B ') {
      return { ext: 'm4a', mimeType: 'audio/mp4', geminiMimeType: 'audio/m4a' }
    }
    // iPhone recordings land here. Same container as M4A, and Gemini's list of
    // supported audio types has audio/m4a but not audio/mp4.
    return { ext: 'mp4', mimeType: 'audio/mp4', geminiMimeType: 'audio/m4a' }
  }

  // Ogg container (Opus/Vorbis): "OggS"
  if (startsWith(bytes, [0x4f, 0x67, 0x67, 0x53])) {
    return { ext: 'ogg', mimeType: 'audio/ogg', geminiMimeType: 'audio/ogg' }
  }

  // WAV (RIFF....WAVE)
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)
  ) {
    return { ext: 'wav', mimeType: 'audio/wav', geminiMimeType: 'audio/wav' }
  }

  // MP3 with ID3 tag ("ID3") or MPEG audio frame sync (FF FB / FF F3 / FF F2 / FF FA)
  if (
    startsWith(bytes, [0x49, 0x44, 0x33]) ||
    (bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2 || bytes[1] === 0xfa))
  ) {
    return { ext: 'mp3', mimeType: 'audio/mpeg', geminiMimeType: 'audio/mp3' }
  }

  // Raw ADTS AAC (FF F1 or FF F9)
  if (bytes[0] === 0xff && (bytes[1] === 0xf1 || bytes[1] === 0xf9)) {
    return { ext: 'aac', mimeType: 'audio/aac', geminiMimeType: 'audio/aac' }
  }

  return null
}

export function sha256Hex(bytes: Uint8Array | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token.trim()).digest('hex')
}

export function isValidAudioExtension(ext: string): ext is SniffedAudio['ext'] {
  return ['webm', 'mp4', 'm4a', 'ogg', 'wav', 'mp3', 'aac'].includes(ext)
}

/**
 * Generates a unique, non-overwritable storage path per upload attempt so a
 * signed upload URL (valid 2 hours in Supabase Storage) can never replace a
 * previously confirmed answer.
 */
export function buildAttemptStoragePath(
  sessionId: string,
  taskKey: string,
  ext: string,
  attemptId: string = randomBytes(8).toString('hex')
): string {
  return `sessions/${sessionId}/${taskKey}_${attemptId}.${ext}`
}

const ATTEMPT_SUFFIX_RE = /^[a-f0-9]{16}\.(webm|mp4|m4a|ogg|wav|mp3|aac)$/

export function isValidAttemptStoragePath(
  storagePath: string,
  sessionId: string,
  taskKey: string
): boolean {
  const prefix = `sessions/${sessionId}/${taskKey}_`
  if (!storagePath.startsWith(prefix) || storagePath.includes('..')) return false
  const tail = storagePath.slice(prefix.length)
  return ATTEMPT_SUFFIX_RE.test(tail)
}
