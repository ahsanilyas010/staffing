'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Ban, Loader2 } from 'lucide-react'
import type { OptOutCheckResult, OptOutRecord, OptOutSource } from '@/lib/outreach/optOut'
import { formatDate } from '@/lib/utils'

const SOURCE_LABELS: Record<OptOutSource, string> = {
  opt_out_link: 'The candidate opted out with the link in a message',
  candidate_stop: 'The candidate replied STOP',
  hr_manual: 'Marked by HR',
  bounce: 'Messages to this candidate bounced',
}

interface Props {
  candidateId: string
  optOut: OptOutCheckResult
  canWrite: boolean
  isAdmin: boolean
}

function describe(record: OptOutRecord): string {
  const scope = record.channel === 'all' ? '' : ` (${record.channel} only)`
  return `${SOURCE_LABELS[record.source]}${scope} on ${formatDate(record.createdAt)}.`
}

export default function DoNotContactPanel({ candidateId, optOut, canWrite, isAdmin }: Props) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const marked = optOut.records.length > 0
  const own = optOut.records.filter((r) => r.candidateId === candidateId)
  const otherRecordIds = Array.from(
    new Set(optOut.records.map((r) => r.candidateId).filter((id) => id !== candidateId))
  )
  const candidateMade = own.some((r) => r.source === 'opt_out_link' || r.source === 'candidate_stop')

  if (optOut.optedOut && !marked) {
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        Could not check whether this person opted out. Reload the page before you contact them.
      </p>
    )
  }

  async function submit(method: 'POST' | 'DELETE') {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/outreach/opt-out', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId, reason: reason.trim() || undefined }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save this change.')
      setEditing(false)
      setReason('')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this change.')
    } finally {
      setBusy(false)
    }
  }

  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit(marked ? 'DELETE' : 'POST')
      }}
      className="mt-3 flex flex-wrap items-center gap-2"
    >
      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={300}
        required={candidateMade}
        minLength={candidateMade ? 5 : undefined}
        aria-label="Reason"
        placeholder={
          candidateMade ? 'How did they agree to be contacted again?' : 'Reason (optional)'
        }
        className="input max-w-sm flex-1 text-sm"
      />
      <button
        type="submit"
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
      >
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {marked ? 'Allow contact again' : 'Mark Do Not Contact'}
      </button>
      <button
        type="button"
        onClick={() => {
          setEditing(false)
          setError(null)
        }}
        disabled={busy}
        className="btn-ghost text-xs"
      >
        Cancel
      </button>
      {error && (
        <p role="alert" className="w-full text-xs text-red-600">
          {error}
        </p>
      )}
    </form>
  )

  if (!marked) {
    if (!canWrite) return null
    return editing ? (
      <div className="card p-4">
        <p className="text-sm text-slate-700">
          The app will stop all messages and invites to this person. You can undo this later.
        </p>
        {form}
      </div>
    ) : (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="btn-ghost border border-slate-200 text-xs text-slate-600"
      >
        <Ban className="h-3.5 w-3.5" /> Do Not Contact
      </button>
    )
  }

  return (
    <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
      <p className="flex items-center gap-2 font-semibold">
        <Ban className="h-4 w-4" />
        {optOut.optedOut ? 'Do Not Contact' : 'Some messages are blocked'}
      </p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {optOut.records.map((r) => (
          <li key={`${r.candidateId}-${r.channel}`}>
            {describe(r)} {r.reason && r.source === 'hr_manual' ? `Reason: ${r.reason}` : ''}
          </li>
        ))}
      </ul>
      {otherRecordIds.length > 0 && (
        <p className="mt-1 text-xs">
          This is saved on another record with the same phone or email:{' '}
          {otherRecordIds.map((id, i) => (
            <Link key={id} href={`/candidates/${id}`} className="mr-2 underline">
              open record{otherRecordIds.length > 1 ? ` ${i + 1}` : ''}
            </Link>
          ))}
        </p>
      )}
      {own.length > 0 &&
        canWrite &&
        (candidateMade && !isAdmin ? (
          <p className="mt-2 text-xs">Only an admin can undo this, because the candidate asked for it.</p>
        ) : editing ? (
          form
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="mt-2 text-xs font-medium underline"
          >
            Undo
          </button>
        ))}
    </div>
  )
}
