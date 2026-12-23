'use client'

import { useState } from 'react'
import { Loader2, Trash2 } from 'lucide-react'

interface Props {
  sessionId: string
  withdrawn: boolean
  /** Withdrawn, but an earlier attempt could not delete every recording. */
  deletionPending: boolean
  onWithdrawn: () => void
}

export default function WithdrawScreeningButton({
  sessionId,
  withdrawn,
  deletionPending,
  onWithdrawn,
}: Props) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (withdrawn && !deletionPending) {
    return (
      <p className="text-xs text-slate-500">
        Withdrawn at the candidate&apos;s request. The recordings, transcripts and scores are deleted.
      </p>
    )
  }

  async function withdraw() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/screening/voice/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ withdraw: true }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not withdraw this screening.')
      setConfirming(false)
      onWithdrawn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not withdraw this screening.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="text-xs">
      {!confirming ? (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="inline-flex items-center gap-1.5 text-red-600 hover:underline"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {deletionPending ? 'Finish deleting the recordings' : 'Withdraw and delete recordings'}
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
          <span>
            Use this when the candidate asks to withdraw. It deletes their recordings, transcripts,
            scores and your review, and cannot be undone.
          </span>
          <span className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void withdraw()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Withdraw and delete
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="btn-ghost border border-slate-200 bg-white"
            >
              Cancel
            </button>
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}
