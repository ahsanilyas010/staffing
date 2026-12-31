import { Play } from 'lucide-react'
import {
  averageRating,
  QUESTION_STATUS_LABEL,
  RATING_LABEL,
  type QuestionResult,
  type ScriptQuestion,
} from '@/lib/calls/callScripts'
import { cn } from '@/lib/utils'

/** What a person answered to each question of one of HR's own scripts. */
export default function QuestionResults({
  results,
  questions,
  onPlay,
}: {
  results: QuestionResult[]
  /** From the version that the call used. Empty if it could not be loaded. */
  questions: ScriptQuestion[]
  onPlay: (timestamp: string) => void
}) {
  const average = averageRating(results)
  const rated = results.filter((r) => r.rating !== null).length

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-700">
        {average === null
          ? 'No question could be rated.'
          : `Average ${average.toFixed(1)} of 4, from ${rated} of ${results.length} questions. A question that was not asked or not clear does not count.`}
      </p>
      <ol className="space-y-3">
        {results.map((r, i) => {
          const question = questions.find((q) => q.key === r.key)
          return (
            <li key={r.key} className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <p className="font-semibold text-slate-900">{i + 1}. {question?.question ?? 'The text of this question did not load.'}</p>
                <span
                  className={cn(
                    'badge shrink-0',
                    r.rating === null ? 'bg-slate-100 text-slate-700' : r.rating >= 3 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
                  )}
                >
                  {r.rating === null ? QUESTION_STATUS_LABEL[r.status] : `${r.rating} of 4 · ${RATING_LABEL[r.rating]}`}
                </span>
              </div>
              <p className="text-slate-700">
                {r.rating !== null && <span className="font-medium">{QUESTION_STATUS_LABEL[r.status]}. </span>}{r.summary}
              </p>
              {r.quote && (
                <div className="flex items-start gap-2 text-slate-600">
                  {r.timestamp_mmss && (
                    <button
                      type="button" onClick={() => onPlay(r.timestamp_mmss!)} aria-label={`Play from ${r.timestamp_mmss}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-brand-50 px-1.5 py-0.5 font-mono text-xs text-brand-700 hover:bg-brand-100"
                    >
                      <Play className="h-2.5 w-2.5" /> {r.timestamp_mmss}
                    </button>
                  )}
                  <span className="italic">“{r.quote}”</span>
                </div>
              )}
              {question && <p className="text-xs text-slate-500">Good answer: {question.good_answer}</p>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
