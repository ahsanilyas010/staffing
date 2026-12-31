import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { checkScriptContent, checkScriptNames } from '@/lib/calls/callScripts'
import { SCRIPTS_NOT_SET_UP } from '@/lib/calls/callScriptServer'
import { isMissingFunction } from '@/lib/supabase/missingTable'
import { createServiceClient } from '@/lib/supabase/service'

const text = z.string().max(2000)
const DraftSchema = z.strictObject({
  scriptId: z.string().uuid().nullable(),
  /** `updated_at` of the draft that the editor loaded, or null if there was none. */
  seenDraftAt: z.string().max(40).nullable(),
  nameEn: text,
  nameUr: text,
  jobId: z.string().uuid().nullable(),
  jobDescription: text,
  englishMatters: z.boolean(),
  askNightShift: z.boolean(),
  questions: z
    .array(z.strictObject({ key: z.string().max(20).nullable(), question: text, goodAnswer: text, followUp: z.boolean() }))
    .max(20),
})

const REFUSED: Record<string, [number, string]> = {
  not_allowed: [403, 'Your role cannot do this.'],
  not_found: [404, 'This script does not exist any more. Reload the page.'],
  changed: [409, 'Someone else changed this draft. Copy your text, then reload the page.'],
  name_taken: [409, 'Another script already has this name.'],
  name_locked: [403, 'This script was approved before, so only an admin can change its name.'],
}

/** Saves a draft. A version that was approved never changes: the database makes a new one. */
export async function POST(request: NextRequest) {
  const auth = await requireHrAccess('scripts')
  if (!auth.ok) return auth.response

  const parsed = DraftSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Please check the form.' }, { status: 400 })
  const form = parsed.data

  const names = checkScriptNames(form.nameEn, form.nameUr)
  if (!names.ok) return NextResponse.json({ error: names.error }, { status: 400 })

  // A question keeps its key through later versions. A new one gets its own.
  const used = new Set<string>()
  const keyFor = (key: string | null) => {
    const kept = key && /^q[a-z0-9]{1,16}$/.test(key) && !used.has(key) ? key : `q${randomBytes(6).toString('hex')}`
    used.add(kept)
    return kept
  }
  const checked = checkScriptContent({
    job_description: form.jobDescription,
    english_matters: form.englishMatters,
    ask_night_shift: form.askNightShift,
    questions: form.questions.map((q) => ({
      key: keyFor(q.key), question: q.question, good_answer: q.goodAnswer, follow_up: q.followUp,
    })),
  })
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 })

  const { data, error } = await createServiceClient().rpc('save_call_script_draft', {
    p_user: auth.user.id,
    p_script_id: form.scriptId,
    p_seen_draft_at: form.seenDraftAt,
    p_name_en: names.nameEn,
    p_name_ur: names.nameUr,
    p_job_id: form.jobId,
    p_job_description: checked.content.job_description,
    p_questions: checked.content.questions,
    p_english_matters: checked.content.english_matters,
    p_ask_night_shift: checked.content.ask_night_shift,
  })
  if (isMissingFunction(error)) return NextResponse.json({ error: SCRIPTS_NOT_SET_UP }, { status: 503 })
  if (error) {
    console.error('[call-scripts] Could not save a draft', { error: error.code })
    return NextResponse.json({ error: 'Could not save the script. Please try again.' }, { status: 500 })
  }
  if (data?.reason) {
    const [status, message] = REFUSED[data.reason] ?? [500, 'Could not save the script. Please try again.']
    return NextResponse.json({ error: message }, { status })
  }
  return NextResponse.json({ scriptId: data.script_id, versionId: data.version_id })
}
