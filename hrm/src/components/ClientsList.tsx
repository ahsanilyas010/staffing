'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

interface Client {
  id: string
  name: string
  payroll_model: string
  contacts: { name?: string; email?: string; phone?: string }[] | null
}

export default function ClientsList({ clients, editable }: { clients: Client[]; editable: boolean }) {
  const router = useRouter()
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function createClient() {
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setError(data?.error ?? `Could not create the client (${res.status})`)
        return
      }
      setShowForm(false)
      setName('')
      router.refresh()
    } catch {
      setError('Could not reach the server. Check your connection and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
      )}

      {editable && (
        <div className="flex justify-end">
          <button onClick={() => setShowForm(!showForm)} className="btn-primary">
            + New client
          </button>
        </div>
      )}

      {showForm && (
        <div className="card p-4 flex gap-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Company name" aria-label="Company name" className="input flex-1" />
          <button onClick={createClient} disabled={submitting || name.trim().length < 2} className="btn-primary">
            {submitting ? 'Creating…' : 'Create'}
          </button>
        </div>
      )}

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50">
            <tr>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Client</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Contact</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Payroll</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Requisitions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {clients.map((c) => (
              <tr key={c.id} className="hover:bg-slate-50">
                <td className="px-4 py-3 font-medium text-slate-900">{c.name}</td>
                <td className="px-4 py-3 text-slate-600">
                  {c.contacts?.[0]
                    ? [c.contacts[0].name, c.contacts[0].email, c.contacts[0].phone].filter(Boolean).join(' · ')
                    : '—'}
                  {(c.contacts?.length ?? 0) > 1 && (
                    <span className="text-xs text-slate-400"> +{c.contacts!.length - 1} more</span>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-600 capitalize">{c.payroll_model.replace('_', ' ')}</td>
                <td className="px-4 py-3">
                  <Link href={`/requisitions?client=${c.id}`} className="text-orange-600 text-xs font-medium">
                    View →
                  </Link>
                </td>
              </tr>
            ))}
            {clients.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-12 text-center text-slate-400">No clients yet</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
