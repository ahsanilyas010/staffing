import { describe, expect, it } from 'vitest'
import { extractCvTextFromBuffer } from '@/lib/screening/cvTextExtractor'

describe('extractCvTextFromBuffer', () => {
  it('marks legacy .doc files as unreadable instead of weak', async () => {
    const res = await extractCvTextFromBuffer(Buffer.from('legacy word binary'), 'resume.doc')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.outcome).toBe('unreadable')
      expect(res.hash).toMatch(/^[a-f0-9]{64}$/)
      expect(res.reason).toContain('.doc')
    }
  })

  it('marks unsupported extensions as unreadable', async () => {
    const res = await extractCvTextFromBuffer(Buffer.from('hello'), 'notes.txt')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.outcome).toBe('unreadable')
    }
  })

  it('marks invalid/corrupt PDF bytes as unreadable without throwing', async () => {
    const res = await extractCvTextFromBuffer(Buffer.from('not a real pdf'), 'corrupt.pdf')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.outcome).toBe('unreadable')
    }
  })
})
