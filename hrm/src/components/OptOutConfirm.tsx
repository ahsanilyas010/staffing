'use client'

import { useState } from 'react'
import { CheckCircle2, Loader2, ShieldOff } from 'lucide-react'

export default function OptOutConfirm({ token }: { token: string }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirmOptOut() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/opt-out/${encodeURIComponent(token)}`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error ?? 'Could not complete your request.')
      }
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div className="text-center space-y-3" role="status" aria-live="polite">
        <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
        <h1 className="text-xl font-bold text-slate-900">You have been opted out</h1>
        <p className="text-sm text-slate-600">
          We will no longer contact you by WhatsApp, SMS, email, or phone regarding job openings.
        </p>
        <p className="text-sm text-slate-600 pt-2 border-t border-slate-100" dir="rtl">
          آپ کو پیغامات کی فہرست سے ہٹا دیا گیا ہے۔ اب آپ کو مزید پیغامات نہیں بھیجے جائیں گے۔
        </p>
      </div>
    )
  }

  return (
    <div className="text-center space-y-5">
      <ShieldOff className="h-10 w-10 text-slate-500 mx-auto" />
      <div className="space-y-1.5">
        <h1 className="text-xl font-bold text-slate-900">Stop Recruitment Messages</h1>
        <p className="text-sm text-slate-600">
          Click below to opt out of all future WhatsApp, SMS, email, and call outreach from Assorted Staffing.
        </p>
        <p className="text-sm text-slate-500 pt-1" dir="rtl">
          Assorted Staffing کی جانب سے مزید پیغامات بند کرنے کے لیے نیچے بٹن دبائیں۔
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 rounded-lg p-3">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={confirmOptOut}
        disabled={busy}
        className="btn-danger w-full justify-center py-3 text-base"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        Confirm Opt-Out / پیغامات بند کریں
      </button>
    </div>
  )
}
