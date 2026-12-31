'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Loader2, PhoneCall } from 'lucide-react'
import type { PhoneCallRow, PhoneCallStatus } from '@/lib/calls/phoneCalls'
import type { BpoRoleId } from '@/lib/screening/voiceRubrics'
import { formatRelative } from '@/lib/utils'

const STATUS_LABEL: Record<PhoneCallStatus, string> = {
  calling: 'Calling now, or waiting for the result',
  saving: 'Saving the recording',
  completed: 'Done',
  no_answer: 'Not reached',
  declined: 'Did not want to continue. The recording was deleted.',
  failed: 'Failed',
}

export default function PhoneCallPanel({
  candidateId,
  applicationId,
  phone,
  calls,
  notReady,
}: {
  candidateId: string
  applicationId: string | null
  phone: string | null
  calls: PhoneCallRow[]
  /** Why calls are switched off, or null when they work. */
  notReady: string | null
}) {
  const router = useRouter()
  const [roleTrack, setRoleTrack] = useState<BpoRoleId>('bpo_sales')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = calls.some((c) => c.status === 'calling' || c.status === 'saving')

  async function post(key: string, url: string, body?: unknown) {
    setBusy(key)
    setError(null)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'That did not work.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      // Also after an error: a call that could not be confirmed is on the list.
      router.refresh()
      setConfirming(false)
      setBusy(null)
    }
  }

  return (
    <div className="card p-5 space-y-3">
      <div>
        <h2 className="font-semibold text-slate-900">AI phone call</h2>
        <p className="text-sm text-slate-500">
          An AI assistant calls, asks a few questions in English for about 4 minutes, and records the call.
          The score appears under <Link href="/screening/voice" className="text-brand-600 hover:underline">Voice Screening</Link>. You decide.
        </p>
      </div>

      {notReady ? (
        <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">{notReady}</p>
      ) : confirming ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-700">Call {phone} now?</span>
          <button
            type="button" disabled={busy !== null} className="btn-primary text-xs"
            onClick={() => void post('start', '/api/calls', { candidateId, applicationId, roleTrack })}
          >
            {busy === 'start' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Yes, call
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="btn-ghost text-xs">No</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Role for the call" value={roleTrack} className="input w-auto text-sm"
            onChange={(e) => setRoleTrack(e.target.value as BpoRoleId)}
          >
            <option value="bpo_sales">Sales</option>
            <option value="bpo_support">Customer support</option>
          </select>
          <button type="button" disabled={running} onClick={() => setConfirming(true)} className="btn-primary text-xs">
            <PhoneCall className="h-3.5 w-3.5" /> Call with AI
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      {calls.length > 0 && (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {calls.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                <p className="text-slate-800">
                  {STATUS_LABEL[c.status]}
                  {c.status === 'completed' && c.duration_seconds !== null && `, ${Math.ceil(c.duration_seconds / 60)} min`}
                  {c.trigger_source === 'auto' && <span className="badge ml-2 bg-sky-50 text-sky-800">Automatic</span>}
                </p>
                <p className="text-xs text-slate-500">
                  {formatRelative(c.created_at)}{c.error_text ? ` · ${c.error_text}` : ''}
                </p>
              </div>
              {(c.status === 'calling' || c.status === 'saving') && !notReady && (
                <button
                  type="button" disabled={busy !== null} className="btn-ghost border border-slate-200 text-xs"
                  onClick={() => void post(c.id, `/api/calls/${c.id}/sync`)}
                >
                  {busy === c.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Check result
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
