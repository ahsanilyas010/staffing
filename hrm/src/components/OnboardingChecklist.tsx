'use client'

import { useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { ExternalLink, Loader2 } from 'lucide-react'
import type { LinkedItem } from '@/lib/offers/offerServer'
import { itemHint, itemKind } from '@/lib/offers/onboardingItems'
import { cn } from '@/lib/utils'

const MAX_BYTES = 4 * 1024 * 1024

const STATUS: Record<LinkedItem['status'], { label: string; className: string }> = {
  pending: { label: 'To do', className: 'bg-slate-100 text-slate-700' },
  submitted: { label: 'Sent, HR will check it', className: 'bg-amber-50 text-amber-800' },
  approved: { label: 'Approved', className: 'bg-emerald-50 text-emerald-800' },
  returned: { label: 'Please send again', className: 'bg-red-50 text-red-800' },
}

export default function OnboardingChecklist({ token, items, letterSha256 }: { token: string; items: LinkedItem[]; letterSha256: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; text: string } | null>(null)
  // Sent items stay closed until the candidate chooses to replace one.
  const [replacing, setReplacing] = useState<string | null>(null)

  const base = `/api/onboard/${encodeURIComponent(token)}`
  const allSent = items.every((i) => !i.required || i.status === 'submitted' || i.status === 'approved')

  async function submit(key: string, init: RequestInit) {
    setBusy(key)
    setError(null)
    try {
      const res = await fetch(`${base}/upload`, { method: 'POST', ...init })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error ?? 'That did not go through. Please try again.')
      setReplacing(null)
      router.refresh()
    } catch (err) {
      const text = err instanceof TypeError ? 'Please check your connection and try again.' : (err as Error).message
      setError({ key, text })
    } finally {
      setBusy(null)
    }
  }

  function sendJson(key: string, body: Record<string, unknown>) {
    return submit(key, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_key: key, ...body }) })
  }

  function sendFile(key: string, file: File) {
    if (file.size > MAX_BYTES) {
      setError({ key, text: 'The file is larger than 4 MB. Please choose a smaller one.' })
      return
    }
    const form = new FormData()
    form.append('item_key', key)
    form.append('file', file)
    void submit(key, { body: form })
  }

  function control(item: LinkedItem): ReactNode {
    const key = item.item_key
    switch (itemKind(key)) {
      case 'signature':
        return (
          <div className="space-y-3">
            <a href={`${base}/contract`} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-slate-300">
              Read the offer letter (PDF) <ExternalLink className="h-4 w-4" />
            </a>
            <SignaturePad disabled={busy !== null} onSign={(dataUrl) => void sendJson(key, { signature_data_url: dataUrl, pdf_sha256: letterSha256 })} />
          </div>
        )
      case 'acknowledge':
        return (
          <button type="button" disabled={busy !== null} onClick={() => void sendJson(key, { acknowledged: true })} className="btn-primary">
            I have read the company policies and I will follow them
          </button>
        )
      case 'contact':
        return <ContactForm disabled={busy !== null} onSend={(contact) => void sendJson(key, { contact })} />
      case 'document':
        return (
          <input
            type="file"
            aria-label={item.label}
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            disabled={busy !== null}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) sendFile(key, file)
            }}
            className="block w-full text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-medium file:text-brand-700"
          />
        )
    }
  }

  return (
    <div className="mt-6 space-y-4">
      {allSent ? (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">
          Thank you, we have everything. HR will check it and contact you.
        </p>
      ) : (
        <p className="text-sm text-slate-600">Files can be PDF, JPG or PNG, up to 4 MB each.</p>
      )}

      <ul className="space-y-3">
        {items.map((item) => {
          const key = item.item_key
          const open = item.status === 'pending' || item.status === 'returned' || replacing === key
          return (
            <li key={key} className="rounded-xl border border-slate-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium text-slate-900">
                  {item.label} {!item.required && <span className="text-sm font-normal text-slate-600">(optional)</span>}
                </h2>
                <span className={cn('badge', STATUS[item.status].className)}>{STATUS[item.status].label}</span>
              </div>
              {item.status === 'returned' && <p className="text-sm text-red-800">HR wrote: {item.return_reason}</p>}
              {open && <p className="text-sm text-slate-600">{itemHint(key)}</p>}
              {open && control(item)}
              {item.status === 'submitted' && (
                <button type="button" disabled={busy !== null} onClick={() => setReplacing(open ? null : key)} className="text-sm text-brand-700 underline">
                  {open ? 'Keep what I sent' : 'Replace'}
                </button>
              )}
              {busy === key && <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="h-4 w-4 animate-spin" /> Sending</p>}
              {error?.key === key && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error.text}</p>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function ContactForm({ disabled, onSend }: { disabled: boolean; onSend: (contact: Record<string, unknown>) => void }) {
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSend(Object.fromEntries(new FormData(event.currentTarget)))
  }
  return (
    <form onSubmit={send} className="space-y-3">
      <label className="block"><span className="label">Name</span><input name="name" required minLength={2} maxLength={120} className="input" /></label>
      <label className="block"><span className="label">Relationship, such as father or sister</span><input name="relationship" required minLength={2} maxLength={120} className="input" /></label>
      <label className="block"><span className="label">Phone number</span><input name="phone" type="tel" required maxLength={30} className="input" /></label>
      <button type="submit" disabled={disabled} className="btn-primary">Save contact</button>
    </form>
  )
}

function SignaturePad({ disabled, onSign }: { disabled: boolean; onSign: (dataUrl: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const [hasDrawn, setHasDrawn] = useState(false)
  const [agreed, setAgreed] = useState(false)

  // The canvas is stretched to the width of the page, so scale the finger's place.
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = e.currentTarget
    const rect = canvas.getBoundingClientRect()
    return { x: ((e.clientX - rect.left) * canvas.width) / rect.width, y: ((e.clientY - rect.top) * canvas.height) / rect.height }
  }

  function start(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    const { x, y } = point(e)
    const ctx = e.currentTarget.getContext('2d')!
    ctx.beginPath()
    ctx.moveTo(x, y)
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    const { x, y } = point(e)
    const ctx = e.currentTarget.getContext('2d')!
    ctx.lineTo(x, y)
    ctx.strokeStyle = '#1e293b'
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.stroke()
    setHasDrawn(true)
  }

  function clear() {
    const canvas = canvasRef.current!
    canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height)
    setHasDrawn(false)
  }

  return (
    <div className="space-y-3">
      <canvas
        ref={canvasRef}
        width={640}
        height={240}
        aria-label="Sign here with your finger or mouse"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={() => { drawing.current = false }}
        onPointerCancel={() => { drawing.current = false }}
        className="w-full touch-none rounded-lg border border-slate-300 bg-white"
      />
      <label className="flex cursor-pointer items-start gap-3 text-sm text-slate-800">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0" />
        <span>I have read the offer letter above, and this is my signature under it.</span>
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={disabled || !hasDrawn || !agreed} onClick={() => onSign(canvasRef.current!.toDataURL('image/png'))} className="btn-primary">Sign</button>
        <button type="button" disabled={disabled} onClick={clear} className="btn-ghost">Clear</button>
      </div>
    </div>
  )
}
