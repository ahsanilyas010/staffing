'use client'

import { useState } from 'react'
import { CalendarClock, Check, Copy, Loader2 } from 'lucide-react'

interface InviteResponse {
  link: string
  sent: boolean
  channel: string | null
  error: string | null
  quietHoursWarning: string | null
}

export default function InterviewInviteButton({
  candidateId,
  applicationId,
  onSent,
}: {
  candidateId: string
  applicationId: string | null
  onSent?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<InviteResponse | null>(null)
  const [copied, setCopied] = useState(false)

  async function invite() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/interviews/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId, applicationId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not send the invitation.')
      setResult(json as InviteResponse)
      onSent?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!result) return
    await navigator.clipboard.writeText(result.link).then(() => setCopied(true), () => undefined)
  }

  if (result) {
    return (
      <div className="space-y-2 text-sm">
        <p className={result.sent ? 'text-emerald-700' : 'text-amber-800'}>
          {!result.sent
            ? `The invitation is ready but was not sent (${result.error ?? 'no channel worked'}). Send this link yourself.`
            : result.channel === 'manual'
              ? 'The invitation is ready. Sending it is now a task on the Outreach page.'
              : `Invitation sent by ${result.channel}.`}
        </p>
        {result.quietHoursWarning && <p className="text-xs text-amber-800">{result.quietHoursWarning}</p>}
        <div className="flex gap-2">
          <input readOnly value={result.link} aria-label="Interview link" onFocus={(e) => e.currentTarget.select()} className="input text-xs font-mono" />
          <button type="button" onClick={() => void copy()} className="btn-ghost border border-slate-200 text-xs shrink-0">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="text-xs text-slate-500">This link is shown only once.</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <button type="button" onClick={() => void invite()} disabled={busy} className="btn-primary text-xs">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
        Invite to choose a time
      </button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  )
}
