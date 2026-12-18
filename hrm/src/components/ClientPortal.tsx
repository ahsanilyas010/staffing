'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { CLIENT_ANSWERS, type ClientAnswer, type ClientOverview, type SubmissionStatus } from '@/lib/clients'

// The same statuses the HR screens use, worded for the client reading them.
const STATUS_LABEL: Record<SubmissionStatus, { label: string; className: string }> = {
  submitted:           { label: 'Waiting for your answer', className: 'bg-amber-50 text-amber-700' },
  client_approved:     { label: 'You approved',            className: 'bg-emerald-50 text-emerald-700' },
  interview_requested: { label: 'Interview requested',     className: 'bg-indigo-50 text-indigo-700' },
  client_rejected:     { label: 'You passed',              className: 'bg-slate-100 text-slate-600' },
  placed:              { label: 'Placed with you',         className: 'bg-blue-50 text-blue-700' },
}

const ANSWER_BUTTON: Record<ClientAnswer, { label: string; className: string }> = {
  client_approved:     { label: 'Approve',           className: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' },
  interview_requested: { label: 'Request interview', className: 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100' },
  client_rejected:     { label: 'Pass',              className: 'bg-slate-100 text-slate-600 hover:bg-slate-200' },
}

const REQUEST_STATUS: Record<string, string> = {
  open: 'Open',
  on_hold: 'On hold',
  filled: 'Filled',
  cancelled: 'Cancelled',
}

export default function ClientPortal({ overview }: { overview: ClientOverview }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function respond(submissionId: string, status: ClientAnswer) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/client/submissions/${submissionId}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setError(data?.error ?? `Your answer was not saved (${res.status}). Please try again.`)
        return
      }
      router.refresh()
    } catch {
      setError('Could not reach the server. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    await createClient().auth.signOut()
    router.push('/client/login')
    router.refresh()
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
        <div>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Assorted Staffing · Client Portal</p>
          <h1 className="text-lg font-bold text-slate-900">{overview.client.name}</h1>
        </div>
        <button onClick={signOut} className="text-sm text-slate-500 hover:text-slate-900">Sign out</button>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-8 space-y-8">
        {error && (
          <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
        )}

        <section>
          <h2 className="text-sm font-semibold text-slate-700 mb-3">Your requests</h2>
          {overview.requisitions.length === 0 && (
            <p className="bg-white rounded-xl border border-slate-200 px-4 py-6 text-slate-400 text-sm">
              Nothing here yet. Your Assorted contact will add your request.
            </p>
          )}
          <div className="space-y-4">
            {overview.requisitions.map((r) => (
              <div key={r.id} className="bg-white rounded-xl border border-slate-200">
                <div className="px-4 py-3 flex items-center justify-between gap-3 border-b border-slate-100">
                  <span className="font-medium text-slate-900 text-sm">{r.title}</span>
                  <span className="text-xs text-slate-500 whitespace-nowrap">
                    {r.placed} of {r.headcount} placed · {REQUEST_STATUS[r.status] ?? r.status}
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {r.candidates.length === 0 && (
                    <p className="px-4 py-4 text-slate-400 text-sm">No candidates put forward yet.</p>
                  )}
                  {r.candidates.map((c) => {
                    const label = STATUS_LABEL[c.status] ?? STATUS_LABEL.submitted
                    return (
                      <div key={c.id} className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                        <div>
                          <p className="font-medium text-slate-900 text-sm">{c.name}</p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {[c.role, c.experience, c.country].filter(Boolean).join(' · ')}
                          </p>
                          {c.skills.length > 0 && (
                            <p className="text-xs text-slate-400 mt-1">{c.skills.join(', ')}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={cn('text-xs px-2 py-1 rounded-full font-medium', label.className)}>{label.label}</span>
                          {c.status !== 'placed' && CLIENT_ANSWERS.filter((a) => a !== c.status).map((a) => (
                            <button
                              key={a}
                              disabled={busy}
                              onClick={() => respond(c.id, a)}
                              className={cn('text-xs px-3 py-1.5 rounded-lg font-medium disabled:opacity-50', ANSWER_BUTTON[a].className)}
                            >
                              {ANSWER_BUTTON[a].label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-semibold text-slate-700 mb-3">People placed with you</h2>
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {overview.placements.map((p) => (
              <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3 text-sm flex-wrap">
                <div>
                  <span className="font-medium text-slate-900">{p.name}</span>
                  <span className="text-slate-500 ml-2">{p.title}</span>
                </div>
                <span className="text-slate-500 text-xs">
                  {p.status === 'active' ? `Since ${p.start_date}` : `${p.start_date} to ${p.end_date ?? '—'} · ended`}
                </span>
              </div>
            ))}
            {overview.placements.length === 0 && (
              <p className="px-4 py-6 text-slate-400 text-sm">Nobody placed yet.</p>
            )}
          </div>
        </section>
      </main>
    </div>
  )
}
