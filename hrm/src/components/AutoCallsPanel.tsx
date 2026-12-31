'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Loader2, PhoneOff, Power } from 'lucide-react'
import { AUTO_CALL_STATUS, stopReasonLabel, type AutoCallsState } from '@/lib/calls/autoCallLabels'
import { BUILT_IN_CALLS } from '@/lib/calls/callScripts'
import { formatRelative } from '@/lib/utils'

export default function AutoCallsPanel({ state, isAdmin }: { state: AutoCallsState; isAdmin: boolean }) {
  const router = useRouter()
  const [dailyCap, setDailyCap] = useState(String(state.dailyCap))
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function save(key: string, body: { enabled?: boolean; dailyCap?: number }, done: string) {
    setBusy(key)
    setMessage(null)
    try {
      const res = await fetch('/api/outreach/auto-calls', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save the change.')
      setMessage({ ok: true, text: done })
      router.refresh()
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not save the change.' })
    } finally {
      setConfirming(false)
      setBusy(null)
    }
  }

  if (state.unavailable) {
    return <p className="card p-6 text-sm text-slate-600">{state.unavailable}</p>
  }

  const cannotStart = !state.isLiveSite
    ? 'Automatic calls can only be switched on from the live site.'
    : state.missing.length > 0
      ? `Missing settings: ${state.missing.join(', ')}.`
      : null

  return (
    <div className="space-y-4">
      <div className="card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-xl">
            <h2 className="font-semibold text-slate-900">
              Automatic calls are {state.enabled ? 'on' : 'off'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              New website applicants get one WhatsApp or SMS link. If they open it and agree, the AI calls them.
              You review every call and decide.
            </p>
            {state.enabled && state.since && (
              <p className="mt-1 text-sm text-slate-600">
                Only people who applied after {new Date(state.since).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' })} (Pakistan time) are contacted.
              </p>
            )}
          </div>
          {isAdmin && state.enabled && (
            <button
              type="button" disabled={busy !== null} className="btn-danger text-sm"
              onClick={() => void save('stop', { enabled: false }, 'Stopped. No new messages or calls will start.')}
            >
              {busy === 'stop' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneOff className="h-4 w-4" />}
              Stop automatic calls
            </button>
          )}
          {isAdmin && !state.enabled && !confirming && (
            <button
              type="button" disabled={busy !== null || cannotStart !== null} className="btn-primary text-sm disabled:opacity-50"
              onClick={() => setConfirming(true)}
            >
              <Power className="h-4 w-4" /> Switch on
            </button>
          )}
        </div>

        {isAdmin && !state.enabled && cannotStart && (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 break-words">{cannotStart}</p>
        )}
        {confirming && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-3 text-sm">
            <span className="text-slate-800">
              Real messages and calls will go to everyone who applies from now on. Switch on?
            </span>
            <button
              type="button" disabled={busy !== null} className="btn-primary text-xs"
              onClick={() => void save('start', { enabled: true }, 'Automatic calls are on.')}
            >
              {busy === 'start' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Yes, switch on
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="btn-ghost text-xs">No</button>
          </div>
        )}

        <form
          className="flex flex-wrap items-end gap-2 border-t border-slate-100 pt-4"
          onSubmit={(e) => {
            e.preventDefault()
            void save('cap', { dailyCap: dailyCap.trim() === '' ? NaN : Number(dailyCap) }, 'Daily limit saved.')
          }}
        >
          <div>
            <label className="label" htmlFor="auto-call-cap">Automatic calls per day (0 to 100)</label>
            <input
              id="auto-call-cap" type="number" min={0} max={100} step={1} required disabled={!isAdmin}
              value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} className="input w-32"
            />
          </div>
          {isAdmin ? (
            <button type="submit" disabled={busy !== null} className="btn-ghost border border-slate-200 text-sm">
              {busy === 'cap' && <Loader2 className="h-4 w-4 animate-spin" />} Save limit
            </button>
          ) : (
            <p className="text-sm text-slate-500">Only an admin can change these settings.</p>
          )}
        </form>
        {message && (
          <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'text-sm text-emerald-700' : 'text-sm text-red-700'}>
            {message.text}
          </p>
        )}
      </div>

      <div className="card p-6">
        <h2 className="font-semibold text-slate-900">Latest applicants</h2>
        {state.requests.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nobody has been sent a link yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {state.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <div>
                  <Link href={`/candidates/${r.candidate_id}`} className="font-medium text-brand-600 hover:underline">
                    {r.candidates ? `${r.candidates.first_name} ${r.candidates.last_name}` : 'Candidate'}
                  </Link>
                  <p className="text-slate-700">
                    {AUTO_CALL_STATUS[r.status]}
                    {r.status === 'stopped' && r.stop_reason ? `: ${stopReasonLabel(r.stop_reason)}` : ''}
                    {r.role_track ? ` · ${BUILT_IN_CALLS.find((b) => b.id === r.role_track)?.en ?? r.script_label ?? 'Job script'}` : ''}
                    {r.attempts > 0 ? ` · ${r.attempts} ${r.attempts === 1 ? 'call' : 'calls'}` : ''}
                  </p>
                </div>
                <p className="text-xs text-slate-500">
                  Link {formatRelative(r.created_at)} · updated {formatRelative(r.updated_at)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
