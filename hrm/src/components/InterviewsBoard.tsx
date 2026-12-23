'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { CalendarPlus, Loader2, Trash2 } from 'lucide-react'
import {
  describePlace,
  formatInterviewTime,
  INTERVIEW_MODE_LABEL,
  INTERVIEW_MODES,
  type BookingStatus,
  type InterviewMode,
} from '@/lib/interviews/slots'
import { cn } from '@/lib/utils'

export interface BoardBooking {
  id: string
  candidateId: string
  candidateName: string
  status: BookingStatus
  createdAt: string
  expiresAt: string
  startsAt: string | null
  mode: InterviewMode | null
  location: string | null
}

export interface BoardSlot {
  id: string
  startsAt: string
  mode: InterviewMode
  location: string | null
  capacity: number
  taken: number
}

const WEEKDAYS = [
  { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' }, { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }, { value: 0, label: 'Sun' },
]

type Section = 'upcoming' | 'result' | 'waiting' | 'past'

function sectionOf(b: BoardBooking, nowMs: number): Section {
  if (b.status === 'invited') return 'waiting'
  if (b.status !== 'booked') return 'past'
  return b.startsAt && Date.parse(b.startsAt) > nowMs ? 'upcoming' : 'result'
}

const SECTIONS: { key: Section; title: string; empty: string | null }[] = [
  { key: 'result', title: 'Needs a result', empty: null },
  { key: 'upcoming', title: 'Upcoming', empty: 'No interviews booked yet.' },
  { key: 'waiting', title: 'Invited, no time chosen yet', empty: null },
  { key: 'past', title: 'Last 30 days', empty: null },
]

const PAST_LABEL: Partial<Record<BookingStatus, string>> = {
  completed: 'Done', no_show: 'Did not come', cancelled: 'Cancelled',
}

export default function InterviewsBoard({
  bookings,
  slots,
  nowMs,
  today,
  canWrite,
}: {
  bookings: BoardBooking[]
  slots: BoardSlot[]
  /** The server's clock, so both renders put each interview in the same section. */
  nowMs: number
  today: string
  canWrite: boolean
}) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

  async function call(id: string, url: string, method: string, body?: unknown): Promise<Record<string, unknown> | null> {
    setBusyId(id)
    setNotice(null)
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'That did not work.')
      if (json.warning) setNotice({ tone: 'error', text: json.warning })
      router.refresh()
      return json
    } catch (err) {
      setNotice({ tone: 'error', text: (err as Error).message })
      return null
    } finally {
      setBusyId(null)
      setConfirming(null)
    }
  }

  const setStatus = (b: BoardBooking, status: 'completed' | 'no_show' | 'cancelled') =>
    void call(b.id, `/api/interviews/bookings/${b.id}`, 'PATCH', { status })

  return (
    <div className="space-y-6">
      {notice && (
        <p role="status" className={cn('rounded-lg p-3 text-sm', notice.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')}>
          {notice.text}
        </p>
      )}

      {SECTIONS.map(({ key, title, empty }) => {
        const rows = bookings.filter((b) => sectionOf(b, nowMs) === key)
        if (rows.length === 0 && !empty) return null
        return (
          <section key={key} className="card overflow-hidden">
            <h2 className="px-5 py-3 font-semibold text-slate-900 border-b border-slate-100">{title} ({rows.length})</h2>
            {rows.length === 0 && <p className="px-5 py-6 text-sm text-slate-500">{empty}</p>}
            <ul className="divide-y divide-slate-100">
              {rows.map((b) => (
                <li key={b.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/candidates/${b.candidateId}`} className="font-medium text-slate-900 hover:text-brand-600">
                      {b.candidateName}
                    </Link>
                    <p className="text-sm text-slate-600 break-words">
                      {b.startsAt && b.mode
                        ? `${formatInterviewTime(b.startsAt)} · ${describePlace(b.mode, b.location)}`
                        : Date.parse(b.expiresAt) > nowMs
                          ? `Invited ${formatInterviewTime(b.createdAt)}`
                          : 'The link expired. Send a new invitation from the candidate page.'}
                    </p>
                  </div>
                  {key === 'past' && <span className="badge bg-slate-100 text-slate-600">{PAST_LABEL[b.status] ?? b.status}</span>}
                  {canWrite && key === 'result' && (
                    <div className="flex gap-2">
                      <button type="button" disabled={busyId !== null} onClick={() => setStatus(b, 'completed')} className="btn-primary text-xs">Done</button>
                      <button type="button" disabled={busyId !== null} onClick={() => setStatus(b, 'no_show')} className="btn-ghost border border-slate-200 text-xs">Did not come</button>
                    </div>
                  )}
                  {canWrite && (key === 'upcoming' || key === 'waiting') && (
                    confirming === b.id ? (
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-slate-600">{key === 'upcoming' ? 'Cancel and tell the candidate?' : 'Cancel this invitation?'}</span>
                        <button type="button" disabled={busyId !== null} onClick={() => setStatus(b, 'cancelled')} className="font-semibold text-red-700">
                          {busyId === b.id ? 'Cancelling…' : 'Yes, cancel'}
                        </button>
                        <button type="button" onClick={() => setConfirming(null)} className="text-slate-600">No</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setConfirming(b.id)} className="btn-ghost text-xs text-red-700">Cancel</button>
                    )
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}

      <section className="card p-5 space-y-4">
        <div>
          <h2 className="font-semibold text-slate-900">Interview times</h2>
          <p className="text-sm text-slate-500">Candidates choose from these. A time disappears from their list when it is full.</p>
        </div>
        {canWrite && (
          <AddTimesForm
            today={today}
            busy={busyId === 'add'}
            onAdd={async (body) => {
              const json = await call('add', '/api/interviews/slots', 'POST', body)
              if (json) {
                setNotice({
                  tone: 'ok',
                  text: `${json.added} time(s) added.${Number(json.alreadyThere) > 0 ? ` ${json.alreadyThere} were there already.` : ''}`,
                })
              }
            }}
          />
        )}
        {slots.length === 0 ? (
          <p className="text-sm text-slate-500">No times offered yet. Add some so that candidates can book.</p>
        ) : (
          <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-96 overflow-y-auto">
            {slots.map((s) => (
              <li key={s.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">{formatInterviewTime(s.startsAt)}</p>
                  <p className="text-xs text-slate-500">{INTERVIEW_MODE_LABEL[s.mode]} · {s.taken} of {s.capacity} booked</p>
                </div>
                {canWrite && s.taken === 0 && (
                  <button
                    type="button" disabled={busyId !== null} aria-label={`Remove ${formatInterviewTime(s.startsAt)}`}
                    onClick={() => void call(s.id, `/api/interviews/slots/${s.id}`, 'DELETE')}
                    className="p-1.5 text-slate-400 hover:text-red-700"
                  >
                    {busyId === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function AddTimesForm({
  today,
  busy,
  onAdd,
}: {
  today: string
  busy: boolean
  onAdd: (body: Record<string, unknown>) => Promise<void>
}) {
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5])
  const [mode, setMode] = useState<InterviewMode>('in_person')

  return (
    <form
      className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-xl bg-slate-50 p-4"
      onSubmit={(e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        void onAdd({
          fromDate: form.get('fromDate'),
          toDate: form.get('toDate'),
          startTime: form.get('startTime'),
          endTime: form.get('endTime'),
          minutes: Number(form.get('minutes')),
          capacity: Number(form.get('capacity')),
          location: String(form.get('location') ?? ''),
          mode,
          weekdays,
        })
      }}
    >
      <label className="text-xs font-medium text-slate-600">First day
        <input name="fromDate" type="date" required min={today} defaultValue={today} className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">Last day
        <input name="toDate" type="date" required min={today} defaultValue={today} className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">From (Pakistan time)
        <input name="startTime" type="time" required defaultValue="14:00" className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">Until
        <input name="endTime" type="time" required defaultValue="17:00" className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">Minutes each
        <input name="minutes" type="number" required min={10} max={240} step={5} defaultValue={30} className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">Candidates per time
        <input name="capacity" type="number" required min={1} max={50} defaultValue={1} className="input mt-1" />
      </label>
      <label className="text-xs font-medium text-slate-600">Type
        <select value={mode} onChange={(e) => setMode(e.target.value as InterviewMode)} className="input mt-1">
          {INTERVIEW_MODES.map((m) => <option key={m} value={m}>{INTERVIEW_MODE_LABEL[m]}</option>)}
        </select>
      </label>
      {mode !== 'phone' && (
        <label className="text-xs font-medium text-slate-600">{mode === 'video' ? 'Meeting link' : 'Address'}
          <input
            key={mode} name="location" required maxLength={300} type={mode === 'video' ? 'url' : 'text'}
            placeholder={mode === 'video' ? 'https://meet.google.com/…' : 'Office address'} className="input mt-1"
          />
        </label>
      )}
      <fieldset className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-3 text-sm text-slate-700">
        <legend className="text-xs font-medium text-slate-600 mb-1">Days</legend>
        {WEEKDAYS.map(({ value, label }) => (
          <label key={value} className="flex items-center gap-1.5">
            <input
              type="checkbox" checked={weekdays.includes(value)}
              onChange={(e) => setWeekdays((days) => e.target.checked ? [...days, value] : days.filter((d) => d !== value))}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="flex items-end justify-end">
        <button type="submit" disabled={busy || weekdays.length === 0} className="btn-primary text-sm">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4" />} Add times
        </button>
      </div>
    </form>
  )
}
