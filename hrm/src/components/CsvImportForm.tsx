'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function CsvImportForm() {
  const router = useRouter()
  const [file, setFile] = useState<File | null>(null)
  const [source, setSource] = useState('csv_import')
  const [consent, setConsent] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ imported: number; skipped: number; errors: string[] } | null>(null)

  async function handleImport() {
    if (!file) return
    setSubmitting(true)
    setResult(null)
    setError(null)

    try {
      const csv = await file.text()
      const res = await fetch('/api/candidates/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv, source, consent }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data) {
        setError(data?.error ?? `The import failed (${res.status}). Check the Candidates page before you try again.`)
        return
      }
      setResult(data)
      router.refresh()
    } catch {
      setError('Lost the connection to the server. Check the Candidates page before you try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
      <div>
        <label className="block text-sm text-slate-600 mb-1.5">
          CSV file (columns: first_name, last_name, email, phone, country, preferred_role, experience_years). The first three are required.
        </label>
        <input
          type="file"
          accept=".csv"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            // The tick is about one file, so a new file needs a new answer.
            setConsent(false)
          }}
          className="block w-full text-sm text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-brand-50 file:text-brand-700"
        />
      </div>
      <div>
        <label className="block text-sm text-slate-600 mb-1.5">Source label</label>
        <select
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="input"
        >
          <option value="facebook_group">Facebook group</option>
          <option value="referral">Referral</option>
          <option value="csv_import">Other / manual list</option>
        </select>
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-600">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          disabled={submitting}
          className="mt-1"
        />
        <span>
          Everyone in this file agreed that we may keep and use their information for recruitment.
          <span className="block text-xs text-slate-500">
            Not sure? Leave it unticked. They are still imported, but saved without consent.
          </span>
        </span>
      </label>
      <button
        onClick={handleImport}
        disabled={!file || submitting}
        className="btn-primary"
      >
        {submitting ? 'Importing…' : 'Import candidates'}
      </button>

      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
      )}

      {result && (
        <div className="text-sm bg-slate-50 rounded-lg p-4 space-y-1">
          <p className="text-emerald-600 font-medium">{result.imported} imported</p>
          {result.skipped > 0 && <p className="text-amber-600">{result.skipped} skipped</p>}
          {result.errors.length > 0 && (
            <ul className="text-red-600 text-xs list-disc pl-4">
              {result.errors.slice(0, 10).map((e, i) => (
                <li key={i}>{e}</li>
              ))}
              {result.errors.length > 10 && <li>and {result.errors.length - 10} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
