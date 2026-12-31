'use client'

import { useState, type ReactNode } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { postJson } from '@/lib/offers/postJson'

type Answer = 'accepted' | 'declined'

export default function OfferResponse({ token, children }: { token: string; children: ReactNode }) {
  const [agreed, setAgreed] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)

  async function respond(choice: Answer) {
    setBusy(true)
    setError(null)
    const result = await postJson(`/api/offer/${encodeURIComponent(token)}/respond`, choice === 'accepted' ? { answer: choice, agreed } : { answer: choice })
    setBusy(false)
    if (result.error !== null) setError(result.error)
    else setAnswer(choice)
  }

  if (answer) {
    return (
      <div role="status" className="mt-6 space-y-2 text-slate-800">
        <p className="font-semibold">{answer === 'accepted' ? 'Thank you. You have accepted the offer.' : 'You have declined the offer.'}</p>
        <p>
          {answer === 'accepted'
            ? 'We will send you a second private link for your joining documents. If you do not get it within one working day, please contact HR.'
            : 'Thank you for telling us. You do not need to do anything else.'}
        </p>
      </div>
    )
  }

  return (
    <div className="mt-6 space-y-5">
      {children}

      <a href={`/api/offer/${encodeURIComponent(token)}/pdf`} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-slate-300 w-full justify-center py-3">
        Read the full offer letter (PDF) <ExternalLink className="h-4 w-4" />
      </a>

      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}

      {declining ? (
        <div className="space-y-3">
          <p className="text-slate-800">Do you want to decline this offer? You cannot change this answer later.</p>
          <div className="flex gap-3">
            <button type="button" disabled={busy} onClick={() => void respond('declined')} className="btn-danger flex-1 justify-center py-3">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Yes, decline
            </button>
            <button type="button" disabled={busy} onClick={() => setDeclining(false)} className="btn-ghost border border-slate-300 flex-1 justify-center py-3">Go back</button>
          </div>
        </div>
      ) : (
        <>
          <label className="flex cursor-pointer items-start gap-3 text-slate-800">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
            <span>I have read the offer letter and I accept this offer.</span>
          </label>
          <button type="button" disabled={!agreed || busy} onClick={() => void respond('accepted')} className="btn-primary w-full justify-center py-3 text-base">
            {busy && <Loader2 className="h-5 w-5 animate-spin" />} Accept offer
          </button>
          <button type="button" disabled={busy} onClick={() => setDeclining(true)} className="btn-ghost w-full justify-center py-3">Decline offer</button>
        </>
      )}
    </div>
  )
}
