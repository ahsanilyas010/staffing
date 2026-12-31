'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ExternalLink, Loader2 } from 'lucide-react'
import LinkDelivery from '@/components/LinkDelivery'
import type { LinkDelivery as Delivery } from '@/lib/offers/offerServer'
import { itemKind } from '@/lib/offers/onboardingItems'
import { postJson } from '@/lib/offers/postJson'
import { cn, formatDate } from '@/lib/utils'

interface ReviewItem {
  id: string
  item_key: string
  label: string
  required: boolean
  status: 'pending' | 'submitted' | 'approved' | 'returned'
  file_path: string | null
  submitted_at: string | null
  signed_pdf_sha256: string | null
  return_reason: string | null
}

export interface ReviewCase {
  id: string
  status: 'open' | 'hired' | 'cancelled'
  candidate_id: string
  confirmed_at: string | null
  candidates: { first_name: string; last_name: string } | null
  offer: {
    id: string; job_title: string; employer_name: string; start_date: string; probation_days: number
    pdf_path: string | null; pdf_sha256: string; documents_deleted_at: string | null
    /** Only after the hire. */
    employees: { status: 'on_probation' | 'active' | 'left'; left_at: string | null } | null
  }
  items: ReviewItem[]
}

const ITEM_STATUS: Record<ReviewItem['status'], { label: string; className: string }> = {
  pending: { label: 'Not sent yet', className: 'bg-slate-100 text-slate-600' },
  submitted: { label: 'Check this', className: 'bg-amber-50 text-amber-700' },
  approved: { label: 'Approved', className: 'bg-emerald-50 text-emerald-700' },
  returned: { label: 'Returned', className: 'bg-red-50 text-red-700' },
}

export default function OnboardingReview({ data, linkExpired, notLive }: {
  data: ReviewCase
  linkExpired: boolean
  /** On staging: why nothing can be changed here. */
  notLive: string | null
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [delivery, setDelivery] = useState<Delivery | null>(null)
  const [returning, setReturning] = useState<string | null>(null)
  const [reason, setReason] = useState('')

  const { offer, items } = data
  const name = `${data.candidates?.first_name ?? ''} ${data.candidates?.last_name ?? ''}`.trim() || 'Candidate'
  const isOpen = data.status === 'open' && !notLive
  const employee = offer.employees
  const missing = items.filter((i) => i.required && i.status !== 'approved').length
  const returned = items.some((i) => i.status === 'returned')

  async function run<T>(what: string, url: string, body?: unknown): Promise<T | null> {
    setBusy(what)
    setError(null)
    const result = await postJson<T>(url, body)
    setBusy(null)
    // Also after a refusal: it usually means that something changed.
    router.refresh()
    if (result.error !== null) {
      setError(result.error)
      return null
    }
    return result.data
  }

  async function review(item: ReviewItem, decision: 'approved' | 'returned') {
    const saved = await run(item.id, `/api/onboarding/items/${item.id}/review`, {
      decision,
      submittedAt: item.submitted_at,
      ...(decision === 'returned' ? { reason } : {}),
    })
    if (saved && decision === 'returned') {
      setReturning(null)
      setReason('')
      setDelivery(null)
    }
  }

  async function newLink() {
    const sent = await run<Delivery>('link', `/api/onboarding/cases/${data.id}/link`)
    if (sent) setDelivery(sent)
  }

  async function confirmHire() {
    if (!window.confirm(`Confirm the hire of ${name}? They become an employee, starting ${formatDate(offer.start_date)}.`)) return
    await run('hire', `/api/onboarding/cases/${data.id}/confirm-hire`)
  }

  async function markLeft() {
    if (!window.confirm(`Mark ${name} as left? They are then no longer an employee. You cannot undo this here.`)) return
    await run('left', `/api/onboarding/cases/${data.id}/left`)
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {notLive && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{notLive}</p>}
      <Link href="/onboarding" className="btn-ghost inline-flex -ml-2 text-slate-500">
        <ChevronLeft className="h-4 w-4" /> Onboarding
      </Link>

      <div className="card p-6 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              <Link href={`/candidates/${data.candidate_id}`} className="hover:underline">{name}</Link>
            </h1>
            <p className="text-sm text-slate-600">{offer.job_title}, {offer.employer_name}</p>
            <p className="text-sm text-slate-600">
              Starts {formatDate(offer.start_date)}, probation {offer.probation_days} days
            </p>
          </div>
          {offer.pdf_path && <a href={`/api/offers/${offer.id}/pdf`} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-slate-200 text-xs">
            Offer letter (PDF) <ExternalLink className="h-3 w-3" />
          </a>}
        </div>
        {data.status === 'hired' && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Hire confirmed on {formatDate(data.confirmed_at)}.</p>
        )}
        {employee?.status === 'left' && (
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">Left on {formatDate(employee.left_at)}.</p>
        )}
        {offer.documents_deleted_at && (
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">All documents were deleted on {formatDate(offer.documents_deleted_at)}.</p>
        )}
        {employee && employee.status !== 'left' && !notLive && (
          <button type="button" disabled={busy !== null} onClick={() => void markLeft()} className="btn-ghost border border-slate-200 text-xs">
            Mark as left
          </button>
        )}
        {data.status === 'cancelled' && (
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">The offer was withdrawn, so this onboarding is closed.</p>
        )}
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      <ul className="card divide-y divide-slate-100">
        {items.map((item) => (
          <li key={item.id} className="p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium text-slate-900">
                  {item.label} {!item.required && <span className="text-xs font-normal text-slate-500">(optional)</span>}
                </p>
                {item.submitted_at && (
                  <p className="text-xs text-slate-500">
                    {itemKind(item.item_key) === 'signature'
                      ? `Signed ${formatDate(item.submitted_at)}. ${item.signed_pdf_sha256 === offer.pdf_sha256 ? 'It is the same letter as in the offer.' : 'Warning: this is not the letter in the offer.'}`
                      : `Sent ${formatDate(item.submitted_at)}`}
                  </p>
                )}
              </div>
              <span className={cn('badge', ITEM_STATUS[item.status].className)}>{ITEM_STATUS[item.status].label}</span>
            </div>

            {item.status === 'returned' && <p className="text-sm text-red-800">Reason: {item.return_reason}</p>}

            <div className="flex flex-wrap items-center gap-2">
              {item.file_path && (
                <a href={`/api/onboarding/items/${item.id}/file`} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-slate-200 text-xs">
                  Open <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {isOpen && item.status === 'submitted' && (
                <button type="button" disabled={busy !== null} onClick={() => void review(item, 'approved')} className="btn-primary text-xs">
                  {busy === item.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Approve
                </button>
              )}
              {isOpen && (item.status === 'submitted' || item.status === 'approved') && returning !== item.id && (
                <button type="button" disabled={busy !== null} onClick={() => { setReturning(item.id); setReason('') }} className="btn-ghost text-xs">
                  Return
                </button>
              )}
            </div>

            {isOpen && returning === item.id && (
              <div className="space-y-2">
                <label className="block">
                  <span className="label">What is wrong? The candidate will read this.</span>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="input" autoFocus />
                </label>
                <div className="flex gap-2">
                  <button type="button" disabled={busy !== null || reason.trim().length < 3} onClick={() => void review(item, 'returned')} className="btn-primary text-xs">
                    Return it
                  </button>
                  <button type="button" onClick={() => setReturning(null)} className="btn-ghost text-xs">Cancel</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      {isOpen && (
        <>
          <section className="card p-5 space-y-3">
            <h2 className="font-semibold text-slate-900">Candidate’s link</h2>
            <p className="text-sm text-slate-600">
              {returned
                ? 'You returned something. The candidate does not know yet: send a new link when you have checked everything.'
                : linkExpired
                  ? 'The candidate’s link has expired. Send a new one.'
                  : 'The link works for 14 days. A new link cancels the old one.'}
            </p>
            <button type="button" disabled={busy !== null} onClick={() => void newLink()} className={returned || linkExpired ? 'btn-primary text-xs' : 'btn-ghost border border-slate-200 text-xs'}>
              {busy === 'link' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Send a new link
            </button>
            {delivery && <LinkDelivery delivery={delivery} />}
          </section>

          <section className="card p-5 space-y-3">
            <h2 className="font-semibold text-slate-900">Confirm hire</h2>
            <p className="text-sm text-slate-600">
              {missing > 0
                ? `${missing} required ${missing === 1 ? 'item is' : 'items are'} not approved yet.`
                : 'Everything required is approved. The candidate becomes an employee when you confirm.'}
            </p>
            <button type="button" disabled={busy !== null || missing > 0} onClick={() => void confirmHire()} className="btn-primary">
              {busy === 'hire' && <Loader2 className="h-4 w-4 animate-spin" />} Confirm hire
            </button>
          </section>
        </>
      )}
    </div>
  )
}
