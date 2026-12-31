'use client'

import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { LinkDelivery as Delivery } from '@/lib/offers/offerServer'

/** What happened to a private link that was just made, and the link itself, once. */
export default function LinkDelivery({ delivery }: { delivery: Delivery }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    await navigator.clipboard.writeText(delivery.link).then(() => setCopied(true), () => undefined)
  }

  return (
    <div role="status" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <p className={delivery.sent && delivery.channel !== 'manual' ? 'text-emerald-800' : 'text-amber-800'}>
        {!delivery.sent
          ? `The link is ready but was not sent (${delivery.error ?? 'no channel worked'}).`
          : delivery.channel === 'manual'
            ? 'The link is ready, but no message went out. Send it to the candidate yourself.'
            : `Link sent by ${delivery.channel}.`}
      </p>
      {delivery.quietHoursWarning && <p className="text-xs text-amber-800">{delivery.quietHoursWarning}</p>}
      <div className="flex gap-2">
        <input readOnly value={delivery.link} aria-label="Private link" onFocus={(e) => e.currentTarget.select()} className="input text-xs font-mono" />
        <button type="button" onClick={() => void copy()} className="btn-ghost border border-slate-200 bg-white text-xs shrink-0">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="text-xs text-slate-600">This link is shown only once. It is for the candidate only.</p>
    </div>
  )
}
