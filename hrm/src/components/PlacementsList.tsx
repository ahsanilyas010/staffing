'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { PKT_OFFSET_MS } from '@/lib/interviews/slots'
import { formatDate } from '@/lib/utils'

interface WhoAndWhere {
  candidates: { first_name: string; last_name: string } | null
  requisitions: { title: string; clients: { name: string } | null } | null
}

interface ReadyItem extends WhoAndWhere {
  id: string
}

interface Placement extends WhoAndWhere {
  id: string
  start_date: string
  end_date: string | null
  status: 'active' | 'ended' | 'terminated'
  bill_rate_pkr: number | null
  pay_rate_pkr: number | null
  guarantee_until: string | null
}

// The date in Pakistan: the UTC date is still yesterday until 5 AM there.
const today = () => new Date(Date.now() + PKT_OFFSET_MS).toISOString().slice(0, 10)
const NO_TERMS = { start_date: '', bill_rate_pkr: '', pay_rate_pkr: '' }
const name = (x: WhoAndWhere) => `${x.candidates?.first_name ?? ''} ${x.candidates?.last_name ?? ''}`.trim() || 'Unknown'
const role = (x: WhoAndWhere) => `${x.requisitions?.title ?? 'Role'} at ${x.requisitions?.clients?.name ?? 'client'}`
const pkr = (n: number | null) => (n === null ? '—' : `PKR ${Number(n).toLocaleString()}`)

export default function PlacementsList({
  readyToPlace,
  placements,
  editable,
}: {
  readyToPlace: ReadyItem[]
  placements: Placement[]
  editable: boolean
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [placingId, setPlacingId] = useState<string | null>(null)
  const [place, setPlace] = useState(NO_TERMS)

  const [endingId, setEndingId] = useState<string | null>(null)
  const [end, setEnd] = useState({ status: 'ended', end_date: today() })

  // One place for both writes: show the server's reason when it fails.
  async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setError(data?.error ?? `Request failed (${res.status})`)
        return false
      }
      router.refresh()
      return true
    } catch {
      setError('Could not reach the server. Check your connection and try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function confirmPlace(id: string) {
    if (await send(`/api/requisition-candidates/${id}/place`, 'POST', place)) {
      setPlacingId(null)
    }
  }

  async function confirmEnd(id: string) {
    if (await send(`/api/placements/${id}`, 'PATCH', end)) setEndingId(null)
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
      )}

      {readyToPlace.length > 0 && (
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-slate-700 mb-3">
            Approved by the client, ready to place ({readyToPlace.length})
          </h2>
          <div className="space-y-2">
            {readyToPlace.map((rc) => (
              <div key={rc.id} className="bg-slate-50 rounded-lg px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900">{name(rc)}</p>
                    <p className="text-xs text-slate-500">{role(rc)}</p>
                  </div>
                  {editable && (
                    <button
                      onClick={() => {
                        setPlacingId(placingId === rc.id ? null : rc.id)
                        // Never carry one person's date and pay over to the next.
                        setPlace(NO_TERMS)
                      }}
                      className="btn-primary text-xs"
                    >
                      {placingId === rc.id ? 'Cancel' : 'Place'}
                    </button>
                  )}
                </div>
                {placingId === rc.id && (
                  <div className="flex flex-wrap items-end gap-3 mt-3">
                    <label className="text-xs text-slate-600">
                      Start date
                      <input
                        type="date"
                        value={place.start_date}
                        onChange={(e) => setPlace({ ...place, start_date: e.target.value })}
                        className="input mt-1 block w-40"
                      />
                    </label>
                    <label className="text-xs text-slate-600">
                      Client pays us (PKR per month)
                      <input
                        type="number" min="0" inputMode="numeric"
                        value={place.bill_rate_pkr}
                        onChange={(e) => setPlace({ ...place, bill_rate_pkr: e.target.value })}
                        className="input mt-1 block w-44"
                      />
                    </label>
                    <label className="text-xs text-slate-600">
                      We pay the person (PKR per month)
                      <input
                        type="number" min="0" inputMode="numeric"
                        value={place.pay_rate_pkr}
                        onChange={(e) => setPlace({ ...place, pay_rate_pkr: e.target.value })}
                        className="input mt-1 block w-44"
                      />
                    </label>
                    <button
                      onClick={() => confirmPlace(rc.id)}
                      disabled={busy || !place.start_date}
                      className="btn-primary text-xs"
                    >
                      {busy ? 'Saving…' : 'Confirm placement'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50">
            <tr>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Person</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Role and client</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Dates</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Client pays / we pay (per month)</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {placements.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50 align-top">
                <td className="px-4 py-3 font-medium text-slate-900">{name(p)}</td>
                <td className="px-4 py-3 text-slate-600">{role(p)}</td>
                <td className="px-4 py-3 text-slate-600">
                  {formatDate(p.start_date)}{p.end_date ? ` to ${formatDate(p.end_date)}` : ''}
                  {p.status === 'active' && p.guarantee_until && (
                    <span className="block text-xs text-slate-400">Guarantee until {formatDate(p.guarantee_until)}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-600">{pkr(p.bill_rate_pkr)} / {pkr(p.pay_rate_pkr)}</td>
                <td className="px-4 py-3 text-slate-600">
                  <span className="capitalize">{p.status}</span>
                  {editable && p.status === 'active' && endingId !== p.id && (
                    <button
                      onClick={() => { setEndingId(p.id); setEnd({ status: 'ended', end_date: today() }) }}
                      className="ml-3 text-xs text-slate-500 underline"
                    >
                      End
                    </button>
                  )}
                  {endingId === p.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <select
                        value={end.status}
                        onChange={(e) => setEnd({ ...end, status: e.target.value })}
                        aria-label="How it ended"
                        className="input w-36 text-xs"
                      >
                        <option value="ended">Ended normally</option>
                        <option value="terminated">Terminated early</option>
                      </select>
                      <input
                        type="date"
                        value={end.end_date}
                        onChange={(e) => setEnd({ ...end, end_date: e.target.value })}
                        aria-label="End date"
                        className="input w-40 text-xs"
                      />
                      <button onClick={() => confirmEnd(p.id)} disabled={busy} className="btn-primary text-xs">
                        {busy ? 'Saving…' : 'Confirm'}
                      </button>
                      <button onClick={() => setEndingId(null)} className="text-xs text-slate-500 underline">Cancel</button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {placements.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-12 text-center text-slate-400">No placements yet</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
