'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ExternalLink, Loader2 } from 'lucide-react'
import LinkDelivery from '@/components/LinkDelivery'
import {
  currentStatus, formatPkr, MAX_PROBATION_DAYS, MAX_SALARY_PKR, OFFER_STATUS, todayInPakistan, type OfferStatus,
} from '@/lib/offers/offerForm'
import type { LinkDelivery as Delivery } from '@/lib/offers/offerServer'
import { postJson } from '@/lib/offers/postJson'
import { cn, formatDate } from '@/lib/utils'

export interface OfferRow {
  id: string
  job_title: string
  employer_name: string
  location: string
  salary_pkr: number
  start_date: string
  probation_days: number
  /** Null once an admin has deleted the documents. */
  pdf_path: string | null
  pdf_sha256: string
  status: OfferStatus
  sent_at: string | null
  expires_at: string | null
}

interface Props {
  applicationId: string | null
  suggestedTitle: string
  /** The newest offer for this application. */
  offer: OfferRow | null
  /** Why offers cannot be used, if they cannot. */
  notReady: string | null
  /** On staging: why nothing can be changed here. */
  notLive: string | null
}

export default function OfferPanel({ applicationId, suggestedTitle, offer, notReady, notLive }: Props) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [delivery, setDelivery] = useState<Delivery | null>(null)
  // The letter HR has opened. Sending needs this one, not an earlier draft.
  const [readLetter, setReadLetter] = useState<string | null>(null)

  const status = offer ? currentStatus(offer) : null
  const isOpen = status === 'draft' || status === 'sent' || status === 'accepted'
  const showForm = !notLive && (editing || !isOpen)

  async function run<T>(url: string, body?: unknown): Promise<T | null> {
    setBusy(true)
    setError(null)
    const result = await postJson<T>(url, body)
    setBusy(false)
    if (result.error !== null) {
      setError(result.error)
      return null
    }
    router.refresh()
    return result.data
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const saved = await run('/api/offers', {
      applicationId,
      jobTitle: form.get('jobTitle'),
      employerName: form.get('employerName'),
      location: form.get('location'),
      salaryPkr: Number(form.get('salaryPkr')),
      startDate: form.get('startDate'),
      probationDays: Number(form.get('probationDays')),
    })
    if (saved) {
      setEditing(false)
      setDelivery(null)
    }
  }

  async function send() {
    if (!offer) return
    const sent = await run<Delivery>(`/api/offers/${offer.id}/send`, { pdfSha256: offer.pdf_sha256 })
    if (sent) setDelivery(sent)
  }

  async function withdraw() {
    if (!offer || !window.confirm('Withdraw this offer? The candidate’s link stops working at once.')) return
    if (await run(`/api/offers/${offer.id}/withdraw`)) setDelivery(null)
  }

  if (notReady || !applicationId) {
    return (
      <section className="card p-5 space-y-1">
        <h2 className="font-semibold text-slate-900">Offer</h2>
        <p className="text-sm text-slate-600">{notReady ?? 'This candidate has no open application.'}</p>
      </section>
    )
  }

  return (
    <section className="card p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-slate-900">Offer</h2>
        {status && <span className={cn('badge', OFFER_STATUS[status].className)}>{OFFER_STATUS[status].label}</span>}
      </div>

      {notLive && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{notLive}</p>}

      {offer && !editing && (
        <>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
            {[
              ['Role', offer.job_title],
              ['Employer', offer.employer_name],
              ['Location', offer.location],
              ['Monthly salary', formatPkr(offer.salary_pkr)],
              ['Start date', formatDate(offer.start_date)],
              ['Probation', `${offer.probation_days} days`],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4 border-b border-slate-50 pb-1">
                <dt className="text-slate-500">{label}</dt>
                <dd className="text-slate-900 font-medium text-right">{value}</dd>
              </div>
            ))}
          </dl>

          {status === 'draft' && (
            <p className="text-sm text-slate-600">Open the letter and check every line. Then send it.</p>
          )}
          {status === 'sent' && (
            <p className="text-sm text-slate-600">
              Sent {formatDate(offer.sent_at)}. The link works for 72 hours after sending. A new link cancels the old one.
            </p>
          )}
          {status === 'expired' && (
            <p className="text-sm text-slate-600">Nobody answered in time. Send it again, or prepare a new offer below.</p>
          )}
          {status === 'accepted' && (
            <p className="text-sm text-slate-600">
              The next steps are on the <Link href="/onboarding" className="text-brand-600 hover:underline">Onboarding page</Link>.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {offer.pdf_path && <a
              href={`/api/offers/${offer.id}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setReadLetter(offer.pdf_sha256)}
              className="btn-ghost border border-slate-200 text-xs"
            >
              Open the letter (PDF) <ExternalLink className="h-3 w-3" />
            </a>}
            {!notLive && (status === 'draft' || status === 'sent' || status === 'expired') && (
              <button
                type="button"
                onClick={() => void send()}
                disabled={busy || (status === 'draft' && readLetter !== offer.pdf_sha256)}
                className={status === 'draft' ? 'btn-primary text-xs' : 'btn-ghost border border-slate-200 text-xs'}
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {status === 'draft' ? 'Send offer' : 'Send again with a new link'}
              </button>
            )}
            {!notLive && status === 'draft' && (
              <button type="button" onClick={() => setEditing(true)} disabled={busy} className="btn-ghost text-xs">Change</button>
            )}
            {!notLive && (isOpen || status === 'expired') && (
              <button type="button" onClick={() => void withdraw()} disabled={busy} className="btn-ghost text-xs text-red-700">
                Withdraw
              </button>
            )}
          </div>
        </>
      )}

      {delivery && <LinkDelivery delivery={delivery} />}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {showForm && (
        <form key={offer?.id ?? 'new'} onSubmit={(e) => void save(e)} className="space-y-4">
          {offer && !editing && <h3 className="border-t border-slate-100 pt-4 text-sm font-semibold text-slate-900">New offer</h3>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field name="jobTitle" label="Role" defaultValue={offer?.job_title ?? suggestedTitle} />
            <Field name="employerName" label="Employer" defaultValue={offer?.employer_name ?? 'Assorted Group'} />
            <Field name="location" label="Location" defaultValue={offer?.location ?? 'Islamabad'} />
            <Field name="salaryPkr" label="Monthly salary (PKR)" type="number" min={1} max={MAX_SALARY_PKR} defaultValue={offer?.salary_pkr} />
            <Field name="startDate" label="Start date" type="date" min={todayInPakistan()} defaultValue={offer?.start_date} />
            <Field name="probationDays" label="Probation (days)" type="number" min={0} max={MAX_PROBATION_DAYS} defaultValue={offer?.probation_days ?? 90} />
          </div>
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy} className="btn-primary text-xs">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Prepare the letter
            </button>
            {editing && <button type="button" onClick={() => setEditing(false)} className="btn-ghost text-xs">Cancel</button>}
            <span className="text-xs text-slate-500">Nothing is sent yet.</span>
          </div>
        </form>
      )}
    </section>
  )
}

function Field({ label, name, type = 'text', ...rest }: {
  label: string; name: string; type?: string; min?: number | string; max?: number; defaultValue?: string | number
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input name={name} type={type} required {...(type === 'text' ? { minLength: 2, maxLength: 120 } : {})} {...rest} className="input" />
    </label>
  )
}
