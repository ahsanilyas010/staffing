'use client'

import { useState, type ReactNode } from 'react'
import { Loader2, PhoneCall } from 'lucide-react'
import type { OfferedJob } from '@/lib/calls/autoCalls'
import { BUILT_IN_CALLS } from '@/lib/calls/callScripts'

type Answer = { result: 'calling' } | { result: 'later'; hours: string } | { result: 'not_possible' }

const FACTS: { en: string; ur: string }[] = [
  { en: 'The caller is an AI assistant, not a person.', ur: 'کال کرنے والا ایک اے آئی اسسٹنٹ ہے، انسان نہیں۔' },
  { en: 'The call is recorded.', ur: 'کال ریکارڈ کی جاتی ہے۔' },
  { en: 'It takes about four minutes and is in English.', ur: 'کال تقریباً چار منٹ کی ہے اور انگریزی میں ہے۔' },
  { en: 'Our HR team reviews the call and makes every decision.', ur: 'ہماری ایچ آر ٹیم کال کا جائزہ لیتی ہے اور ہر فیصلہ وہی کرتی ہے۔' },
  {
    en: 'You may refuse. Just close this page and you will not get this call. You can also stop during the call.',
    ur: 'آپ انکار کر سکتے ہیں۔ بس یہ صفحہ بند کر دیں، آپ کو یہ کال نہیں آئے گی۔ آپ کال کے دوران بھی رک سکتے ہیں۔',
  },
]

function Urdu({ children }: { children: ReactNode }) {
  return <p dir="rtl" lang="ur" className="text-slate-600 leading-relaxed">{children}</p>
}

export default function ConfirmCallForm({
  token,
  firstName,
  lastDigits,
  jobs,
}: {
  token: string
  firstName: string
  lastDigits: string
  /** HR's scripts that are offered to applicants. */
  jobs: OfferedJob[]
}) {
  const [choice, setChoice] = useState<string | null>(null)
  const options = [...BUILT_IN_CALLS, ...jobs.map((j) => ({ id: j.versionId, en: j.nameEn, ur: j.nameUr }))]
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/confirm-call/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(jobs.some((j) => j.versionId === choice) ? { scriptVersionId: choice } : { roleTrack: choice }),
          consent: agreed,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Something went wrong. Please try again.')
      setAnswer(json)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (answer) {
    return (
      <div role="status" className="mt-6 space-y-3 text-slate-800">
        {answer.result === 'calling' && (
          <>
            <p className="font-semibold">Thank you. Your phone should ring in the next few minutes.</p>
            <p>Please go to a quiet place and keep your phone near you.</p>
            <Urdu>شکریہ۔ آپ کا فون چند منٹ میں بجے گا۔ براہِ کرم کسی خاموش جگہ پر رہیں اور فون اپنے پاس رکھیں۔</Urdu>
          </>
        )}
        {answer.result === 'later' && (
          <>
            <p className="font-semibold">Thank you. We cannot call you right now, so we will try later.</p>
            <p>We call from {answer.hours}, Pakistan time. If we have not called within three days, our HR team will contact you if there is a next step.</p>
            <Urdu>
              شکریہ۔ ہم ابھی کال نہیں کر سکتے، اس لیے بعد میں کوشش کریں گے۔ ہم پاکستان کے وقت کے مطابق{' '}
              <bdi dir="ltr">{answer.hours}</bdi> کے درمیان کال کرتے ہیں۔ اگر تین دن میں کال نہ آئے تو اگلا مرحلہ ہونے پر ہماری ایچ آر ٹیم آپ سے رابطہ کرے گی۔
            </Urdu>
          </>
        )}
        {answer.result === 'not_possible' && (
          <>
            <p className="font-semibold">Thank you. We cannot make this call.</p>
            <p>You do not need to do anything. Our HR team still has your application.</p>
            <Urdu>شکریہ۔ ہم یہ کال نہیں کر سکتے۔ آپ کو کچھ کرنے کی ضرورت نہیں۔ آپ کی درخواست ہماری ایچ آر ٹیم کے پاس موجود ہے۔</Urdu>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="mt-6 space-y-6">
      <div className="space-y-1 text-slate-800">
        <p>
          {firstName ? `Hi ${firstName}, thank` : 'Thank'} you for applying. For some jobs you can take a short AI phone
          screening now. We will call your number ending in <strong>{lastDigits}</strong>.
        </p>
        <Urdu>
          درخواست دینے کا شکریہ۔ کچھ نوکریوں کے لیے آپ ابھی ایک مختصر اے آئی فون اسکریننگ دے سکتے ہیں۔ ہم آپ کے اُس نمبر پر کال کریں گے جس کے آخری دو ہندسے <bdi dir="ltr">{lastDigits}</bdi> ہیں۔
        </Urdu>
      </div>

      <ul className="space-y-3 rounded-xl bg-slate-50 p-4 text-slate-800">
        {FACTS.map((fact) => (
          <li key={fact.en}>
            <p>{fact.en}</p>
            <Urdu>{fact.ur}</Urdu>
          </li>
        ))}
      </ul>

      <fieldset className="space-y-2">
        <legend className="font-semibold text-slate-900">
          Which job do you want? <span lang="ur" dir="rtl">آپ کون سی نوکری چاہتے ہیں؟</span>
        </legend>
        {options.map((r) => (
          <label key={r.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-300 p-3 text-slate-800">
            <input type="radio" name="role" checked={choice === r.id} onChange={() => setChoice(r.id)} className="h-5 w-5" />
            <span>{r.en} / <span lang="ur">{r.ur}</span></span>
          </label>
        ))}
        <p className="text-sm text-slate-600">
          None of these? Close this page. <span lang="ur" dir="rtl">ان میں سے کوئی نہیں؟ یہ صفحہ بند کر دیں۔</span>
        </p>
      </fieldset>

      <label className="flex cursor-pointer items-start gap-3 text-slate-800">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
        <span>
          I agree to get a recorded phone call from an AI assistant.
          <Urdu>میں اے آئی اسسٹنٹ کی ریکارڈ شدہ فون کال پر راضی ہوں۔</Urdu>
        </span>
      </label>

      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}

      <button
        type="button"
        disabled={!choice || !agreed || busy}
        onClick={() => void confirm()}
        className="btn-primary w-full justify-center py-3 text-base disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <PhoneCall className="h-5 w-5" />}
        Call me / <span lang="ur">مجھے کال کریں</span>
      </button>
    </div>
  )
}
