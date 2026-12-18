'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { orLikeValue } from '@/lib/filters'
import {
  CLIENT_ANSWERS, SUBMISSION_LABEL, REQUISITION_STATUSES_HR_CAN_SET,
  type ClientAnswer, type SubmissionStatus,
} from '@/lib/clients'

interface CandidateLite {
  id: string
  first_name: string
  last_name: string
  preferred_role: string | null
  experience_years: string | null
}

interface Submission {
  id: string
  status: SubmissionStatus
  candidates: CandidateLite | null
}

interface Requisition {
  id: string
  title: string
  headcount: number
  status: string
  requirement_id: string | null
  clients: { id: string; name: string } | null
  requisition_candidates: Submission[]
  placements: { status: string }[]
}

const ANSWER_BUTTON: Record<ClientAnswer, { label: string; className: string }> = {
  client_approved:     { label: 'Approved',            className: 'bg-emerald-50 text-emerald-700' },
  interview_requested: { label: 'Interview requested', className: 'bg-indigo-50 text-indigo-700' },
  client_rejected:     { label: 'Passed',              className: 'bg-slate-100 text-slate-600' },
}

async function errorFrom(res: Response): Promise<string> {
  const data = await res.json().catch(() => null)
  return data?.error ?? `Request failed (${res.status})`
}

export default function RequisitionsList({
  requisitions,
  clients,
  answeredBy,
  defaultClientId,
  editable,
}: {
  requisitions: Requisition[]
  clients: { id: string; name: string }[]
  // submission id -> email of the login that gave the current answer
  answeredBy: Record<string, string>
  defaultClientId: string
  editable: boolean
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [showForm, setShowForm] = useState(false)
  const [clientId, setClientId] = useState(defaultClientId)
  const [title, setTitle] = useState('')
  const [headcount, setHeadcount] = useState('1')

  const [openId, setOpenId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<CandidateLite[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  // One place for every write: show the server's reason when it fails.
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
        setError(await errorFrom(res))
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

  async function createRequisition() {
    const ok = await send('/api/requisitions', 'POST', { client_id: clientId, title, headcount: Number(headcount) })
    if (ok) {
      setShowForm(false)
      setTitle('')
      setHeadcount('1')
    }
  }

  function toggleOpen(id: string) {
    setOpenId(openId === id ? null : id)
    setSearch('')
    setResults(null)
    setSelected(new Set())
    setError(null)
  }

  async function searchCandidates() {
    const term = search.trim()
    if (term.length < 2) return
    setBusy(true)
    setError(null)
    const v = orLikeValue(term)
    const { data, error: err } = await createClient()
      .from('candidates')
      .select('id, first_name, last_name, preferred_role, experience_years')
      .or(`first_name.ilike.${v},last_name.ilike.${v},email.ilike.${v},preferred_role.ilike.${v}`)
      .order('created_at', { ascending: false })
      .limit(25)
    setBusy(false)
    if (err) {
      setError(`Search failed: ${err.message}`)
      return
    }
    setResults((data ?? []) as CandidateLite[])
    setSelected(new Set())
  }

  function toggleSelect(id: string) {
    const next = new Set(selected)
    next.has(id) ? next.delete(id) : next.add(id)
    setSelected(next)
  }

  async function putForward(requisitionId: string) {
    const ok = await send(`/api/requisitions/${requisitionId}/submit`, 'POST', {
      candidate_ids: [...selected].map((id) => ({ id })),
    })
    if (ok) {
      setResults(null)
      setSearch('')
      setSelected(new Set())
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
      )}

      {editable && (
        <div className="flex justify-end">
          <button onClick={() => setShowForm(!showForm)} className="btn-primary">+ New requisition</button>
        </div>
      )}

      {showForm && (
        <div className="card p-4 flex gap-3 flex-wrap">
          <select
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            aria-label="Client"
            className="input max-w-[220px]"
          >
            <option value="">Select client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Role needed, e.g. Customer support agents"
            aria-label="Role needed"
            className="input flex-1 min-w-[240px]"
          />
          <input
            type="number"
            min={1}
            max={1000}
            value={headcount}
            onChange={(e) => setHeadcount(e.target.value)}
            aria-label="Headcount"
            className="input max-w-[120px]"
          />
          <button onClick={createRequisition} disabled={busy || !clientId || title.trim().length < 2} className="btn-primary">
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      )}

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50">
            <tr>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Client</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Role</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Headcount</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Status</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Candidates</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {requisitions.map((r) => {
              const submissions = r.requisition_candidates ?? []
              // People working there now: the same count place_candidate() fills a requisition on.
              const placed = (r.placements ?? []).filter((p) => p.status === 'active').length
              const already = new Set(submissions.map((s) => s.candidates?.id))
              return (
                <Fragment key={r.id}>
                  <tr className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{r.clients?.name ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {r.title}
                      {r.requirement_id && (
                        <Link href={`/requirements/${r.requirement_id}`} className="block text-xs text-brand-600 hover:underline">
                          Original request
                        </Link>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{placed} of {r.headcount} placed</td>
                    <td className="px-4 py-3 text-slate-600">
                      {editable ? (
                        <select
                          value={r.status}
                          disabled={busy}
                          onChange={(e) => send(`/api/requisitions/${r.id}`, 'PATCH', { status: e.target.value })}
                          aria-label={`Status of ${r.title}`}
                          className="input w-auto py-1 text-xs capitalize"
                        >
                          {r.status === 'filled' && <option value="filled">filled</option>}
                          {REQUISITION_STATUSES_HR_CAN_SET.map((s) => (
                            <option key={s} value={s}>{s.replace('_', ' ')}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="capitalize">{r.status.replace('_', ' ')}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button onClick={() => toggleOpen(r.id)} className="text-orange-600 text-xs font-medium">
                        {submissions.length} put forward {openId === r.id ? '▲' : '▼'}
                      </button>
                    </td>
                  </tr>

                  {openId === r.id && (
                    <tr>
                      <td colSpan={5} className="px-4 py-4 bg-slate-50/60">
                        <div className="space-y-2">
                          {submissions.length === 0 && (
                            <p className="text-slate-400 text-sm">No candidates put forward yet.</p>
                          )}
                          {submissions.map((s) => {
                            const label = SUBMISSION_LABEL[s.status] ?? SUBMISSION_LABEL.submitted
                            return (
                              <div key={s.id} className="flex items-center gap-3 bg-white rounded-lg border border-slate-100 px-3 py-2 flex-wrap">
                                <Link href={`/candidates/${s.candidates?.id}`} className="text-sm font-medium text-slate-900 hover:underline">
                                  {s.candidates?.first_name} {s.candidates?.last_name}
                                </Link>
                                <span className="text-xs text-slate-500">{s.candidates?.preferred_role}</span>
                                <span className={cn('badge', label.className)}>{label.label}</span>
                                {answeredBy[s.id] && s.status !== 'submitted' && (
                                  <span className="text-xs text-slate-400">answered by {answeredBy[s.id]}</span>
                                )}
                                <div className="ml-auto flex items-center gap-2">
                                  {editable && s.status !== 'placed' && (
                                    <>
                                      <span className="text-xs text-slate-400">Client said:</span>
                                      {CLIENT_ANSWERS.filter((a) => a !== s.status).map((a) => (
                                        <button
                                          key={a}
                                          disabled={busy}
                                          onClick={() => send(`/api/requisition-candidates/${s.id}/respond`, 'POST', { status: a })}
                                          className={cn('text-xs px-2.5 py-1 rounded-lg font-medium', ANSWER_BUTTON[a].className)}
                                        >
                                          {ANSWER_BUTTON[a].label}
                                        </button>
                                      ))}
                                    </>
                                  )}
                                  {s.status === 'client_approved' && (
                                    <Link href="/placements" className="text-xs font-medium text-orange-600">Place →</Link>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>

                        {editable && r.status === 'open' && (
                          <div className="mt-4">
                            <form
                              onSubmit={(e) => { e.preventDefault(); searchCandidates() }}
                              className="flex gap-2"
                            >
                              <input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Find a candidate by name, email or role"
                                aria-label="Find a candidate"
                                className="input max-w-sm"
                              />
                              <button type="submit" disabled={busy || search.trim().length < 2} className="btn-ghost text-sm">
                                Search
                              </button>
                              {selected.size > 0 && (
                                <button type="button" onClick={() => putForward(r.id)} disabled={busy} className="btn-primary text-xs">
                                  Put forward {selected.size}
                                </button>
                              )}
                            </form>
                            {results && (
                              <div className="space-y-1 mt-2">
                                {results.length === 0 && <p className="text-slate-400 text-sm">No candidates match.</p>}
                                {results.map((c) => (
                                  <label key={c.id} className="flex items-center gap-3 bg-white rounded-lg border border-slate-100 px-3 py-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      disabled={already.has(c.id)}
                                      checked={selected.has(c.id)}
                                      onChange={() => toggleSelect(c.id)}
                                    />
                                    <span className="text-sm font-medium text-slate-900">{c.first_name} {c.last_name}</span>
                                    <span className="text-xs text-slate-500">{c.preferred_role}</span>
                                    <span className="text-xs text-slate-400 ml-auto">
                                      {already.has(c.id) ? 'Already put forward' : c.experience_years}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {requisitions.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-12 text-center text-slate-400">No requisitions yet</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
