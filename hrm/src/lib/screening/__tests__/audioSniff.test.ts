import { describe, expect, it } from 'vitest'
import { hashSessionToken, sha256Hex, sniffAudio } from '../audioSniff'

describe('audioSniff', () => {
  it('identifies WebM/Opus magic bytes', () => {
    const buf = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81])
    expect(sniffAudio(buf)).toEqual({
      ext: 'webm',
      mimeType: 'audio/webm',
      geminiMimeType: 'audio/webm',
    })
  })

  it('identifies MP4 and M4A ftyp headers', () => {
    const mp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    expect(sniffAudio(mp4)).toEqual({
      ext: 'mp4',
      mimeType: 'audio/mp4',
      geminiMimeType: 'audio/m4a',
    })

    const m4a = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])
    expect(sniffAudio(m4a)).toEqual({
      ext: 'm4a',
      mimeType: 'audio/mp4',
      geminiMimeType: 'audio/m4a',
    })
  })

  it('identifies OGG, WAV, MP3, and AAC headers', () => {
    const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0])
    expect(sniffAudio(ogg)?.ext).toBe('ogg')

    const wav = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ])
    expect(sniffAudio(wav)?.ext).toBe('wav')

    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(sniffAudio(mp3)?.ext).toBe('mp3')

    const aac = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0, 0, 0, 0, 0])
    expect(sniffAudio(aac)?.ext).toBe('aac')
  })

  it('rejects non-audio files (PDF, HTML, truncated buffers)', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj')
    expect(sniffAudio(pdf)).toBeNull()

    const html = new TextEncoder().encode('<!DOCTYPE html><html>')
    expect(sniffAudio(html)).toBeNull()

    expect(sniffAudio(new Uint8Array([0x1a, 0x45]))).toBeNull()
  })

  it('hashes bytes and tokens deterministically with SHA-256', () => {
    expect(sha256Hex(Buffer.from('hello'))).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    )
    expect(hashSessionToken('  abc123  ')).toBe(hashSessionToken('abc123'))
  })
})
