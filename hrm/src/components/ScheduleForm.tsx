'use client'

import { useCallback, useEffect, useState } from 'react'
import { CalendarCheck, Loader2 } from 'lucide-react'
import {
  describePlace,
  formatInterviewTime,
  INTERVIEW_MODE_LABEL,
  type InterviewMode,
} from '@/lib/interviews/slots'

interface Slot {
  id: string
  starts_at: string
  mode: InterviewMode
  location: string | null
}

interface View {
  state: 'choose' | 'booked' | 'expired' | 'cancelled' | 'closed'
  interview: Slot | null
  canChange: boolean
  slots: Slot[]
}

const CLOSED_TEXT: Partial<Record<View['state'], { en: string; ur: string }>> = {
  expired: {
    en: 'This link has expired. Please ask HR for a new one.',
    ur: 'اس لنک کی مدت ختم ہو چکی ہے۔ براہِ کرم ایچ آر سے نیا لنک مانگیں۔',
  },
  cancelled: {
    en: 'Your interview is cancelled. Please contact HR if you want a new time.',
    ur: 'آپ کا انٹرویو منسوخ ہو گیا ہے۔ نیا وقت چاہیے تو ایچ آر سے رابطہ کریں۔',
  },
  closed: {
    en: 'This interview link is closed. Please contact HR if you need help.',
    ur: 'یہ لنک بند ہو چکا ہے۔ مدد کے لیے ایچ آر سے رابطہ کریں۔',
  },
}

function dayOf(iso: string): string {
  return formatInterviewTime(iso).split(', ')[0]
}

function timeOf(iso: string): string {
  return formatInterviewTime(iso).split(', ')[1]
}

export default function ScheduleForm({ token }: { token: string }) {
  const [view, setView] = useState<View | null>(null)
  const [changing, setChanging] = useState(false)
  const [picked, setPicked] = useState<Slot | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/schedule/${token}`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? 'Could not load this page. Please try again.')
    setView(json as View)
  }, [token])

  useEffect(() => {
    load().catch((err: Error) => setError(err.message))
  }, [load])

  async function send(body: { action: 'book'; slotId: string } | { action: 'cancel' }) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/schedule/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'That did not work. Please try again.')
      setView(json as View)
      setChanging(false)
      setConfirmCancel(false)
    } catch (err) {
      setError((err as Error).message)
      // The list is out of date if someone else took the time.
      await load().catch(() => undefined)
    } finally {
      setPicked(null)
      setBusy(false)
    }
  }

  async function startChanging() {
    setError(null)
    // After booking, the page holds no list of times yet.
    await load().catch((err: Error) => setError(err.message))
    setChanging(true)
  }

  const errorBox = error && (
    <p role="alert" className="text-sm text-red-700 bg-red-50 rounded-lg p-3">{error}</p>
  )

  if (!view) {
    return errorBox || (
      <p className="flex items-center gap-2 text-slate-500 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </p>
    )
  }

  const closed = CLOSED_TEXT[view.state]
  if (closed) {
    return (
      <div className="space-y-2">
        <p className="text-slate-700">{closed.en}</p>
        <p dir="rtl" lang="ur" className="text-slate-600">{closed.ur}</p>
      </div>
    )
  }

  if (view.state === 'booked' && view.interview && !changing) {
    return (
      <div className="space-y-5">
        {errorBox}
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-5 text-center">
          <CalendarCheck className="h-8 w-8 text-emerald-600 mx-auto" />
          <p className="mt-2 font-semibold text-emerald-900">Your interview is booked</p>
          <p dir="rtl" lang="ur" className="text-emerald-800 text-sm">آپ کا انٹرویو طے ہو گیا ہے</p>
          <p className="mt-3 text-xl font-bold text-slate-900">{formatInterviewTime(view.interview.starts_at)}</p>
          <p className="text-xs text-slate-500">Pakistan time</p>
          <p className="mt-3 text-sm text-slate-700 break-words">
            {describePlace(view.interview.mode, view.interview.location)}
          </p>
        </div>
        {!view.canChange ? (
          <p className="text-xs text-slate-500">Less than 2 hours left. To change the time, please contact HR.</p>
        ) : confirmCancel ? (
          <div className="rounded-lg border border-red-200 p-4 space-y-3">
            <p className="text-sm text-slate-700">Cancel this interview? You will need a new link from HR to book again.</p>
            <div className="flex gap-2">
              <button
                type="button" disabled={busy} onClick={() => void send({ action: 'cancel' })}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                Yes, cancel it
              </button>
              <button type="button" onClick={() => setConfirmCancel(false)} className="btn-ghost text-sm">Keep it</button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2 justify-center">
            <button type="button" onClick={() => void startChanging()} className="btn-ghost border border-slate-200 text-sm">
              Change time
            </button>
            <button type="button" onClick={() => setConfirmCancel(true)} className="btn-ghost text-sm text-red-700">
              Cancel interview
            </button>
          </div>
        )}
      </div>
    )
  }

  const days = new Map<string, Slot[]>()
  for (const slot of view.slots) {
    const day = dayOf(slot.starts_at)
    days.set(day, [...(days.get(day) ?? []), slot])
  }

  return (
    <div className="space-y-5">
      {errorBox}
      {changing && view.interview && (
        <p className="text-sm text-slate-600">
          Now booked: {formatInterviewTime(view.interview.starts_at)}.{' '}
          <button type="button" onClick={() => setChanging(false)} className="text-brand-600 underline">Keep this time</button>
        </p>
      )}
      {view.slots.length === 0 && (
        <p className="text-slate-600 text-sm">There are no free times right now. Please contact HR.</p>
      )}
      {Array.from(days, ([day, slots]) => (
        <div key={day}>
          <h2 className="text-sm font-semibold text-slate-700 mb-2">{day}</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {slots.map((slot) => (
              <button
                key={slot.id} type="button" disabled={busy || slot.id === view.interview?.id}
                aria-pressed={picked?.id === slot.id} onClick={() => setPicked(slot)}
                className={`rounded-lg border px-2 py-2.5 text-sm transition disabled:opacity-40 ${
                  picked?.id === slot.id
                    ? 'border-brand-600 bg-brand-50 text-brand-700 font-semibold'
                    : 'border-slate-200 hover:border-brand-400'
                }`}
              >
                {timeOf(slot.starts_at)}
                <span className="block text-[11px] font-normal text-slate-500">{INTERVIEW_MODE_LABEL[slot.mode]}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {picked && (
        <div className="sticky bottom-0 bg-white border-t border-slate-200 pt-4 space-y-2">
          <p className="text-sm text-slate-700">
            <strong>{formatInterviewTime(picked.starts_at)}</strong> · {INTERVIEW_MODE_LABEL[picked.mode]}
            {picked.mode === 'in_person' && picked.location ? ` · ${picked.location}` : ''}
          </p>
          <button
            type="button" disabled={busy} onClick={() => void send({ action: 'book', slotId: picked.id })}
            className="btn-primary w-full justify-center"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Book this time
          </button>
        </div>
      )}
    </div>
  )
}
