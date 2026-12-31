'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function DeleteDocumentsButton({ offerId, name }: { offerId: string; name: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function remove() {
    if (!window.confirm(`Delete the offer letter and all onboarding documents of ${name}? This cannot be undone.`)) return
    setBusy(true)
    setMessage(null)
    const res = await fetch(`/api/offers/${offerId}/documents`, { method: 'DELETE' }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(false)
    if (!res?.ok) {
      setMessage(json?.error ?? 'That did not work. Please try again.')
      return
    }
    if (!json?.filesDeleted) {
      window.alert('Nobody can open the documents any more, but some files are still in storage. The daily clean-up tries again.')
    }
    router.refresh()
  }

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void remove()} className="btn-ghost text-xs text-red-700 whitespace-nowrap">
        {busy ? 'Deleting' : 'Delete documents'}
      </button>
      {message && <p role="alert" className="text-xs text-red-800">{message}</p>}
    </>
  )
}
