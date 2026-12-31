'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { buildCallInstructions, GOODBYE_LINE, openingLine, toSpokenScript } from '@/lib/calls/callScript'
import {
  estimateCallSeconds,
  LONG_CALL_SECONDS,
  SCRIPT_LIMITS,
  TOPIC_RULE,
  type ScriptContent,
  type ScriptRow,
  type ScriptVersionRow,
  type ScriptVersionStatus,
} from '@/lib/calls/callScripts'
import { cn, formatDate } from '@/lib/utils'

const STATUS: Record<ScriptVersionStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'bg-amber-50 text-amber-800' },
  approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700' },
  retired: { label: 'Retired', cls: 'bg-slate-100 text-slate-600' },
}
const PREVIEW_NAME = 'Ali'

type Job = { id: string; title: string }

async function send(url: string, method: 'POST' | 'PATCH', body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'That did not work. Please try again.')
  return json
}

function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`
}

function CallLength({ script }: { script: Parameters<typeof estimateCallSeconds>[0] }) {
  const seconds = estimateCallSeconds(script)
  const long = seconds > LONG_CALL_SECONDS
  return (
    <p className={cn('rounded-lg p-3 text-sm', long ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700')}>
      Likely length: about {minutes(seconds)}.
      {long && ' This is likely to pass 4 minutes, and the call is cut off after 5. Remove a question or a follow-up.'}
    </p>
  )
}

export default function CallScriptsBoard({
  scripts, versions, jobs, canEdit, isAdmin,
}: {
  scripts: ScriptRow[]
  versions: ScriptVersionRow[]
  jobs: Job[]
  canEdit: boolean
  isAdmin: boolean
}) {
  const [selectedId, setSelectedId] = useState<string | null>(scripts[0]?.id ?? null)
  const [editing, setEditing] = useState(false)
  const selected = scripts.find((s) => s.id === selectedId) ?? null
  const versionsOf = (id: string) => versions.filter((v) => v.script_id === id)

  function open(id: string | null, edit = false) {
    setSelectedId(id)
    setEditing(edit)
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      <div className="card lg:col-span-4">
        <ul className="divide-y divide-slate-100">
          {scripts.map((s) => {
            const own = versionsOf(s.id)
            const live = own.find((v) => v.status === 'approved')
            return (
              <li key={s.id}>
                <button
                  type="button" onClick={() => open(s.id)} aria-current={s.id === selectedId}
                  className={cn('w-full px-4 py-3 text-left', s.id === selectedId ? 'bg-brand-50/70' : 'hover:bg-slate-50')}
                >
                  <span className="block font-medium text-slate-900">{s.name_en}</span>
                  <span lang="ur" dir="rtl" className="block text-left text-sm text-slate-600">{s.name_ur}</span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {!s.is_active && <span className="badge bg-slate-100 text-slate-600">Switched off</span>}
                    {live && s.is_active && <span className="badge bg-emerald-50 text-emerald-700">In use: version {live.version_number}</span>}
                    {live && s.is_active && s.offered_to_applicants && <span className="badge bg-sky-50 text-sky-800">Offered to applicants</span>}
                    {own.some((v) => v.status === 'draft') && <span className="badge bg-amber-50 text-amber-800">Draft waiting</span>}
                  </span>
                </button>
              </li>
            )
          })}
          {scripts.length === 0 && <li className="px-4 py-8 text-center text-sm text-slate-500">No scripts yet.</li>}
        </ul>
        {canEdit && (
          <div className="border-t border-slate-100 p-3">
            <button type="button" onClick={() => open(null, true)} className="btn-primary w-full justify-center text-sm">
              <Plus className="h-4 w-4" /> New script
            </button>
          </div>
        )}
      </div>

      <div className="lg:col-span-8">
        {editing ? (
          <ScriptEditor
            key={selectedId ?? 'new'}
            script={selected} versions={selected ? versionsOf(selected.id) : []} jobs={jobs} isAdmin={isAdmin}
            onClose={(id) => open(id ?? selectedId ?? scripts[0]?.id ?? null)}
          />
        ) : selected ? (
          <ScriptDetail
            key={selected.id}
            script={selected} versions={versionsOf(selected.id)} jobs={jobs} canEdit={canEdit} isAdmin={isAdmin}
            onEdit={() => setEditing(true)}
          />
        ) : (
          <p className="card p-8 text-center text-sm text-slate-500">
            {canEdit ? 'Write the first script to let the AI ask your own questions.' : 'There is nothing to show yet.'}
          </p>
        )}
      </div>
    </div>
  )
}

function ScriptDetail({
  script, versions, jobs, canEdit, isAdmin, onEdit,
}: {
  script: ScriptRow
  versions: ScriptVersionRow[]
  jobs: Job[]
  canEdit: boolean
  isAdmin: boolean
  onEdit: () => void
}) {
  const router = useRouter()
  const [chosen, setChosen] = useState<string | null>(null)
  // The version whose preview was ticked, so the tick never carries over to another text.
  const [ticked, setTicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const version = versions.find((v) => v.id === chosen)
    ?? versions.find((v) => v.status === 'draft')
    ?? versions.find((v) => v.status === 'approved')
    ?? versions[0]
  const job = jobs.find((j) => j.id === script.job_id)

  async function run(url: string, method: 'POST' | 'PATCH', body: unknown) {
    setBusy(true)
    setError(null)
    try {
      await send(url, method, body)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.')
    } finally {
      router.refresh()
      setBusy(false)
    }
  }

  if (!version) return <p className="card p-5 text-sm text-slate-700">This script has no text yet.</p>
  const tickKey = `${version.id} ${version.updated_at}`

  return (
    <div className="space-y-4">
      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{script.name_en}</h2>
            <p lang="ur" dir="rtl" className="text-left text-slate-600">{script.name_ur}</p>
            {job && <p className="text-sm text-slate-500">Job: {job.title}</p>}
          </div>
          {canEdit && (
            <button type="button" onClick={onEdit} className="btn-ghost border border-slate-200 text-sm">
              <Pencil className="h-4 w-4" /> {versions.some((v) => v.status === 'draft') ? 'Edit draft' : 'Edit as new version'}
            </button>
          )}
        </div>

        {isAdmin ? (
          <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-100 pt-3 text-sm text-slate-800">
            <label className="flex items-center gap-2">
              <input
                type="checkbox" checked={script.is_active} disabled={busy}
                onChange={(e) => void run(`/api/call-scripts/${script.id}`, 'PATCH', { isActive: e.target.checked })}
              />
              Switched on
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox" checked={script.offered_to_applicants} disabled={busy}
                onChange={(e) => void run(`/api/call-scripts/${script.id}`, 'PATCH', { offeredToApplicants: e.target.checked })}
              />
              Applicants can choose it on their link page
            </label>
          </div>
        ) : (
          <p className="border-t border-slate-100 pt-3 text-sm text-slate-600">
            {script.is_active ? 'Switched on' : 'Switched off'}
            {script.offered_to_applicants ? ', and applicants can choose it' : ', and applicants cannot choose it'}. Only an admin can change this.
          </p>
        )}

        <div className="flex flex-wrap gap-2" aria-label="Versions">
          {versions.map((v) => (
            <button
              key={v.id} type="button" onClick={() => setChosen(v.id)} aria-pressed={v.id === version.id}
              className={cn('rounded-lg border px-3 py-1.5 text-sm', v.id === version.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}
            >
              Version {v.version_number} <span className={cn('badge ml-1', STATUS[v.status].cls)}>{STATUS[v.status].label}</span>
            </button>
          ))}
        </div>
        {version.approved_at && <p className="text-xs text-slate-500">Approved on {formatDate(version.approved_at)}. This text can no longer change.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>

      <ScriptPreview version={version} />

      {version.status === 'draft' && (
        <div className="card space-y-3 p-5">
          <h3 className="font-semibold text-slate-900">Approval</h3>
          {isAdmin ? (
            <>
              <p className="text-sm text-slate-700">{TOPIC_RULE}</p>
              <label className="flex items-start gap-2 text-sm text-slate-800">
                <input
                  type="checkbox" className="mt-0.5" checked={ticked === tickKey}
                  onChange={(e) => setTicked(e.target.checked ? tickKey : null)}
                />
                I have checked these questions
              </label>
              <button
                type="button" disabled={busy || ticked !== tickKey} className="btn-primary text-sm"
                onClick={() => void run(`/api/call-scripts/versions/${version.id}/approve`, 'POST', { seenAt: version.updated_at, checked: true })}
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Approve version {version.version_number}
              </button>
              {versions.some((v) => v.status === 'approved') && (
                <p className="text-xs text-slate-500">The version in use now is retired at the same moment.</p>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-700">An admin has to read this draft and approve it before the AI can use it.</p>
          )}
        </div>
      )}
    </div>
  )
}

/** The whole call as the person hears it, then the exact text that the AI gets. */
function ScriptPreview({ version }: { version: ScriptContent }) {
  return (
    <div className="card space-y-4 p-5 text-sm">
      <h3 className="font-semibold text-slate-900">Preview of the call</h3>
      <p className="text-slate-700"><span className="font-medium">Job, as the AI knows it:</span> {version.job_description}</p>
      <ol className="space-y-3 text-slate-800">
        <li className="rounded-lg bg-slate-50 p-3">“{openingLine(PREVIEW_NAME)}”</li>
        {version.questions.map((q, i) => (
          <li key={q.key} className="rounded-lg border border-slate-200 p-3">
            <p><span className="font-medium">{i + 1}.</span> {q.question}</p>
            <p className="mt-1 text-xs text-slate-500">{q.follow_up ? 'The AI may ask one follow-up.' : 'No follow-up.'}</p>
            <p className="mt-1 text-slate-600"><span className="font-medium">Good answer (for scoring only, the AI on the phone never gets it):</span> {q.good_answer}</p>
          </li>
        ))}
        <li className="rounded-lg bg-slate-50 p-3">
          Then the AI asks {version.ask_night_shift ? 'if they can work night shifts, ' : ''}when they could start, and what monthly salary they expect.
        </li>
        <li className="rounded-lg bg-slate-50 p-3">“{GOODBYE_LINE}”</li>
      </ol>
      <p className="text-slate-600">
        {version.english_matters
          ? 'Spoken English matters for this job. It is shown next to the answers and never changes their rating.'
          : 'Spoken English does not matter for this job. Only the answers are judged.'}
      </p>
      <CallLength script={version} />
      <details>
        <summary className="cursor-pointer text-brand-600">Show the exact instructions for the AI</summary>
        <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
          {buildCallInstructions(PREVIEW_NAME, { roleTrack: 'general', script: toSpokenScript(version) })}
        </pre>
      </details>
    </div>
  )
}

interface EditorQuestion {
  /** Only for React's list. */
  rowId: number
  key: string | null
  question: string
  goodAnswer: string
  followUp: boolean
}

function ScriptEditor({
  script, versions, jobs, isAdmin, onClose,
}: {
  script: ScriptRow | null
  versions: ScriptVersionRow[]
  jobs: Job[]
  isAdmin: boolean
  onClose: (scriptId?: string) => void
}) {
  const router = useRouter()
  // Kept from when the editor opened, so a later save by someone else is noticed.
  const [draft] = useState(() => versions.find((v) => v.status === 'draft'))
  const [start] = useState(() => draft ?? versions.find((v) => v.status === 'approved') ?? versions[0])
  const [nameEn, setNameEn] = useState(script?.name_en ?? '')
  const [nameUr, setNameUr] = useState(script?.name_ur ?? '')
  const [jobId, setJobId] = useState(script?.job_id ?? '')
  const [description, setDescription] = useState(start?.job_description ?? '')
  const [englishMatters, setEnglishMatters] = useState(start?.english_matters ?? true)
  const [askNightShift, setAskNightShift] = useState(start?.ask_night_shift ?? false)
  const [nextRow, setNextRow] = useState<number>(SCRIPT_LIMITS.maxQuestions)
  const [questions, setQuestions] = useState<EditorQuestion[]>(() =>
    start
      ? start.questions.map((q, i) => ({ rowId: i, key: q.key, question: q.question, goodAnswer: q.good_answer, followUp: q.follow_up }))
      : [0, 1].map((rowId) => ({ rowId, key: null, question: '', goodAnswer: '', followUp: false }))
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameLocked = !isAdmin && versions.some((v) => v.status !== 'draft')

  function change(rowId: number, patch: Partial<EditorQuestion>) {
    setQuestions((all) => all.map((q) => (q.rowId === rowId ? { ...q, ...patch } : q)))
  }
  function move(index: number, by: -1 | 1) {
    setQuestions((all) => {
      const next = [...all]
      ;[next[index], next[index + by]] = [next[index + by], next[index]]
      return next
    })
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const saved = await send('/api/call-scripts', 'POST', {
        scriptId: script?.id ?? null,
        seenDraftAt: draft?.updated_at ?? null,
        nameEn, nameUr, jobId: jobId || null, jobDescription: description, englishMatters, askNightShift,
        questions: questions.map(({ key, question, goodAnswer, followUp }) => ({ key, question, goodAnswer, followUp })),
      })
      router.refresh()
      onClose(saved.scriptId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the script. Please try again.')
      setBusy(false)
    }
  }

  return (
    <form className="card space-y-5 p-5" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          {!script ? 'New script' : draft ? `Edit draft, version ${draft.version_number}` : 'Edit as a new version'}
        </h2>
        <p className="text-sm text-slate-600">Calls are in English for now, so write the questions in English. An admin has to approve the draft before it is used.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="script-name-en">Name in English</label>
          <input id="script-name-en" className="input" required maxLength={SCRIPT_LIMITS.name} disabled={nameLocked}
            value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Delivery Rider" />
        </div>
        <div>
          <label className="label" htmlFor="script-name-ur">Name in Urdu</label>
          <input id="script-name-ur" className="input" required maxLength={SCRIPT_LIMITS.name} disabled={nameLocked} dir="rtl" lang="ur"
            value={nameUr} onChange={(e) => setNameUr(e.target.value)} placeholder="ڈیلیوری رائیڈر" />
        </div>
      </div>
      <p className="-mt-3 text-xs text-slate-500">
        Applicants see these names.{nameLocked && ' This script was approved before, so only an admin can change them.'}
      </p>

      {jobs.length > 0 && (
        <div>
          <label className="label" htmlFor="script-job">Job (optional)</label>
          <select id="script-job" className="input" value={jobId} onChange={(e) => setJobId(e.target.value)}>
            <option value="">No job</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
          </select>
        </div>
      )}

      <div>
        <label className="label" htmlFor="script-description">What the job is, in one or two sentences</label>
        <textarea id="script-description" className="input" rows={2} required maxLength={SCRIPT_LIMITS.jobDescription}
          value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Delivers parcels by motorbike in Islamabad." />
      </div>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-medium">{TOPIC_RULE}</p>
        <p>This is also true for the job description and the good answers. Questions about the work are fine, such as “Do you have a valid driving licence?”</p>
      </div>

      <ol className="space-y-4">
        {questions.map((q, i) => (
          <li key={q.rowId} className="space-y-3 rounded-lg border border-slate-200 p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Question {i + 1}</h3>
              <div className="flex">
                <button type="button" aria-label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} className="btn-ghost p-2"><ArrowUp className="h-4 w-4" /></button>
                <button type="button" aria-label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => move(i, 1)} className="btn-ghost p-2"><ArrowDown className="h-4 w-4" /></button>
                <button type="button" aria-label={`Remove question ${i + 1}`} disabled={questions.length <= SCRIPT_LIMITS.minQuestions}
                  onClick={() => setQuestions((all) => all.filter((x) => x.rowId !== q.rowId))} className="btn-ghost p-2"><Trash2 className="h-4 w-4" /></button>
              </div>
            </div>
            <div>
              <label className="label" htmlFor={`question-${q.rowId}`}>What the AI asks</label>
              <textarea id={`question-${q.rowId}`} className="input" rows={2} required maxLength={SCRIPT_LIMITS.question}
                value={q.question} onChange={(e) => change(q.rowId, { question: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor={`answer-${q.rowId}`}>What a good answer contains (for scoring only)</label>
              <textarea id={`answer-${q.rowId}`} className="input" rows={2} required maxLength={SCRIPT_LIMITS.goodAnswer}
                value={q.goodAnswer} onChange={(e) => change(q.rowId, { goodAnswer: e.target.value })} />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-800">
              <input type="checkbox" checked={q.followUp} onChange={(e) => change(q.rowId, { followUp: e.target.checked })} />
              The AI may ask one follow-up
            </label>
          </li>
        ))}
      </ol>
      {questions.length < SCRIPT_LIMITS.maxQuestions && (
        <button type="button" className="btn-ghost border border-slate-200 text-sm" onClick={() => {
          setQuestions((all) => [...all, { rowId: nextRow, key: null, question: '', goodAnswer: '', followUp: false }])
          setNextRow(nextRow + 1)
        }}>
          <Plus className="h-4 w-4" /> Add question
        </button>
      )}

      <div className="space-y-2 text-sm text-slate-800">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={askNightShift} onChange={(e) => setAskNightShift(e.target.checked)} />
          Also ask if they can work night shifts
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={englishMatters} onChange={(e) => setEnglishMatters(e.target.checked)} />
          <span>Spoken English matters for this job <span className="block text-xs text-slate-500">If on, fluency, tone and clarity are shown next to the answers. They never change the rating of an answer.</span></span>
        </label>
      </div>

      <CallLength script={{ ask_night_shift: askNightShift, questions: questions.map((q) => ({ question: q.question, follow_up: q.followUp })) }} />
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary text-sm">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save draft
        </button>
        <button type="button" disabled={busy} onClick={() => onClose()} className="btn-ghost text-sm">Cancel</button>
      </div>
    </form>
  )
}
